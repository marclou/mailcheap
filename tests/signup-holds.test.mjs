import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import { createConfirmToken } from "../lib/confirmation.js";
import { LIMITS } from "../lib/config.js";
import { activate, anonymous, as, callApi, catchRedirect, confirmFromPage, form, platformEmails, signIn, startTestApp, withEnv } from "./helpers/app.mjs";
import { runWithRequest } from "./stubs/next-headers.mjs";
import { flushAfter } from "./stubs/next-server.mjs";
import { published } from "./stubs/qstash.mjs";

// Welcome and confirmation emails while the review of who sends a newsletter hasn't passed it (lib/signup-holds.js):
// people a form BotID checked or a confirmation proves signed up themselves get theirs at once, contacts added through
// the API, MCP or by hand wait until it passes, a newsletter never reviewed is reviewed first, and a rejected one sends
// none. These tests stand in for MailCheap Cloud's review, as tests/sender-review.test.mjs does.
let app;
let m;
let admin;
let original;
let visitor = 0;
let nextId = 0;

const CLEAR = { status: "clear", contacts: 1, summary: "A ceramics studio's newsletter.", reasons: [], details: {} };
const HELD = { status: "review", contacts: 1, summary: "A ceramics studio's newsletter.", reasons: ["Its list came through the API"], details: {} };

// A review that answers the same each time it's asked, and counts how often it is.
function standIn(answer, { isEnabled } = {}) {
	const calls = [];
	m.siteExtensions.senderReview = {
		review: async (args) => {
			calls.push(args);
			return answer ? { checkedAt: new Date(), ...answer } : null;
		},
		reread: async () => null,
		...(isEnabled && { isEnabled }),
	};
	return calls;
}

async function callTool(key, name, args = {}) {
	const request = new Request("http://localhost:3000/mcp", {
		method: "POST",
		headers: {
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
			"mcp-protocol-version": "2025-06-18",
			authorization: `Bearer ${key}`,
		},
		body: JSON.stringify({ jsonrpc: "2.0", id: ++nextId, method: "tools/call", params: { name, arguments: args } }),
	});
	const text = await (await anonymous(() => m.mcpRoute.POST(request))).text();
	return JSON.parse(text.split("\n").find((line) => line.startsWith("data: ")).slice(6)).result;
}

// A paying account's newsletter whose new subscribers get the welcome email, or the confirmation email instead.
async function customer(email, { requireConfirmation = false } = {}) {
	const user = await signIn(email);
	await activate(user);
	user.slug = email.split("@")[0];
	const url = await as(user, () =>
		catchRedirect(
			m.newsletters.saveNewsletter(
				null,
				form({
					name: `${user.slug} news`,
					slug: user.slug,
					fromEmail: `hello@${user.slug}.mailcheapmail.com`,
					postalAddress: "1 Main St, Paris",
					archiveEnabled: "on",
					welcomeSubject: "Welcome aboard",
					welcomeContent: "Thanks for joining.",
					...(requireConfirmation ? { requireConfirmation: "on" } : { welcomeEnabled: "on" }),
				})
			)
		)
	);
	user.newsletterId = url.split("/").at(-1);
	user.key = (await as(user, () => m.apiKeys.createApiKey(null, form({ name: "Agent", level: "full" })))).key;
	return user;
}

const SIGNUPS = {
	"REST API": async (user, email) => {
		const response = await callApi("POST", "/api/v1/contacts", { key: user.key, body: { newsletter: user.slug, email } });
		assert.equal(response.status, 201, JSON.stringify(response.body));
	},
	MCP: async (user, email) => {
		const result = await callTool(user.key, "add_contact", { newsletter: user.slug, email });
		assert.equal(result.structuredContent?.created, true, JSON.stringify(result));
	},
	"Add contact": async (user, email) => {
		const added = await as(user, () => m.contacts.addContact(null, form({ newsletterId: user.newsletterId, email, consent: "on" })));
		assert.equal(added.email, email, JSON.stringify(added));
	},
	"website form": async (user, email) => {
		const done = await runWithRequest({ headers: { "x-forwarded-for": `192.0.2.${++visitor}` } }, () =>
			m.archive.subscribe(null, form({ newsletter: user.slug, email }))
		);
		assert.equal(done.ok, true, JSON.stringify(done));
	},
	"confirm link": async (user, email) => {
		const contact = await m.Contact.create({ accountId: user.accountId, newsletterId: user.newsletterId, email, status: "pending" });
		const token = createConfirmToken({ contactId: contact._id, newsletterId: user.newsletterId });
		assert.deepEqual((await confirmFromPage(token)).body, { ok: true });
	},
};

