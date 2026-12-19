import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import { createConfirmToken } from "../lib/confirmation.js";
import { LIMITS } from "../lib/config.js";
import { activate, as, callApi, catchRedirect, confirmFromPage, form, platformEmails, signIn, signupForm, startTestApp, withEnv } from "./helpers/app.mjs";
import { runWithRequest } from "./stubs/next-headers.mjs";
import { flushAfter } from "./stubs/next-server.mjs";
import { published } from "./stubs/qstash.mjs";

// How many people confirm (lib/confirmation-rates.js): confirmation emails to contacts added through the API go a few an
// hour until enough people had time to confirm, and those of the API's contacts or of form signups wait for an admin when
// too few did, overall or at one inbox provider. People who confirm go on as before.
let app;
let m;
let admin;
let original;
let visitor = 0;

async function customer(email) {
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
					requireConfirmation: "on",
				})
			)
		)
	);
	user.newsletterId = url.split("/").at(-1);
	user.key = (await as(user, () => m.apiKeys.createApiKey(null, form({ name: "App", level: "full" })))).key;
	return user;
}

async function addThroughApi(user, email) {
	const response = await callApi("POST", "/api/v1/contacts", { key: user.key, body: { newsletter: user.slug, email } });
	assert.equal(response.status, 201, JSON.stringify(response.body));
	await flushAfter();
}

async function signUpOnForm(user, email) {
	const done = await runWithRequest({ headers: { "x-forwarded-for": `192.0.2.${++visitor}` } }, () =>
		m.archive.subscribe(null, signupForm({ newsletter: user.slug, email }))
	);
	assert.equal(done.ok, true, JSON.stringify(done));
	await flushAfter();
}

const scope = (user) => ({ accountId: user.accountId, _id: user.newsletterId });
const loadContact = (user, email) => m.Contact.findOne({ accountId: user.accountId, newsletterId: user.newsletterId, email }).lean();
const countConfirmations = (user, email) => m.Message.countDocuments({ accountId: user.accountId, kind: "confirmation", email });
const loadNewsletter = (user) => m.Newsletter.findOne(scope(user)).lean();
const emailsTo = (to, since) => platformEmails.slice(since).filter((email) => [email.to].flat().includes(to) && email.subject.startsWith("[MailCheap]"));
const releaseJobs = (user) => published.filter(({ url, body }) => url.endsWith("/api/jobs/release-signups") && body?.newsletterId === user.newsletterId);

// The confirmation emails out so far become old enough to judge, and the next one counts them again.
async function age(user) {
	const longAgo = new Date(Date.now() - (LIMITS.confirmationRates.judgeAfterHours + 1) * 60 * 60 * 1000);
	await m.Message.updateMany({ accountId: user.accountId, newsletterId: user.newsletterId, kind: "confirmation" }, { $set: { sentAt: longAgo } });
	await m.Newsletter.updateOne(scope(user), { $unset: { confirmationRates: 1 } });
}

async function confirm(user, email) {
	const contact = await loadContact(user, email);
	assert.deepEqual((await confirmFromPage(createConfirmToken({ contactId: contact._id, newsletterId: user.newsletterId }))).body, { ok: true });
	await flushAfter();
}

before(async () => {
	app = await startTestApp();
	m = {
		newsletters: await import("../app/(app)/newsletters/actions.js"),
		apiKeys: await import("../app/(app)/api-keys/actions.js"),
		archive: await import("../app/archive/actions.js"),
		admin: await import("../app/admin/actions.js"),
		holds: await import("../lib/signup-holds.js"),
		rates: await import("../lib/confirmation-rates.js"),
		siteExtensions: (await import("@/lib/site-extensions")).siteExtensions,
		Account: (await import("../models/Account.js")).default,
		Alert: (await import("../models/Alert.js")).default,
		Contact: (await import("../models/Contact.js")).default,
		Message: (await import("../models/Message.js")).default,
		Newsletter: (await import("../models/Newsletter.js")).default,
	};
	original = { senderReview: m.siteExtensions.senderReview, confirmationRates: { ...LIMITS.confirmationRates } };
	admin = await signIn("admin@example.com");
});

afterEach(() => {
	m.siteExtensions.senderReview = original.senderReview;
	Object.assign(LIMITS.confirmationRates, original.confirmationRates);
});

after(() => app?.stop());

function useSmallLimits() {
	m.siteExtensions.senderReview = null;
	Object.assign(LIMITS.confirmationRates, { minSent: 3 });
}

