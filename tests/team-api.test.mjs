import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { activate, anonymous, as, callApi, catchRedirect, form, platformEmails, signIn, startTestApp, withEnv } from "./helpers/app.mjs";
import { sent as sesEmails } from "./stubs/ses.mjs";

// Tara owns two newsletters and shares the first with Ivy, a member, and Abe, an admin. Their API keys and MCP work on
// that newsletter with their role there, as long as they're on its team; Tara sees them all and revokes any.
let app;
let m;
let owner;
let ivy;
let abe;
const ids = {};
const keys = {};

async function createNewsletter(user, { name, slug }) {
	const url = await as(user, () => catchRedirect(m.newsletters.saveNewsletter(null, form({ name, slug, postalAddress: "1 Main St, Paris" }))));
	return url.split("/").at(-1);
}

async function join(user, newsletterId, role) {
	const invited = await as(owner, () => m.team.inviteTeamMember(null, form({ newsletterId, name: user.name, email: user.email, role })));
	assert.equal(invited.ok, true, JSON.stringify(invited));
	const token = /\/join\/([A-Za-z0-9_-]{43})/.exec(platformEmails.findLast(({ to }) => to.includes(user.email)).text)[1];
	assert.equal(await as(user, () => catchRedirect(m.join.joinTeam(null, form({ token })))), "/");
}

function findMember(email) {
	return m.TeamMember.findOne({ accountId: owner.accountId, newsletterId: ids.shared, email }).lean();
}

async function createKey(user, name, level = "full") {
	const created = await as(user, () => m.apiKeys.createApiKey(null, form({ name, level })));
	assert.ok(created.key, JSON.stringify(created));
	return created.key;
}

// The REST API's answer, checked against the action's output schema when it worked.
async function api(key, method, path, body) {
	const response = await callApi(method, `/api/v1${path}`, { key, body });
	if (response.status < 300) {
		const { action } = m.rest.matchRoute(method, new URL(path, "http://x").pathname.split("/").filter(Boolean));
		const checked = action.output.safeParse(response.body);
		assert.ok(checked.success, `${action.name} answered outside its schema: ${checked.error?.message}`);
	}
	return response;
}

async function mcpRequest(key, method = "tools/list", params = {}) {
	const request = new Request("http://localhost:3000/mcp", {
		method: "POST",
		headers: {
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
			"mcp-protocol-version": "2025-06-18",
			authorization: `Bearer ${key}`,
		},
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
	});
	const response = await anonymous(() => m.mcpRoute.POST(request));
	const text = await response.text();
	const data = text.split("\n").find((line) => line.startsWith("data: "));
	return { status: response.status, body: data ? JSON.parse(data.slice(6)) : JSON.parse(text) };
}

before(async () => {
	app = await startTestApp();
	m = {
		newsletters: await import("../app/(app)/newsletters/actions.js"),
		campaigns: await import("../app/(app)/campaigns/actions.js"),
		apiKeys: await import("../app/(app)/api-keys/actions.js"),
		team: await import("../app/(app)/newsletters/team/actions.js"),
		join: await import("../app/join/actions.js"),
		mcpRoute: await import("../app/mcp/route.js"),
		rest: await import("../lib/api/rest.js"),
		deletion: await import("../lib/account-deletion.js"),
		registry: await import("../lib/actions/registry.js"),
		Account: (await import("../models/Account.js")).default,
		ApiKey: (await import("../models/ApiKey.js")).default,
		Campaign: (await import("../models/Campaign.js")).default,
		Notification: (await import("../models/Notification.js")).default,
		TeamMember: (await import("../models/TeamMember.js")).default,
	};
	owner = await signIn("tara@example.com");
	await activate(owner);
	ids.shared = await createNewsletter(owner, { name: "Team letter", slug: "team-letter" });
	ids.private = await createNewsletter(owner, { name: "Private letter", slug: "private-letter" });
	keys.owner = await createKey(owner, "Tara's");
	for (const [newsletter, subject] of [
		["team-letter", "Shared issue"],
		["private-letter", "Private issue"],
	]) {
		const created = await api(keys.owner, "POST", "/campaigns", { newsletter, subject, previewText: "Hi", content: "Hello **readers**." });
		ids[newsletter] = created.body.id;
	}
	ivy = { ...(await signIn("ivy@example.com")), name: "Ivy" };
	abe = { ...(await signIn("abe@example.com")), name: "Abe" };
	await join(ivy, ids.shared, "member");
	await join(abe, ids.shared, "admin");
});

after(() => app?.stop());

