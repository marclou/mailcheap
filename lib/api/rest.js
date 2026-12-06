import "server-only";
import * as z from "zod";
import { actionError, getErrorStatus, toActionError } from "@/lib/actions/errors";
import { ACTIONS } from "@/lib/actions/registry";
import { runAction } from "@/lib/actions/run-action";
import { hashApiKey, readBearerToken } from "@/lib/api-key-tokens";
import { authenticateRequest } from "@/lib/api-keys";
import { consumeRateLimit, getClientIp } from "@/lib/rate-limit";
import { isPlainObject } from "@/lib/validation";

export const API_BASE_PATH = "/api/v1";
// Every request with a key, REST and MCP alike, on top of each action's own limit. Checked from the key's hash and the
// client IP before any database connection, so a burst — or rotating forged keys from one address — never opens
// hundreds of Mongo sockets. Docs and the defaults below stay fixed; MAILCHEAP_API_*_LIMIT only raise them in tests.
export const REQUESTS_PER_KEY = { name: "api-requests", limit: 120, window: "1 m" };
export const REQUESTS_PER_KEY_BURST = { name: "api-requests-burst", limit: 10, window: "1 s" };
export const REQUESTS_PER_IP = { name: "api-requests-ip", limit: 120, window: "1 m" };

function readPositiveInt(name, fallback) {
	// Only the test runner sets MAILCHEAP_TEST: production never honors these overrides.
	if (process.env.MAILCHEAP_TEST !== "1") return fallback;
	const value = Number(process.env[name]);
	return Number.isInteger(value) && value > 0 ? value : fallback;
}

function getRequestsPerKey() {
	return { ...REQUESTS_PER_KEY, limit: readPositiveInt("MAILCHEAP_API_RATE_LIMIT", REQUESTS_PER_KEY.limit) };
}

function getRequestsPerKeyBurst() {
	return { ...REQUESTS_PER_KEY_BURST, limit: readPositiveInt("MAILCHEAP_API_BURST_LIMIT", REQUESTS_PER_KEY_BURST.limit) };
}

function getRequestsPerIp() {
	return { ...REQUESTS_PER_IP, limit: readPositiveInt("MAILCHEAP_API_IP_LIMIT", REQUESTS_PER_IP.limit) };
}
// Signups only keys end up in website code, so the endpoint they can use answers browsers. The others
// don't: a full access key belongs on a server.
const CORS_HEADERS = {
	"access-control-allow-origin": "*",
	"access-control-allow-headers": "authorization, content-type",
	"access-control-allow-methods": "POST, OPTIONS",
	"access-control-max-age": "86400",
};
const UNAUTHORIZED_HEADERS = { "www-authenticate": 'Bearer realm="MailCheap"' };
const RATE_LIMITED_MESSAGE = "Too many requests, retry shortly";

function countFixedSegments(segments) {
	return segments.filter((segment) => !segment.startsWith("{")).length;
}

// Fixed segments win over parameters: /contacts/export before /contacts/{id}.
const ROUTES = ACTIONS.map((action) => ({ action, segments: action.http.path.split("/").filter(Boolean) })).toSorted(
	(a, b) => countFixedSegments(b.segments) - countFixedSegments(a.segments)
);

function matchSegments(pattern, segments) {
	if (pattern.length !== segments.length) return null;
	const params = {};
	for (const [index, part] of pattern.entries()) {
		if (part.startsWith("{")) params[part.slice(1, -1)] = segments[index];
		else if (part !== segments[index]) return null;
	}
	return params;
}

// The action for a method and the path after /api/v1, or null.
export function matchRoute(method, segments) {
	for (const route of ROUTES) {
		if (route.action.http.method !== method) continue;
		const params = matchSegments(route.segments, segments);
		if (params) return { action: route.action, params };
	}
	return null;
}

export function getRestPath(action) {
	return `${API_BASE_PATH}${action.http.path}`;
}

const queryTypes = new Map();

// Query strings are text; numbers and booleans become what the action's schema expects.
function getQueryTypes(action) {
	if (!queryTypes.has(action.name)) {
		const { properties = {} } = z.toJSONSchema(action.input, { io: "input" });
		queryTypes.set(
			action.name,
			Object.fromEntries(
				Object.entries(properties).map(([key, schema]) => [key, [schema.type, ...(schema.anyOf ?? []).map(({ type }) => type)].flat()])
			)
		);
	}
	return queryTypes.get(action.name);
}

