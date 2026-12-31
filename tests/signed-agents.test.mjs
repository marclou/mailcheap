import assert from "node:assert/strict";
import crypto from "node:crypto";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import { forgetAgentKeys, isNetworkLimited, readSignedAgent } from "../lib/signed-agents.js";
import { activate, as, catchRedirect, form, mockService, platformEmails, signIn, signupForm, startTestApp, withEnv } from "./helpers/app.mjs";
import { botIdChecks, setBotIdVerdict } from "./stubs/botid-server.mjs";
import { runWithRequest } from "./stubs/next-headers.mjs";
import { flushAfter } from "./stubs/next-server.mjs";

// Grok Bot's headers as grok.com/bot-shopping-partner describes them, signed with a key made here.
const ORIGIN = "https://cursorusercontent.com";
const DIRECTORY_URL = `${ORIGIN}/.well-known/http-message-signatures-directory`;
const GROK_BOT = { id: "grok-bot", name: "Grok Bot" };
const HOST = "localhost:3000";
const ON_VERCEL = { VERCEL: "1" };

function createKey(values = {}) {
	const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
	const { kty, crv, x } = publicKey.export({ format: "jwk" });
	const kid = crypto.createHash("sha256").update(JSON.stringify({ crv, kty, x })).digest("base64url");
	return { privateKey, jwk: { kty, crv, x, kid, ...values } };
}

function sign({ key, host = HOST, agent = ORIGIN, now = Date.now(), params = {} }) {
	const seconds = Math.floor(now / 1000);
	const all = { created: seconds - 5, expires: seconds + 85, keyid: key.jwk.kid, alg: "ed25519", nonce: "bm9uY2U=", tag: "web-bot-auth", ...params };
	const list = Object.entries(all)
		.filter(([, value]) => value !== undefined)
		.map(([name, value]) => `;${name}=${typeof value === "number" ? value : `"${value}"`}`)
		.join("");
	const input = `("@authority" "signature-agent")${list}`;
	const base = `"@authority": ${host}\n"signature-agent": "${agent}"\n"@signature-params": ${input}`;
	return {
		"signature-agent": `"${agent}"`,
		"signature-input": `sig1=${input}`,
		signature: `sig1=:${crypto.sign(null, Buffer.from(base), key.privateKey).toString("base64")}:`,
	};
}

const key = createKey();
let published = [key.jwk];
let fetches = 0;
let isDown = false;

function publish() {
	mockService(DIRECTORY_URL, () => {
		fetches++;
		if (isDown) return new Response(null, { status: 503 });
		return Response.json({ keys: published }, { headers: { "cache-control": "public, max-age=86400" } });
	});
}

beforeEach(() => {
	forgetAgentKeys();
	published = [key.jwk];
	fetches = 0;
	isDown = false;
});

afterEach(() => setBotIdVerdict("human"));

function quiet(t) {
	t.mock.method(console, "warn", () => {});
	t.mock.method(console, "error", () => {});
}

