import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import {
	formatPaceTime,
	getBackoffRestart,
	getDayStart,
	getGmailBatchStarts,
	getGmailDayCap,
	getGmailDays,
	getHourCap,
	getHourStart,
	getMinuteOfDay,
	getPace,
	getRestartCap,
	getSenderMs,
	getSenderPace,
	sortGmailLine,
} from "../lib/send-spread.js";
import { activate, addAuthor, as, catchRedirect, form, jsonRequest, signIn, startTestApp } from "./helpers/app.mjs";
import { published } from "./stubs/qstash.mjs";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const CLOUD = { MAILCHEAP_CLOUD: "true" };
const now = new Date("2026-10-13T12:00:00Z");
const at = (hours) => new Date(now.getTime() + hours * HOUR_MS);

test("a domain's Gmail day: 2,000 on its first, then twice its best day of the last 45, half again as many past 16,000", () => {
	assert.deepEqual(getGmailDayCap([]), { cap: 2000, best: 0, floor: 2000 });
	assert.equal(getGmailDayCap([{ sent: 1500 }]).cap, 3000);
	assert.equal(getGmailDayCap([{ sent: 9000 }, { sent: 3000 }]).cap, 18_000, "its best day, not its last");
	assert.equal(getGmailDayCap([{ sent: 300 }]).cap, 2000, "never under where it started");
	assert.equal(getGmailDayCap([{ sent: 16_000 }]).cap, 32_000);
	assert.equal(getGmailDayCap([{ sent: 20_000 }]).cap, 32_000, "a better day never lowers the next one");
	assert.equal(getGmailDayCap([{ sent: 40_000 }]).cap, 60_000);
	assert.equal(getGmailDayCap([{ sent: 900 }], { floor: 50_000 }).cap, 50_000, "an admin's start");
});

test("a day Gmail answered badly isn't a best day: the next ones start again from half of it", () => {
	assert.deepEqual(getGmailDayCap([{ sent: 8000 }, { sent: 6000, isBad: true }]), { cap: 3000, best: 0, floor: 3000 });
	assert.equal(getGmailDayCap([{ sent: 8000 }, { sent: 6000, isBad: true }, { sent: 3000 }]).cap, 6000);
	assert.equal(getRestartCap(100), 200, "never under BACKOFF.minFirstDay");
});

test("an hour sends at most an eighth of its day, never under 1,000, spread evenly over it", () => {
	assert.deepEqual([getHourCap(2000), getHourCap(8000), getHourCap(16_000), getHourCap(64_000)], [1000, 1000, 2000, 8000]);
	const fresh = getSenderPace({}, { now, env: CLOUD });
	assert.equal(getSenderMs(fresh, 0), 0);
	assert.equal(getSenderMs(fresh, 500), 30 * MINUTE_MS, "the hour's 1,000 spread over it");
	assert.equal(getSenderMs(fresh, 1000), HOUR_MS, "then the next hour's");
	assert.equal(getSenderMs(fresh, 2000), 12 * HOUR_MS, "past the day's 2,000, the next UTC day");
	assert.equal(getSenderMs(fresh, 3000), 13 * HOUR_MS, "whose 4,000 go 1,000 an hour too");
	const busy = getSenderPace({ sentToday: 1500, sentThisHour: 300, inFlight: 200 }, { now, env: CLOUD });
	assert.equal(getSenderMs(busy, 0), 30 * MINUTE_MS, "after this hour's 300 and the 200 another send has queued");
	assert.equal(getSenderMs(busy, 300), 12 * HOUR_MS, "today's 2,000 are used");
	assert.equal(getSenderMs(null, 10_000), 0, "nothing holds Gmail back");
	assert.equal(getSenderPace({}, { now, env: { MAILCHEAP_CLOUD: "" } }), null, "a self-hosted server");
});

test("each batch of Gmail readers starts at its first email's time", () => {
	const starts = getGmailBatchStarts(42, getSenderPace({}, { now, env: CLOUD }));
	const seconds = (ms) => (now.getTime() + ms) / 1000;
	assert.equal(starts[0], null, "the first at once");
	assert.deepEqual(
		[starts[1], starts[19], starts[20], starts[40], starts[41]],
		[seconds(3 * MINUTE_MS), seconds(57 * MINUTE_MS), seconds(HOUR_MS), seconds(12 * HOUR_MS), seconds(12 * HOUR_MS + 3 * MINUTE_MS)]
	);
	assert.ok(starts.slice(1).every((start, index) => index === 0 || start >= starts[index]), "in order");
	const restart = getSenderPace({ cap: 1000, floor: 1000, resumeAt: at(6) }, { now, env: CLOUD });
	assert.equal(getGmailBatchStarts(1, restart)[0], seconds(6 * HOUR_MS), "after a back-off's wait");
});