test("confirmation rates are judged once enough people are counted, overall and at each named inbox provider", () => {
	const { judgeConfirmations } = m.rates;
	assert.deepEqual(judgeConfirmations(), { level: "unproven" });
	assert.deepEqual(judgeConfirmations({ sent: 99, confirmed: 0 }), { level: "unproven" });
	assert.deepEqual(judgeConfirmations({ sent: 100, confirmed: 10 }), { level: "ok" });
	assert.deepEqual(judgeConfirmations({ sent: 5000, confirmed: 30 }), { level: "low", provider: null, sent: 5000, confirmed: 30 });
	const gmailDrop = {
		sent: 400,
		confirmed: 150,
		providers: [
			{ provider: "gmail", sent: 120, confirmed: 6 },
			{ provider: "icloud", sent: 280, confirmed: 144 },
		],
	};
	assert.deepEqual(judgeConfirmations(gmailDrop), { level: "low", provider: "gmail", sent: 120, confirmed: 6 });
	const others = { sent: 400, confirmed: 150, providers: [{ provider: "other", sent: 200, confirmed: 2 }] };
	assert.deepEqual(judgeConfirmations(others), { level: "ok" }, "Other mixes many providers");
	assert.deepEqual(judgeConfirmations({ sent: 300, confirmed: 150, providers: [{ provider: "gmail", sent: 50, confirmed: 0 }] }), { level: "ok" });
});

