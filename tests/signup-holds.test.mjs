import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import mongoose from "mongoose";
import { createConfirmToken } from "../lib/confirmation.js";
import { LIMITS } from "../lib/config.js";
import { getAccountRateProblem } from "../lib/sending-rules.js";
import { activate, anonymous, as, callApi, catchRedirect, confirmFromPage, form, platformEmails, signIn, signupForm, startTestApp, withEnv } from "./helpers/app.mjs";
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
			m.archive.subscribe(null, signupForm({ newsletter: user.slug, email }))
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
const loadHold = async (user) => (await m.Newsletter.findOne({ accountId: user.accountId, _id: user.newsletterId }).lean()).signupHold;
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
		bounces: await import("../lib/signup-bounces.js"),
		events: await import("../lib/email-events.js"),
		health: await import("../lib/account-health.js"),
		sendingHolds: await import("../lib/sending-holds.js"),
		Account: (await import("../models/Account.js")).default,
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
	assert.deepEqual(await read(), Array(2).fill({ limit: 5, left: 5, confirmationsPerDay: 3, confirmationsLeft: 3, held: null }));

	for (const index of [1, 2]) await signUp("REST API", user, `room${index}@example.org`);
	assert.deepEqual(await read(), Array(2).fill({ limit: 5, left: 3, confirmationsPerDay: 3, confirmationsLeft: 1, held: null }), "reading takes none");
	await signUp("REST API", user, "room3@example.org");
	await signUp("REST API", user, "room4@example.org");
	assert.equal(await countEmails(user, "confirmation", "room4@example.org"), 0);
	assert.deepEqual(await read(), Array(2).fill({ limit: 5, left: 2, confirmationsPerDay: 3, confirmationsLeft: 0, held: null }));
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

// Signups a bot typed into a form: their emails bounce, which never blocks the account, and past LIMITS.signupBounces the
// next ones wait for an admin (lib/signup-bounces.js).
async function bounce(user, email) {
	const message = await m.Message.findOne({ accountId: user.accountId, email, kind: { $in: ["confirmation", "welcome"] } }).lean();
	await m.events.handleEmailEvent({
		accountId: String(user.accountId),
		messageId: String(message._id),
		email,
		emails: [email],
		type: "bounce",
		bounce: "hard",
		reason: "550 5.1.1 No such user",
	});
}