test("a domain's Gmail days start at the time its send started, so a later day's Gmail readers get it then, not at 00:00 UTC", () => {
	const started = new Date("2026-12-06T20:24:16Z");
	const dayStart = getMinuteOfDay(started);
	assert.equal(dayStart, 20 * 60 + 24);
	assert.equal(getDayStart(started, dayStart).toISOString(), "2026-12-06T20:24:00.000Z");
	assert.equal(getDayStart("2026-12-07T09:00:00Z", dayStart).toISOString(), "2026-12-06T20:24:00.000Z", "still its first day");
	assert.equal(getHourStart("2026-12-06T21:30:00Z", dayStart).toISOString(), "2026-12-06T21:24:00.000Z", "its hours start with its days");
	assert.equal(getDayStart("2026-12-07T09:00:00Z").toISOString(), "2026-12-07T00:00:00.000Z", "00:00 UTC for a domain no send set it for");

	const pace = getSenderPace({ dayStart }, { now: started, env: CLOUD });
	const nextDay = new Date("2026-12-07T20:24:00Z").getTime() - started.getTime();
	assert.equal(getSenderMs(pace, 995), 995 * 3600, "its first hour's 1,000, spread from the start");
	assert.ok(getSenderMs(pace, 1999) < 2 * HOUR_MS, "its first day's 2,000 within its first 2 hours");
	assert.equal(getSenderMs(pace, 2000), nextDay, "the next day's at the same time");
	assert.deepEqual(getGmailDays(pace, 7000).days, [2000, 4000, 1000]);
	const batches = getGmailBatchStarts(140, pace);
	assert.equal(new Date(batches[40] * 1000).toISOString(), "2026-12-07T20:24:00.000Z");
	assert.equal(new Date(batches[120] * 1000).toISOString(), "2026-12-08T20:24:00.000Z");

	const utc = getSenderPace({}, { now: started, env: CLOUD });
	assert.equal(started.getTime() + getSenderMs(utc, 2000), new Date("2026-12-07T00:00:00Z").getTime(), "days of 00:00 UTC sent the next day's under 4 hours later");
});

test("after a back-off, a domain's Gmail day starts again within the first 12 hours of its day, else at the next day's start", () => {
	const dayStart = 9 * 60;
	const restart = (resumeAt) => getBackoffRestart(new Date(resumeAt), dayStart).toISOString();
	assert.equal(restart("2026-12-08T15:00:00Z"), "2026-12-08T15:00:00.000Z", "6 hours into its day");
	assert.equal(restart("2026-12-08T20:59:00Z"), "2026-12-08T20:59:00.000Z");
	assert.equal(restart("2026-12-08T21:00:00Z"), "2026-12-09T09:00:00.000Z", "12 hours in: the next day's start");
	assert.equal(restart("2026-12-09T08:00:00Z"), "2026-12-09T09:00:00.000Z", "late in the day before");
	const pace = getSenderPace({ cap: 200, floor: 200, resumeAt: new Date("2026-12-09T09:00:00Z"), dayStart }, { now: new Date("2026-12-08T22:00:00Z"), env: CLOUD });
	assert.deepEqual(getGmailDays(pace, 700).days, [0, 200, 400, 100], "nothing today, then from the restart");
});

test("a domain's Gmail line: readers, then the others emailed, new contacts and last-chance emails, first come first served", () => {
	const email = (name, fields) => ({ name, kind: "campaign", at: null, sendIndex: 0, index: 0, ...fields });
	const line = sortGmailLine([
		email("last chance", { kind: "last-chance", at: 0 }),
		email("new contact", { firstSend: true, at: 0 }),
		email("other, joining", { sendIndex: 1 }),
		email("other, in line", { at: 5 * HOUR_MS, index: 3 }),
		email("reader, joining", { isReader: true, sendIndex: 1 }),
		email("reader, in line later", { isReader: true, at: 2 * HOUR_MS }),
		email("reader, in line", { isReader: true, at: 0, index: 1 }),
		email("reader, joining, older send", { isReader: true, index: 9 }),
	]);
	assert.deepEqual(
		line.map(({ name }) => name),
		["reader, in line", "reader, in line later", "reader, joining, older send", "reader, joining", "other, in line", "other, joining", "new contact", "last chance"]
	);
});

