import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { getAccountSteps, getFirstSendProblem, getFirstSendSteps } from "../lib/first-send.js";
import { activate, addAuthor, as, catchRedirect, endSenderWarmup, form, jsonRequest, platformEmails, signIn, startTestApp } from "./helpers/app.mjs";
import { published } from "./stubs/qstash.mjs";

test("new contacts go 1,000 first, then 30% more, then the rest, each step within its bounds", () => {
	assert.equal(getFirstSendSteps(150), null, "small lists go at once");
	assert.equal(getFirstSendSteps(1000), null, "up to 1,000 at once");
	assert.deepEqual(getFirstSendSteps(1001), [1000, 1]);
	assert.deepEqual(getFirstSendSteps(2000), [1000, 1000], "no second step when the rest is as small");
	assert.deepEqual(getFirstSendSteps(3000), [1000, 1000, 1000], "1,000 at least each");
	assert.deepEqual(getFirstSendSteps(9335), [1000, 2801, 5534]);
	assert.deepEqual(getFirstSendSteps(50_000), [1000, 5000, 44_000]);
	assert.deepEqual(getFirstSendSteps(200_000), [1000, 5000, 194_000], "5,000 at most for the second");
});

test("counted across the account, each step lets go the fewer of the send's own steps and the account's", () => {
	assert.deepEqual(getAccountSteps(5000, 0), [1000, 1500, 2500], "nothing before: its own steps");
	assert.deepEqual(getAccountSteps(800, 600), [400, 400], "a list sent in pieces still goes in steps");
	assert.deepEqual(getAccountSteps(500, 1000), [0, 500], "a look at the earlier ones before any of its own");
	assert.deepEqual(getAccountSteps(3000, 500), [500, 1050, 1450], "the account's when they let fewer go");
	assert.deepEqual(getAccountSteps(3000, 1000), [1000, 1000, 1000], "its own when they do");
	assert.deepEqual(getAccountSteps(5000, 20_000), [0, 1000, 1500, 2500], "a sender's earlier steps passing doesn't let a later send go at once");
	assert.deepEqual(getAccountSteps(20_000, 5800), [200, 5800, 14_000], "the fewer at each step");
	assert.equal(getAccountSteps(700, 200), null, "900 in a week go at once");
	assert.equal(getAccountSteps(0, 5000), null);
});

test("new contacts over a campaign's levels stop the rest", () => {
	assert.equal(getFirstSendProblem({ sent: 240, bounced: 6 }), null, "2.5% is the pause limit");
	assert.deepEqual(getFirstSendProblem({ sent: 240, bounced: 7 }), {
		level: "pause",
		metric: "bounce",
		reason: "The first 240 new contacts had a bounce rate of 2.92% (limit 2.50%)",
	});
	assert.equal(getFirstSendProblem({ sent: 2000, complained: 2 }).level, "pause");
	assert.equal(getFirstSendProblem({ sent: 2000, complained: 1 }), null, "one complaint");
	assert.equal(getFirstSendProblem({ sent: 0 }), null);
});