test("once many confirmation emails to a newsletter's form signups bounce, the next ones wait for an admin, who deletes them; the account goes on", async () => {
	m.siteExtensions.senderReview = null;
	const user = await customer("bot-signups@example.com", { requireConfirmation: true });
	await signUp("website form", user, "earlier@example.org");
	const bots = Array.from({ length: 6 }, (_, index) => `made-up${index}@example.org`);
	for (const email of bots) await signUp("website form", user, email);
	assert.equal(await m.Message.countDocuments({ accountId: user.accountId, kind: "confirmation", recentSignup: true }), 7);

	for (const email of bots.slice(0, 4)) await bounce(user, email);
	assert.equal(await loadHold(user), undefined, "4 bounces are too few");
	const before = platformEmails.length;
	await bounce(user, bots[4]);
	const hold = await loadHold(user);
	assert.deepEqual([hold.sent, hold.bounced], [7, 5]);
	assert.equal((await m.Account.findById(user.accountId).lean()).status, "active");
	const [held] = emailsTo(user.email, before);
	assert.match(held.subject, /Signup emails in review/);
	assert.match(held.text ?? held.html, /5 of the last 7 confirmation and welcome emails to people who signed up on bot-signups news's forms bounced/);
	assert.ok(await m.Alert.exists({ accountId: null, key: `signup-bounces:${user.newsletterId}` }), "the admins hear of it");

	await signUp("website form", user, "next-bot@example.org");
	assert.equal(await countEmails(user, "confirmation", "next-bot@example.org"), 0, "a form signup's email waits");
	assert.ok((await loadContact(user, "next-bot@example.org")).signupHeldAt);
	await signUp("website form", user, "earlier@example.org");
	assert.ok((await loadContact(user, "earlier@example.org")).signupHeldAt, "a script typing an earlier signup's address again");
	await signUp("REST API", user, "api@example.org");
	assert.equal(await countEmails(user, "confirmation", "api@example.org"), 1, "what the API adds is the account's own doing");
	const reader = await m.Contact.create({
		accountId: user.accountId,
		newsletterId: user.newsletterId,
		email: "confirmed@example.org",
		status: "pending",
		formSignupAt: new Date(),
	});
	assert.deepEqual((await confirmFromPage(createConfirmToken({ contactId: reader._id, newsletterId: user.newsletterId }))).body, { ok: true });
	await flushAfter();
	assert.equal((await loadContact(user, "confirmed@example.org")).signupHeldAt, undefined, "a confirmed address isn't made up");
	assert.deepEqual(await m.holds.releaseSignupEmails({ accountId: user.accountId, newsletterId: user.newsletterId }), {
		released: 0,
		isWaiting: true,
		held: "bounces",
	});

	const { since, ...shown } = (await callApi("GET", `/api/v1/newsletters/${user.slug}`, { key: user.key })).body.signupEmails.held;
	assert.deepEqual(shown, { reason: "bounces", from: "form", sent: 7, bounced: 5, confirmed: 0, provider: null, waiting: 2 });
	assert.equal(since, hold.at.toISOString());
	const holds = await m.sendingHolds.findSendingHolds({ _id: user.accountId }, { _id: new mongoose.Types.ObjectId(user.newsletterId) });
	assert.deepEqual(
		{ ...holds.signups, since: undefined },
		{ since: undefined, reason: "bounces", from: "form", sent: 7, bounced: 5, confirmed: 0, provider: null, waiting: 2 },
		"the overview's card"
	);

	await assert.rejects(as(user, () => m.admin.endSignupHoldAction(user.newsletterId, { send: true })), "only an admin decides");
	const beforeDecision = platformEmails.length;
	assert.deepEqual(await as(admin, () => m.admin.endSignupHoldAction(user.newsletterId)), { ok: true, deleted: 1 });
	assert.equal(await loadHold(user), undefined);
	assert.equal(await loadContact(user, "next-bot@example.org"), null, "a made-up address left on the list would bounce the next issue");
	const earlier = await loadContact(user, "earlier@example.org");
	assert.deepEqual([earlier.status, earlier.signupHeldAt], ["pending", undefined], "a contact from before stays, without the email");
	assert.equal(await countEmails(user, "confirmation", "earlier@example.org"), 1);
	assert.match(emailsTo(user.email, beforeDecision)[0].subject, /Signup emails are back on/);

	await signUp("website form", user, "reader@example.org");
	assert.equal(await countEmails(user, "confirmation", "reader@example.org"), 1, "the next ones go as usual");
	await bounce(user, bots[5]);
	assert.equal(await loadHold(user), undefined, "bounces from before the decision don't count again");
	assert.deepEqual(await as(admin, () => m.admin.endSignupHoldAction(user.newsletterId)), { error: "Nothing waits for a review here" });
});

test("an admin who sends the held signups' emails sends them all", async () => {
	m.siteExtensions.senderReview = null;
	const user = await customer("held-signups-sent@example.com", { requireConfirmation: true });
	await m.Newsletter.updateOne({ accountId: user.accountId, _id: user.newsletterId }, { $set: { signupHold: { at: new Date(), sent: 6, bounced: 5 } } });
	await signUp("website form", user, "person@example.org");
	assert.equal(await countEmails(user, "confirmation", "person@example.org"), 0);
	assert.deepEqual(await as(admin, () => m.admin.endSignupHoldAction(user.newsletterId, { send: true })), { ok: true, deleted: 0 });
	await runRelease(user);
	assert.equal(await countEmails(user, "confirmation", "person@example.org"), 1);
});

test("the hold counts form signups' bounced emails over the last day, past 20% and 5 bounces, on MailCheap Cloud only", async () => {
	const user = await customer("signup-bounce-levels@example.com", { requireConfirmation: true });
	const accountId = new mongoose.Types.ObjectId(String(user.accountId));
	const newsletterId = new mongoose.Types.ObjectId(user.newsletterId);
	let index = 0;
	const add = (count, fields) =>
		m.Message.insertMany(
			Array.from({ length: count }, () => ({
				accountId,
				newsletterId,
				contactId: new mongoose.Types.ObjectId(),
				email: `level${++index}@example.org`,
				kind: "confirmation",
				status: "sent",
				sentAt: new Date(),
				recentSignup: true,
				...fields,
			}))
		);
	const check = () => m.bounces.checkSignupBounces({ accountId, newsletterId });
	await add(5, { status: "bounced", bouncedAt: new Date() });
	await add(20);
	await add(10, { status: "bounced", bouncedAt: new Date(), recentSignup: undefined });
	await add(10, { status: "bounced", bouncedAt: new Date(), sentAt: new Date(Date.now() - 25 * 60 * 60 * 1000) });
	await add(10, { status: "bounced", bouncedAt: new Date(), kind: "campaign" });
	assert.equal(await check(), null, "5 of 25 is exactly 20%: the API's, older ones and campaigns' don't count");
	await add(1, { status: "bounced", bouncedAt: new Date() });
	assert.equal(await withEnv({ MAILCHEAP_CLOUD: "" }, check), null, "a self-hosted server's admins are its senders");
	assert.deepEqual(await check(), { sent: 26, bounced: 6 });
	assert.equal(await check(), null, "once");

	const counts = await m.health.countRecentSends(accountId, new Date(Date.now() - 60 * 60 * 1000));
	assert.deepEqual([counts.bounced, counts.signupBounced], [26, 6], "the account's check excuses only form signups' signup emails");
	assert.equal(getAccountRateProblem(counts).level, "block", "20 others still block");
	assert.equal(getAccountRateProblem({ ...counts, bounced: 6 }).level, "pause");
});