async function signUp(path, user, email) {
	await SIGNUPS[path](user, email);
	await flushAfter();
}

// Vercel BotID only runs on Vercel: there, the website's form is checked.
const fromCheckedForm = (user, email) => withEnv({ VERCEL: "1" }, () => signUp("website form", user, email));

const setReview = (user, review) =>
	m.Newsletter.updateOne({ accountId: user.accountId, _id: user.newsletterId }, { $set: { senderReview: { checkedAt: new Date(), ...review } } });
const loadReview = async (user) => (await m.Newsletter.findOne({ accountId: user.accountId, _id: user.newsletterId }).select("+senderReview").lean()).senderReview;
const loadContact = (user, email) => m.Contact.findOne({ accountId: user.accountId, newsletterId: user.newsletterId, email }).lean();
const countEmails = (user, kind, email) => m.Message.countDocuments({ accountId: user.accountId, kind, email });
const emailsTo = (to, since) => platformEmails.slice(since).filter((email) => [email.to].flat().includes(to) && email.subject.startsWith("[MailCheap]"));
const releaseJobs = (user) => published.filter(({ url, body }) => url.endsWith("/api/jobs/release-signups") && body?.newsletterId === user.newsletterId);

// The latest run of the job that sends what waited.
async function runRelease(user) {
	const jobs = releaseJobs(user);
	assert.ok(jobs.length > 0, "a run of the job is scheduled");
	return m.holds.releaseSignupEmails(jobs.at(-1).body);
}

before(async () => {
	app = await startTestApp();
	m = {
		newsletters: await import("../app/(app)/newsletters/actions.js"),
		contacts: await import("../app/(app)/contacts/actions.js"),
		apiKeys: await import("../app/(app)/api-keys/actions.js"),
		archive: await import("../app/archive/actions.js"),
		admin: await import("../app/admin/actions.js"),
		mcpRoute: await import("../app/mcp/route.js"),
		holds: await import("../lib/signup-holds.js"),
		siteExtensions: (await import("@/lib/site-extensions")).siteExtensions,
		Alert: (await import("../models/Alert.js")).default,
		Contact: (await import("../models/Contact.js")).default,
		Message: (await import("../models/Message.js")).default,
		Newsletter: (await import("../models/Newsletter.js")).default,
	};
	original = {
		senderReview: m.siteExtensions.senderReview,
		reviewerAside: m.siteExtensions.reviewerAside,
		limits: { welcomeEmailsPer10Minutes: LIMITS.welcomeEmailsPer10Minutes, confirmationEmailsPerDay: LIMITS.confirmationEmailsPerDay },
	};
	admin = await signIn("admin@example.com");
});

afterEach(() => {
	Object.assign(m.siteExtensions, { senderReview: original.senderReview, reviewerAside: original.reviewerAside });
	Object.assign(LIMITS, original.limits);
});

after(() => app?.stop());

test("while its newsletter is in review, contacts added through the API, MCP or by hand wait for their emails, and people a checked form or a confirmation proves get theirs at once", async () => {
	standIn(null);
	const user = await customer("in-review-signups@example.com");
	await setReview(user, { status: "review" });

	for (const [path, email] of [
		["REST API", "api@example.org"],
		["MCP", "mcp@example.org"],
		["Add contact", "hand@example.org"],
		["website form", "unchecked@example.org"],
	]) {
		await signUp(path, user, email);
		assert.equal(await countEmails(user, "welcome", email), 0, `${path}: it waits`);
		assert.ok((await loadContact(user, email)).signupHeldAt, `${path}: and it's kept`);
	}
	await fromCheckedForm(user, "checked@example.org");
	assert.equal(await countEmails(user, "welcome", "checked@example.org"), 1, "a form BotID checked sends at once");
	await signUp("confirm link", user, "confirmed@example.org");
	assert.equal(await countEmails(user, "welcome", "confirmed@example.org"), 1, "and so does a confirmation");
	assert.equal(releaseJobs(user).length, 0, "nothing goes until it passes");

	assert.equal((await as(admin, () => m.admin.approveSenderReviewAction(user.newsletterId))).ok, true);
	assert.deepEqual(await runRelease(user), { released: 4, isWaiting: false });
	for (const email of ["api@example.org", "mcp@example.org", "hand@example.org", "unchecked@example.org"]) {
		assert.equal(await countEmails(user, "welcome", email), 1, email);
		assert.equal((await loadContact(user, email)).signupHeldAt, undefined, email);
	}
	await signUp("REST API", user, "after@example.org");
	assert.equal(await countEmails(user, "welcome", "after@example.org"), 1, "once it passed, at once");
});

