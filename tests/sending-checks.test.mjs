import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import mongoose from "mongoose";
import { getDayStart } from "../lib/send-spread.js";
import {
	activate,
	addAuthor,
	anonymous,
	as,
	callApi,
	catchNotFound,
	catchRedirect,
	endSenderWarmup,
	form,
	jsonRequest,
	platformEmails,
	signIn,
	signupForm,
	startTestApp,
	telegramMessages,
	withEnv,
} from "./helpers/app.mjs";
import { published } from "./stubs/qstash.mjs";
import { sent as sesEmails } from "./stubs/ses.mjs";

// What a check during a send does with what it finds (lib/sending.js checkSend, lib/sending-checks.js), the sender a send
// goes out from, and which contacts count as new. MailCheap Cloud's own check fills siteExtensions.sendCheck; these tests
// stand in for it, and without one nothing is checked.
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const TELEGRAM = { TELEGRAM_BOT_TOKEN: "123456:test-bot-token-never-logged", TELEGRAM_CHAT_ID: "424242" };

let app;
let m;
let admin;
let original;

// A check that answers the same each time, and the calls it got.
function standIn(answer) {
	const calls = [];
	m.siteExtensions.sendCheck = {
		judge: async (args) => {
			calls.push(args);
			return { hold: null, pauseGmail: false, reason: null, checkAt: null, ...answer };
		},
	};
	return calls;
}

// A newsletter from a domain that already sends its volume, with contacts: gmail and others, mailed before and readers of
// it unless isNew, and on top cold ones, mailed before and never opened, and never ones, never emailed.
async function customer(email, { gmail = 0, others = 0, cold = {}, never = {}, isNew = false, slug = email.split("@")[0], user } = {}) {
	if (!user) {
		user = await signIn(email);
		await activate(user, { limitOverrides: { emailsPerMonth: 100_000, subscribers: 100_000 } });
	}
	const url = await as(user, () => catchRedirect(m.newsletters.saveNewsletter(null, form({ name: `${slug} news`, slug, postalAddress: "1 Main St" }))));
	const newsletterId = url.split("/").at(-1);
	user.newsletterId = newsletterId;
	await addAuthor(user, newsletterId);
	await endSenderWarmup(user, newsletterId);
	const mailed = !isNew && { lastSentAt: new Date(Date.now() - 3 * DAY_MS), lastIssueAt: new Date(Date.now() - 3 * DAY_MS) };
	const read = !isNew && { lastOpenAt: new Date(Date.now() - 10 * DAY_MS) };
	const contact = (address, fields = read) => ({ accountId: user.accountId, newsletterId, email: address, status: "active", ...mailed, ...fields });
	const { gmail: coldGmail = 0, others: coldOthers = 0 } = cold;
	const { gmail: neverGmail = 0, others: neverOthers = 0 } = never;
	const fresh = (address) => ({ accountId: user.accountId, newsletterId, email: address, status: "active" });
	await m.Contact.insertMany([
		...Array.from({ length: gmail }, (_, index) => contact(`mailcheap-test-${slug}-${index}@gmail.com`)),
		...Array.from({ length: others }, (_, index) => contact(`reader${index}@${slug}.example.org`)),
		...Array.from({ length: coldGmail }, (_, index) => contact(`mailcheap-test-${slug}-cold-${index}@gmail.com`, {})),
		...Array.from({ length: coldOthers }, (_, index) => contact(`cold${index}@${slug}.example.org`, {})),
		...Array.from({ length: neverGmail }, (_, index) => fresh(`mailcheap-test-${slug}-never-${index}@gmail.com`)),
		...Array.from({ length: neverOthers }, (_, index) => fresh(`never${index}@${slug}.example.org`)),
	]);
	return user;
}

async function draft(user, subject = "Issue", newsletterId = user.newsletterId) {
	const url = await as(user, () => catchRedirect(m.campaigns.createCampaign(newsletterId)));
	const id = url.split("/").at(-1);
	await as(user, () => m.campaigns.saveCampaign(id, { subject, previewText: "Hi", body: "<p>Hello</p>" }));
	return id;
}

// Its jobs: { batches, check }.
async function send(user, id) {
	const from = published.length;
	assert.deepEqual(await as(user, () => m.campaigns.sendCampaign(id, {})), { ok: true });
	const jobs = published.slice(from);
	return { batches: jobsTo(jobs, "send-batch"), check: jobsTo(jobs, "check-send").at(-1) };
}

const jobsTo = (jobs, name) => jobs.filter(({ url }) => url.endsWith(`/api/jobs/${name}`));
const post = async (route, job) => (await route.POST(jsonRequest(job.url, { method: "POST", body: job.body }))).json();
const runBatches = async (batches) => {
	for (const batch of batches) await post(m.sendBatchRoute, batch);
};
const loadCampaign = (user, id) => m.Campaign.findOne({ accountId: user.accountId, _id: id }).lean();
const loadAccount = (user) => m.Account.findById(user.accountId).lean();
const near = (actual, expected, why) => assert.ok(Math.abs(actual - expected) < MINUTE_MS, `${why ?? ""} ${actual} vs ${expected}`);
// The check its job runs: the one due now.
async function runCheck(user, id, job) {
	await m.Campaign.updateOne({ accountId: user.accountId, _id: id }, { $set: { "sendCheck.checkAt": new Date() } });
	return post(m.checkRoute, job);
}
const emailsSince = (index, to) => platformEmails.slice(index).filter((email) => [email.to].flat().includes(to));
// When its domain's Gmail days start (lib/sender-warmup.js), and the next one, where a restart begins.
async function daysOf(user) {
	const { sendingDomain } = await m.Newsletter.findOne({ accountId: user.accountId, _id: user.newsletterId }).lean();
	const { dayStart } = await m.SenderDomain.findOne({ accountId: user.accountId, domain: sendingDomain }).lean();
	return { dayStart, tomorrow: getDayStart(Date.now(), dayStart).getTime() + DAY_MS };
}

before(async () => {
	app = await startTestApp({ QSTASH_CURRENT_SIGNING_KEY: "sig-current", QSTASH_NEXT_SIGNING_KEY: "sig-next", SEND_RATE_PER_SECOND: "1000" });
	m = {
		newsletters: await import("../app/(app)/newsletters/actions.js"),
		campaigns: await import("../app/(app)/campaigns/actions.js"),
		admin: await import("../app/admin/actions.js"),
		apiKeys: await import("../app/(app)/api-keys/actions.js"),
		archive: await import("../app/archive/actions.js"),
		sendBatchRoute: await import("../app/api/jobs/send-batch/route.js"),
		checkRoute: await import("../app/api/jobs/check-send/route.js"),
		recheckRoute: await import("../app/api/jobs/recheck-hold/route.js"),
		firstSendRoute: await import("../app/api/jobs/check-first-send/route.js"),
		sending: await import("../lib/sending.js"),
		siteExtensions: (await import("@/lib/site-extensions")).siteExtensions,
		Account: (await import("../models/Account.js")).default,
		Alert: (await import("../models/Alert.js")).default,
		Author: (await import("../models/Author.js")).default,
		Campaign: (await import("../models/Campaign.js")).default,
		Contact: (await import("../models/Contact.js")).default,
		Message: (await import("../models/Message.js")).default,
		Newsletter: (await import("../models/Newsletter.js")).default,
		Notification: (await import("../models/Notification.js")).default,
		SenderDomain: (await import("../models/SenderDomain.js")).default,
		warmup: await import("../lib/sender-warmup.js"),
	};
	original = { sendCheck: m.siteExtensions.sendCheck, senderReview: m.siteExtensions.senderReview, reviewerAside: m.siteExtensions.reviewerAside };
	admin = await signIn("admin@example.com");
});

// Only the check stands in: the review of who sends would hold these new newsletters first.
beforeEach(() => Object.assign(m.siteExtensions, { senderReview: null, reviewerAside: null }));
afterEach(() => Object.assign(m.siteExtensions, original));

after(() => app?.stop());