test("the dashboard says how many Gmail readers get a send today and on the next days", () => {
	const fresh = getSenderPace({ domain: "news.example.org" }, { now, env: CLOUD });
	assert.deepEqual(getGmailDays(fresh, 6103).days, [2000, 4000, 103]);
	assert.deepEqual(getGmailDays(fresh, 2000), { days: null, lastMs: HOUR_MS + 999 * 3600 }, "all of them today");
	assert.equal(getGmailDays(null, 6103), null);
	assert.deepEqual(getGmailDays(getSenderPace({ sentToday: 1800 }, { now, env: CLOUD }), 500).days, [200, 300]);
	assert.deepEqual(getGmailDays(getSenderPace({ sentToday: 2000 }, { now, env: CLOUD }), 500).days, [0, 500], "today's are used");
	const restart = getSenderPace({ cap: 1000, floor: 1000, resumeAt: at(6) }, { now, env: CLOUD });
	assert.deepEqual(getGmailDays(restart, 5000).days, [1000, 2000, 2000], "after the wait, from where it starts again");
	assert.deepEqual(getGmailDays(restart, 800).days, [800], "after the wait, even when they fit today");
	assert.equal(getPace({ sender: { domain: "news.example.org" }, now, env: CLOUD }).sender.domain, "news.example.org");
	assert.equal(getPace({ env: { MAILCHEAP_CLOUD: "" } }), null, "a self-hosted server sends at full speed");
	assert.deepEqual([formatPaceTime(0.4), formatPaceTime(0.01), formatPaceTime(27), formatPaceTime(81)], ["24 minutes", "1 minute", "27 hours", "about 3 days"]);
});