test("a rejected newsletter sends no signup emails, not even to a checked form, until an admin approves it", async () => {
	standIn(null);
	const user = await customer("rejected-signups@example.com", { requireConfirmation: true });
	await setReview(user, { status: "rejected", note: "Not this time" });
	await fromCheckedForm(user, "form@example.org");
	await signUp("REST API", user, "api@example.org");
	for (const email of ["form@example.org", "api@example.org"]) {
		assert.equal(await countEmails(user, "confirmation", email), 0, email);
		assert.ok((await loadContact(user, email)).signupHeldAt, email);
	}
	assert.equal(releaseJobs(user).length, 0);

	assert.equal((await as(admin, () => m.admin.approveSenderReviewAction(user.newsletterId))).ok, true);
	assert.deepEqual(await runRelease(user), { released: 2, isWaiting: false });
	for (const email of ["form@example.org", "api@example.org"]) assert.equal(await countEmails(user, "confirmation", email), 1, email);
});

test("a newsletter never reviewed is reviewed before its first API signups get their emails, once for the signups of a minute", async () => {
	const calls = standIn(CLEAR);
	const user = await customer("never-reviewed@example.com");
	await signUp("REST API", user, "first@example.org");
	await signUp("MCP", user, "second@example.org");
	assert.equal(await countEmails(user, "welcome", "first@example.org"), 0, "it waits for the review");
	assert.equal(calls.length, 0, "which runs in the job, one at a time, never in the signup");
	assert.ok(releaseJobs(user).length >= 1);
	assert.equal(releaseJobs(user)[0].flowControl?.parallelism, 1);

	assert.deepEqual(await runRelease(user), { released: 2, isWaiting: false });
	assert.deepEqual([calls.length, calls[0].campaign], [1, null]);
	assert.equal((await loadReview(user)).status, "clear");
	for (const email of ["first@example.org", "second@example.org"]) assert.equal(await countEmails(user, "welcome", email), 1, email);
	await signUp("REST API", user, "third@example.org");
	assert.equal(await countEmails(user, "welcome", "third@example.org"), 1, "reviewed, at once");
	assert.equal(calls.length, 1, "without another look");
});

test("while its review can't run yet, signups added through the API wait, and go once it ran", async () => {
	const answers = [{ status: "checking" }, CLEAR];
	m.siteExtensions.senderReview = { review: async () => ({ checkedAt: new Date(), ...(answers.shift() ?? CLEAR) }), reread: async () => null };
	const user = await customer("checking-signups@example.com");
	await signUp("REST API", user, "api@example.org");
	const startedAt = Math.floor(Date.now() / 1000);
	assert.deepEqual(await runRelease(user), { released: 0, isWaiting: true, review: "checking" });
	assert.equal(await countEmails(user, "welcome", "api@example.org"), 0);
	assert.ok(releaseJobs(user).at(-1).notBefore >= startedAt + 590, "asked again 10 minutes later");
	await signUp("MCP", user, "mcp@example.org");
	assert.equal(await countEmails(user, "welcome", "mcp@example.org"), 0, "a signup meanwhile waits too");

	assert.deepEqual(await runRelease(user), { released: 2, isWaiting: false });
	assert.equal((await loadReview(user)).status, "clear");
	for (const email of ["api@example.org", "mcp@example.org"]) assert.equal(await countEmails(user, "welcome", email), 1, email);
});

