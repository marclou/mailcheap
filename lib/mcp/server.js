import "server-only";
import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { getTeamAccess } from "@/lib/account-scope";
import { ERROR_CODES } from "@/lib/account-state";
import { canKeyUse, getToolAnnotations } from "@/lib/actions/define-action";
import { actionError, toActionError } from "@/lib/actions/errors";
import { ACTIONS } from "@/lib/actions/registry";
import { runAction } from "@/lib/actions/run-action";
import { checkApiRequestLimits, errorResponse, getApiLimitKey, getRateLimitHeaders, rateLimitedResponse } from "@/lib/api/rest";
import { readBearerToken } from "@/lib/api-key-tokens";
import { authenticateRequest } from "@/lib/api-keys";
import { getAppUrl } from "@/lib/config";
import { MAX_NEWSLETTERS_PER_ACCOUNT } from "@/lib/newsletters";
import { authenticateAccessToken, createUnauthorizedError, getOAuthChallenge } from "@/lib/oauth";
import { getMcpResource, isOpenAiClient } from "@/lib/oauth-rules";
import { getClientIp } from "@/lib/rate-limit";
import { hasRole } from "@/lib/team-rules";

export const MCP_SERVER_INFO = { name: "mailcheap", title: "MailCheap", version: "1.0.0" };
const SEND_TOOLS = ACTIONS.filter((action) => action.destructive && action.openWorld && action.group === "Campaigns").map(({ name }) => name);

// What OpenAI's clients (isOpenAiClient) leave to the dashboard.
const OPENAI_HIDDEN_GROUPS = ["Billing", "API keys"];
const OPENAI_HIDDEN_TOOLS = ["export_contacts"];

export function isOpenAiTool(action) {
	return !OPENAI_HIDDEN_GROUPS.includes(action.group) && !OPENAI_HIDDEN_TOOLS.includes(action.name);
}

// OpenAI's app rules don't let a plugin point anyone to buying a plan, so their clients get these plan errors
// without "Upgrade to send" or "Pick a plan", in error results and in sendProblem.
const OPENAI_PLAN_MESSAGES = {
	[ERROR_CODES.subscriptionRequired]: "The account has no active plan",
	[ERROR_CODES.planLimitEmails]: "This needs more emails than the plan has left this month",
	[ERROR_CODES.planLimitSubscribers]: "The account has more active subscribers than its plan allows",
};

export function toOpenAiOutput(value) {
	if (Array.isArray(value)) return value.map(toOpenAiOutput);
	if (value?.constructor !== Object) return value;
	const output = Object.fromEntries(Object.entries(value).map(([key, item]) => [key, toOpenAiOutput(item)]));
	if (Object.hasOwn(OPENAI_PLAN_MESSAGES, output.code ?? "") && typeof output.message === "string") {
		output.message = OPENAI_PLAN_MESSAGES[output.code];
	}
	return output;
}

// role: a team member's on the newsletter shared with them, which the connection works on alone.
export function getMcpInstructions({ isOpenAi = false, role = null } = {}) {
	const plans = isOpenAi
		? "subscription_required means the account has no active plan, and plan_limit_emails and plan_limit_subscribers that it's over its plan's limits: say so, without suggesting to buy or change a plan"
		: "subscription_required means the account has no plan yet, and plan_limit_emails and plan_limit_subscribers that it has to upgrade: change_plan returns a link";
	return [
		role
			? `MailCheap runs newsletters. This connection works on one newsletter, which its owner shared with the user as a team ${role}: tools that take a newsletter use it when it's left out, and only the tools that role can run are here. The account's plan, billing, domains and team are its owner's.`
			: `MailCheap runs newsletters. An account has up to ${MAX_NEWSLETTERS_PER_ACCOUNT}, sharing its plan's emails and subscribers. Tools that take a newsletter use the account's first one when it's left out: when list_newsletters shows several, ask which one the user means and pass its slug.`,
		`Sending can't be undone. Before ${SEND_TOOLS.join(", ")}, show the user the subject and how many contacts it goes to, and ask them to confirm. Prefer send_test_email first, and tell them the tips get_campaign_tips has, if any.`,
		"turn_on_automation emails everyone its trigger picks from then on: before it, show the user who enters it and its emails' subjects and timing, and ask them to confirm.",
		`A failed call answers { error: { code, message } }: conflict means the campaign is already sending or sent (don't retry); ${plans}.`,
	].join("\n");
}