describe("a member's API key", () => {
	test("is made on the newsletter shared with them, in its owner's account, and works there as them, with their role", async () => {
		keys.ivy = await createKey(ivy, "Ivy's agent");
		const stored = await m.ApiKey.findOne({ accountId: owner.accountId, name: "Ivy's agent" }).lean();
		assert.equal(String(stored.memberId), String((await findMember("ivy@example.com"))._id));
		assert.equal(String(stored.userId), String(ivy.userId));

		const listed = await api(keys.ivy, "GET", "/campaigns");
		assert.deepEqual(listed.body.campaigns.map(({ subject }) => subject), ["Shared issue"]);
		const drafted = await api(keys.ivy, "POST", "/campaigns", { subject: "Ivy's draft", previewText: "Hi", content: "Hello." });
		assert.equal(drafted.status, 201);
		assert.equal(drafted.body.newsletterId, ids.shared, "a left-out newsletter is theirs");
		ids.ivyDraft = drafted.body.id;

		const refusals = [
			["GET", "/campaigns?newsletter=private-letter", 404, "Newsletter not found"],
			["GET", `/campaigns/${ids["private-letter"]}`, 404, "Campaign not found"],
			["POST", `/campaigns/${ids.ivyDraft}/send`, 403, "Only the newsletter's admins can send a campaign now"],
			["GET", "/newsletters", 403, "Only the newsletter's admins can list newsletters"],
			["GET", "/billing", 403, "Only the account's owner can get the plan and usage"],
		];
		for (const [method, path, status, message] of refusals) {
			const response = await api(keys.ivy, method, path);
			assert.deepEqual([response.status, response.body.error?.message], [status, message], path);
		}

		const before = sesEmails.length;
		const tested = await api(keys.ivy, "POST", `/campaigns/${ids.ivyDraft}/test`);
		assert.deepEqual(tested.body.sentTo, "ivy@example.com", "tests go to whoever's key it is");
		assert.equal(sesEmails.length - before, 1);
	});

	test("on MCP, lists only the tools their role runs, and says it works on one shared newsletter", async () => {
		const { body } = await mcpRequest(keys.ivy);
		const names = body.result.tools.map(({ name }) => name);
		const runnable = m.registry.ACTIONS.filter(({ role }) => role === "member").map(({ name }) => name);
		assert.deepEqual(names.sort(), runnable.sort());
		for (const name of ["create_campaign", "create_api_key", "list_connected_apps"]) assert.ok(names.includes(name), name);
		for (const name of ["send_campaign", "list_newsletters", "change_plan", "invite_team_member"]) assert.ok(!names.includes(name), name);
		const initialized = await mcpRequest(keys.ivy, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1.0.0" } });
		assert.match(initialized.body.result.instructions, /shared with the user as a team member/);

		const refused = await mcpRequest(keys.ivy, "tools/call", { name: "send_campaign", arguments: { id: ids.ivyDraft } });
		assert.ok(refused.body.error || refused.body.result?.isError, "a tool it doesn't list can't be called either");
		assert.equal((await m.Campaign.findOne({ accountId: owner.accountId, _id: ids.ivyDraft }).lean()).status, "draft");
	});

	test("follows their role: an admin's reaches what admins do", async () => {
		const member = await findMember("ivy@example.com");
		assert.deepEqual(await as(owner, () => m.team.changeTeamRole(ids.shared, String(member._id), "admin")), { ok: true });
		const promoted = await api(keys.ivy, "GET", "/newsletters");
		assert.deepEqual(promoted.body.newsletters.map(({ slug }) => slug), ["team-letter"], "their newsletter alone");
		assert.deepEqual(await as(owner, () => m.team.changeTeamRole(ids.shared, String(member._id), "member")), { ok: true });
		assert.equal((await api(keys.ivy, "GET", "/newsletters")).status, 403);
	});
});

describe("keys on a team", () => {
	test("a member lists and revokes their own, never the owner's or a teammate's", async () => {
		keys.abe = await createKey(abe, "Abe's script");
		const listed = await api(keys.ivy, "GET", "/api-keys");
		assert.deepEqual(
			listed.body.apiKeys.map(({ name, member }) => [name, member]),
			[["Ivy's agent", { name: "Ivy", email: "ivy@example.com", newsletter: "team-letter" }]]
		);
		const others = await m.ApiKey.find({ accountId: owner.accountId, name: { $in: ["Tara's", "Abe's script"] } }).lean();
		for (const { _id, name } of others) {
			const response = await api(keys.ivy, "DELETE", `/api-keys/${_id}`);
			assert.deepEqual([response.status, response.body.error.message], [404, "Key not found"], name);
		}
		assert.equal((await api(keys.abe, "GET", "/campaigns")).status, 200, "Abe's key still works");
		assert.deepEqual((await as(ivy, () => m.apiKeys.revokeApiKey(String(others[0]._id)))).error, "Key not found");
	});

	test("the owner sees every key with who made it, gets told of each new one, and revokes any", async () => {
		const listed = await api(keys.owner, "GET", "/api-keys");
		const byName = new Map(listed.body.apiKeys.map((key) => [key.name, key]));
		assert.equal(byName.get("Tara's").member, null);
		assert.deepEqual(byName.get("Abe's script").member, { name: "Abe", email: "abe@example.com", newsletter: "team-letter" });

		const notification = await m.Notification.findOne({ accountId: owner.accountId, key: `api-key:${byName.get("Ivy's agent").id}` }).lean();
		assert.deepEqual(
			[notification.kind, notification.title, notification.body, notification.path],
			["member-access", "Ivy created an API key", "“Ivy's agent” · full access · Team letter", `/newsletters/${ids.shared}?next=%2Fapi-keys`]
		);

		const revoked = await api(keys.owner, "DELETE", `/api-keys/${byName.get("Abe's script").id}`);
		assert.deepEqual(revoked.body, { id: byName.get("Abe's script").id, revoked: true });
		assert.equal((await api(keys.abe, "GET", "/campaigns")).status, 401);
	});

	test("a member has 5 active keys on a newsletter, next to the owner's", async () => {
		const member = await findMember("ivy@example.com");
		const fill = Array.from({ length: 4 }, (_, index) => ({
			accountId: owner.accountId,
			name: `Filler ${index}`,
			level: "signups",
			prefix: `mc_fill${index}`,
			hash: `fill-${index}-${Date.now()}`,
			memberId: member._id,
			userId: ivy.userId,
		}));
		await m.ApiKey.insertMany(fill);
		const refused = await as(ivy, () => m.apiKeys.createApiKey(null, form({ name: "Sixth", level: "full" })));
		assert.equal(refused.error, "You have up to 5 active API keys on this newsletter. Revoke one to create another.");
		assert.ok((await createKey(owner, "Tara's second")).startsWith("mc_"), "the owner's keys count apart");
		await m.ApiKey.deleteMany({ accountId: owner.accountId, name: /^Filler / });
	});
});

describe("leaving the team", () => {
	test("on a self-hosted server, a member taken off the allowlist loses their key", async () => {
		const server = { MAILCHEAP_CLOUD: "false", ALLOWED_EMAILS: "tara@example.com,ivy@example.com" };
		keys.abe = await createKey(abe, "Abe's second");
		await withEnv(server, async () => {
			assert.equal((await api(keys.ivy, "GET", "/campaigns")).status, 200);
			assert.equal((await api(keys.abe, "GET", "/campaigns")).status, 401);
		});
		assert.equal((await api(keys.abe, "GET", "/campaigns")).status, 200);
	});

	test("deleting their own account revokes their keys on newsletters shared with them", async () => {
		const account = await m.Account.findOne({ ownerId: abe.userId }).lean();
		await as(abe, () => m.deletion.requestDeletion({ account, user: { id: String(abe.userId), email: abe.email } }));
		assert.equal((await api(keys.abe, "GET", "/campaigns")).status, 401);
		assert.ok((await m.ApiKey.findOne({ accountId: owner.accountId, name: "Abe's second" }).lean()).revokedAt);
	});

	test("removed, their keys stop and stay off, even once they join again", async () => {
		const member = await findMember("ivy@example.com");
		assert.deepEqual(await as(owner, () => m.team.removeTeamMember(ids.shared, String(member._id))), { ok: true });
		assert.equal((await api(keys.ivy, "GET", "/campaigns")).status, 401);
		const stored = await m.ApiKey.findOne({ accountId: owner.accountId, name: "Ivy's agent" }).lean();
		assert.ok(stored.revokedAt);

		await join(ivy, ids.shared, "member");
		await m.ApiKey.updateOne({ accountId: owner.accountId, _id: stored._id }, { $unset: { revokedAt: 1 } });
		assert.equal((await api(keys.ivy, "GET", "/campaigns")).status, 401, "a key from before they joined again never works");
		const fresh = await createKey(ivy, "Ivy's new agent");
		assert.equal((await api(fresh, "GET", "/campaigns")).status, 200);
	});
});

describe("the dashboard", () => {
	test("opens the API keys page for a member, with their keys on the open newsletter", async () => {
		const page = (await import("../app/(app)/api-keys/page.js")).default;
		const rendered = JSON.stringify(await as(ivy, () => page()), (key, value) => (key === "_owner" || key === "_store" ? undefined : value));
		assert.match(rendered, /Ivy's new agent/);
		assert.doesNotMatch(rendered, /Tara's/);
		const ownerView = JSON.stringify(await as(owner, () => page()), (key, value) => (key === "_owner" || key === "_store" ? undefined : value));
		assert.match(ownerView, /Ivy's new agent/);
		assert.match(ownerView, /Tara's/);
	});
});