function coerce(value, types = []) {
	if ((types.includes("integer") || types.includes("number")) && /^-?\d+(\.\d+)?$/.test(value)) return Number(value);
	if (types.includes("boolean") && (value === "true" || value === "false")) return value === "true";
	return value;
}

async function readInput(request, action) {
	if (request.method === "GET" || request.method === "DELETE") {
		const types = getQueryTypes(action);
		return Object.fromEntries([...new URL(request.url).searchParams].map(([key, value]) => [key, coerce(value, types[key])]));
	}
	const text = await request.text();
	if (!text.trim()) return {};
	let body;
	try {
		body = JSON.parse(text);
	} catch {
		throw actionError("validation_failed", "Send a JSON object");
	}
	if (!isPlainObject(body)) throw actionError("validation_failed", "Send a JSON object");
	return body;
}

export function errorResponse(error, headers = {}) {
	const body = toActionError(error);
	return Response.json({ error: body }, { status: getErrorStatus(body.code), headers });
}

export function getRateLimitHeaders({ limit, remaining, reset }) {
	const retryAfter = Math.max(1, Math.ceil((reset - Date.now()) / 1000));
	return {
		"retry-after": String(retryAfter),
		"x-ratelimit-limit": String(limit),
		"x-ratelimit-remaining": String(Math.max(0, remaining)),
		"x-ratelimit-reset": String(Math.ceil(reset / 1000)),
	};
}

// The bearer token's hash, for API keys and OAuth access tokens alike: no database round trip.
export function getApiLimitKey(authorization) {
	const apiKey = readBearerToken(authorization);
	if (apiKey) return hashApiKey(apiKey);
	const match = /^Bearer\s+(\S+)$/i.exec(String(authorization ?? "").trim());
	return match ? hashApiKey(match[1]) : null;
}

// IP first (stops rotating forged keys), then the key's burst and minute cap. Null when the request may go on.
export async function checkApiRequestLimits(limitKey, { ip } = {}) {
	if (ip) {
		const perIp = await consumeRateLimit({ ...getRequestsPerIp(), key: ip });
		if (perIp.limited) return perIp;
	}
	if (!limitKey) return null;
	const burst = await consumeRateLimit({ ...getRequestsPerKeyBurst(), key: limitKey });
	if (burst.limited) return burst;
	const minute = await consumeRateLimit({ ...getRequestsPerKey(), key: limitKey });
	return minute.limited ? minute : null;
}

export function rateLimitedResponse(headers = {}) {
	return errorResponse(actionError("rate_limited", RATE_LIMITED_MESSAGE), headers);
}

// segments: the path after /api/v1. Path parameters win over the same names in the body or query.
export async function handleRestRequest(request, segments = []) {
	const match = matchRoute(request.method, segments);
	if (!match) return errorResponse(actionError("not_found", `There's no ${request.method} ${API_BASE_PATH}/${segments.join("/")}`));
	const cors = match.action.permission === "signups" ? CORS_HEADERS : {};

	const key = readBearerToken(request.headers.get("authorization"));
	if (!key) {
		return errorResponse(actionError("unauthorized", "Send a valid API key: Authorization: Bearer <key>"), { ...cors, ...UNAUTHORIZED_HEADERS });
	}

	const limited = await checkApiRequestLimits(hashApiKey(key), { ip: getClientIp(request.headers) });
	if (limited) return rateLimitedResponse({ ...cors, ...getRateLimitHeaders(limited) });

	const auth = await authenticateRequest(request);
	if (!auth) {
		return errorResponse(actionError("unauthorized", "Send a valid API key: Authorization: Bearer <key>"), { ...cors, ...UNAUTHORIZED_HEADERS });
	}

	try {
		const input = { ...(await readInput(request, match.action)), ...match.params };
		const output = await runAction(match.action.name, { account: auth.account, apiKey: auth.apiKey, user: auth.user, input, via: "api" });
		const { status } = match.action.http;
		return Response.json(output, { status: typeof status === "function" ? status(output) : status, headers: cors });
	} catch (error) {
		return errorResponse(error, cors);
	}
}

// Browsers ask first; only the signups endpoint says yes.
export function handleRestPreflight(request, segments = []) {
	const method = request.headers.get("access-control-request-method") ?? "POST";
	const match = matchRoute(method, segments);
	return new Response(null, { status: 204, headers: match?.action.permission === "signups" ? CORS_HEADERS : {} });
}
