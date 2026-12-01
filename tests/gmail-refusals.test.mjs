import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { getEventPlan, withRefusal } from "../lib/email-event-rules.js";
import { normalizePostshibaEvent } from "../lib/email-provider/postshiba-events.js";
import {
	activate,
	addAuthor,
	as,
	catchRedirect,
	endSenderWarmup,
	form,
	jsonRequest,
	platformEmails,
	signIn,
	startTestApp,
	telegramMessages,
	withEnv,
} from "./helpers/app.mjs";
import { published } from "./stubs/qstash.mjs";

const TELEGRAM = { TELEGRAM_BOT_TOKEN: "123456:test-bot-token-never-logged", TELEGRAM_CHAT_ID: "424242" };
// Gmail's words as PostShiba's refusals carry them: a "blocked" bounce, its 5.7.1 kept apart in status.
const GMAIL_UNSOLICITED =
	"[192.0.2.10      12] Gmail has detected that this message is likely unsolicited mail. To reduce the amount of spam sent to Gmail, this message has been blocked. For more information, go to  https://support.google.com/mail/?p=UnsolicitedMessageError abc123 - gsmtp";
const PAUSE_REASON =
	/^Refusal rate of \d+\.\d{2}% on this campaign \(limit 2\.00%\)\. Inboxes like Gmail refuse emails they read as unsolicited: check that these contacts asked for your emails before you resume: at 5\.00% with 25 refusals, a person at MailCheap takes a look before the rest goes out\.$/;
const HOLD_REASON = /^In review: a person at MailCheap takes a look before the rest goes out\. We typically reply within 24 hours/;

test("only Gmail refusing an email to a Gmail address as unsolicited counts against its send", () => {
	const READER = "reader@gmail.com";
	const plan = (fields) => getEventPlan(normalizePostshibaEvent({ email: READER, sg_message_id: "abc", ...fields }));
	const bounce = (reason, fields = {}) => plan({ event: "bounce", type: "blocked", status: "5.7.1", bounce_classification: "Reputation", reason, ...fields });
	const counts = (event, recipient = READER) => withRefusal(event, recipient).firsts.some(({ field }) => field === "refusedAt");

	const refused = bounce(GMAIL_UNSOLICITED);
	assert.deepEqual(withRefusal(refused, READER).firsts, [{ field: "refusedAt", stat: "refused" }]);
	assert.deepEqual([refused.status, refused.suppression], [null, null], "the email stays sent, and its contact as it is");
	assert.match(refused.error, /^Soft bounce: Reputation, \[192\.0\.2\.10 +12\] Gmail has detected that this message is likely unsolicited mail/);
	assert.ok(counts(bounce("Gmail has detected that this message is likely unsolicited mail. - gsmtp"), "reader@googlemail.com"), "Gmail's words alone");
	assert.equal(counts(refused, "reader@example.org"), false, "another mail server saying Gmail's words");
	assert.equal(
		counts(bounce("Gmail has detected that this message is likely suspicious due to the very low reputation of the sending IP address. - gsmtp")),
		false,
		"Gmail refusing the sending IP"
	);
	assert.equal(counts(bounce("The recipient's inbox is out of storage space. - gsmtp", { status: "5.2.2" })), false);

	const hard = plan({ event: "bounce", type: "bounce", reason: GMAIL_UNSOLICITED });
	assert.deepEqual(withRefusal(hard, READER).firsts, [{ field: "bouncedAt", stat: "bounced" }], "a hard bounce counts as one already");
	assert.equal(counts(plan({ event: "deferred", reason: GMAIL_UNSOLICITED })), false, "a deferral isn't a refusal");
});