test("a burst of contacts added through the API gets its confirmation emails a few an hour, then waits for an admin when almost none confirm", async () => {
	useSmallLimits();
	const user = await customer("app-users@example.com");
	for (const index of [1, 2, 3]) await addThroughApi(user, `user${index}@example.org`);
	for (const index of [1, 2, 3]) assert.equal(await countConfirmations(user, `user${index}@example.org`), 1);

	const jobs = releaseJobs(user).length;
	await addThroughApi(user, "user4@example.org");
	assert.equal(await countConfirmations(user, "user4@example.org"), 0, "the hour's unjudged ones are out");
	assert.ok((await loadContact(user, "user4@example.org")).signupHeldAt, "it waits its turn");
	const [job] = releaseJobs(user).slice(jobs);
	assert.ok(job.notBefore >= Math.floor(Date.now() / 1000) + 10 * 60, "a later run sends it");
	await signUpOnForm(user, "reader@example.org");
	assert.equal(await countConfirmations(user, "reader@example.org"), 1, "form signups aren't paced");

	await age(user);
	const before = platformEmails.length;
	await addThroughApi(user, "user5@example.org");
	const hold = (await loadNewsletter(user)).signupHold;
	assert.deepEqual([hold.reason, hold.from, hold.sent, hold.confirmed, hold.provider], ["confirmations", "api", 3, 0, undefined]);
	assert.equal(await countConfirmations(user, "user5@example.org"), 0);
	assert.ok((await loadContact(user, "user5@example.org")).signupHeldAt);
	assert.equal((await m.Account.findById(user.accountId).lean()).status, "active", "the account goes on");
	const [held] = emailsTo(user.email, before);
	assert.match(held.subject, /Signup emails in review/);
	assert.match(held.text ?? held.html, /Only 0 of the last 3 people you added through the API confirmed their subscription/);
	assert.ok(await m.Alert.exists({ accountId: null, key: `confirmations-held:${user.newsletterId}` }), "the admins hear of it");

	await addThroughApi(user, "user6@example.org");
	assert.ok((await loadContact(user, "user6@example.org")).signupHeldAt, "the next ones wait too");
	await signUpOnForm(user, "second-reader@example.org");
	assert.equal(await countConfirmations(user, "second-reader@example.org"), 0, "and so do form signups'");
	assert.deepEqual(await m.holds.releaseSignupEmails({ accountId: user.accountId, newsletterId: user.newsletterId }), {
		released: 0,
		isWaiting: true,
		held: "confirmations",
	});
	const { since, ...shown } = (await callApi("GET", `/api/v1/newsletters/${user.slug}`, { key: user.key })).body.signupEmails.held;
	assert.deepEqual(shown, { reason: "confirmations", from: "api", sent: 3, bounced: 0, confirmed: 0, provider: null, waiting: 4 });
	assert.equal(since, hold.at.toISOString());

	const beforeDecision = platformEmails.length;
	assert.deepEqual(await as(admin, () => m.admin.endSignupHoldAction(user.newsletterId)), { ok: true, deleted: 1 });
	assert.equal((await loadNewsletter(user)).signupHold, undefined);
	const added = await loadContact(user, "user5@example.org");
	assert.deepEqual([added.status, added.signupHeldAt], ["pending", undefined], "a contact added through the API stays, without the email");
	assert.equal(await loadContact(user, "second-reader@example.org"), null);
	assert.match(emailsTo(user.email, beforeDecision)[0].text ?? "", /won't go out/);

	await addThroughApi(user, "user7@example.org");
	assert.equal((await loadNewsletter(user)).signupHold, undefined, "emails from before the decision don't count again");
	assert.ok((await loadContact(user, "user7@example.org")).signupHeldAt, "it only waits its turn in the hour");
});

test("contacts added through the API who confirm keep their emails going past the hour's first ones", async () => {
	useSmallLimits();
	const user = await customer("real-signups@example.com");
	for (const index of [1, 2, 3]) await addThroughApi(user, `person${index}@example.org`);
	await confirm(user, "person1@example.org");
	await age(user);
	for (const index of [4, 5, 6, 7]) await addThroughApi(user, `person${index}@example.org`);
	for (const index of [4, 5, 6, 7]) assert.equal(await countConfirmations(user, `person${index}@example.org`), 1);
	assert.equal((await loadNewsletter(user)).signupHold, undefined);
	assert.deepEqual((await loadNewsletter(user)).confirmationRates.api.providers, [{ provider: "other", sent: 3, confirmed: 1 }]);
});

test("each person counts once, by group and inbox provider, a deleted contact as unconfirmed, and nothing younger than the wait", async () => {
	m.siteExtensions.senderReview = null;
	const user = await customer("counted@example.com");
	const hoursAgo = (hours) => new Date(Date.now() - hours * 60 * 60 * 1000);
	const seed = async (email, { formSignupAt = null, confirmedAt = null, sentAt = [hoursAgo(8)] } = {}) => {
		const contact = await m.Contact.create({ accountId: user.accountId, newsletterId: user.newsletterId, email, status: confirmedAt ? "active" : "pending", formSignupAt, confirmedAt });
		const provider = email.endsWith("@gmail.com") ? "gmail" : "other";
		for (const at of sentAt) await m.Message.create({ kind: "confirmation", accountId: user.accountId, newsletterId: user.newsletterId, contactId: contact._id, email, provider, status: "delivered", sentAt: at });
		return contact;
	};
	await seed("resent@gmail.com", { sentAt: [hoursAgo(30), hoursAgo(9), hoursAgo(8)] });
	await seed("joined@gmail.com", { confirmedAt: hoursAgo(7) });
	await seed("app@example.org");
	const gone = await seed("gone@example.org");
	await m.Contact.deleteOne({ accountId: user.accountId, _id: gone._id });
	await seed("form@gmail.com", { formSignupAt: hoursAgo(8), confirmedAt: hoursAgo(8) });
	await seed("too-new@example.org", { sentAt: [hoursAgo(1)] });

	const counts = await m.rates.countConfirmations(await loadNewsletter(user));
	assert.deepEqual(counts.api, {
		sent: 4,
		confirmed: 1,
		providers: [
			{ provider: "gmail", sent: 2, confirmed: 1 },
			{ provider: "other", sent: 2, confirmed: 0 },
		],
	});
	assert.deepEqual(counts.form, { sent: 1, confirmed: 1, providers: [{ provider: "gmail", sent: 1, confirmed: 1 }] });
});

test("one inbox provider's confirmations falling off holds the API's, and form signups few confirm hold theirs, not the API's", async () => {
	useSmallLimits();
	const user = await customer("gmail-drop@example.com");
	for (const local of ["a", "b", "c"]) await addThroughApi(user, `${local}@example.org`);
	for (const local of ["a", "b", "c"]) await confirm(user, `${local}@example.org`);
	await age(user);
	for (const local of ["d", "e", "f"]) await addThroughApi(user, `${local}@gmail.com`);
	for (const local of ["d", "e", "f"]) assert.equal(await countConfirmations(user, `${local}@gmail.com`), 1);
	await age(user);
	await addThroughApi(user, "g@example.org");
	const hold = (await loadNewsletter(user)).signupHold;
	assert.deepEqual([hold.reason, hold.from, hold.provider, hold.sent, hold.confirmed], ["confirmations", "api", "gmail", 3, 0]);

	const forms = await customer("bombed-form@example.com");
	for (const index of [1, 2, 3]) await signUpOnForm(forms, `stranger${index}@example.org`);
	await age(forms);
	const before = platformEmails.length;
	await signUpOnForm(forms, "stranger4@example.org");
	const formHold = (await loadNewsletter(forms)).signupHold;
	assert.deepEqual([formHold.reason, formHold.from, formHold.sent, formHold.confirmed], ["confirmations", "form", 3, 0]);
	assert.ok((await loadContact(forms, "stranger4@example.org")).signupHeldAt);
	assert.match(emailsTo(forms.email, before)[0].text ?? "", /Only 0 of the last 3 people who signed up on your forms confirmed/);
	await addThroughApi(forms, "app-user@example.org");
	assert.equal(await countConfirmations(forms, "app-user@example.org"), 1, "what the API adds goes on");
	await signUpOnForm(forms, "stranger5@example.org");
	assert.deepEqual(await as(admin, () => m.admin.endSignupHoldAction(forms.newsletterId)), { ok: true, deleted: 1 });
	assert.equal(await loadContact(forms, "stranger5@example.org"), null, "a bot's signups come off the list");
	assert.equal((await loadContact(forms, "stranger4@example.org")).signupHeldAt, undefined, "the one from before the hold stays, without the email");
});

test("a self-hosted server and an account an admin trusts aren't paced or held", async () => {
	useSmallLimits();
	await withEnv({ MAILCHEAP_CLOUD: "" }, async () => {
		assert.equal(await m.rates.checkConfirmationRates({ newsletter: { accountId: admin.accountId, _id: admin.accountId }, contact: {} }), null);
	});
	const user = await customer("trusted-app@example.com");
	await m.Account.updateOne({ _id: user.accountId }, { $set: { sendingTrust: { at: new Date() } } });
	for (const index of [1, 2, 3, 4, 5]) await addThroughApi(user, `trusted${index}@example.org`);
	for (const index of [1, 2, 3, 4, 5]) assert.equal(await countConfirmations(user, `trusted${index}@example.org`), 1);
});