test("every job route runs only what QStash signed", async () => {
	const dir = new URL("../app/api/jobs/", import.meta.url);
	const names = await readdir(dir);
	assert.ok(names.includes("check-send"));
	for (const name of names) assert.match(await readFile(new URL(`${name}/route.js`, dir), "utf8"), /export const POST = withQStashSignature\(/, name);
});

describe("a check during a send", () => {
	test("holds the rest of it for a person at MailCheap: its owner can't resume it, and an admin lets it go on", async () => {
		const calls = standIn({ hold: "send", reason: "Its first readers opened few of its emails" });
		const user = await customer("held-send@example.com", { gmail: 100 });
		const id = await draft(user);
		const { check } = await send(user, id);
		near(check.notBefore * 1000, Date.now() + 30 * MINUTE_MS, "half an hour into the send");
		assert.deepEqual(check.body, { accountId: String(user.accountId), campaignId: id });

		const before = { emails: platformEmails.length, telegram: telegramMessages.length };
		const result = await withEnv(TELEGRAM, () => runCheck(user, id, check));
		assert.deepEqual(result, { hold: "send", pauseGmail: false, checkAt: null });
		assert.equal(String(calls[0].campaign._id), id);
		assert.equal(String(calls[0].account._id), String(user.accountId));
		const held = await loadCampaign(user, id);
		assert.deepEqual([held.status, held.pauseCode], ["paused", "send_review"]);
		assert.match(held.pauseReason, /^In review: a person at MailCheap takes a look before the rest goes out\. We typically reply within 24 hours/);
		assert.equal(held.sendCheck.holdReason, "Its first readers opened few of its emails");
		const [toOwner] = emailsSince(before.emails, "held-send@example.com");
		assert.equal(toOwner.subject, "[MailCheap] An issue is in review");
		assert.match(toOwner.text, /A person at MailCheap takes a look before the rest of “Issue” goes out\. We typically reply within 24 hours/);
		assert.doesNotMatch(toOwner.text, /opened few/, "never why");
		assert.deepEqual(emailsSince(before.emails, "admin@example.com"), [], "the review queue isn't emailed");
		assert.equal(telegramMessages.length, before.telegram, "nor on Telegram");
		assert.ok(await m.Alert.exists({ accountId: null, key: `send-review:${id}` }), "on the admin page");

		assert.match((await as(user, () => m.campaigns.resumeCampaign(id))).error, /^In review: a person at MailCheap/);
		assert.equal((await loadCampaign(user, id)).status, "paused");
		await catchNotFound(as(user, () => m.admin.releaseSendHoldAction(id)));
		assert.deepEqual(await as(admin, () => m.admin.releaseSendHoldAction("not-an-id")), { error: "Campaign not found" });

		const from = published.length;
		assert.deepEqual(await as(admin, () => m.admin.releaseSendHoldAction(id)), { ok: true });
		const released = await loadCampaign(user, id);
		assert.deepEqual([released.status, released.pauseCode], ["sending", undefined]);
		assert.ok(released.sendCheck.releasedAt, "what it sent until now isn't judged again");
		assert.ok(jobsTo(published.slice(from), "send-batch").length > 0, "it goes on where it stopped");
		assert.deepEqual(await as(admin, () => m.admin.releaseSendHoldAction(id)), { error: "Nothing waits for a review here" });
	});

	test("an admin can end a held send where it stopped instead: it counts as sent, what waits is left out, and its owner hears it finished", async () => {
		standIn({ hold: "send", reason: "Gmail opened 0.0% of its first 300 emails (under 10.0%)" });
		const user = await customer("ended-send@example.com", { gmail: 100 });
		const id = await draft(user);
		const { batches, check } = await send(user, id);
		await runBatches(batches.slice(0, 1));
		await runCheck(user, id, check);
		const waiting = { accountId: user.accountId, campaignId: id, status: { $in: ["queued", "held"] } };
		const left = await m.Message.countDocuments(waiting);
		const { stats } = await loadCampaign(user, id);
		assert.deepEqual([stats.sent, left], [50, 50]);

		await catchNotFound(as(user, () => m.admin.endSendHoldAction(id)));
		assert.deepEqual(await as(admin, () => m.admin.endSendHoldAction("not-an-id")), { error: "Campaign not found" });
		const before = platformEmails.length;
		assert.deepEqual(await as(admin, () => m.admin.endSendHoldAction(id)), { ok: true, skipped: 50 });
		const ended = await loadCampaign(user, id);
		assert.deepEqual([ended.status, ended.pauseCode, ended.pauseReason], ["sent", undefined, undefined]);
		assert.ok(ended.sendCheck.endedAt && ended.finishedAt);
		assert.equal(await m.Message.countDocuments(waiting), 0);
		assert.equal(await m.Message.countDocuments({ accountId: user.accountId, campaignId: id, status: "skipped" }), 50);
		const [toOwner] = emailsSince(before, "ended-send@example.com");
		assert.equal(toOwner.subject, "[MailCheap] Your issue finished sending");
		assert.match(toOwner.text, /“Issue” went out to 50 readers, and ended there, before the 50 readers left\. Your next issue goes out as usual\./);
		assert.deepEqual(emailsSince(before, "admin@example.com"), [], "the admins only see it on the admin page");

		assert.deepEqual(await as(admin, () => m.admin.endSendHoldAction(id)), { error: "Nothing waits for a review here" });
		assert.deepEqual(await as(admin, () => m.admin.releaseSendHoldAction(id)), { error: "Nothing waits for a review here" });
		await runBatches(batches.slice(1));
		const sent = await m.Message.countDocuments({ accountId: user.accountId, campaignId: id, status: { $in: ["sent", "delivered"] } });
		assert.equal(sent, 50, "a batch published before the end sends nothing more");
	});

	test("with a recheck, a hold only shows on the admin page until it's read again: enough opens let it go on, too few stay for the review queue", async () => {
		standIn({ hold: "send", reason: "Gmail opened 7.3% of its first 300 emails (under 10.0%)" });
		let release = true;
		const rechecks = [];
		Object.assign(m.siteExtensions.sendCheck, {
			holdRecheckMinutes: 360,
			recheckHold: async (args) => {
				rechecks.push(args);
				return { release, reason: release ? "18.0% within 6 hours" : "7.7% within 6 hours" };
			},
		});
		const user = await customer("rechecked-send@example.com", { gmail: 100 });
		const id = await draft(user);
		const { check } = await send(user, id);
		const before = { emails: platformEmails.length, telegram: telegramMessages.length, jobs: published.length };
		assert.deepEqual(await withEnv(TELEGRAM, () => runCheck(user, id, check)), { hold: "send", pauseGmail: false, checkAt: null });
		assert.equal(telegramMessages.length, before.telegram, "no Telegram");
		assert.deepEqual(emailsSince(before.emails, "admin@example.com"), [], "nor an email");
		assert.equal(emailsSince(before.emails, "rechecked-send@example.com")[0].subject, "[MailCheap] An issue is in review", "its owner hears of it as before");
		const waiting = await m.Alert.findOne({ accountId: null, key: `send-review-waiting:${id}` }).lean();
		assert.match(waiting.occurrences.at(-1).detail, /\(under 10\.0%\)\. It's read again at \d\d:\d\d UTC/);
		const [recheck] = jobsTo(published.slice(before.jobs), "recheck-hold");
		near(recheck.notBefore * 1000, Date.now() + 360 * MINUTE_MS, "six hours later");
		assert.deepEqual(recheck.body, { accountId: String(user.accountId), campaignId: id });

		assert.deepEqual(await withEnv(TELEGRAM, () => post(m.recheckRoute, recheck)), { released: true });
		assert.deepEqual([rechecks[0].check, String(rechecks[0].campaign._id)], ["send", id]);
		const released = await loadCampaign(user, id);
		assert.deepEqual([released.status, released.pauseCode], ["sending", undefined]);
		assert.ok(released.sendCheck.releasedAt, "what it sent until now isn't judged again");
		const wentOn = await m.Alert.findOne({ accountId: null, key: `send-review-released:${id}` }).lean();
		assert.match(wentOn.occurrences.at(-1).detail, /read again, 18\.0% within 6 hours/);
		assert.equal(telegramMessages.length, before.telegram, "still nothing on Telegram");
		assert.deepEqual(await post(m.recheckRoute, recheck), { skipped: "nothing waits" }, "once is enough");

		release = false;
		const other = await customer("rechecked-held@example.com", { gmail: 100 });
		const otherId = await draft(other);
		const sent = await send(other, otherId);
		const from = published.length;
		await runCheck(other, otherId, sent.check);
		const [job] = jobsTo(published.slice(from), "recheck-hold");
		const later = { emails: platformEmails.length, telegram: telegramMessages.length };
		assert.deepEqual(await withEnv(TELEGRAM, () => post(m.recheckRoute, job)), { released: false });
		assert.equal((await loadCampaign(other, otherId)).pauseCode, "send_review", "it still waits");
		assert.equal(telegramMessages.length, later.telegram, "still the review queue, not Telegram");
		assert.deepEqual(emailsSince(later.emails, "admin@example.com"), [], "nor an email");
		const stayed = await m.Alert.findOne({ accountId: null, key: `send-review:${otherId}` }).lean();
		assert.match(stayed.occurrences.at(-1).detail, /Gmail opened 7\.3% of its first 300 emails \(under 10\.0%\)\. Read again, 7\.7% within 6 hours/);
	});

	test("an account a recheck finds opening enough has all its sends go on, and its owner hears it's back on", async () => {
		standIn({ hold: "account", reason: "Gmail opened 11.7% of the account's first 300 emails (under 15.0%)" });
		Object.assign(m.siteExtensions.sendCheck, { holdRecheckMinutes: 360, recheckHold: async () => ({ release: true, reason: "16.0% within 6 hours" }) });
		const user = await customer("rechecked-account@example.com", { gmail: 100 });
		const id = await draft(user);
		const { check } = await send(user, id);
		const from = published.length;
		await runCheck(user, id, check);
		assert.equal((await loadAccount(user)).sendingHold.check, "account");
		const [recheck] = jobsTo(published.slice(from), "recheck-hold");
		const before = platformEmails.length;
		assert.deepEqual(await post(m.recheckRoute, recheck), { released: true });
		const account = await loadAccount(user);
		assert.equal(account.sendingHold, undefined);
		assert.ok(account.holdReleasedAt);
		assert.equal((await loadCampaign(user, id)).status, "sending");
		assert.equal(emailsSince(before, "rechecked-account@example.com")[0].subject, "[MailCheap] Your sending is back on");
		assert.ok(await m.Alert.exists({ accountId: null, key: `account-review-released:${user.accountId}` }));
	});

	test("that holds a send has its Gmail readers wait for the next day, from half of what it sent: let go on that day, other inboxes get the rest at once", async () => {
		standIn({ hold: "send", reason: "Its first Gmail readers opened few of its emails" });
		const user = await customer("held-gmail@example.com", { gmail: 150, others: 60 });
		const id = await draft(user);
		const { batches, check } = await send(user, id);
		const providerOf = async ({ body }) => (await m.Message.findOne({ accountId: user.accountId, _id: body.messageIds[0] }).lean()).provider;
		await runBatches([batches[(await Promise.all(batches.map(providerOf))).indexOf("gmail")]]);
		assert.deepEqual(await runCheck(user, id, check), { hold: "send", pauseGmail: false, checkAt: null });
		const { tomorrow } = await daysOf(user);
		const { sendingDomain } = await m.Newsletter.findOne({ accountId: user.accountId, _id: user.newsletterId }).lean();
		const domain = await m.SenderDomain.findOne({ accountId: user.accountId, domain: sendingDomain }).lean();
		assert.deepEqual([domain.restartAt.getTime(), domain.restartCap, domain.restartWhy], [tomorrow, 200, "check"], "half of its 50, at least 200");
		const wait = await m.warmup.getGmailWait({ _id: user.accountId }, sendingDomain);
		assert.equal(wait.domain, sendingDomain);
		assert.match(wait.time, /^\d+ (minute|hour)s?$/, "what its admin page says");
		assert.equal(await m.warmup.getGmailWait({ _id: user.accountId }, sendingDomain, new Date(tomorrow + MINUTE_MS)), null, "nothing once its day came");

		const from = published.length;
		assert.deepEqual(await as(admin, () => m.admin.releaseSendHoldAction(id)), { ok: true });
		const released = jobsTo(published.slice(from), "send-batch");
		const providers = await Promise.all(released.map(providerOf));
		const others = released.filter((_, index) => providers[index] !== "gmail");
		const gmail = released.filter((_, index) => providers[index] === "gmail");
		assert.equal(others.length, 2, "its 60 readers on other inboxes");
		assert.ok(others.every(({ notBefore }) => !notBefore), "at once");
		assert.equal(gmail.length, 2, "its 100 Gmail readers left");
		assert.ok(gmail.every(({ notBefore }) => notBefore * 1000 >= tomorrow), "the next day");
		assert.equal((await loadCampaign(user, id)).status, "sending");
		const early = await post(m.sendBatchRoute, { ...gmail[0], notBefore: undefined });
		assert.equal(early.sent, 0, "a Gmail batch run early waits for its day");
	});

	test("an admin can end a send its account's hold paused too, and the hold keeps the account's other sends waiting", async () => {
		standIn({ hold: "account", reason: "Gmail opened 1.3% of the account's first 300 emails (under 15.0%)" });
		const user = await customer("ended-account-send@example.com", { gmail: 100 });
		const id = await draft(user);
		const { batches, check } = await send(user, id);
		await runBatches(batches.slice(0, 1));
		await runCheck(user, id, check);
		assert.equal((await loadCampaign(user, id)).pauseCode, "account_review");

		assert.deepEqual(await as(admin, () => m.admin.endSendHoldAction(id)), { ok: true, skipped: 50 });
		const ended = await loadCampaign(user, id);
		assert.deepEqual([ended.status, ended.pauseCode], ["sent", undefined]);
		assert.ok((await loadAccount(user)).sendingHold?.at, "until an admin lets the account's sends go on");
	});

	test("that holds the account pauses its sends and the ones it starts, until an admin lets them all go on", async () => {
		standIn({ hold: "account", reason: "The account's first readers opened few of its emails" });
		const user = await customer("held-account@example.com", { gmail: 100 });
		const first = await draft(user, "First");
		const second = await draft(user, "Second");
		const { check } = await send(user, first);
		const other = await send(user, second);
		const before = platformEmails.length;
		assert.deepEqual(await runCheck(user, first, check), { hold: "account", pauseGmail: false, checkAt: null });
		const account = await loadAccount(user);
		assert.equal(account.sendingHold.reason, "The account's first readers opened few of its emails");
		for (const id of [first, second]) assert.deepEqual([(await loadCampaign(user, id)).status, (await loadCampaign(user, id)).pauseCode], ["paused", "account_review"]);
		const [toOwner] = emailsSince(before, "held-account@example.com");
		assert.equal(toOwner.subject, "[MailCheap] Your sending is in review");
		assert.match(toOwner.text, /your issues and automations go on as soon as it's approved\. Welcome and confirmation emails keep going out meanwhile, and so do automation emails to people who just signed up on your forms\./);
		assert.doesNotMatch(toOwner.text, /opened few/);
		assert.ok(await m.Alert.exists({ accountId: null, key: `account-review:${user.accountId}` }), "on the admin page, not emailed");
		const { sendingDomain } = await m.Newsletter.findOne({ accountId: user.accountId, _id: user.newsletterId }).lean();
		const domain = await m.SenderDomain.findOne({ accountId: user.accountId, domain: sendingDomain }).lean();
		assert.deepEqual([domain.restartAt.getTime(), domain.restartWhy], [(await daysOf(user)).tomorrow, "check"], "its Gmail readers wait for the next day");
		assert.deepEqual(await runCheck(user, second, other.check), { skipped: "the account can't send" });

		const third = await draft(user, "Third");
		assert.deepEqual(await as(user, () => m.campaigns.sendCampaign(third, {})), { ok: true, held: true }, "a send it starts waits too");
		assert.equal((await loadCampaign(user, third)).pauseCode, "account_review");
		assert.match((await as(user, () => m.campaigns.resumeCampaign(first))).error, /^In review: a person at MailCheap takes a look before your next emails go out/);

		await catchNotFound(as(user, () => m.admin.releaseAccountHoldAction(String(user.accountId))));
		const released = platformEmails.length;
		assert.deepEqual(await as(admin, () => m.admin.releaseAccountHoldAction(String(user.accountId))), { ok: true, resumed: 3 });
		for (const id of [first, second, third]) assert.equal((await loadCampaign(user, id)).status, "sending");
		const after = await loadAccount(user);
		assert.equal(after.sendingHold, undefined);
		assert.ok(after.holdReleasedAt);
		assert.equal(emailsSince(released, "held-account@example.com")[0].subject, "[MailCheap] Your sending is back on");
		assert.deepEqual(await as(admin, () => m.admin.releaseAccountHoldAction(String(user.accountId))), { error: "Nothing waits for a review here" });
		const cleared = await m.SenderDomain.findOne({ accountId: user.accountId, domain: sendingDomain }).lean();
		assert.equal(cleared.restartAt, undefined, "clean rates: the opens check's Gmail restart is cleared");
		assert.equal(cleared.restartCap, undefined);
		assert.equal(cleared.restartWhy, undefined);
	});

	test("releasing an account hold keeps the Gmail restart when bounce, complaint or refusal rates aren't clean", async () => {
		standIn({ hold: "account", reason: "The account's first readers opened few of its emails" });
		const user = await customer("held-unclean@example.com", { gmail: 100 });
		const id = await draft(user);
		const { check } = await send(user, id);
		await runCheck(user, id, check);
		const { sendingDomain } = await m.Newsletter.findOne({ accountId: user.accountId, _id: user.newsletterId }).lean();
		const before = await m.SenderDomain.findOne({ accountId: user.accountId, domain: sendingDomain }).lean();
		assert.equal(before.restartWhy, "check");
		const sentAt = new Date();
		await m.Message.insertMany(
			Array.from({ length: 100 }, (_, index) => ({
				accountId: user.accountId,
				newsletterId: user.newsletterId,
				campaignId: new mongoose.Types.ObjectId(),
				contactId: new mongoose.Types.ObjectId(),
				kind: "campaign",
				provider: "gmail",
				email: `unclean-${index}@example.com`,
				status: "bounced",
				sentAt,
				...(index < 20 ? { bouncedAt: sentAt } : {}),
			}))
		);
		assert.deepEqual(await as(admin, () => m.admin.releaseAccountHoldAction(String(user.accountId))), { ok: true, resumed: 1 });
		const after = await m.SenderDomain.findOne({ accountId: user.accountId, domain: sendingDomain }).lean();
		assert.deepEqual(
			[after.restartAt?.getTime(), after.restartCap, after.restartWhy],
			[before.restartAt.getTime(), before.restartCap, "check"],
			"unclean bounce rate keeps the low Gmail restart"
		);
	});

	test("never holds an account an admin trusts, which lets what waits go on, and only an admin trusts it or stops", async () => {
		standIn({ hold: "account", reason: "The account's first readers opened few of its emails" });
		const user = await customer("trusted-sends@example.com", { gmail: 100 });
		const accountId = String(user.accountId);
		const first = await draft(user, "First");
		const { check } = await send(user, first);
		assert.deepEqual(await runCheck(user, first, check), { hold: "account", pauseGmail: false, checkAt: null });

		await catchNotFound(as(user, () => m.admin.trustAccountAction(accountId)));
		assert.deepEqual(await as(admin, () => m.admin.trustAccountAction("not-an-id")), { error: "Account not found" });
		assert.deepEqual(await as(admin, () => m.admin.trustAccountAction({ $ne: null })), { error: "Account not found" });
		assert.deepEqual(await as(admin, () => m.admin.trustAccountAction(String(new mongoose.Types.ObjectId()))), { error: "Account not found" });
		assert.deepEqual(await as(admin, () => m.admin.trustAccountAction(accountId)), { ok: true, resumed: 1 }, "what waited goes on");
		const trusted = await loadAccount(user);
		assert.deepEqual([trusted.sendingTrust.by, trusted.sendingHold], ["admin@example.com", undefined]);
		assert.equal((await loadCampaign(user, first)).status, "sending");
		assert.deepEqual(await as(admin, () => m.admin.trustAccountAction(accountId)), { error: "Already trusted" });

		const later = new Date(Date.now() + 30 * MINUTE_MS);
		for (const hold of ["account", "send"]) {
			standIn({ hold, reason: "Its readers opened few of its emails", checkAt: later });
			const id = await draft(user, `Trusted, held as an ${hold}`);
			const { check: next } = await send(user, id);
			const before = platformEmails.length;
			assert.deepEqual(await runCheck(user, id, next), { hold: null, pauseGmail: false, checkAt: later.toISOString() }, "and it reads the send again");
			assert.equal((await loadCampaign(user, id)).status, "sending");
			assert.equal(emailsSince(before, "admin@example.com").length, 0, `nothing waits for an admin (${hold})`);
		}

		await catchNotFound(as(user, () => m.admin.stopTrustingAccountAction(accountId)));
		assert.deepEqual(await as(admin, () => m.admin.stopTrustingAccountAction(accountId)), { ok: true });
		assert.equal((await loadAccount(user)).sendingTrust, undefined);
		assert.deepEqual(await as(admin, () => m.admin.stopTrustingAccountAction(accountId)), { error: "It isn't trusted" });
		standIn({ hold: "send", reason: "Its readers opened few of its emails" });
		const last = await draft(user, "Checked again");
		const { check: again } = await send(user, last);
		assert.deepEqual(await runCheck(user, last, again), { hold: "send", pauseGmail: false, checkAt: null });
		assert.equal((await loadCampaign(user, last)).pauseCode, "send_review");
	});

	test("that finds its first readers barely opening goes on to its readers only: the others get the last-chance email, and nothing waits for an admin", async () => {
		standIn({ hold: "send", reason: "Its first Gmail readers opened few of its emails" });
		const user = await customer("readers-only@example.com", { gmail: 60, cold: { gmail: 40, others: 60 } });
		const id = await draft(user, "Spring issue");
		const { batches, check } = await send(user, id);
		const kinds = async (campaignId) =>
			Object.fromEntries((await m.Message.aggregate([{ $match: { accountId: user.accountId, campaignId: new mongoose.Types.ObjectId(campaignId) } }, { $group: { _id: "$kind", count: { $sum: 1 } } }])).map(({ _id, count }) => [_id, count]));
		assert.deepEqual(await kinds(id), { campaign: 160 }, "everyone gets the issue as it starts");

		const before = { emails: platformEmails.length, telegram: telegramMessages.length, jobs: published.length };
		assert.deepEqual(await withEnv(TELEGRAM, () => runCheck(user, id, check)), { hold: null, readersOnly: true, pauseGmail: false, checkAt: null });
		const narrowed = await loadCampaign(user, id);
		assert.deepEqual([narrowed.status, narrowed.pauseCode], ["sending", undefined]);
		assert.ok(narrowed.sendCheck.readersOnlyAt && narrowed.sendCheck.releasedAt, "what it sent until now isn't judged again");
		assert.deepEqual(await kinds(id), { campaign: 60, "last-chance": 100 });
		const lastChance = await m.Message.find({ accountId: user.accountId, campaignId: id, kind: "last-chance" }).lean();
		assert.ok(lastChance.every(({ email }) => /cold/.test(email)), "only the ones who never opened");
		assert.ok((await m.Newsletter.findOne({ accountId: user.accountId, _id: user.newsletterId }).lean()).readersOnlyAt);

		const { tomorrow } = await daysOf(user);
		const providerOf = async ({ body }) => (await m.Message.findOne({ accountId: user.accountId, _id: body.messageIds[0] }).lean()).provider;
		const republished = jobsTo(published.slice(before.jobs), "send-batch");
		const providers = await Promise.all(republished.map(providerOf));
		const others = republished.filter((_, index) => providers[index] !== "gmail");
		assert.ok(others.length > 0 && others.every(({ notBefore }) => !notBefore), "other inboxes at once");
		assert.ok(republished.filter((_, index) => providers[index] === "gmail").every(({ notBefore }) => notBefore * 1000 >= tomorrow), "Gmail the next day");

		const notification = await m.Notification.findOne({ accountId: user.accountId, key: `readers-only:${id}` }).lean();
		assert.deepEqual([notification.kind, notification.title, notification.path], ["readers-only", "Your issue goes on to your readers", `/campaigns/${id}`]);
		assert.match(notification.body, /^“Spring issue” goes on to the people who read your emails\. The 100 people who haven't opened one yet get your last-chance email instead: a click on it keeps them\.$/);
		assert.doesNotMatch(notification.body, /opened few/, "never why");
		assert.deepEqual(emailsSince(before.emails, "readers-only@example.com"), [], "the bell tells its owner");
		const alert = await m.Alert.findOne({ accountId: null, key: `readers-only:${id}` }).lean();
		assert.match(alert.occurrences.at(-1).detail, /Its first Gmail readers opened few of its emails\. 100 of the emails it had left became the last-chance email\.$/);
		assert.deepEqual(emailsSince(before.emails, "admin@example.com"), [], "the admins only see it on the admin page");
		assert.equal(telegramMessages.length, before.telegram);

		const sentFrom = sesEmails.length;
		await runBatches(others);
		await runBatches(batches);
		const sent = sesEmails.slice(sentFrom);
		assert.equal(sent.length, 60, "a batch published before sends nothing twice, and Gmail waits for its day");
		assert.ok(sent.every(({ subject }) => subject === "Do you still want readers-only news?"));
		const asked = await m.Contact.countDocuments({ accountId: user.accountId, newsletterId: user.newsletterId, lastChanceAt: { $ne: null } });
		assert.equal(asked, 60);
	});

	test("that goes on to its readers only leaves out the contacts it never emailed: no last-chance email, and they stay active", async () => {
		standIn({ hold: "send", reason: "Its first Gmail readers opened few of its emails" });
		const user = await customer("readers-left-out@example.com", { gmail: 60, cold: { others: 40 }, never: { gmail: 20, others: 30 } });
		const id = await draft(user, "Spring issue");
		const { batches, check } = await send(user, id);
		assert.equal((await loadCampaign(user, id)).stats.recipients, 150);

		const before = { jobs: published.length };
		assert.equal((await runCheck(user, id, check)).readersOnly, true);
		const messages = await m.Message.find({ accountId: user.accountId, campaignId: id }).lean();
		const leftOut = messages.filter(({ status }) => status === "skipped");
		assert.equal(leftOut.length, 50);
		assert.ok(leftOut.every(({ email, kind }) => /never/.test(email) && kind === "campaign"));
		assert.ok(messages.filter(({ kind }) => kind === "last-chance").every(({ email }) => /^cold/.test(email)));
		const campaign = await loadCampaign(user, id);
		assert.deepEqual([campaign.stats.recipients, campaign.lastChance.recipients, campaign.lastChance.dormant], [60, 40, 0]);
		const status = async (pattern) =>
			(await m.Contact.find({ accountId: user.accountId, newsletterId: user.newsletterId, email: pattern }).lean()).map((contact) => [contact.status, contact.lastChanceAt ?? null]);
		assert.deepEqual(new Set((await status(/never/)).map(String)), new Set([String(["active", null])]));
		assert.equal((await status(/never/)).length, 50);
		assert.deepEqual(new Set((await status(/^cold/)).map(([value]) => value)), new Set(["active"]));

		const notification = await m.Notification.findOne({ accountId: user.accountId, key: `readers-only:${id}` }).lean();
		assert.equal(
			notification.body,
			"“Spring issue” goes on to the people who read your emails. The 40 people who haven't opened one yet get your last-chance email instead: a click on it keeps them. The 50 people you've never emailed are left out of this one."
		);
		const alert = await m.Alert.findOne({ accountId: null, key: `readers-only:${id}` }).lean();
		assert.match(alert.occurrences.at(-1).detail, /40 of the emails it had left became the last-chance email, and 50 to contacts it never emailed were left out\.$/);

		const sentFrom = sesEmails.length;
		await runBatches(jobsTo(published.slice(before.jobs), "send-batch"));
		await runBatches(batches);
		const sent = sesEmails.slice(sentFrom);
		assert.equal(sent.length, 40, "the last-chance emails, and Gmail readers wait for their day");
		assert.ok(sent.every(({ to }) => /^cold/.test([to].flat()[0])), "nothing to the contacts it never emailed");
	});

	test("that leaves nothing to send once it goes on to its readers only marks the send as sent, then and at a later check", async () => {
		standIn({ hold: "send", reason: "Its first Gmail readers opened few of its emails" });
		const user = await customer("readers-only-done@example.com", { gmail: 20, never: { gmail: 30 } });
		const id = await draft(user, "Last issue");
		const { check } = await send(user, id);
		const readers = { accountId: user.accountId, campaignId: id, email: { $not: /never/ } };
		await m.Message.updateMany(readers, { $set: { status: "delivered", sentAt: new Date(), deliveredAt: new Date() } });
		await m.Campaign.updateOne({ accountId: user.accountId, _id: id }, { $set: { "stats.sent": 20, "stats.delivered": 20 } });

		assert.equal((await runCheck(user, id, check)).readersOnly, true);
		const done = await loadCampaign(user, id);
		assert.deepEqual([done.status, done.stats.recipients], ["sent", 20], "the 30 it never emailed left out, nothing waits");
		assert.ok(done.finishedAt);
		const notification = await m.Notification.findOne({ accountId: user.accountId, key: `campaign-sent:${id}` }).lean();
		assert.equal(notification?.body, "“Last issue” went out to 20 contacts.", "its owner hears it's sent");

		await m.Campaign.updateOne({ accountId: user.accountId, _id: id }, { $set: { status: "sending" }, $unset: { finishedAt: 1 } });
		standIn({});
		await runCheck(user, id, check);
		assert.equal((await loadCampaign(user, id)).status, "sent", "one left sending before is settled at its next check");
	});

	test("goes on to its readers once a send, and once a newsletter in 30 days: after that, what its readers barely open waits for an admin", async () => {
		standIn({ hold: "send", reason: "Its first readers opened few of its emails" });
		const user = await customer("readers-only-once@example.com", { gmail: 60, cold: { others: 60 } });
		const first = await draft(user, "First");
		const sent = await send(user, first);
		assert.equal((await runCheck(user, first, sent.check)).readersOnly, true);
		assert.deepEqual(await runCheck(user, first, sent.check), { hold: "send", pauseGmail: false, checkAt: null }, "the same send again");
		assert.equal((await loadCampaign(user, first)).pauseCode, "send_review");

		const second = await draft(user, "Second");
		const next = await send(user, second);
		const kinds = await m.Message.find({ accountId: user.accountId, campaignId: second }).lean();
		assert.deepEqual([kinds.filter(({ kind }) => kind === "campaign").length, kinds.filter(({ kind }) => kind === "last-chance").length], [60, 60], "its readers, and the others the last-chance email");
		assert.deepEqual(await runCheck(user, second, next.check), { hold: "send", pauseGmail: false, checkAt: null }, "its readers barely open it either");
		assert.equal((await loadCampaign(user, second)).pauseCode, "send_review");

		await m.Newsletter.updateOne({ accountId: user.accountId, _id: user.newsletterId }, { $set: { readersOnlyAt: new Date(Date.now() - 31 * DAY_MS) } });
		const mailedAt = new Date(Date.now() - 3 * DAY_MS);
		await m.Contact.insertMany(
			Array.from({ length: 20 }, (_, index) => ({
				accountId: user.accountId,
				newsletterId: user.newsletterId,
				email: `later${index}@readers-only-once.example.org`,
				status: "active",
				lastSentAt: mailedAt,
				lastIssueAt: mailedAt,
			}))
		);
		const third = await draft(user, "Third");
		const later = await send(user, third);
		assert.equal((await runCheck(user, third, later.check)).readersOnly, true, "a month later");
	});

	test("that finds a send already out barely opened has the newsletter's next issue go to its readers only", async () => {
		standIn({ hold: "account", reason: "The account's first readers opened few of its emails" });
		const user = await customer("readers-next@example.com", { gmail: 60, cold: { others: 40 } });
		const id = await draft(user);
		const { batches, check } = await send(user, id);
		await runBatches(batches);
		assert.equal((await loadCampaign(user, id)).status, "sent");

		assert.deepEqual(await runCheck(user, id, check), { hold: null, readersOnly: true, pauseGmail: false, checkAt: null });
		const account = await loadAccount(user);
		assert.equal(account.sendingHold, undefined);
		assert.ok(account.holdReleasedAt, "what the account sent until now isn't judged again");
		const notification = await m.Notification.findOne({ accountId: user.accountId, key: `readers-only:${id}` }).lean();
		assert.equal(notification.title, "Your next issue goes to your readers");
		assert.equal(notification.body, "The 40 people “Issue” reached who haven't opened one of your emails yet get your last-chance email instead: a click on it keeps them.");
		assert.equal(notification.path, `/newsletters/${user.newsletterId}?next=%2Fnewsletters%2Fcleanup`);

		const next = await draft(user, "Next");
		await send(user, next);
		const messages = await m.Message.find({ accountId: user.accountId, campaignId: next }).lean();
		assert.deepEqual(
			[messages.filter(({ kind }) => kind === "campaign").length, messages.filter(({ kind }) => kind === "last-chance").length],
			[60, 40]
		);
		assert.ok(messages.filter(({ kind }) => kind === "last-chance").every(({ email }) => /^cold/.test(email)));
	});

	test("that finds a send already out barely opened leaves the contacts it never emailed active, new to the next issue", async () => {
		standIn({ hold: "account", reason: "The account's first readers opened few of its emails" });
		const user = await customer("readers-next-never@example.com", { gmail: 60, cold: { others: 40 } });
		const id = await draft(user);
		const { batches, check } = await send(user, id);
		await runBatches(batches);
		await m.Contact.insertMany(
			Array.from({ length: 30 }, (_, index) => ({
				accountId: user.accountId,
				newsletterId: user.newsletterId,
				email: `never${index}@readers-next-never.example.org`,
				status: "active",
				subscribedAt: new Date(Date.now() - DAY_MS),
			}))
		);

		assert.equal((await runCheck(user, id, check)).readersOnly, true);
		const notification = await m.Notification.findOne({ accountId: user.accountId, key: `readers-only:${id}` }).lean();
		assert.equal(
			notification.body,
			"The 40 people “Issue” reached who haven't opened one of your emails yet get your last-chance email instead: a click on it keeps them."
		);
		const alert = await m.Alert.findOne({ accountId: null, key: `readers-only:${id}` }).lean();
		assert.match(alert.occurrences.at(-1).detail, /It was out: the 40 it reached who aren't readers get the last-chance email at their next issue\.$/);

		const next = await draft(user, "Next");
		await send(user, next);
		const messages = await m.Message.find({ accountId: user.accountId, campaignId: next }).lean();
		assert.deepEqual(
			[messages.filter(({ kind }) => kind === "campaign").length, messages.filter(({ kind }) => kind === "last-chance").length],
			[90, 40]
		);
		assert.ok(messages.filter(({ email }) => /^never/.test(email)).every(({ kind }) => kind === "campaign"), "the issue, as to anyone new");
		const never = await m.Contact.find({ accountId: user.accountId, email: /^never/ }).lean();
		assert.deepEqual([never.length, never.every(({ status, lastChanceAt }) => status === "active" && !lastChanceAt)], [30, true]);
	});

	test("that goes on to its readers only asks the people it reached: another segment's next issue goes out as usual", async () => {
		standIn({ hold: "send", reason: "Its first Gmail readers opened few of its emails" });
		const user = await customer("readers-reached@example.com", { gmail: 60, cold: { others: 40 } });
		const id = await draft(user, "Sign-ups");
		const { check } = await send(user, id);
		const mailedAt = new Date(Date.now() - 3 * DAY_MS);
		await m.Contact.insertMany(
			Array.from({ length: 25 }, (_, index) => ({
				accountId: user.accountId,
				newsletterId: user.newsletterId,
				email: `buyer${index}@readers-reached.example.org`,
				status: "active",
				subscribedAt: new Date(Date.now() - 20 * DAY_MS),
				ignoredIssues: 1,
				lastSentAt: mailedAt,
				lastIssueAt: mailedAt,
			}))
		);

		assert.equal((await runCheck(user, id, check)).readersOnly, true);
		const notification = await m.Notification.findOne({ accountId: user.accountId, key: `readers-only:${id}` }).lean();
		assert.match(notification.body, /The 40 people who haven't opened one yet get your last-chance email instead/);
		const contacts = await m.Contact.find({ accountId: user.accountId, newsletterId: user.newsletterId }).lean();
		assert.ok(contacts.filter(({ email }) => /^cold/.test(email)).every(({ readersOnlyAt }) => readersOnlyAt), "it reached them");
		assert.ok(contacts.filter(({ email }) => /^buyer/.test(email)).every(({ readersOnlyAt }) => !readersOnlyAt), "it never went to them");

		const next = await draft(user, "Offer");
		await send(user, next);
		const messages = await m.Message.find({ accountId: user.accountId, campaignId: next }).lean();
		const byKind = (kind) => messages.filter((message) => message.kind === kind);
		assert.deepEqual([byKind("campaign").length, byKind("last-chance").length], [85, 40]);
		assert.ok(byKind("last-chance").every(({ email }) => /^cold/.test(email)));
		assert.equal(byKind("campaign").filter(({ email }) => /^buyer/.test(email)).length, 25, "the offer, not the last-chance email");
	});

	test("that finds Gmail taking it badly sends its other Gmail readers the next day, from half of what it sent", async () => {
		const next = new Date(Date.now() + 30 * MINUTE_MS);
		standIn({ pauseGmail: true, reason: "Its latest Gmail readers opened far fewer", checkAt: next });
		const user = await customer("gmail-tomorrow@example.com", { gmail: 150 });
		const id = await draft(user);
		const { batches, check } = await send(user, id);
		await runBatches(batches.slice(0, 1));
		const emailsBefore = platformEmails.length;
		const from = published.length;
		assert.deepEqual(await runCheck(user, id, check), { hold: null, pauseGmail: true, checkAt: next.toISOString() });
		const { tomorrow } = await daysOf(user);
		const newsletter = await m.Newsletter.findOne({ accountId: user.accountId, _id: user.newsletterId }).lean();
		const domain = await m.SenderDomain.findOne({ accountId: user.accountId, domain: newsletter.sendingDomain }).lean();
		assert.deepEqual([domain.restartAt.getTime(), domain.restartCap, domain.restartWhy], [tomorrow, 200, "check"], "half of its 50, at least 200");
		const republished = jobsTo(published.slice(from), "send-batch");
		assert.equal(republished.length, 2, "its 100 Gmail readers left");
		assert.ok(republished.every(({ notBefore }) => notBefore * 1000 >= tomorrow));
		assert.equal((await loadCampaign(user, id)).status, "sending");
		assert.ok(await m.Alert.exists({ accountId: null, key: `gmail-tomorrow:${id}` }), "the admin page shows it");
		assert.equal(emailsSince(emailsBefore, "admin@example.com").length, 0, "MailCheap handles it");
		const [again] = jobsTo(published.slice(from), "check-send");
		near(again.notBefore * 1000, next.getTime(), "and it reads the send again");
		const early = await post(m.sendBatchRoute, { ...batches[1], notBefore: undefined });
		assert.equal(early.sent, 0, "a batch published before waits for its day");
	});

	test("that sends Gmail readers the next day starts them at its restart, at the day's cap, and says when the last goes", async () => {
		standIn({ pauseGmail: true, reason: "Its latest Gmail readers opened far fewer" });
		const user = await customer("gmail-restart-pace@example.com", { gmail: 500 });
		const id = await draft(user);
		const { batches, check } = await send(user, id);
		await runBatches(batches.slice(0, 1));
		const from = published.length;
		assert.equal((await runCheck(user, id, check)).pauseGmail, true);

		const { dayStart, tomorrow } = await daysOf(user);
		const republished = jobsTo(published.slice(from), "send-batch");
		near(Math.min(...republished.map(({ notBefore }) => notBefore * 1000)), tomorrow, "its own emails don't wait behind themselves");
		const waiting = await m.Message.find({ accountId: user.accountId, campaignId: id, provider: "gmail", status: "queued" }).lean();
		const onDay = (day) => waiting.filter(({ sendAfter }) => getDayStart(sendAfter, dayStart).getTime() === tomorrow + day * DAY_MS).length;
		assert.deepEqual([waiting.length, onDay(0), onDay(1)], [450, 200, 250], "200 the first day, twice that the next");
		// The 450th at the 250th place of the second day, 1,000 an hour.
		near((await loadCampaign(user, id)).sendingUntil?.getTime(), tomorrow + DAY_MS + 249 * 3600, "when its last Gmail email goes");
	});

	test("that sends Gmail readers the next day has the account's other sends from the domain wait for the restart too", async () => {
		standIn({ pauseGmail: true, reason: "Its latest Gmail readers opened far fewer" });
		const user = await customer("gmail-restart-line@example.com", { gmail: 100 });
		const first = await draft(user, "First");
		await send(user, first);
		const second = await draft(user, "Second");
		const { check } = await send(user, second);
		assert.equal((await runCheck(user, second, check)).pauseGmail, true);

		const { tomorrow } = await daysOf(user);
		const waiting = await m.Message.find({ accountId: user.accountId, provider: "gmail", status: "queued" }).lean();
		const timesOf = (id) => waiting.filter(({ campaignId }) => String(campaignId) === id).map(({ sendAfter }) => sendAfter?.getTime() ?? 0);
		assert.deepEqual([timesOf(first).length, timesOf(second).length], [100, 100]);
		near(Math.min(...timesOf(first)), tomorrow, "the other send's Gmail emails wait for the restart");
		assert.ok(Math.max(...timesOf(first)) <= Math.min(...timesOf(second)), "and keep their place before this one's");
		assert.ok(Math.max(...timesOf(second)) < tomorrow + DAY_MS, "both within the restart's 200");
	});

	test("that goes on to its readers only starts their Gmail emails at the next day's restart", async () => {
		standIn({ hold: "send", reason: "Its first Gmail readers opened few of its emails" });
		const user = await customer("readers-only-pace@example.com", { gmail: 60, cold: { gmail: 40 } });
		const id = await draft(user);
		const { check } = await send(user, id);
		const from = published.length;
		assert.equal((await runCheck(user, id, check)).readersOnly, true);

		const { tomorrow } = await daysOf(user);
		const republished = jobsTo(published.slice(from), "send-batch");
		assert.equal(republished.length, 2, "its 100 Gmail emails");
		near(Math.min(...republished.map(({ notBefore }) => notBefore * 1000)), tomorrow, "its own emails don't wait behind themselves");
	});

	test("runs again until there's nothing left to read, and only the latest one published runs", async () => {
		const later = new Date(Date.now() + 30 * MINUTE_MS);
		standIn({ checkAt: later });
		const user = await customer("checked-again@example.com", { gmail: 60 });
		const id = await draft(user);
		const { check } = await send(user, id);
		const from = published.length;
		assert.deepEqual(await runCheck(user, id, check), { hold: null, pauseGmail: false, checkAt: later.toISOString() });
		const [next] = jobsTo(published.slice(from), "check-send");
		near(next.notBefore * 1000, later.getTime());
		assert.deepEqual(await post(m.checkRoute, check), { skipped: "another check runs" }, "a job delivered twice");

		standIn({ checkAt: null });
		assert.deepEqual(await runCheck(user, id, next), { hold: null, pauseGmail: false, checkAt: null });
		assert.equal((await loadCampaign(user, id)).sendCheck.checkAt, undefined);
		assert.deepEqual(await post(m.checkRoute, next), { skipped: "another check runs" });
		assert.deepEqual(await post(m.checkRoute, { ...next, body: { accountId: "nope", campaignId: id } }), { skipped: "invalid job" });
	});

	test("doesn't run without MailCheap Cloud's: nothing is published, and a job does nothing", async () => {
		m.siteExtensions.sendCheck = null;
		const user = await customer("no-check@example.com", { gmail: 60 });
		const id = await draft(user);
		const { check } = await send(user, id);
		assert.equal(check, undefined);
		assert.deepEqual(await m.sending.checkSend({ accountId: String(user.accountId), campaignId: id }), { skipped: "no check" });
	});
});

test("a send goes out from who it was from as it started, whatever the newsletter's settings say after", async () => {
	m.siteExtensions.sendCheck = null;
	const user = await customer("frozen-sender@example.com", { others: 60 });
	const fromEmail = (await m.Newsletter.findOne({ accountId: user.accountId, _id: user.newsletterId }).lean()).fromEmail;
	await m.Newsletter.updateOne({ accountId: user.accountId, _id: user.newsletterId }, { $set: { fromName: "Ada Lovelace", replyTo: "ada@example.org" } });
	// Replies go to an issue's author first: this one has no address.
	await m.Author.updateMany({ accountId: user.accountId, newsletterId: user.newsletterId }, { $unset: { email: 1 } });
	const id = await draft(user);
	const { batches } = await send(user, id);
	assert.deepEqual((await loadCampaign(user, id)).sentFrom, { name: "frozen-sender news", fromName: "Ada Lovelace", fromEmail, replyTo: "ada@example.org" });
	await runBatches(batches.slice(0, 1));
	await m.Newsletter.updateOne({ accountId: user.accountId, _id: user.newsletterId }, { $set: { name: "Renamed", fromName: "Someone Else", replyTo: "else@example.org" } });
	const from = sesEmails.length;
	await runBatches(batches.slice(1));
	const rest = sesEmails.slice(from);
	assert.equal(rest.length, 10);
	assert.ok(rest.every(({ from: sender, replyTo }) => sender === `"Ada Lovelace" <${fromEmail}>` && replyTo === "ada@example.org"), rest[0]?.from);

	const next = await draft(user, "Next");
	const { batches: nextBatches } = await send(user, next);
	const nextFrom = sesEmails.length;
	await runBatches(nextBatches.slice(0, 1));
	assert.deepEqual([sesEmails[nextFrom].from, sesEmails[nextFrom].replyTo], [`"Someone Else" <${fromEmail}>`, "else@example.org"], "the next send from who it's from now");

	// An address it started with that can't send any more: it pauses, and resumed goes on from the newsletter's.
	await m.Campaign.updateOne({ accountId: user.accountId, _id: next }, { $set: { "sentFrom.fromEmail": "news@not-theirs.example" } });
	await runBatches(nextBatches.slice(1));
	const paused = await loadCampaign(user, next);
	assert.equal(paused.status, "paused");
	assert.match(paused.pauseReason, /not-theirs\.example isn't one of your domains/);
	const from2 = published.length;
	assert.deepEqual(await as(user, () => m.campaigns.resumeCampaign(next)), { ok: true });
	assert.equal((await loadCampaign(user, next)).sentFrom.fromEmail, fromEmail);
	const resumedFrom = sesEmails.length;
	await runBatches(jobsTo(published.slice(from2), "send-batch"));
	const resumed = sesEmails.slice(resumedFrom);
	assert.ok(resumed.length > 0 && resumed.every(({ from: sender }) => sender === `"Someone Else" <${fromEmail}>`));
});

describe("new contacts", () => {
	test("count across the account: the ones its sends reached this week go first in a later send's steps, judged with them", async () => {
		m.siteExtensions.sendCheck = null;
		const user = await customer("account-wide@example.com", { others: 600, isNew: true, slug: "account-wide-first" });
		const firstNewsletter = user.newsletterId;
		const first = await draft(user, "First");
		const { batches } = await send(user, first);
		assert.equal((await loadCampaign(user, first)).firstSend, undefined, "600 go at once");
		await runBatches(batches);
		await m.Message.updateMany({ accountId: user.accountId, campaignId: first }, { $set: { status: "delivered", deliveredAt: new Date() } });

		await customer(null, { user, others: 800, isNew: true, slug: "account-wide-second" });
		const second = await draft(user, "Second");
		const from = published.length;
		assert.deepEqual(await as(user, () => m.campaigns.sendCampaign(second, {})), { ok: true });
		const campaign = await loadCampaign(user, second);
		assert.deepEqual(campaign.firstSend.steps, [400, 400], "the week's 1,400 in steps, the first 600 already out");
		assert.ok(campaign.firstSend.accountSince);
		assert.notEqual(user.newsletterId, firstNewsletter);
		const jobs = published.slice(from);
		await runBatches(jobsTo(jobs, "send-batch"));
		await m.Message.updateMany({ accountId: user.accountId, campaignId: second, status: "sent" }, { $set: { status: "delivered", deliveredAt: new Date() } });
		const [check] = await Promise.all(jobsTo(jobs, "check-first-send").map((job) => post(m.firstSendRoute, job)));
		assert.deepEqual([check.released, check.step, check.sent, check.across.sent], [400, 2, 400, 1000], "its first step judged with the 600 before it");
	});

	test("a later send still starts with a step of its own, judged on its own emails: the earlier ones' results can't make up for them", async () => {
		m.siteExtensions.sendCheck = null;
		const user = await customer("stricter-steps@example.com", { others: 1500, isNew: true, slug: "stricter-steps-first" });
		const first = await draft(user, "First");
		const from = published.length;
		assert.deepEqual(await as(user, () => m.campaigns.sendCampaign(first, {})), { ok: true });
		assert.deepEqual((await loadCampaign(user, first)).firstSend.steps, [1000, 500]);
		const delivered = (id) => m.Message.updateMany({ accountId: user.accountId, campaignId: id, status: "sent" }, { $set: { status: "delivered", deliveredAt: new Date() } });
		await runBatches(jobsTo(published.slice(from), "send-batch"));
		await delivered(first);
		const beforeSecondStep = published.length;
		assert.equal((await post(m.firstSendRoute, jobsTo(published.slice(from), "check-first-send")[0])).released, 500);
		await runBatches(jobsTo(published.slice(beforeSecondStep), "send-batch"));
		await delivered(first);

		await customer(null, { user, others: 3000, isNew: true, slug: "stricter-steps-second" });
		const second = await draft(user, "Second");
		const secondFrom = published.length;
		assert.deepEqual(await as(user, () => m.campaigns.sendCampaign(second, {})), { ok: true });
		assert.deepEqual((await loadCampaign(user, second)).firstSend.steps, [850, 1150, 1000], "its own 1,000, then 2,000, unless the account's lets fewer go");
		await runBatches(jobsTo(published.slice(secondFrom), "send-batch"));
		const bounced = await m.Message.find({ accountId: user.accountId, campaignId: second, status: "sent" }).limit(30).select({ _id: 1 }).lean();
		await m.Message.updateMany({ accountId: user.accountId, _id: { $in: bounced.map(({ _id }) => _id) } }, { $set: { status: "bounced", bouncedAt: new Date() } });
		await delivered(second);
		const checked = await post(m.firstSendRoute, jobsTo(published.slice(secondFrom), "check-first-send")[0]);
		assert.deepEqual([checked.paused, checked.sent, checked.bounced, checked.across.sent], [true, 850, 30, 2350], "3.5% of its own, 1.3% with the 1,500 before");
		assert.equal((await loadCampaign(user, second)).status, "paused");
	});

	test("a contact a form signs up is a recent form signup for 3 days, and so are its emails; one the API adds isn't", async () => {
		m.siteExtensions.sendCheck = null;
		const user = await customer("form-signups@example.com");
		const { slug } = await m.Newsletter.findOneAndUpdate({ accountId: user.accountId, _id: user.newsletterId }, { $set: { archiveEnabled: true } }).lean();
		const visitor = "visitor@form-signups.example.org";
		assert.equal((await anonymous(() => m.archive.subscribe(null, signupForm({ newsletter: slug, email: visitor })))).ok, true);
		const { key } = await as(user, () => m.apiKeys.createApiKey(null, form({ name: "Agent" })));
		const added = await callApi("POST", "/api/v1/contacts", { key, body: { email: "api@form-signups.example.org", newsletterId: user.newsletterId, consent: true } });
		assert.equal(added.status, 201, JSON.stringify(added.body));
		const contacts = await m.Contact.find({ accountId: user.accountId, newsletterId: user.newsletterId }).lean();
		assert.deepEqual(
			contacts.map(({ email, formSignupAt }) => [email, Boolean(formSignupAt)]).sort(),
			[["api@form-signups.example.org", false], [visitor, true]]
		);
		await m.Contact.updateMany({ accountId: user.accountId, newsletterId: user.newsletterId }, { $set: { status: "active" } });
		const first = await draft(user, "First");
		await send(user, first);
		const flagged = async (id) => (await m.Message.find({ accountId: user.accountId, campaignId: id, recentSignup: true }).lean()).map(({ email }) => email);
		assert.deepEqual(await flagged(first), [visitor]);
		await m.Contact.updateOne({ accountId: user.accountId, email: visitor }, { $set: { formSignupAt: new Date(Date.now() - 4 * DAY_MS) } });
		const later = await draft(user, "Later");
		await send(user, later);
		assert.deepEqual(await flagged(later), [], "past its first days");
	});

	test("only an issue makes a contact one the account emailed: a welcome email doesn't, and contacts from before are looked up", async () => {
		m.siteExtensions.sendCheck = null;
		const user = await customer("issues-only@example.com", { others: 300 });
		const lastSentAt = new Date(Date.now() - 3 * DAY_MS);
		const contact = (name, index) => ({ accountId: user.accountId, newsletterId: user.newsletterId, email: `${name}${index}@issues-only.example.org`, status: "active", lastSentAt });
		const welcomed = Array.from({ length: 1200 }, (_, index) => contact("welcomed", index));
		const legacy = await m.Contact.insertMany(Array.from({ length: 200 }, (_, index) => contact("legacy", index)));
		await m.Contact.insertMany(welcomed);
		await m.Message.insertMany(
			legacy.map(({ _id, email }) => ({
				accountId: user.accountId,
				newsletterId: user.newsletterId,
				campaignId: new mongoose.Types.ObjectId(),
				contactId: _id,
				kind: "campaign",
				email,
				status: "delivered",
				sentAt: lastSentAt,
			}))
		);
		const id = await draft(user);
		assert.deepEqual(await as(user, () => m.campaigns.sendCampaign(id, {})), { ok: true });
		assert.deepEqual((await loadCampaign(user, id)).firstSend.steps, [1000, 200], "the 1,200 who only got a welcome email");
		assert.equal(await m.Message.countDocuments({ accountId: user.accountId, campaignId: id, firstSend: true }), 1200);
	});

	test("a send in steps gone on to its readers judges the last-chance emails of its steps like its issues, and leaves out who it never emailed", async () => {
		standIn({ hold: "send", reason: "Its first readers opened few of its emails" });
		const user = await customer("steps-readers@example.com", { gmail: 60, others: 300 });
		const lastSentAt = new Date(Date.now() - 3 * DAY_MS);
		const contact = (name, index, fields = {}) => ({ accountId: user.accountId, newsletterId: user.newsletterId, email: `${name}${index}@steps-readers.example.org`, status: "active", ...fields });
		await m.Contact.insertMany([
			...Array.from({ length: 1200 }, (_, index) => contact("welcomed", index, { lastSentAt })),
			...Array.from({ length: 100 }, (_, index) => contact("never", index)),
		]);
		const id = await draft(user);
		const from = published.length;
		assert.deepEqual(await as(user, () => m.campaigns.sendCampaign(id, {})), { ok: true });
		assert.deepEqual((await loadCampaign(user, id)).firstSend.steps, [1000, 300]);
		const jobs = published.slice(from);

		assert.equal((await runCheck(user, id, jobsTo(jobs, "check-send").at(-1))).readersOnly, true);
		const held = await m.Message.find({ accountId: user.accountId, campaignId: id, status: "held" }).lean();
		assert.ok(held.length > 0 && held.every(({ kind, email }) => kind === "last-chance" && /^welcomed/.test(email)), "the welcomed wait for their step, asked");
		assert.equal(await m.Message.countDocuments({ accountId: user.accountId, campaignId: id, status: "skipped" }), 100);

		await runBatches(jobsTo(published.slice(from), "send-batch"));
		await m.Message.updateMany({ accountId: user.accountId, campaignId: id, status: "sent" }, { $set: { status: "delivered", deliveredAt: new Date() } });
		const asked = await m.Message.countDocuments({ accountId: user.accountId, campaignId: id, kind: "last-chance", firstSend: true, status: "delivered" });
		assert.ok(asked > 0);
		const checked = await post(m.firstSendRoute, jobsTo(jobs, "check-first-send")[0]);
		assert.deepEqual([checked.released, checked.sent], [held.length, asked], "its first step judged on its last-chance emails");
	});

	test("a first send whose contacts were all left out ends its steps, and the account's next first send doesn't wait for it", async () => {
		standIn({ hold: "send", reason: "Its first readers opened few of its emails" });
		const user = await customer("steps-left-out@example.com", { gmail: 60, others: 300 });
		await m.Contact.insertMany(
			Array.from({ length: 1300 }, (_, index) => ({
				accountId: user.accountId,
				newsletterId: user.newsletterId,
				email: `never${index}@steps-left-out.example.org`,
				status: "active",
			}))
		);
		const id = await draft(user);
		const from = published.length;
		assert.deepEqual(await as(user, () => m.campaigns.sendCampaign(id, {})), { ok: true });
		assert.equal((await loadCampaign(user, id)).firstSend.held, 300);
		assert.equal((await runCheck(user, id, jobsTo(published.slice(from), "check-send").at(-1))).readersOnly, true);
		const campaign = await loadCampaign(user, id);
		assert.deepEqual([campaign.firstSend.held, campaign.stats.recipients, campaign.lastChance.dormant], [0, 360, 0]);
		assert.deepEqual(await post(m.firstSendRoute, jobsTo(published.slice(from), "check-first-send")[0]), { skipped: "nothing held" });
	});
});

test("an admin starts a domain moving from another platform higher, with a note, or starts it over", async () => {
	const user = await customer("moving-domain@example.com");
	const { sendingDomain: domain } = await m.Newsletter.findOne({ accountId: user.accountId, _id: user.newsletterId }).lean();
	const accountId = String(user.accountId);
	await catchNotFound(as(user, () => m.admin.setDomainStartAction(accountId, domain, { startAt: 40_000, note: "Mine" })));
	await catchNotFound(as(user, () => m.admin.startDomainOverAction(accountId, domain)));
	assert.deepEqual(await as(admin, () => m.admin.setDomainStartAction("not-an-id", domain, { startAt: 40_000, note: "Moving" })), { error: "Account not found" });
	assert.deepEqual(await as(admin, () => m.admin.setDomainStartAction(accountId, { $ne: null }, { startAt: 40_000, note: "Moving" })), { error: "Domain not found" });
	assert.deepEqual(await as(admin, () => m.admin.setDomainStartAction(accountId, domain, { startAt: 40_000 })), { error: "Say why, for the next admin" });
	const note = "Sends 40,000 a day from another platform";
	assert.deepEqual(await as(admin, () => m.admin.setDomainStartAction(accountId, domain.toUpperCase(), { startAt: "40000", note })), { ok: true });
	const started = await m.SenderDomain.findOne({ accountId: user.accountId, domain }).lean();
	assert.deepEqual([started.startAt, started.startNote, started.startBy], [40_000, note, "admin@example.com"]);
	assert.deepEqual(await as(admin, () => m.admin.startDomainOverAction(accountId, domain)), { ok: true });
	const over = await m.SenderDomain.findOne({ accountId: user.accountId, domain }).lean();
	assert.deepEqual([over.startAt, over.startNote], [undefined, undefined]);
	assert.ok(over.resetAt);
});