test("one the review holds keeps its signup emails waiting, and its owner hears of it while Needs a look shows it", async () => {
	m.siteExtensions.reviewerAside = null;
	standIn(HELD);
	const user = await customer("held-signups@example.com", { requireConfirmation: true });
	const emailsBefore = platformEmails.length;
	await signUp("REST API", user, "pending@example.org");
	assert.deepEqual(await runRelease(user), { released: 0, isWaiting: true, review: "review" });
	assert.equal(await countEmails(user, "confirmation", "pending@example.org"), 0);
	assert.equal((await loadReview(user)).status, "review");
	const [toOwner] = emailsTo("held-signups@example.com", emailsBefore);
	assert.equal(toOwner?.subject, "[MailCheap] Your newsletter is in review");
	assert.match(toOwner.text, /contacts added by hand or through the API get theirs once it's approved\./);
	assert.deepEqual(emailsTo("admin@example.com", emailsBefore), [], "Needs a look, not an email");
	assert.equal((await m.Alert.findOne({ accountId: null, key: `sender-review:${user.newsletterId}` }).lean())?.title, "A newsletter waits for your review");
});

test("what waited goes out within the newsletter's 10-minute cap, and the job comes back for the rest", async () => {
	standIn(null);
	const user = await customer("paced-signups@example.com");
	await setReview(user, { status: "review" });
	for (const index of [1, 2, 3]) await signUp("REST API", user, `waiting${index}@example.org`);
	assert.equal((await as(admin, () => m.admin.approveSenderReviewAction(user.newsletterId))).ok, true);

	LIMITS.welcomeEmailsPer10Minutes = 2;
	const startedAt = Math.floor(Date.now() / 1000);
	assert.deepEqual(await runRelease(user), { released: 2, isWaiting: true });
	assert.ok(releaseJobs(user).at(-1).notBefore >= startedAt + 590, "10 minutes later");
	assert.equal(await countEmails(user, "welcome", "waiting3@example.org"), 0, "the newest waits");
	assert.ok((await loadContact(user, "waiting3@example.org")).signupHeldAt);
});

test("confirmation emails stop for the day at the plan's cap: past it, new signups join without one", async () => {
	m.siteExtensions.senderReview = null;
	LIMITS.confirmationEmailsPerDay = 2;
	const user = await customer("capped-confirmations@example.com", { requireConfirmation: true });
	const emailsBefore = platformEmails.length;
	for (const index of [1, 2, 3]) await signUp("REST API", user, `pending${index}@example.org`);
	assert.deepEqual(
		await Promise.all([1, 2, 3].map((index) => countEmails(user, "confirmation", `pending${index}@example.org`))),
		[1, 1, 0]
	);
	assert.equal((await loadContact(user, "pending3@example.org")).status, "pending", "they still join");
	const [notice] = emailsTo("capped-confirmations@example.com", emailsBefore);
	assert.equal(notice?.subject, "[MailCheap] Confirmation emails capped for today");
	assert.match(notice.text, /Until tomorrow, new signups join without one, and signing up again then sends it\./);
});

test("get_newsletter shows the plan's signup email limits and what's left of them, over REST and MCP", async () => {
	m.siteExtensions.senderReview = null;
	Object.assign(LIMITS, { welcomeEmailsPer10Minutes: 5, confirmationEmailsPerDay: 3 });
	const user = await customer("signup-room@example.com", { requireConfirmation: true });
	const read = async () => [
		(await callApi("GET", `/api/v1/newsletters/${user.slug}`, { key: user.key })).body.signupEmails,
		(await callTool(user.key, "list_newsletters")).structuredContent.newsletters[0].signupEmails,
	];
	assert.deepEqual(await read(), Array(2).fill({ limit: 5, left: 5, confirmationsPerDay: 3, confirmationsLeft: 3 }));

	for (const index of [1, 2]) await signUp("REST API", user, `room${index}@example.org`);
	assert.deepEqual(await read(), Array(2).fill({ limit: 5, left: 3, confirmationsPerDay: 3, confirmationsLeft: 1 }), "reading takes none");
	await signUp("REST API", user, "room3@example.org");
	await signUp("REST API", user, "room4@example.org");
	assert.equal(await countEmails(user, "confirmation", "room4@example.org"), 0);
	assert.deepEqual(await read(), Array(2).fill({ limit: 5, left: 2, confirmationsPerDay: 3, confirmationsLeft: 0 }));
});

test("without the review, or with it switched off, signup emails go out as before", async () => {
	m.siteExtensions.senderReview = null;
	const selfHosted = await customer("no-review-signups@example.com");
	await signUp("REST API", selfHosted, "api@example.org");
	assert.equal(await countEmails(selfHosted, "welcome", "api@example.org"), 1);

	const calls = standIn(HELD, { isEnabled: async () => false });
	const switchedOff = await customer("review-off-signups@example.com");
	await signUp("REST API", switchedOff, "api@example.org");
	assert.equal(await countEmails(switchedOff, "welcome", "api@example.org"), 1);
	assert.deepEqual([calls.length, releaseJobs(switchedOff).length], [0, 0], "nothing to look at");
});
