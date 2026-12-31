import "server-only";
import crypto from "node:crypto";
import { getAppUrl } from "@/lib/config";
import { isRateLimited } from "@/lib/rate-limit";

// Assistants that browse for a person in a browser of their own and sign their requests with Web Bot Auth, HTTP Message
// Signatures (RFC 9421) whose public keys the agent publishes. Grok Bot's origin and directory are the ones
// grok.com/bot-shopping-partner gives; its User-Agent is an ordinary Chrome's.
const AGENTS = [{ id: "grok-bot", name: "Grok Bot", origin: "https://cursorusercontent.com" }];
const KEYS_PATH = "/.well-known/http-message-signatures-directory";

const SIGNATURE_INPUT_PATTERN = /^([a-z*][a-z0-9_.*-]*)=(\("@authority" "signature-agent"\)((?:;[a-z]+=(?:\d{1,15}|"[^"\\]*"))+))$/;
const PARAM_PATTERN = /;([a-z]+)=(?:(\d+)|"([^"]*)")/g;
const SIGNATURE_PATTERN = /^([a-z*][a-z0-9_.*-]*)=:([A-Za-z0-9+/]{86}==):$/;
const MAX_HEADER_LENGTH = 1000;
const CLOCK_SKEW_SECONDS = 10;

const MINUTE_MS = 60_000;
const MIN_KEYS_AGE_MS = 5 * MINUTE_MS;
const MAX_KEYS_AGE_MS = 24 * 60 * MINUTE_MS;
// Anyone can name a key that doesn't exist, so an unknown one reads the directory again this often at most.
const RETRY_MS = MINUTE_MS;

const directories = new Map();

async function fetchKeys(agent) {
	const response = await fetch(`${agent.origin}${KEYS_PATH}`, { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(3000) });
	if (!response.ok) throw new Error(`answered ${response.status}`);
	const { keys } = await response.json();
	const maxAge = Number(/max-age=(\d+)/.exec(response.headers.get("cache-control") ?? "")?.[1] ?? 0) * 1000;
	return {
		keys: new Map(keys.filter(({ kty, crv }) => kty === "OKP" && crv === "Ed25519").map((key) => [key.kid, key])),
		maxAge: Math.min(Math.max(maxAge, MIN_KEYS_AGE_MS), MAX_KEYS_AGE_MS),
	};
}

// A directory that fails leaves the keys read before in place until they expire.
async function refreshKeys(agent, directory, now) {
	try {
		const { keys, maxAge } = await fetchKeys(agent);
		directory.keys = keys;
		directory.expiresAt = now + maxAge;
	} catch (error) {
		console.error(`[signed-agents] Couldn't read ${agent.name}'s keys:`, error.message);
	}
}

async function findKey(agent, keyId, now) {
	if (!directories.has(agent.id)) directories.set(agent.id, { keys: new Map(), expiresAt: 0, triedAt: 0, refresh: null });
	const directory = directories.get(agent.id);
	const getKey = () => (now < directory.expiresAt ? directory.keys.get(keyId) : undefined);
	if (getKey()) return getKey();
	if (!directory.refresh && now - directory.triedAt > RETRY_MS) {
		directory.triedAt = now;
		directory.refresh = refreshKeys(agent, directory, now).finally(() => {
			directory.refresh = null;
		});
	}
	await directory.refresh;
	return getKey();
}

export function forgetAgentKeys() {
	directories.clear();
}

function readSignature(headers) {
	const input = headers.get("signature-input") ?? "";
	const value = headers.get("signature") ?? "";
	if (input.length > MAX_HEADER_LENGTH || value.length > MAX_HEADER_LENGTH) return null;
	const [, label, signatureParams, paramList] = SIGNATURE_INPUT_PATTERN.exec(input) ?? [];
	const [, signatureLabel, signature] = SIGNATURE_PATTERN.exec(value) ?? [];
	if (!label || label !== signatureLabel) return null;
	const params = {};
	for (const [, name, number, text] of paramList.matchAll(PARAM_PATTERN)) {
		if (Object.hasOwn(params, name)) return null;
		params[name] = number === undefined ? text : Number(number);
	}
	return { signatureParams, params, signature: Buffer.from(signature, "base64") };
}

async function findProblem(agent, headers, authority, now) {
	const read = readSignature(headers);
	if (!read) return "no signature it can read";
	const { signatureParams, params, signature } = read;
	const { created, expires, keyid, alg = "ed25519", tag } = params;
	if (tag !== "web-bot-auth" || alg !== "ed25519" || typeof keyid !== "string") return "not a Web Bot Auth signature";
	const seconds = now / 1000;
	if (typeof created !== "number" || typeof expires !== "number") return "no dates";
	if (created > seconds + CLOCK_SKEW_SECONDS || expires <= seconds) return "expired";
	const key = await findKey(agent, keyid, now);
	if (!key || key.nbf > seconds || key.exp <= seconds) return "unknown key";
	const base = `"@authority": ${authority}\n"signature-agent": "${agent.origin}"\n"@signature-params": ${signatureParams}`;
	try {
		const publicKey = crypto.createPublicKey({ key: { kty: key.kty, crv: key.crv, x: key.x }, format: "jwk" });
		return crypto.verify(null, Buffer.from(base), publicKey, signature) ? null : "wrong signature";
	} catch {
		return "unusable key";
	}
}

// The agent that signed the request, { id, name }, or null. authority: the host the signature has to be for, the app's
// own unless the page is on another. A site Grok Bot visits holds a signature for its own host for a minute or two, so
// only pass a request's Host where the server answers for it. A signature says which agent browses, not that the person it
// works for means well: limits and checks on what a form does stay.
export async function readSignedAgent(headers, { authority = new URL(getAppUrl()).host, now = Date.now() } = {}) {
	const claimed = headers.get("signature-agent");
	const agent = claimed && AGENTS.find(({ origin }) => claimed === `"${origin}"`);
	if (!agent || !authority) return null;
	const problem = await findProblem(agent, headers, authority.toLowerCase(), now);
	if (!problem) return { id: agent.id, name: agent.name };
	console.warn(`[signed-agents] A request that says it's ${agent.name}'s isn't verified: ${problem}`);
	return null;
}

// An agent's browsers share a few addresses between everyone it works for. Past an address's limit, its signed requests
// draw on one allowance for the whole agent, this many times the limit.
const AGENT_SCALE = 10;

export async function isNetworkLimited(limit, { ip, agent }) {
	if (!(await isRateLimited({ ...limit, key: ip }))) return false;
	if (!agent) return true;
	return isRateLimited({ ...limit, name: `${limit.name}-agent`, limit: limit.limit * AGENT_SCALE, key: agent.id });
}