describe("a send Gmail refuses as unsolicited", () => {
	let app;
	let m;

	async function account(email) {
		const user = await signIn(email);
		await activate(user, { limitOverrides: { emailsPerMonth: 100_000, subscribers: 100_000 } });
		return user;
	}

	// A newsletter's campaign going out from a domain Gmail already knows, to contacts at readersAt, mailed before unless
	// isNew. Its jobs: the send's batches, and its first-send checks.
	async function sending(email, contacts, { readersAt = "gmail.com", isNew = false } = {}) {
		const user = await account(email);
		const slug = email.split("@")[0];
		const url = await as(user, () => catchRedirect(m.newsletters.saveNewsletter(null, form({ name: slug, slug, postalAddress: "1 Main St" }))));
		const send = { user, accountId: user.accountId, newsletterId: url.split("/").at(-1) };
		await addAuthor(user, send.newsletterId);
		await endSenderWarmup(send);
		await m.Contact.insertMany(
			Array.from({ length: contacts }, (_, index) => ({
				accountId: user.accountId,
				newsletterId: send.newsletterId,
				email: `mailcheap-test-${slug}-${index}@${readersAt}`,
				status: "active",
				...(!isNew && { lastSentAt: new Date(Date.now() - 3 * 86_400_000) }),
			}))
		);
		const draftUrl = await as(user, () => catchRedirect(m.campaigns.createCampaign(send.newsletterId)));
		send.campaignId = draftUrl.split("/").at(-1);
		await as(user, () => m.campaigns.saveCampaign(send.campaignId, { subject: "Issue", previewText: "Hi", body: "<p>Hello</p>" }));
		send.from = published.length;
		assert.deepEqual(await as(user, () => m.campaigns.sendCampaign(send.campaignId, {})), { ok: true });
		return send;
	}

	// The send's jobs published since it last ran them, in order: batches, or first-send checks.
	async function runJobs(send, name = "send-batch", limit = Infinity) {
		const route = name === "send-batch" ? m.sendBatchRoute : m.checkRoute;
		const jobs = published
			.slice(send.from)
			.filter(({ url, body }) => url.endsWith(`/api/jobs/${name}`) && String(body.accountId) === String(send.accountId))
			.filter((job) => !send.ran?.has(job))
			.slice(0, limit);
		send.ran ??= new Set();
		for (const job of jobs) {
			send.ran.add(job);
			await route.POST(jsonRequest(job.url, { method: "POST", body: job.body }));
		}
		return jobs.length;
	}

	// What the provider's webhook hands over when Gmail refuses one of the campaign's emails (lib/email-events.js): the
	// next ones not refused yet, or again the ones given.
	async function refuse(send, count, { messages, firstSend } = {}) {
		const refusing =
			messages ??
			(await m.Message.find({ accountId: send.accountId, campaignId: send.campaignId, kind: "campaign", status: "sent", refusedAt: null, ...(firstSend && { firstSend: true }) })
				.limit(count)
				.lean());
		for (const message of refusing) {
			await m.emailEvents.handleEmailEvent({
				type: "bounce",
				recordAs: "bounce",
				bounce: "soft",
				accountId: String(send.accountId),
				messageId: String(message._id),
				providerMessageId: null,
				email: message.email,
				reason: `Reputation, ${GMAIL_UNSOLICITED}`,
				occurredAt: new Date(),
				data: { type: "blocked", status: "5.7.1", reason: GMAIL_UNSOLICITED },
			});
		}
		return refusing;
	}

	const campaignOf = (send) => m.Campaign.findOne({ accountId: send.accountId, _id: send.campaignId }).lean();
	const accountOf = (send) => m.Account.findById(send.accountId).lean();
	const adminAlert = (send) => m.Alert.findOne({ accountId: null, key: `gmail-refusals:${send.campaignId}` }).lean();

	before(async () => {
		app = await startTestApp({ QSTASH_CURRENT_SIGNING_KEY: "sig-current", QSTASH_NEXT_SIGNING_KEY: "sig-next", SEND_RATE_PER_SECOND: "1000" });
		m = {
			newsletters: await import("../app/(app)/newsletters/actions.js"),
			campaigns: await import("../app/(app)/campaigns/actions.js"),
			sendBatchRoute: await import("../app/api/jobs/send-batch/route.js"),
			checkRoute: await import("../app/api/jobs/check-first-send/route.js"),
			emailEvents: await import("../lib/email-events.js"),
			Account: (await import("../models/Account.js")).default,
			Alert: (await import("../models/Alert.js")).default,
			Campaign: (await import("../models/Campaign.js")).default,
			Contact: (await import("../models/Contact.js")).default,
			Message: (await import("../models/Message.js")).default,
		};
	});

	after(() => app?.stop());

	test("over 2%, with 10 at least, it pauses at its next batch: its owner hears why, and the admins on Telegram", async () => {
		const send = await sending("refused-list@example.com", 1000);
		await runJobs(send, "send-batch", 2);
		await refuse(send, 9);
		await runJobs(send, "send-batch", 1);
		assert.equal((await campaignOf(send)).status, "sending", "9 refusals, at 9% of 100, are under the minimum");

		const before = { emails: platformEmails.length, telegram: telegramMessages.length };
		// A refusal is counted as it comes in, so the send pauses at once.
		const [again] = await withEnv(TELEGRAM, () => refuse(send, 2));
		await runJobs(send, "send-batch", 1);
		const paused = await campaignOf(send);
		assert.deepEqual([paused.status, paused.pauseCode, paused.stats.sent, paused.stats.refused], ["paused", "high_rates", 150, 11]);
		assert.match(paused.pauseReason, PAUSE_REASON);
		assert.match(paused.pauseReason, /^Refusal rate of 6\.67%/, "10 of 150, as the 10th came in");
		assert.equal((await accountOf(send)).status, "active");

		const emails = platformEmails.slice(before.emails).map(({ to, subject }) => [to[0], subject]);
		assert.deepEqual(emails, [
			["refused-list@example.com", "[MailCheap] Campaign paused"],
			["admin@example.com", "[MailCheap] Action needed: Inboxes refuse a campaign as unsolicited"],
		]);
		const telegram = telegramMessages.slice(before.telegram);
		assert.equal(telegram.length, 1);
		assert.match(telegram[0].text, /Inboxes refuse a campaign as unsolicited/);
		const alert = await adminAlert(send);
		assert.match(alert.occurrences[0].detail, new RegExp(`^refused-list \\(refused-list\\.mailcheapmail\\.com\\), account ${send.accountId}, campaign ${send.campaignId}: Refusal rate`));

		await refuse(send, 1, { messages: [await m.Message.findOne({ accountId: send.accountId, _id: again._id }).lean()] });
		assert.equal((await campaignOf(send)).stats.refused, 11, "the same refusal delivered twice counts once");
	});

	// The send waits for an admin: its owner reads that a person takes a look, the admins why, and only their release sends
	// the rest.
	async function assertHeld(send, holdReason) {
		const held = await campaignOf(send);
		assert.deepEqual([held.status, held.pauseCode], ["paused", "send_review"]);
		assert.match(held.pauseReason, HOLD_REASON);
		assert.match(held.sendCheck.holdReason, holdReason);
		assert.ok(await m.Alert.exists({ accountId: send.accountId, key: `send-review:${send.campaignId}` }), "its owner hears of it");
		assert.ok(await m.Alert.exists({ accountId: null, key: `send-review:${send.campaignId}` }), "and the admins");
		assert.match((await as(send.user, () => m.campaigns.resumeCampaign(send.campaignId))).error, HOLD_REASON, "its owner can't resume it");
		assert.equal((await accountOf(send)).status, "active", "refusals never block the account");
	}

	async function release(send) {
		const admin = await signIn("admin@example.com");
		const { releaseSendHoldAction } = await import("../app/admin/actions.js");
		send.from = published.length;
		assert.deepEqual(await as(admin, () => releaseSendHoldAction(String(send.campaignId))), { ok: true });
	}

	test("over 5%, with 25 at least, it waits for an admin even once paused: its owner can't resume it, and an admin's release sends the rest", async () => {
		const send = await sending("held-refused@example.com", 600);
		await runJobs(send, "send-batch", 4);
		await refuse(send, 100);
		await runJobs(send, "send-batch", 1);
		assert.equal((await campaignOf(send)).stats.refused, 100);
		await assertHeld(send, /^Refusal rate of 12\.50% on this campaign \(limit 5\.00%\)$/);
		assert.equal((await adminAlert(send)).count, 1, "its pause at the 10th told the admins first");

		await release(send);
		await runJobs(send);
		const sent = await campaignOf(send);
		assert.deepEqual([sent.status, sent.stats.sent, sent.stats.refused], ["sent", 600, 100], "what came before isn't judged again");
		assert.equal((await accountOf(send)).status, "active");
	});

	test("resumed by its owner after a pause, refusals that go on past 5% hold it for an admin", async () => {
		const send = await sending("resumed-refused@example.com", 600);
		await runJobs(send, "send-batch", 4);
		await refuse(send, 10);
		assert.deepEqual([(await campaignOf(send)).status, (await campaignOf(send)).pauseCode], ["paused", "high_rates"], "10 of 200");

		send.from = published.length;
		assert.deepEqual(await as(send.user, () => m.campaigns.resumeCampaign(send.campaignId)), { ok: true });
		await runJobs(send, "send-batch", 1);
		await refuse(send, 20);
		await assertHeld(send, /^Refusal rate of 10\.00% on this campaign \(limit 5\.00%\)$/);
		assert.equal((await campaignOf(send)).stats.sent, 250, "the rest waits");
	});

	test("another mail server saying Gmail's words, to pause a newsletter, changes nothing", async () => {
		const send = await sending("not-gmail-refusals@example.com", 400, { readersAt: "example.org" });
		await runJobs(send, "send-batch", 1);
		await refuse(send, 50);
		await runJobs(send, "send-batch", 1);
		const campaign = await campaignOf(send);
		assert.deepEqual([campaign.status, campaign.stats.sent, campaign.stats.refused], ["sending", 100, 0]);
	});

	test("a first send's step Gmail refuses holds the rest of its new contacts, and the admins hear of it", async () => {
		const send = await sending("refused-first-send@example.com", 2000, { isNew: true });
		assert.deepEqual((await campaignOf(send)).firstSend.steps, [1000, 1000]);
		await runJobs(send);
		// The step's results, as the provider's events leave them: 50 refused, the others delivered.
		const sent = (await m.Message.find({ accountId: send.accountId, campaignId: send.campaignId, status: "sent" }).select({ _id: 1 }).lean()).map(({ _id }) => _id);
		await m.Message.updateMany({ accountId: send.accountId, _id: { $in: sent.slice(0, 50) } }, { $set: { refusedAt: new Date() } });
		await m.Message.updateMany({ accountId: send.accountId, _id: { $in: sent.slice(50) } }, { $set: { status: "delivered", deliveredAt: new Date() } });
		await runJobs(send, "check-first-send");
		const paused = await campaignOf(send);
		assert.deepEqual([paused.status, paused.pauseCode], ["paused", "first_send_slice"]);
		assert.equal(
			paused.pauseReason,
			"The first 1000 new contacts had a refusal rate of 5.00% (limit 2.00%). The rest of the new contacts wait: clean the list of addresses you can't vouch for, then resume to send the next step, checked like this one."
		);
		assert.equal(await m.Message.countDocuments({ accountId: send.accountId, campaignId: send.campaignId, status: "held" }), 1000);
		assert.ok(await adminAlert(send));
		assert.equal((await accountOf(send)).status, "active");
	});

	test("a first send's step refused over 5% waits for an admin, whose release sends the next step", async () => {
		const send = await sending("held-first-send@example.com", 2000, { isNew: true });
		await runJobs(send);
		const sent = (await m.Message.find({ accountId: send.accountId, campaignId: send.campaignId, status: "sent" }).select({ _id: 1 }).lean()).map(({ _id }) => _id);
		await m.Message.updateMany({ accountId: send.accountId, _id: { $in: sent.slice(0, 60) } }, { $set: { refusedAt: new Date() } });
		await m.Message.updateMany({ accountId: send.accountId, _id: { $in: sent.slice(60) } }, { $set: { status: "delivered", deliveredAt: new Date() } });
		await runJobs(send, "check-first-send");
		await assertHeld(send, /^The first 1000 new contacts had a refusal rate of 6\.00% \(limit 5\.00%\)$/);
		assert.equal(await m.Message.countDocuments({ accountId: send.accountId, campaignId: send.campaignId, status: "held" }), 1000);

		await release(send);
		await runJobs(send, "check-first-send");
		await runJobs(send);
		const going = await campaignOf(send);
		assert.equal(going.stats.sent, 2000, "its next step went out");
		assert.equal(await m.Message.countDocuments({ accountId: send.accountId, campaignId: send.campaignId, status: "held" }), 0);
	});
});