describe("signed requests", () => {
	let app;
	let m;
	let owner;

	before(async () => {
		app = await startTestApp();
		publish();
		m = {
			signin: await import("../app/signin/actions.js"),
			archive: await import("../app/archive/actions.js"),
			welcome: await import("../app/welcome/actions.js"),
			Contact: (await import("../models/Contact.js")).default,
			Newsletter: (await import("../models/Newsletter.js")).default,
		};
		owner = await signIn("agents-owner@example.com");
		await activate(owner);
		await as(owner, () => catchRedirect(m.welcome.completeOnboarding(null, form({ name: "Agent notes" }))));
	});

	after(() => app?.stop());

	const read = (headers, options) => readSignedAgent(new Headers(headers), options);

	test("Grok Bot's signature for this host is its own, and its keys are read once a day", async () => {
		assert.deepEqual(await read(sign({ key })), GROK_BOT);
		assert.deepEqual(await read(sign({ key })), GROK_BOT);
		assert.deepEqual(await read(sign({ key, host: "notes.example.com" }), { authority: "Notes.example.com" }), GROK_BOT, "a newsletter's own host");
		assert.equal(fetches, 1);
		const tomorrow = Date.now() + 25 * 60 * 60 * 1000;
		assert.deepEqual(await read(sign({ key, now: tomorrow }), { now: tomorrow }), GROK_BOT);
		assert.equal(fetches, 2);
	});

	test("a request that isn't signed, or names another agent, reads no keys", async () => {
		assert.equal(await read({}), null);
		assert.equal(await read({ "user-agent": "Grok Bot" }), null);
		assert.equal(await read(sign({ key, agent: "https://agent.example" })), null);
		assert.equal(await read({ ...sign({ key }), "signature-agent": ORIGIN }), null, "exactly as Grok Bot sends it, in quotes");
		assert.equal(fetches, 0);
	});

	test("a forged, changed or borrowed signature isn't Grok Bot's", async (t) => {
		quiet(t);
		const now = Date.now();
		const seconds = Math.floor(now / 1000);
		const signed = sign({ key });
		const forger = createKey();
		const refused = {
			"another key under Grok Bot's key ID": sign({ key: { ...forger, jwk: key.jwk } }),
			"a key it doesn't publish": sign({ key: forger }),
			"signed for another site it visited": sign({ key, host: "evil.example" }),
			"over": sign({ key, params: { created: seconds - 120, expires: seconds - 30 } }),
			"not started": sign({ key, params: { created: seconds + 60, expires: seconds + 120 } }),
			"no end": sign({ key, params: { expires: undefined } }),
			"dates in quotes": sign({ key, params: { expires: String(seconds + 85) } }),
			"another use of the key": sign({ key, params: { tag: "http-message-signatures-directory" } }),
			"another algorithm": sign({ key, params: { alg: "hmac-sha256" } }),
			"a longer life than signed": { ...signed, "signature-input": signed["signature-input"].replace(/expires=\d+/, `expires=${seconds + 9999}`) },
			"a parameter twice": { ...signed, "signature-input": `${signed["signature-input"]};expires=${seconds + 9999}` },
			"fewer parts signed": { ...signed, "signature-input": signed["signature-input"].replace(' "signature-agent"', "") },
			"another label": { ...signed, signature: signed.signature.replace("sig1", "sig2") },
			"no signature": { ...signed, signature: "" },
			"not a signature": { ...signed, signature: "sig1=:AAAA:" },
			"too long": { ...signed, "signature-input": `${signed["signature-input"]};nonce="${"a".repeat(2000)}"` },
		};
		for (const [name, headers] of Object.entries(refused)) assert.equal(await read(headers, { now }), null, name);
		assert.deepEqual(await read(signed, { now }), GROK_BOT);
	});

	test("a key outside its dates, or no longer published, stops working", async (t) => {
		quiet(t);
		const seconds = Math.floor(Date.now() / 1000);
		for (const values of [{ exp: seconds - 1 }, { nbf: seconds + 60 }, { crv: "X25519" }, { x: "short" }]) {
			forgetAgentKeys();
			published = [{ ...key.jwk, ...values }];
			assert.equal(await read(sign({ key })), null, JSON.stringify(values));
		}
		forgetAgentKeys();
		published = [];
		assert.equal(await read(sign({ key })), null);
	});

	test("a new key works within a minute, and made-up key IDs or a directory that's down aren't asked for on every request", async (t) => {
		quiet(t);
		const now = Date.now();
		const next = createKey();
		assert.deepEqual(await read(sign({ key, now }), { now }), GROK_BOT);
		published = [key.jwk, next.jwk];
		for (let count = 0; count < 5; count++) assert.equal(await read(sign({ key: next, now }), { now }), null);
		assert.equal(fetches, 1);
		const later = now + 61_000;
		assert.deepEqual(await read(sign({ key: next, now: later }), { now: later }), GROK_BOT);
		assert.equal(fetches, 2);

		forgetAgentKeys();
		isDown = true;
		fetches = 0;
		for (let count = 0; count < 5; count++) assert.equal(await read(sign({ key, now }), { now }), null, "a request nobody can verify is anyone's");
		assert.equal(fetches, 1);
		isDown = false;
		assert.deepEqual(await read(sign({ key, now: later }), { now: later }), GROK_BOT);
	});

	test("a made-up key ID while the directory is down leaves the keys read before in place, until they expire", async (t) => {
		quiet(t);
		const now = Date.now();
		assert.deepEqual(await read(sign({ key, now }), { now }), GROK_BOT);
		isDown = true;
		const later = now + 10 * 60_000;
		assert.equal(await read(sign({ key: createKey(), now: later }), { now: later }), null);
		assert.equal(fetches, 2);
		assert.deepEqual(await read(sign({ key, now: later }), { now: later }), GROK_BOT);
		const tomorrow = now + 25 * 60 * 60_000;
		assert.equal(await read(sign({ key, now: tomorrow }), { now: tomorrow }), null);
	});

	test("requests that come together read the directory once", async () => {
		const results = await Promise.all(Array.from({ length: 20 }, () => read(sign({ key }))));
		assert.ok(results.every((agent) => agent?.id === GROK_BOT.id));
		assert.equal(fetches, 1);
	});

	test("past an address's limit, an agent draws on one allowance of its own, ten times the limit; anyone else stops", async () => {
		const limit = { name: "test-agent-network", limit: 2, window: "1 h" };
		const count = async (network, tries) => {
			let allowed = 0;
			for (let attempt = 0; attempt < tries; attempt++) if (!(await isNetworkLimited(limit, network))) allowed++;
			return allowed;
		};
		assert.equal(await count({ ip: "198.51.100.1", agent: null }, 30), 2);
		assert.equal(await count({ ip: "198.51.100.2", agent: GROK_BOT }, 30), 22);
		assert.equal(await count({ ip: "198.51.100.3", agent: GROK_BOT }, 30), 2, "the allowance is shared, each address keeps its own");
	});

	const codesTo = (email) => platformEmails.filter(({ to }) => to.includes(email)).length;
	const send = (email, { headers = {}, ip = "203.0.113.90", jar } = {}) =>
		runWithRequest({ jar, headers: { "x-forwarded-for": ip, ...headers } }, () => m.signin.sendSigninCode(null, form({ email })));

	test("Grok Bot signs people up where BotID stops a script, a forged signature included", async (t) => {
		quiet(t);
		await withEnv(ON_VERCEL, async () => {
			setBotIdVerdict("bot");
			const refused = { error: "Couldn't send the code. Try again in a minute." };
			assert.deepEqual(await send("agent-script@example.com"), refused);
			assert.deepEqual(await send("agent-forged@example.com", { headers: sign({ key: createKey() }) }), refused);
			assert.deepEqual(await send("agent-elsewhere@example.com", { headers: { ...sign({ key, host: "evil.example" }), host: "evil.example" } }), refused);
			const checks = botIdChecks.length;
			assert.deepEqual(await send("agent-shopper@example.com", { headers: sign({ key }) }), { email: "agent-shopper@example.com" });
			assert.equal(botIdChecks.length, checks);
		});
		for (const name of ["script", "forged", "elsewhere"]) assert.equal(codesTo(`agent-${name}@example.com`), 0, name);
		assert.equal(codesTo("agent-shopper@example.com"), 1);
	});

	test("people behind Grok Bot's shared address all sign up, and no inbox gets more codes for it", async () => {
		const ip = "203.0.113.91";
		for (let count = 1; count <= 12; count++) {
			const email = `agent-shared-${count}@example.com`;
			const jar = new Map();
			assert.deepEqual(await send(email, { headers: sign({ key }), ip, jar }), { email });
			const code = platformEmails.findLast(({ to }) => to.includes(email)).subject.slice(0, 6);
			const verify = () => m.signin.verifySigninCode(null, form({ email, code, next: "/" }));
			const path = await catchRedirect(runWithRequest({ jar, headers: { "x-forwarded-for": ip, ...sign({ key }) } }, verify));
			assert.equal(path, "/", `person ${count}, past the 10 codes and 3 accounts an address gets`);
		}
		assert.deepEqual(await send("agent-unsigned@example.com", { ip }), { error: "Too many codes. Try again in 15 minutes." });

		const results = [];
		for (let count = 0; count < 6; count++) results.push(await send("agent-target@example.com", { headers: sign({ key }), ip: `203.0.113.${100 + count}` }));
		assert.deepEqual(results.at(-1), { error: "Too many codes. Try again in 15 minutes." });
		assert.equal(codesTo("agent-target@example.com"), 5);
	});

	test("Grok Bot signs a reader up on a newsletter's website, with the form's other checks and limits", async (t) => {
		quiet(t);
		const post = (email, { headers = sign({ key }), secondsAgo } = {}) =>
			runWithRequest({ headers: { "x-forwarded-for": "203.0.113.92", ...headers } }, () =>
				m.archive.subscribe(null, signupForm({ newsletter: "agent-notes", email }, { secondsAgo }))
			);
		await withEnv(ON_VERCEL, async () => {
			setBotIdVerdict("bot");
			assert.deepEqual(await post("unsigned@example.org", { headers: {} }), { error: "Couldn't sign you up. Try again in a minute." });
			assert.deepEqual(await post("fast@example.org", { secondsAgo: 0 }), { error: "One second, then try again." });
			for (let count = 1; count <= 5; count++) assert.equal((await post(`reader-${count}@example.org`)).ok, true);
			assert.match((await post("reader-6@example.org")).error, /Too many signups from your network/);
		});
		await flushAfter();
		const contacts = { accountId: owner.accountId };
		const emails = await m.Contact.find(contacts).distinct("email");
		assert.deepEqual(emails.filter((email) => email.endsWith("@example.org")).sort(), [1, 2, 3, 4, 5].map((count) => `reader-${count}@example.org`));
	});

	test("someone who unsubscribed confirms by email before Grok Bot brings them back; their own signup does at once", async (t) => {
		quiet(t);
		const contacts = { accountId: owner.accountId };
		const names = ["left-1@example.org", "left-2@example.org", "new@example.org"];
		const post = (email, headers) =>
			runWithRequest({ headers: { "x-forwarded-for": "203.0.113.93", ...headers } }, () => m.archive.subscribe(null, signupForm({ newsletter: "agent-notes", email })));
		await m.Newsletter.updateOne({ ...contacts, slug: "agent-notes" }, { $set: { requireConfirmation: false } });
		for (const email of names.slice(0, 2)) assert.deepEqual(await post(email), { ok: true });
		await m.Contact.updateMany({ ...contacts, email: { $in: names } }, { $set: { status: "unsubscribed", unsubscribedAt: new Date() } });

		assert.equal((await post(names[0], sign({ key }))).pending, true);
		assert.deepEqual(await post(names[1]), { ok: true });
		assert.deepEqual(await post(names[2], sign({ key })), { ok: true }, "someone new joins as the newsletter's settings say");
		await flushAfter();
		const found = await m.Contact.find({ ...contacts, email: { $in: names } }).sort({ email: 1 }).lean();
		assert.deepEqual(found.map(({ email, status }) => [email, status]), [
			[names[0], "pending"],
			[names[1], "active"],
			[names[2], "active"],
		]);
	});
});