function toToolResult(output, { isOpenAi }) {
	const result = isOpenAi ? toOpenAiOutput(output) : output;
	return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
}

function toToolError(error, { isOpenAi }) {
	const failure = toActionError(error);
	return { isError: true, content: [{ type: "text", text: JSON.stringify({ error: isOpenAi ? toOpenAiOutput(failure) : failure }) }] };
}

// One server per request, holding only the tools the key's level can use, and a team member's role. OAuth tokens have
// full access, but for what OpenAI's leave out.
// The tool list never changes during a connection, and saying it may (the SDK's default) has 2026-07-28 clients
// such as Claude hold a subscriptions/listen stream open until the function times out.
const CAPABILITIES = { tools: { listChanged: false } };

function createServer({ authInfo }) {
	const { account, apiKey, connection, user, level } = authInfo.extra;
	const isOpenAi = isOpenAiClient(connection?.clientId);
	const role = getTeamAccess(account)?.role ?? null;
	const instructions = getMcpInstructions({ isOpenAi, role });
	const server = new McpServer(MCP_SERVER_INFO, { capabilities: CAPABILITIES, instructions, maxToolInputElements: 12_000 });
	for (const action of ACTIONS) {
		if (!canKeyUse(level, action) || (isOpenAi && !isOpenAiTool(action)) || (role && !hasRole(role, action.role))) continue;
		server.registerTool(
			action.name,
			{
				title: action.title,
				description: action.description,
				inputSchema: action.input,
				outputSchema: action.output,
				annotations: getToolAnnotations(action),
			},
			async (input) => {
				try {
					return toToolResult(await runAction(action.name, { account, apiKey, connection, user, input, via: "mcp" }), { isOpenAi });
				} catch (error) {
					return toToolError(error, { isOpenAi });
				}
			}
		);
	}
	return server;
}

// Streamable HTTP, stateless: the 2026-07-28 protocol, and 2025-era clients (initialize, then calls)
// served by the SDK's stateless fallback. ChatGPT and Claude are on the 2025 revisions.
const handler = createMcpHandler(createServer, { onerror: (error) => console.error("[mcp]", error.message) });

// An API key, as Claude Code, Codex and Cursor send it, or an OAuth access token from ChatGPT or Claude. Either
// decides the account; requests are limited per key or per connected app before any database call.
async function authenticate(request) {
	if (readBearerToken(request.headers.get("authorization"))) {
		const auth = await authenticateRequest(request);
		if (!auth) throw createUnauthorizedError("Send a valid API key: Authorization: Bearer <key>");
		return { authInfo: { token: auth.apiKey.prefix, clientId: String(auth.apiKey._id), scopes: [auth.level], extra: auth } };
	}
	const auth = await authenticateAccessToken(request);
	return {
		authInfo: {
			token: auth.connection.id,
			clientId: auth.connection.clientId,
			scopes: auth.scopes,
			expiresAt: auth.expiresAt,
			resource: new URL(getMcpResource(getAppUrl())),
			extra: { ...auth, level: "full" },
		},
	};
}

export async function handleMcpRequest(request) {
	const limited = await checkApiRequestLimits(getApiLimitKey(request.headers.get("authorization")), {
		ip: getClientIp(request.headers),
	});
	if (limited) return rateLimitedResponse(getRateLimitHeaders(limited));

	let auth;
	try {
		auth = await authenticate(request);
	} catch (error) {
		// The challenge points at /.well-known/oauth-protected-resource/mcp, where ChatGPT and Claude start OAuth.
		const challenge = getOAuthChallenge(error);
		if (!challenge) throw error;
		return errorResponse(actionError(challenge.status === 403 ? "forbidden" : "unauthorized", error.message), { "www-authenticate": challenge.header });
	}
	return handler.fetch(request, { authInfo: auth.authInfo });
}