describe("first sends in steps", () => {
	let app;
	let m;
	const handled = new Set();

	// Sends run until none are left; checks only once, as the ones they publish are due later.
	async function runJobs({ checks = false } = {}) {
		const results = [];
		const end = checks ? published.length : Infinity;
		for (let index = 0; index < Math.min(end, published.length); index++) {
			const job = published[index];
			const isCheck = job.url.endsWith("/api/jobs/check-first-send");
			if (handled.has(index) || isCheck !== checks) continue;
			handled.add(index);
			const route = isCheck ? m.checkRoute : m.sendBatchRoute;
			results.push({ url: job.url, notBefore: job.notBefore, result: await (await route.POST(jsonRequest(job.url, { method: "POST", body: job.body }))).json() });
		}
		return results;
	}

	const skipPublished = () => published.forEach((_, index) => handled.add(index));

	// domain: the contacts', like a mailbox provider's, whose refusals count (lib/email-event-rules.js).
	async function setup(email, { neverMailed, mailed = 0, domain = null }) {
		const user = await signIn(email);
		await activate(user, { limitOverrides: { emailsPerMonth: 100_000, subscribers: 100_000 } });
		const slug = email.split("@")[0];
		const url = await as(user, () => catchRedirect(m.newsletters.saveNewsletter(null, form({ name: slug, slug, postalAddress: "1 Main St" }))));
		user.newsletterId = url.split("/").at(-1);
		await addAuthor(user);
		// From a domain Gmail already knows, so only the steps hold contacts back (tests/send-spread.test.mjs holds Gmail's).
		await endSenderWarmup(user);
		const contact = (index, lastSentAt) => ({
			accountId: user.accountId,
			newsletterId: user.newsletterId,
			email: `${domain ? `${slug}-` : ""}reader${index}@${domain ?? `${slug}.example.org`}`,
			status: "active",
			...(lastSentAt && { lastSentAt, lastIssueAt: lastSentAt }),
		});
		await m.Contact.insertMany([
			...Array.from({ length: neverMailed }, (_, index) => contact(index)),
			...Array.from({ length: mailed }, (_, index) => contact(neverMailed + index, new Date(Date.now() - 86_400_000))),
		]);
		const draftUrl = await as(user, () => catchRedirect(m.campaigns.createCampaign(user.newsletterId)));
		user.campaignId = draftUrl.split("/").at(-1);
		await as(user, () => m.campaigns.saveCampaign(user.campaignId, { subject: "Issue", previewText: "Hi", body: "<p>Hello</p>" }));
		return user;
	}

	const count = (user, status) => m.Message.countDocuments({ accountId: user.accountId, campaignId: user.campaignId, status });
	const campaignOf = (user) => m.Campaign.findOne({ accountId: user.accountId, _id: user.campaignId }).lean();

	// The provider's results for what a campaign sent so far, or its first `count`: the first `bounced` of them bounced, the
	// others delivered.
	async function deliver(user, { bounced = 0, count = Infinity, campaignId = user.campaignId } = {}) {
		const sent = await m.Message.find({ accountId: user.accountId, campaignId, status: "sent" }).select({ _id: 1 }).lean();
		const ids = sent.slice(0, count).map(({ _id }) => _id);
		await m.Message.updateMany({ accountId: user.accountId, _id: { $in: ids.slice(0, bounced) } }, { $set: { status: "bounced", bouncedAt: new Date() } });
		await m.Message.updateMany({ accountId: user.accountId, _id: { $in: ids.slice(bounced) } }, { $set: { status: "delivered", deliveredAt: new Date() } });
	}

	before(async () => {
		app = await startTestApp({ QSTASH_CURRENT_SIGNING_KEY: "sig-current", QSTASH_NEXT_SIGNING_KEY: "sig-next", SEND_RATE_PER_SECOND: "1000" });
		m = {
			newsletters: await import("../app/(app)/newsletters/actions.js"),
			campaigns: await import("../app/(app)/campaigns/actions.js"),
			sendBatchRoute: await import("../app/api/jobs/send-batch/route.js"),
			checkRoute: await import("../app/api/jobs/check-first-send/route.js"),
			blocks: await import("../lib/account-blocks.js"),
			events: await import("../lib/email-events.js"),
			Account: (await import("../models/Account.js")).default,
			Alert: (await import("../models/Alert.js")).default,
			Campaign: (await import("../models/Campaign.js")).default,
			Contact: (await import("../models/Contact.js")).default,
			Message: (await import("../models/Message.js")).default,
		};
	});

	after(() => app?.stop());

	test("1,000 go first, at random; 30% more once their results are in, then the rest, each once the ones before are clean", async () => {
		const user = await setup("clean-list@example.com", { neverMailed: 5000, mailed: 100 });
		const start = Date.now();
		assert.deepEqual(await as(user, () => m.campaigns.sendCampaign(user.campaignId, {})), { ok: true });
		assert.equal(await count(user, "held"), 4000);
		assert.equal(await count(user, "queued"), 1100, "the first step and contacts mailed before");
		const campaign = await campaignOf(user);
		assert.equal(campaign.stats.recipients, 5100);
		assert.deepEqual(
			{ steps: campaign.firstSend.steps, step: campaign.firstSend.step, slice: campaign.firstSend.slice, held: campaign.firstSend.held },
			{ steps: [1000, 1500, 2500], step: 1, slice: 1000, held: 4000 }
		);
		assert.ok(campaign.sendingUntil.getTime() >= start + 59 * 60_000, "about an hour, for its 2 checks");
		const contacts = await m.Contact.find({ accountId: user.accountId, newsletterId: user.newsletterId }).sort({ _id: 1 }).select({ _id: 1 }).lean();
		const firstImported = new Set(contacts.slice(0, 1000).map(({ _id }) => String(_id)));
		const firstStep = await m.Message.find({ accountId: user.accountId, campaignId: user.campaignId, firstSend: true, status: "queued" }).lean();
		assert.ok(firstStep.some(({ contactId }) => !firstImported.has(String(contactId))), "not just the top of the list");

		const batchJobs = published.filter(({ url, body }) => url.endsWith("send-batch") && String(body.accountId) === String(user.accountId));
		assert.ok(batchJobs.every(({ flowControl }) => flowControl.key === `account-${user.accountId}` && flowControl.parallelism === 1), "one batch at a time per account");
		const sends = await runJobs();
		assert.equal(sends.reduce((sum, { result }) => sum + result.sent, 0), 1100);
		assert.equal((await campaignOf(user)).status, "sending", "not sent while contacts are held");
		await deliver(user);

		const secondAt = Date.now();
		const [second] = await runJobs({ checks: true });
		assert.ok(second.notBefore * 1000 >= start + 29 * 60_000, "30 minutes later");
		assert.deepEqual([second.result.released, second.result.step], [1500, 2]);
		assert.equal(await count(user, "held"), 2500);
		assert.deepEqual([(await campaignOf(user)).firstSend.step, (await campaignOf(user)).firstSend.held], [2, 2500]);
		assert.equal((await runJobs()).reduce((sum, { result }) => sum + result.sent, 0), 1500);
		await deliver(user);

		const [last] = await runJobs({ checks: true });
		assert.ok(last.notBefore * 1000 >= secondAt + 29 * 60_000, "30 minutes after the second step");
		assert.deepEqual([last.result.released, last.result.step], [2500, 3]);
		assert.equal(await count(user, "held"), 0);
		const finished = await campaignOf(user);
		assert.ok(finished.firstSend.checkedAt instanceof Date);
		assert.equal(finished.sendingUntil, undefined, "the rest goes at once");
		const batches = published.filter(({ url, body }, index) => !handled.has(index) && url.endsWith("send-batch") && String(body.accountId) === String(user.accountId));
		assert.ok(batches.every(({ notBefore }) => notBefore === undefined), "at full speed");
		await runJobs();
		assert.equal((await campaignOf(user)).status, "sent");
		assert.equal(published.filter(({ url }, index) => !handled.has(index) && url.endsWith("check-first-send")).length, 0, "no more checks");
	});

	test("a first step with too many bounces blocks the account; once an admin unblocks it, resuming goes on in steps", async () => {
		const user = await setup("bought-list@example.com", { neverMailed: 3000 });
		await as(user, () => m.campaigns.sendCampaign(user.campaignId, {}));
		await runJobs();
		await deliver(user, { bounced: 60 });
		await m.Campaign.updateOne({ accountId: user.accountId, _id: user.campaignId }, { $inc: { "stats.bounced": 60 } });

		const [check] = await runJobs({ checks: true });
		assert.equal(check.result.blocked, true);
		const paused = await campaignOf(user);
		assert.equal(paused.status, "paused");
		assert.equal(paused.pauseCode, "first_send_slice");
		assert.equal(paused.pauseReason, "The first 1000 new contacts had a bounce rate of 6.00% (limit 5.00%). The rest of the new contacts weren't sent.");
		const account = await m.Account.findById(user.accountId).lean();
		assert.deepEqual(
			[account.status, account.pausedBy, account.pauseReason],
			["paused", "slice", "The first 1000 new contacts had a bounce rate of 6.00% (limit 5.00%)"]
		);
		assert.equal(await count(user, "held"), 2000);

		assert.equal((await as(user, () => m.campaigns.resumeCampaign(user.campaignId))).code, "account_blocked");
		await m.blocks.unblockAccount(user.accountId);
		assert.deepEqual(await as(user, () => m.campaigns.resumeCampaign(user.campaignId)), { ok: true });
		assert.deepEqual([await count(user, "held"), await count(user, "queued")], [1000, 1000], "the next step, judged like the first");
		assert.equal((await campaignOf(user)).status, "sending");
		await runJobs();
		await deliver(user);
		const [next] = await runJobs({ checks: true });
		assert.deepEqual([next.result.blocked, next.result.paused, next.result.released], [undefined, undefined, 1000], "the first step's bounces don't count again");
		await runJobs();
		assert.equal((await campaignOf(user)).status, "sent");
		assert.equal((await m.Account.findById(user.accountId).lean()).status, "active");
		skipPublished();
	});

	test("a step out when the account was blocked counts only what goes out after the unblock", async () => {
		const user = await setup("blocked-midway@example.com", { neverMailed: 3000 });
		await as(user, () => m.campaigns.sendCampaign(user.campaignId, {}));
		await runJobs();
		await deliver(user, { bounced: 60 });
		await m.blocks.blockAccount(user.accountId, { reason: "Review" });
		skipPublished();

		await m.blocks.unblockAccount(user.accountId);
		assert.deepEqual(await as(user, () => m.campaigns.resumeCampaign(user.campaignId)), { ok: true });
		const [check] = await runJobs({ checks: true });
		assert.deepEqual([check.result.blocked, check.result.released, check.result.step], [undefined, 1000, 2]);
		assert.equal((await m.Account.findById(user.accountId).lean()).status, "active");
		skipPublished();
	});

	test("a step over the pause level holds the rest until its owner resumes, which lets the next step go, judged like the ones before", async () => {
		const user = await setup("warm-list@example.com", { neverMailed: 3000 });
		await as(user, () => m.campaigns.sendCampaign(user.campaignId, {}));
		await runJobs();
		await deliver(user, { bounced: 30 });

		const emailsBefore = platformEmails.length;
		const [check] = await runJobs({ checks: true });
		assert.deepEqual([check.result.paused, check.result.blocked], [true, undefined]);
		const paused = await campaignOf(user);
		assert.equal(paused.pauseCode, "first_send_slice");
		assert.match(
			paused.pauseReason,
			/^The first 1000 new contacts had a bounce rate of 3.00% \(limit 2.50%\)\. The rest of the new contacts wait: clean the list .+ then resume to send the next step, checked like this one\.$/
		);
		assert.equal((await m.Account.findById(user.accountId).lean()).status, "active", "30 bounces don't block");
		const emails = platformEmails.slice(emailsBefore);
		assert.deepEqual(emails.map(({ to, subject }) => [to, subject]), [[["warm-list@example.com"], "[MailCheap] Campaign paused"]]);
		assert.equal(await count(user, "held"), 2000);

		assert.deepEqual(await as(user, () => m.campaigns.resumeCampaign(user.campaignId)), { ok: true });
		const resumed = await campaignOf(user);
		assert.equal(resumed.status, "sending");
		assert.ok(resumed.ratesAcceptedAt instanceof Date, "the owner took the rates as they are");
		assert.deepEqual([await count(user, "held"), resumed.firstSend.step, resumed.firstSend.held], [1000, 2, 1000], "the next step, not the rest");
		assert.ok(resumed.firstSend.since instanceof Date);
		assert.ok(resumed.sendingUntil.getTime() >= Date.now() + 29 * 60_000, "the next step's check");

		// Judged on its own emails: a bad next step holds the rest again, whatever the first one did.
		assert.equal((await runJobs()).reduce((total, { result }) => total + result.sent, 0), 1000);
		await deliver(user, { bounced: 30 });
		const [again] = await runJobs({ checks: true });
		assert.equal(again.result.paused, true);
		assert.match((await campaignOf(user)).pauseReason, /^The next 1000 new contacts had a bounce rate of 3\.00% \(limit 2\.50%\)\./);
		assert.equal(await count(user, "held"), 1000);

		assert.deepEqual(await as(user, () => m.campaigns.resumeCampaign(user.campaignId)), { ok: true });
		assert.equal(await count(user, "held"), 0, "the last step is the rest");
		skipPublished();
	});

	test("resumed after a step over the pause level, the rest goes on in steps the second one's size, each judged on its own emails", async () => {
		const user = await setup("big-resumed-list@example.com", { neverMailed: 10_000 });
		// What a step's sends and their results leave, without sending them: the first `bounced` bounce, the others are delivered.
		const settleQueued = async ({ bounced = 0 } = {}) => {
			const queued = await m.Message.find({ accountId: user.accountId, campaignId: user.campaignId, firstSend: true, status: "queued" }).select({ _id: 1 }).lean();
			const ids = queued.map(({ _id }) => _id);
			const at = new Date();
			await m.Message.updateMany({ accountId: user.accountId, _id: { $in: ids.slice(0, bounced) } }, { $set: { status: "bounced", sentAt: at, bouncedAt: at } });
			await m.Message.updateMany({ accountId: user.accountId, _id: { $in: ids.slice(bounced) } }, { $set: { status: "delivered", sentAt: at, deliveredAt: at } });
			return ids.length;
		};
		await as(user, () => m.campaigns.sendCampaign(user.campaignId, {}));
		await runJobs();
		await deliver(user, { bounced: 30 });
		const [check] = await runJobs({ checks: true });
		assert.equal(check.result.paused, true);
		assert.deepEqual((await campaignOf(user)).firstSend.steps, [1000, 3000, 6000]);

		assert.deepEqual(await as(user, () => m.campaigns.resumeCampaign(user.campaignId)), { ok: true });
		const resumed = (await campaignOf(user)).firstSend;
		assert.deepEqual([resumed.steps, resumed.step, resumed.held], [[1000, 3000, 3000, 3000], 2, 6000], "the rest, in steps the second one's size");
		assert.equal(await settleQueued(), 3000);
		const [second] = await runJobs({ checks: true });
		assert.deepEqual([second.result.released, second.result.step], [3000, 3]);
		assert.equal(await count(user, "held"), 3000, "never the rest at once");

		// 90 bounces are 3% of this step, though 1.5% of what went out since the resume: each step stands on its own.
		await settleQueued({ bounced: 90 });
		const [third] = await runJobs({ checks: true });
		assert.equal(third.result.paused, true);
		assert.match((await campaignOf(user)).pauseReason, /^The next 3000 new contacts had a bounce rate of 3\.00% \(limit 2\.50%\)\./);
		assert.equal(await count(user, "held"), 3000);
		skipPublished();
	});

	test("a check delivered twice at once releases its step once", async () => {
		const user = await setup("twice-checked@example.com", { neverMailed: 5000 });
		await as(user, () => m.campaigns.sendCampaign(user.campaignId, {}));
		await runJobs();
		await deliver(user);
		const job = published.findLast(({ url, body }) => url.endsWith("/api/jobs/check-first-send") && String(body.campaignId) === user.campaignId);
		const results = await Promise.all([0, 1].map(async () => (await m.checkRoute.POST(jsonRequest(job.url, { method: "POST", body: job.body }))).json()));
		assert.equal(results.filter(({ released }) => released === 1500).length, 1, JSON.stringify(results));
		assert.equal(await count(user, "held"), 2500, "one step, not two");
		skipPublished();
	});

	test("a check while a step is still going out waits a few more minutes", async () => {
		const user = await setup("slow-step@example.com", { neverMailed: 1500 });
		await as(user, () => m.campaigns.sendCampaign(user.campaignId, {}));
		const check = published.find(({ url }, index) => !handled.has(index) && url.endsWith("check-first-send"));
		skipPublished();
		const response = await m.checkRoute.POST(jsonRequest(check.url, { method: "POST", body: check.body }));
		const result = await response.json();
		assert.equal(result.waiting, true);
		assert.equal(result.due, 1000);
		assert.ok(published.at(-1).url.endsWith("check-first-send"), "checks again later");
		assert.equal(await count(user, "held"), 500);
		skipPublished();
	});

	test("a step whose readers the pace sends tomorrow checks once they're out, and shows when", async () => {
		const user = await setup("step-tomorrow@example.com", { neverMailed: 1500 });
		await as(user, () => m.campaigns.sendCampaign(user.campaignId, {}));
		const tomorrow = new Date(Date.now() + 86_400_000);
		await m.Message.updateMany({ accountId: user.accountId, campaignId: user.campaignId, status: "queued" }, { $set: { sendAfter: tomorrow } });
		const check = published.find(({ url }, index) => !handled.has(index) && url.endsWith("check-first-send"));
		skipPublished();
		const result = await (await m.checkRoute.POST(jsonRequest(check.url, { method: "POST", body: check.body }))).json();
		assert.equal(result.waiting, true);
		const next = published.at(-1);
		assert.ok(next.url.endsWith("check-first-send"));
		assert.ok(next.notBefore * 1000 > tomorrow.getTime(), "once they're out");
		const { firstSend } = await campaignOf(user);
		assert.equal(Math.floor(firstSend.checkAt.getTime() / 1000), next.notBefore, "the step shows when its check runs");
		skipPublished();
	});

	test("a step waits for nearly all its results, or half of them an hour later, and the admin page shows a provider that's late", async () => {
		const start = async (email) => {
			const user = await setup(email, { neverMailed: 1500 });
			await as(user, () => m.campaigns.sendCampaign(user.campaignId, {}));
			await runJobs();
			return user;
		};
		const runCheck = async (user) => {
			const check = published.findLast(({ url, body }) => url.endsWith("check-first-send") && body.campaignId === user.campaignId);
			return (await m.checkRoute.POST(jsonRequest(check.url, { method: "POST", body: check.body }))).json();
		};
		const anHourLater = (user) =>
			m.Message.updateMany({ accountId: user.accountId, campaignId: user.campaignId, sentAt: { $ne: null } }, { $set: { sentAt: new Date(Date.now() - 61 * 60_000) } });

		const late = await start("late-results@example.com");
		const waiting = await runCheck(late);
		assert.deepEqual([waiting.waiting, waiting.pending, waiting.sent], [true, 1000, 1000], "its bounces haven't come back yet");
		assert.equal(await count(late, "held"), 500, "nothing more goes");
		const emailsBefore = platformEmails.length;
		await deliver(late, { count: 400 });
		await anHourLater(late);
		assert.equal((await runCheck(late)).waiting, true, "an hour later, under half: the provider is late");
		const waits = await m.Alert.findOne({ accountId: null, key: `first-send-waiting:${late.campaignId}` }).lean();
		assert.equal(waits?.title, "A first send waits for its results", "the admin page shows it");
		assert.ok(!platformEmails.slice(emailsBefore).some(({ subject }) => subject.endsWith("A first send waits for its results")), "the support agent takes it first");
		assert.equal(await count(late, "held"), 500);
		await deliver(late, { bounced: 60, count: 200 });
		assert.equal((await runCheck(late)).blocked, true, "judged on what came back once half of it did");

		const slow = await start("slow-results@example.com");
		await deliver(slow, { count: 600 });
		assert.equal((await runCheck(slow)).waiting, true, "within the hour, 60% isn't enough");
		await anHourLater(slow);
		await runCheck(slow);
		assert.equal(await count(slow, "held"), 0, "an hour later it is: the rest goes, what's still on its way mostly late deliveries");
		skipPublished();
	});

	test("one first send at a time for an account: a second one to new contacts waits for the first one's steps", async () => {
		const user = await setup("two-at-once@example.com", { neverMailed: 1500 });
		const slug = "two-at-once-second";
		const url = await as(user, () => catchRedirect(m.newsletters.saveNewsletter(null, form({ name: slug, slug, postalAddress: "1 Main St" }))));
		const otherNewsletterId = url.split("/").at(-1);
		await addAuthor(user, otherNewsletterId);
		await m.Contact.insertMany(
			Array.from({ length: 1500 }, (_, index) => ({ accountId: user.accountId, newsletterId: otherNewsletterId, email: `other${index}@${slug}.example.org`, status: "active" }))
		);
		const draftUrl = await as(user, () => catchRedirect(m.campaigns.createCampaign(otherNewsletterId)));
		const otherId = draftUrl.split("/").at(-1);
		await as(user, () => m.campaigns.saveCampaign(otherId, { subject: "Other issue", previewText: "Hi", body: "<p>Hello</p>" }));

		await as(user, () => m.campaigns.sendCampaign(user.campaignId, {}));
		await as(user, () => m.campaigns.sendCampaign(otherId, {}));
		const other = await m.Campaign.findOne({ accountId: user.accountId, _id: otherId }).lean();
		assert.deepEqual([other.firstSend.step, other.firstSend.held], [0, 1500], "the second one holds all its new contacts");
		assert.equal(await m.Message.countDocuments({ accountId: user.accountId, campaignId: otherId, status: "queued" }), 0);

		const otherCheck = () => published.findLast(({ url: jobUrl, body }) => jobUrl.endsWith("check-first-send") && body.campaignId === otherId);
		const runOtherCheck = async () => (await m.checkRoute.POST(jsonRequest(otherCheck().url, { method: "POST", body: otherCheck().body }))).json();
		assert.deepEqual(await runOtherCheck(), { waiting: true, behind: true });

		await runJobs();
		await deliver(user);
		await runJobs({ checks: true });
		assert.equal(await count(user, "held"), 0, "the first one's last step went");
		const after = await m.Campaign.findOne({ accountId: user.accountId, _id: otherId }).lean();
		assert.equal(after.firstSend.step, 1, "then the second one takes its first step");
		assert.equal(await m.Message.countDocuments({ accountId: user.accountId, campaignId: otherId, status: "queued" }), 1000);
		skipPublished();
	});

	test("a send's own bounces stop it as they come in, without waiting for its next batch", async () => {
		const user = await setup("bounces-live@example.com", { neverMailed: 1500 });
		await as(user, () => m.campaigns.sendCampaign(user.campaignId, {}));
		await runJobs();
		assert.equal((await campaignOf(user)).status, "sending", "its next step waits");
		const sent = await m.Message.find({ accountId: user.accountId, campaignId: user.campaignId, status: "sent" }).limit(60).lean();
		const bounce = (message) =>
			m.events.handleEmailEvent({
				type: "bounce",
				bounce: "hard",
				reason: "550 5.1.1 user unknown",
				accountId: String(user.accountId),
				messageId: String(message._id),
				email: message.email,
				emails: [message.email],
			});
		for (const message of sent.slice(0, 26)) await bounce(message);
		const paused = await campaignOf(user);
		assert.deepEqual([paused.status, paused.pauseCode], ["paused", "high_rates"], "26 bounces of its 1,000 sent pass the pause level, before any check ran");
		assert.equal((await m.Account.findById(user.accountId).lean()).status, "active");

		assert.deepEqual(await as(user, () => m.campaigns.resumeCampaign(user.campaignId)), { ok: true });
		for (const message of sent.slice(26)) await bounce(message);
		const account = await m.Account.findById(user.accountId).lean();
		assert.deepEqual([account.status, account.pausedBy], ["paused", "campaign"], "resumed, it goes on until the block level, which blocks the account");
		skipPublished();
	});

	test("inboxes refusing a step's emails as spam count like bounces: a refusal is a result, and far too many hold the send for an admin, never block the account", async () => {
		const user = await setup("refused-list@example.com", { neverMailed: 3000 });
		await as(user, () => m.campaigns.sendCampaign(user.campaignId, {}));
		await runJobs();
		await deliver(user, { count: 940 });
		const refused = await m.Message.find({ accountId: user.accountId, campaignId: user.campaignId, status: "sent" }).select({ _id: 1 }).lean();
		assert.equal(refused.length, 60);
		await m.Message.updateMany({ accountId: user.accountId, _id: { $in: refused.map(({ _id }) => _id) } }, { $set: { refusedAt: new Date() } });

		const [check] = await runJobs({ checks: true });
		assert.deepEqual([check.result.held, check.result.pending, check.result.refused], [true, 0, 60], "refused emails stay sent, with their result in");
		const campaign = await campaignOf(user);
		assert.deepEqual([campaign.status, campaign.pauseCode], ["paused", "send_review"]);
		assert.equal(campaign.sendCheck.holdReason, "The first 1000 new contacts had a refusal rate of 6.00% (limit 5.00%)");
		assert.equal((await m.Account.findById(user.accountId).lean()).status, "active", "refusals never block the account");
		assert.equal(await count(user, "held"), 2000);
		skipPublished();
	});

	test("refusals stop a send as they come in: the email stays sent, and its contact as it is", async () => {
		const refuse = (message) =>
			m.events.handleEmailEvent({
				type: "bounce",
				bounce: "soft",
				reason: "550 spam message rejected. Error code: 0000",
				accountId: String(message.accountId),
				messageId: String(message._id),
				email: message.email,
				emails: [message.email],
			});
		const start = async (email) => {
			const user = await setup(email, { neverMailed: 1500, domain: "mail.ru" });
			await as(user, () => m.campaigns.sendCampaign(user.campaignId, {}));
			await runJobs();
			user.sent = await m.Message.find({ accountId: user.accountId, campaignId: user.campaignId, status: "sent" }).limit(60).lean();
			return user;
		};

		const alone = await start("refused-live@example.com");
		for (const message of alone.sent.slice(0, 20)) await refuse(message);
		assert.equal((await campaignOf(alone)).status, "sending", "20 of its 1,000 sent: 2.00%, the limit");
		await refuse(alone.sent[20]);
		const paused = await campaignOf(alone);
		assert.deepEqual([paused.status, paused.pauseCode, paused.stats.refused], ["paused", "high_rates", 21]);
		assert.match(
			paused.pauseReason,
			/^Refusal rate of 2\.10% on this campaign \(limit 2\.00%\)\. Inboxes like Gmail refuse emails they read as unsolicited: check that these contacts asked for your emails/
		);
		const message = await m.Message.findOne({ accountId: alone.accountId, _id: alone.sent[0]._id }).lean();
		assert.deepEqual([message.status, message.refusedAt instanceof Date], ["sent", true], "the email stays sent");
		assert.equal((await m.Contact.findOne({ accountId: alone.accountId, _id: message.contactId }).lean()).status, "active", "and its contact as it is");
		assert.ok((await m.Account.findById(alone.accountId).lean()).health.refusalRate > 0, "the account check counts them too");
		skipPublished();
	});

	test("a mailbox provider refusing MailCheap's sending servers again and again tells the admins, and counts against no one", async () => {
		const user = await setup("refused-servers@example.com", { neverMailed: 200, domain: "mail.ru" });
		await as(user, () => m.campaigns.sendCampaign(user.campaignId, {}));
		await runJobs();
		const sent = await m.Message.find({ accountId: user.accountId, campaignId: user.campaignId, status: "sent" }).limit(10).lean();
		const refuse = (message) =>
			m.events.handleEmailEvent({
				type: "bounce",
				bounce: "soft",
				reason: `550 5.7.1 <${message.email}>: client host [192.0.2.10] blocked using Spamhaus, a spam source`,
				accountId: String(message.accountId),
				messageId: String(message._id),
				email: message.email,
				emails: [message.email],
			});
		const key = "refusals-servers:mail.ru";
		for (const message of sent.slice(0, 9)) await refuse(message);
		assert.equal(await m.Alert.exists({ accountId: null, key }), null, "9 within the hour");
		await refuse(sent[9]);
		const alert = await m.Alert.findOne({ accountId: null, key }).lean();
		assert.ok(alert, "the 10th tells the admins");
		assert.ok(!JSON.stringify(alert).includes(sent[9].email), "without the reader's address");
		assert.equal(await m.Message.countDocuments({ accountId: user.accountId, refusedAt: { $type: "date" } }), 0);
		assert.equal((await campaignOf(user)).stats.refused ?? 0, 0);
		assert.equal((await m.Account.findById(user.accountId).lean()).status, "active");
		skipPublished();
	});

	test("lists without new contacts, or small ones, go at once", async () => {
		const user = await setup("small-list@example.com", { neverMailed: 150, mailed: 50 });
		await as(user, () => m.campaigns.sendCampaign(user.campaignId, {}));
		assert.equal(await count(user, "held"), 0);
		assert.equal((await campaignOf(user)).firstSend?.slice, undefined);
		assert.equal((await campaignOf(user)).sendingUntil, undefined);
		await runJobs();
		assert.equal((await campaignOf(user)).status, "sent");
	});
});