describe("a domain's Gmail pace", () => {
	let app;
	let m;

	// contacts: { gmail, others }, all mailed before unless isNew, so no first-send steps hold them back.
	async function setup(email, { gmail = 0, others = 0, isNew = false } = {}) {
		const user = await signIn(email);
		await activate(user, { limitOverrides: { emailsPerMonth: 100_000, subscribers: 100_000 } });
		const slug = email.split("@")[0];
		const url = await as(user, () => catchRedirect(m.newsletters.saveNewsletter(null, form({ name: slug, slug, postalAddress: "1 Main St" }))));
		user.newsletterId = url.split("/").at(-1);
		await addAuthor(user);
		const contact = (address) => ({
			accountId: user.accountId,
			newsletterId: user.newsletterId,
			email: address,
			status: "active",
			...(!isNew && { lastSentAt: new Date(Date.now() - 3 * DAY_MS), lastIssueAt: new Date(Date.now() - 3 * DAY_MS) }),
		});
		await m.Contact.insertMany([
			...Array.from({ length: gmail }, (_, index) => contact(`mailcheap-test-${slug}-${index}@gmail.com`)),
			...Array.from({ length: others }, (_, index) => contact(`reader${index}@${slug}.example.org`)),
		]);
		return user;
	}

	// Gmail contacts mailed before who opened.
	async function addReaders(user, count) {
		const mailed = new Date(Date.now() - 3 * DAY_MS);
		await m.Contact.insertMany(
			Array.from({ length: count }, (_, index) => ({
				accountId: user.accountId,
				newsletterId: user.newsletterId,
				email: `mailcheap-test-reader-${index}@gmail.com`,
				status: "active",
				lastSentAt: mailed,
				lastIssueAt: mailed,
				lastOpenAt: mailed,
			}))
		);
	}

	async function draft(user) {
		const draftUrl = await as(user, () => catchRedirect(m.campaigns.createCampaign(user.newsletterId)));
		const campaignId = draftUrl.split("/").at(-1);
		await as(user, () => m.campaigns.saveCampaign(campaignId, { subject: "Issue", previewText: "Hi", body: "<p>Hello</p>" }));
		return campaignId;
	}

	async function send(user, campaignId) {
		const from = published.length;
		assert.deepEqual(await as(user, () => m.campaigns.sendCampaign(campaignId, {})), { ok: true });
		return published.slice(from).filter(({ url }) => url.endsWith("/api/jobs/send-batch"));
	}

	async function run(jobs) {
		const results = [];
		for (const job of jobs) {
			const route = job.url.endsWith("check-first-send") ? m.checkRoute : m.sendBatchRoute;
			results.push(await (await route.POST(jsonRequest(job.url, { method: "POST", body: job.body }))).json());
		}
		return results;
	}

	const isGmail = async (batch) =>
		(await m.Message.find({ accountId: batch.body.accountId, _id: { $in: batch.body.messageIds } }).select({ provider: 1 }).lean()).every(
			({ provider }) => provider === "gmail"
		);
	const startOf = (batch, start) => (batch.notBefore === undefined ? start : batch.notBefore * 1000);
	const campaignOf = (user, campaignId) => m.Campaign.findOne({ accountId: user.accountId, _id: campaignId }).lean();
	const newsletterOf = (user) => m.Newsletter.findOne({ accountId: user.accountId, _id: user.newsletterId }).lean();
	const identityOf = async (user) => (await m.sender.loadSender({ _id: user.accountId }, await newsletterOf(user))).identity;
	const domainOf = async (user) => m.SenderDomain.findOne({ accountId: user.accountId, domain: await identityOf(user) }).lean();
	// The pace a send starting at start has, from its domain's day start.
	const paceAt = async (user, start) => getSenderPace({ dayStart: (await domainOf(user))?.dayStart ?? 0 }, { now: new Date(start), env: CLOUD });

	// Gmail emails of the newsletter that went out at each time, with what Gmail answered.
	async function addHistory(user, rows) {
		const { Types } = (await import("mongoose")).default;
		const docs = rows.flatMap(({ sentAt, count, refused = 0, complained = 0, bounced = 0 }) => {
			const campaignId = new Types.ObjectId();
			return Array.from({ length: count }, (_, index) => ({
				accountId: user.accountId,
				newsletterId: user.newsletterId,
				campaignId,
				contactId: new Types.ObjectId(),
				kind: "campaign",
				email: `history-${sentAt.getTime()}-${index}@gmail.com`,
				provider: "gmail",
				status: "sent",
				sentAt,
				...(index < refused && { refusedAt: sentAt }),
				...(index >= refused && index < refused + complained && { complainedAt: sentAt }),
				...(index >= count - bounced && { bouncedAt: sentAt }),
			}));
		});
		await m.Message.insertMany(docs);
	}

	before(async () => {
		app = await startTestApp({ QSTASH_CURRENT_SIGNING_KEY: "sig-current", QSTASH_NEXT_SIGNING_KEY: "sig-next", SEND_RATE_PER_SECOND: "1000" });
		m = {
			newsletters: await import("../app/(app)/newsletters/actions.js"),
			campaigns: await import("../app/(app)/campaigns/actions.js"),
			sendBatchRoute: await import("../app/api/jobs/send-batch/route.js"),
			checkRoute: await import("../app/api/jobs/check-first-send/route.js"),
			warmup: await import("../lib/sender-warmup.js"),
			sender: await import("../lib/sender.js"),
			Campaign: (await import("../models/Campaign.js")).default,
			Contact: (await import("../models/Contact.js")).default,
			Message: (await import("../models/Message.js")).default,
			Newsletter: (await import("../models/Newsletter.js")).default,
			SenderDomain: (await import("../models/SenderDomain.js")).default,
		};
	});

	after(() => app?.stop());

	test("its history counts: twice its best Gmail day of the last 45, a bad day for refusals or complaints, never bounces", async () => {
		const user = await setup("history-domain@example.com");
		const account = { _id: user.accountId };
		const domain = await identityOf(user);
		await m.Newsletter.updateOne({ accountId: user.accountId, _id: user.newsletterId }, { $set: { sendingDomain: domain } });
		const day = (days, hours = 9) => new Date(getDayStart(now).getTime() + days * DAY_MS + hours * HOUR_MS);
		await addHistory(user, [
			{ sentAt: day(-60), count: 3000 },
			{ sentAt: day(-5), count: 1200 },
			{ sentAt: day(-3), count: 400, bounced: 40 },
		]);
		const warm = await m.warmup.getSenderWarmup(account, domain, now);
		assert.deepEqual([warm.cap, warm.best], [2400, 1200], "its 1,200 day; the one 60 days ago is too old, and bounces are a list's");

		await addHistory(user, [{ sentAt: day(-2), count: 1000, refused: 30 }]);
		assert.deepEqual(
			[(await m.warmup.getSenderWarmup(account, domain, now)).cap, (await m.warmup.getSenderWarmup(account, domain, now)).floor],
			[500, 500],
			"refusals over the pause level: the next day starts again from half of it, at least 200"
		);
		await addHistory(user, [{ sentAt: day(-1), count: 450 }]);
		assert.equal((await m.warmup.getSenderWarmup(account, domain, now)).cap, 900, "then grows from there");

		await addHistory(user, [{ sentAt: day(0, 11), count: 300 }, { sentAt: day(0, 12), count: 20 }]);
		const today = await m.warmup.getSenderWarmup(account, domain, new Date(day(0, 12).getTime() + 10 * MINUTE_MS));
		assert.deepEqual([today.sentToday, today.sentThisHour, today.resumeAt], [320, 20, null]);
	});

	test("an admin starts a domain higher, with a note, or starts it over", async () => {
		const user = await setup("admin-start@example.com");
		const account = { _id: user.accountId };
		const domain = await identityOf(user);
		await m.Newsletter.updateOne({ accountId: user.accountId, _id: user.newsletterId }, { $set: { sendingDomain: domain } });
		const start = { accountId: user.accountId, domain, by: "admin@example.com", now };
		assert.deepEqual(await m.warmup.setDomainStart({ ...start, startAt: 40_000, note: "Moving" }), { error: "Domain not found" });
		await m.warmup.startSenderWarmup(account, await newsletterOf(user), domain, now);
		for (const startAt of [0, 1.5, "lots", 2_000_000]) {
			assert.match((await m.warmup.setDomainStart({ ...start, startAt, note: "Moving" })).error, /^Start between 1 and 1,000,000/);
		}
		assert.deepEqual(await m.warmup.setDomainStart({ ...start, startAt: 40_000, note: " " }), { error: "Say why, for the next admin" });
		assert.deepEqual(await m.warmup.setDomainStart({ ...start, startAt: 40_000, note: "Sends 40,000 a day from another platform" }), { ok: true });
		assert.equal((await m.warmup.getSenderWarmup(account, domain, now)).cap, 40_000);
		const [listed] = await m.warmup.listSenderDomains(user.accountId, now);
		assert.deepEqual(
			[listed.domain, listed.cap, listed.startAt, listed.startNote],
			[domain, 40_000, 40_000, "Sends 40,000 a day from another platform"]
		);

		await addHistory(user, [{ sentAt: new Date(now.getTime() - 2 * DAY_MS), count: 1500 }]);
		assert.equal((await m.warmup.getSenderWarmup(account, domain, now)).cap, 40_000, "its start holds while its days are under it");
		const later = new Date(now.getTime() + HOUR_MS);
		assert.deepEqual(await m.warmup.startDomainOver({ accountId: user.accountId, domain, by: "admin@example.com", now: later }), { ok: true });
		const over = await m.warmup.getSenderWarmup(account, domain, new Date(later.getTime() + DAY_MS));
		assert.deepEqual([over.cap, over.best], [2000, 0], "its days before are forgotten, and so is its start");
		const kept = await m.SenderDomain.findOne({ accountId: user.accountId, domain }).lean();
		assert.deepEqual([kept.startAt, kept.startNote, kept.startBy], [undefined, undefined, "admin@example.com"]);
	});

	test("a day the check pauses waits for the next UTC day, which starts again from half of what it sent", async () => {
		const user = await setup("check-restart@example.com");
		const account = { _id: user.accountId };
		const domain = await identityOf(user);
		await m.Newsletter.updateOne({ accountId: user.accountId, _id: user.newsletterId }, { $set: { sendingDomain: domain } });
		await addHistory(user, [{ sentAt: at(-3), count: 1400 }]);
		const tomorrow = new Date(getDayStart(now).getTime() + DAY_MS);
		assert.equal((await m.warmup.restartDomainTomorrow(account, domain, { why: "check", now })).getTime(), tomorrow.getTime());
		const waiting = await m.warmup.getSenderWarmup(account, domain, now);
		assert.deepEqual([waiting.cap, waiting.sentToday, waiting.resumeAt?.getTime()], [700, 0, tomorrow.getTime()]);
		const pace = getSenderPace({ ...waiting, domain }, { now, env: CLOUD });
		assert.equal(getSenderMs(pace, 0), 12 * HOUR_MS);
		const next = await m.warmup.getSenderWarmup(account, domain, new Date(tomorrow.getTime() + DAY_MS + HOUR_MS));
		assert.equal(next.cap, 700, "a day with nothing sent since leaves it there");
	});

	test("its days count from its day start: its best day, today's and this hour's Gmail emails", async () => {
		const user = await setup("day-start-history@example.com");
		const account = { _id: user.accountId };
		const domain = await identityOf(user);
		await m.Newsletter.updateOne({ accountId: user.accountId, _id: user.newsletterId }, { $set: { sendingDomain: domain } });
		const utc = (days, hours) => new Date(getDayStart(now).getTime() + days * DAY_MS + hours * HOUR_MS);
		await addHistory(user, [
			{ sentAt: utc(-2, 23), count: 1000 },
			{ sentAt: utc(-1, 1), count: 1000 },
			{ sentAt: utc(-1, 21), count: 300 },
			{ sentAt: utc(0, 11.5), count: 20 },
		]);
		const read = async (dayStart) => {
			await m.SenderDomain.updateOne({ accountId: user.accountId, domain }, { $set: { dayStart } }, { upsert: true });
			const { cap, best, sentToday, sentThisHour } = await m.warmup.getSenderWarmup(account, domain, now);
			return [cap, best, sentToday, sentThisHour];
		};
		assert.deepEqual(await read(20 * 60 + 30), [4000, 2000, 320, 20], "a day from 20:30 UTC holds the 23:00 and 01:00 emails, and today began at 20:30");
		assert.deepEqual(await read(0), [2600, 1300, 20, 0], "00:00 UTC splits them, and puts the 21:00 ones on the day before");
	});

	test("a day the check pauses waits for its domain's next day start", async () => {
		const user = await setup("day-start-restart@example.com");
		const account = { _id: user.accountId };
		const domain = await identityOf(user);
		await m.Newsletter.updateOne({ accountId: user.accountId, _id: user.newsletterId }, { $set: { sendingDomain: domain } });
		await m.SenderDomain.updateOne({ accountId: user.accountId, domain }, { $set: { dayStart: 9 * 60 } }, { upsert: true });
		await addHistory(user, [{ sentAt: at(-4), count: 600 }, { sentAt: at(-2), count: 800 }]);
		const restartAt = await m.warmup.restartDomainTomorrow(account, domain, { why: "check", now });
		assert.equal(restartAt.toISOString(), "2026-10-14T09:00:00.000Z");
		const kept = await m.SenderDomain.findOne({ accountId: user.accountId, domain }).lean();
		assert.deepEqual([kept.restartCap, kept.dayStart], [400, 9 * 60], "half of the 800 sent since 09:00, its day's start");
	});

	test("a send sets its domain's days to start at its own time, unless Gmail readers still wait, a restart is due or Gmail got some since its day started", async () => {
		const user = await setup("day-start-set@example.com", { gmail: 2500 });
		const account = { _id: user.accountId };
		const first = await draft(user);
		const start = Date.now();
		await send(user, first);
		const domain = await identityOf(user);
		const own = (await domainOf(user)).dayStart;
		assert.ok([getMinuteOfDay(start), getMinuteOfDay(Date.now())].includes(own));

		const other = (own + 600) % (24 * 60);
		const setDomain = (fields) => m.SenderDomain.updateOne({ accountId: user.accountId, domain }, fields);
		await setDomain({ $set: { dayStart: other } });
		const second = await draft(user);
		await send(user, second);
		assert.equal((await domainOf(user)).dayStart, other, "the first send's Gmail readers still wait: the second goes by its days");

		for (const id of [first, second]) assert.deepEqual(await as(user, () => m.campaigns.pauseCampaign(id)), { ok: true });
		assert.deepEqual(await as(user, () => m.campaigns.resumeCampaign(first)), { ok: true });
		assert.equal((await domainOf(user)).dayStart, other, "a send going on keeps them");
		assert.deepEqual(await as(user, () => m.campaigns.pauseCampaign(first)), { ok: true });

		const preview = async () => {
			const starting = await m.warmup.getSenderVolumes(account, await newsletterOf(user), domain, { isStarting: true });
			return starting.dayStart === other ? "kept" : starting.dayStart === getMinuteOfDay(Date.now()) ? "own" : starting.dayStart;
		};
		assert.equal(await preview(), "own", "nothing waits: a send starting now would start them at its time");
		assert.equal((await m.warmup.getSenderVolumes(account, await newsletterOf(user), domain)).dayStart, other, "the domain's, for a send going out");
		await setDomain({ $set: { restartAt: new Date(Date.now() + HOUR_MS), restartCap: 200, restartWhy: "check" } });
		assert.equal(await preview(), "kept", "a restart is due");
		await setDomain({ $unset: { restartAt: 1, restartCap: 1, restartWhy: 1 } });
		await addHistory(user, [{ sentAt: new Date(Date.now() - MINUTE_MS), count: 10 }]);
		assert.equal(await preview(), "kept", "Gmail got some since its day started");
	});

	test("its first send: other inboxes at once, Gmail readers at the pace, its first day's 2,000 at most", async () => {
		const user = await setup("new-shared@example.com", { gmail: 2500, others: 500 });
		const campaignId = await draft(user);
		const start = Date.now();
		const batches = await send(user, campaignId);
		assert.equal(batches.length, 60);
		const gmail = [];
		for (const batch of batches) {
			if (await isGmail(batch)) gmail.push(batch);
			else assert.equal(batch.notBefore, undefined, "other inboxes at once");
		}
		assert.equal(gmail.length, 50);
		const { dayStart } = await domainOf(user);
		assert.ok([getMinuteOfDay(start), getMinuteOfDay(Date.now())].includes(dayStart), "its days start at the time it started");
		const expected = getGmailBatchStarts(50, await paceAt(user, start));
		gmail.forEach((batch, index) => assert.ok(Math.abs(startOf(batch, start) - (expected[index] ?? start / 1000) * 1000) < MINUTE_MS));
		const tomorrow = getDayStart(start, dayStart).getTime() + DAY_MS;
		assert.ok(gmail.filter((batch) => startOf(batch, start) < tomorrow).length <= 40, "2,000 at most on its first day");
		const byHour = Map.groupBy(gmail, (batch) => Math.floor(startOf(batch, start) / HOUR_MS));
		assert.ok([...byHour.values()].every((group) => group.length <= 20), "1,000 at most an hour");
		const waiting = await m.Message.countDocuments({ accountId: user.accountId, campaignId, sendAfter: { $gt: new Date() } });
		assert.equal(waiting, gmail.filter(({ notBefore }) => notBefore !== undefined).length * 50, "Gmail readers set for later say so");
		const campaign = await campaignOf(user, campaignId);
		const endsAt = start + getSenderMs(await paceAt(user, start), 2499);
		assert.ok(Math.abs(campaign.sendingUntil.getTime() - endsAt) < MINUTE_MS);
		const identity = await identityOf(user);
		const domain = await m.SenderDomain.findOne({ accountId: user.accountId, domain: identity }).lean();
		assert.ok(Math.abs(domain.startedAt.getTime() - start) < MINUTE_MS, "kept from its first send");

		const second = await setup("new-shared-second@example.com", { gmail: 10 });
		const other = await send(second, await draft(second));
		assert.ok(other.every(({ notBefore }) => notBefore === undefined), "another account's domain has its own pace");

		const sameDay = await send(user, await draft(user));
		const sameDayGmail = [];
		for (const batch of sameDay) if (await isGmail(batch)) sameDayGmail.push(batch);
		assert.equal(sameDayGmail.length, 50);
		assert.ok(
			sameDayGmail.every((batch) => startOf(batch, start) >= startOf(gmail.at(-1), start)),
			"a second send: its Gmail readers after the first send's"
		);
	});

	test("resuming publishes Gmail readers again at the pace, and an older batch of theirs leaves them for their time", async () => {
		const user = await setup("paused-shared@example.com", { gmail: 2500 });
		const campaignId = await draft(user);
		const batches = await send(user, campaignId);
		const last = batches.at(-1);
		assert.ok(last.notBefore * 1000 > Date.now() + HOUR_MS, "past its first day's 2,000");
		assert.deepEqual(await as(user, () => m.campaigns.pauseCampaign(campaignId)), { ok: true });
		const from = published.length;
		const start = Date.now();
		assert.deepEqual(await as(user, () => m.campaigns.resumeCampaign(campaignId)), { ok: true });
		const resumed = published.slice(from).filter(({ url }) => url.endsWith("/api/jobs/send-batch"));
		assert.equal(resumed.length, 50);
		const expected = getGmailBatchStarts(50, await paceAt(user, start));
		resumed.forEach((batch, index) => assert.ok(Math.abs(startOf(batch, start) - (expected[index] ?? start / 1000) * 1000) < MINUTE_MS));

		const [early] = await run([{ ...last, notBefore: undefined }]);
		assert.equal(early.sent, 0, "a batch delivered early leaves them for their time");
		assert.equal(await m.Message.countDocuments({ accountId: user.accountId, campaignId, status: "sent" }), 0);
	});

	test("a paused send's Gmail readers hold no one back, and go after what's in flight when it goes on", async () => {
		const user = await setup("paused-in-flight@example.com", { gmail: 2500 });
		const account = { _id: user.accountId };
		const paused = await draft(user);
		await send(user, paused);
		assert.deepEqual(await as(user, () => m.campaigns.pauseCampaign(paused)), { ok: true });
		const domain = await identityOf(user);
		const inFlight = async () => (await m.warmup.getSenderVolumes(account, await newsletterOf(user), domain)).inFlight;
		assert.equal(await inFlight(), 0, "none of the paused send's 2,500");

		const start = Date.now();
		const next = [];
		for (const batch of await send(user, await draft(user))) if (await isGmail(batch)) next.push(batch);
		assert.equal(next.length, 50);
		const expected = getGmailBatchStarts(50, await paceAt(user, start));
		next.forEach((batch, index) =>
			assert.ok(Math.abs(startOf(batch, start) - (expected[index] ?? start / 1000) * 1000) < MINUTE_MS, "as if nothing waited before it")
		);
		assert.equal(await inFlight(), 2500, "the next send's, going out");

		const from = published.length;
		assert.deepEqual(await as(user, () => m.campaigns.resumeCampaign(paused)), { ok: true });
		const resumed = published.slice(from).filter(({ url }) => url.endsWith("/api/jobs/send-batch"));
		assert.equal(resumed.length, 50);
		assert.ok(
			resumed.every((batch) => startOf(batch, start) >= startOf(next.at(-1), start)),
			"when it goes on, its Gmail readers after the next send's"
		);
	});

	test("two sends from one domain share its Gmail days readers first: a later send's readers go before an earlier one's others", async () => {
		const user = await setup("readers-first@example.com", { gmail: 2500 });
		const earlier = await draft(user);
		const first = await send(user, earlier);
		await addReaders(user, 1000);
		const later = await draft(user);
		const start = Date.now();
		const second = await send(user, later);
		const expected = getGmailBatchStarts(120, await paceAt(user, start));
		assert.equal(second.length, 120, "its 3,500 Gmail readers, and the earlier send's 2,500 at their new times");
		second.forEach((batch, index) => assert.ok(Math.abs(startOf(batch, start) - (expected[index] ?? start / 1000) * 1000) < MINUTE_MS));
		const kinds = await Promise.all(
			second.map(async (batch) => {
				const messages = await m.Message.find({ accountId: user.accountId, _id: { $in: batch.body.messageIds } }).select({ campaignId: 1, email: 1 }).lean();
				const isLater = messages.every(({ campaignId }) => String(campaignId) === later);
				const isEarlier = messages.every(({ campaignId }) => String(campaignId) === earlier);
				const isReader = messages.every(({ email }) => email.includes("-reader-"));
				return isLater && isReader ? "readers" : isEarlier ? "earlier" : isLater && !messages.some(({ email }) => email.includes("-reader-")) ? "others" : "mixed";
			})
		);
		assert.deepEqual(
			[kinds.slice(0, 20), kinds.slice(20, 70), kinds.slice(70)].map((part) => [...new Set(part)]),
			[["readers"], ["earlier"], ["others"]],
			"its readers, then the earlier send's emails, then its others"
		);

		const [early] = await run([first[0]]);
		assert.equal(early.sent, 0, "a batch the earlier send published leaves its emails for their new time");
		const [readers] = await run([second[0]]);
		assert.equal(readers.sent, 50);
		const pushed = await campaignOf(user, earlier);
		assert.ok(pushed.sendingUntil.getTime() >= expected[69] * 1000 - MINUTE_MS, "the earlier send ends later");
	});

	test("a line QStash refuses leaves the other send's emails their time and their batches", async () => {
		const user = await setup("line-refused@example.com", { gmail: 2500 });
		const earlier = await draft(user);
		const first = await send(user, earlier);
		await addReaders(user, 1000);
		const later = await draft(user);
		const timesOf = async () =>
			(await m.Message.find({ accountId: user.accountId, campaignId: earlier }).sort({ _id: 1 }).select({ sendAfter: 1 }).lean()).map(({ sendAfter }) => sendAfter?.getTime() ?? null);
		const before = await timesOf();
		const { Client } = await import("./stubs/qstash.mjs");
		const { batchJSON } = Client.prototype;
		Client.prototype.batchJSON = async () => {
			throw new Error("QStash is down");
		};
		try {
			const result = await as(user, () => m.campaigns.sendCampaign(later, {}));
			assert.match(result.error, /Could not queue the campaign/);
		} finally {
			Client.prototype.batchJSON = batchJSON;
		}
		assert.deepEqual(await timesOf(), before);
		const [kept] = await run([first[0]]);
		assert.equal(kept.sent, 50);
	});

	test("new contacts a send still holds take no place in its domain's line", async () => {
		const user = await setup("held-not-in-line@example.com", { gmail: 5000, isNew: true });
		const identity = await identityOf(user);
		await m.Newsletter.updateOne({ accountId: user.accountId, _id: user.newsletterId }, { $set: { sendingDomain: identity } });
		await send(user, await draft(user));
		const { inFlight } = await m.warmup.getSenderVolumes({ _id: user.accountId }, await newsletterOf(user), identity);
		assert.equal(inFlight, 1000, "its first step's, not the 4,000 it holds");
	});

	test("a step is judged once its emails are out, its Gmail readers the pace sends later included", async () => {
		const user = await setup("steps-and-gmail@example.com", { gmail: 5000, isNew: true });
		const identity = await identityOf(user);
		await m.Newsletter.updateOne({ accountId: user.accountId, _id: user.newsletterId }, { $set: { sendingDomain: identity } });
		const campaignId = await draft(user);
		const from = published.length;
		await send(user, campaignId);
		const firstStep = published.slice(from);
		const firstBatches = firstStep.filter(({ url }) => url.endsWith("send-batch"));
		assert.equal(firstBatches.length, 20, "the first 1,000");
		const due = firstBatches.filter(({ notBefore }) => notBefore === undefined);
		assert.ok(due.length >= 1 && due.length < 20);
		await run(due);
		const sentNow = due.length * 50;
		assert.equal(await m.Message.countDocuments({ accountId: user.accountId, campaignId, status: "sent" }), sentNow);
		await m.Message.updateMany({ accountId: user.accountId, campaignId, status: "sent" }, { $set: { status: "delivered", deliveredAt: new Date() } });

		const beforeWait = published.length;
		const [waiting] = await run(firstStep.filter(({ url }) => url.endsWith("check-first-send")));
		assert.deepEqual([waiting.waiting, waiting.due, waiting.sent], [true, 1000 - sentNow, sentNow], "not judged on its first few");
		const lastStart = Math.max(...firstBatches.map(({ notBefore }) => notBefore ?? 0)) * 1000;
		const [recheck] = published.slice(beforeWait).filter(({ url }) => url.endsWith("check-first-send"));
		assert.ok(Math.abs(recheck.notBefore * 1000 - (lastStart + 10 * MINUTE_MS)) < MINUTE_MS, "checked again after its last Gmail readers");

		// Their time comes.
		await m.Message.updateMany({ accountId: user.accountId, campaignId, status: "queued" }, { $set: { sendAfter: new Date(Date.now() - MINUTE_MS) } });
		await run(firstBatches.filter(({ notBefore }) => notBefore !== undefined));
		await m.Message.updateMany({ accountId: user.accountId, campaignId, status: "sent" }, { $set: { status: "delivered", deliveredAt: new Date() } });
		const [judged] = await run([recheck]);
		assert.deepEqual([judged.released, judged.step, judged.sent], [1500, 2, 1000]);
	});
});
