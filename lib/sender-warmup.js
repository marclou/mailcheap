import { scoped } from "@/lib/account-scope";
import { BACKOFF, GMAIL_WARMUP, isCloud } from "@/lib/config";
import { judgeRates } from "@/lib/rate-levels";
import { formatPaceTime, getDayStart, getGmailDayCap, getHourStart, getMinuteOfDay, getRestartCap } from "@/lib/send-spread";
import { getSendingDomain } from "@/lib/sender-rules";
import { CAMPAIGN_MESSAGE_KINDS } from "@/lib/sending-rules";
import Campaign from "@/models/Campaign";
import Message from "@/models/Message";
import Newsletter from "@/models/Newsletter";
import SenderDomain from "@/models/SenderDomain";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const MAX_NOTE_LENGTH = 200;

// The account's newsletters sending from a domain: the ones that last sent from it, and the ones whose from address is
// on it now.
export async function findDomainNewsletterIds(account, domain) {
	const newsletters = await Newsletter.find(scoped(account)).select({ fromEmail: 1, slug: 1, sendingDomain: 1 }).lean();
	return newsletters
		.filter((newsletter) => newsletter.sendingDomain === domain || getSendingDomain(newsletter) === domain)
		.map(({ _id }) => _id);
}

function gmailOf(newsletterIds) {
	return { newsletterId: { $in: newsletterIds }, kind: { $in: CAMPAIGN_MESSAGE_KINDS }, provider: "gmail" };
}

const counted = (field) => ({ $sum: { $cond: [{ $ifNull: [`$${field}`, false] }, 1, 0] } });

// The domain's Gmail emails on each of its days (dayStart) from since to today, and whether the inbox answered the day
// badly: refusals or complaints over the pause levels (lib/rate-levels.js). Bounces are about a list, which the rate
// checks judge.
async function readGmailDays(account, newsletterIds, since, until, dayStart) {
	if (since >= until || newsletterIds.length === 0) return [];
	const rows = await Message.aggregate([
		{ $match: scoped(account, { ...gmailOf(newsletterIds), sentAt: { $gte: since, $lt: until } }) },
		{
			$group: {
				_id: { $dateToString: { format: "%Y-%m-%d", date: { $subtract: ["$sentAt", dayStart * MINUTE_MS] } } },
				sent: { $sum: 1 },
				refused: counted("refusedAt"),
				complained: counted("complainedAt"),
			},
		},
		{ $sort: { _id: 1 } },
	]);
	return rows.map(({ sent, refused, complained }) => ({ sent, isBad: Boolean(judgeRates({ sent, refused, complained })) }));
}

// A kept domain's restart: its own (or, from before restarts were kept, its back-off's), else for a domain it never sent
// from, another of the account's domains backing off now or waiting for the day its back-off restarts, so moving to
// another domain doesn't skip it, with its days.
async function findRestart(account, kept, now) {
	if (kept?.restartAt && kept.restartCap) return { at: new Date(kept.restartAt), cap: kept.restartCap };
	if (kept?.backoffAt && kept.startedAt && kept.firstDay) return { at: new Date(kept.startedAt), cap: kept.firstDay };
	if (kept) return null;
	const backingOff = await SenderDomain.findOne(
		scoped(account, { $or: [{ backoffAt: { $gt: new Date(now.getTime() - BACKOFF.hours * HOUR_MS) } }, { restartWhy: "backoff", restartAt: { $gt: now } }] })
	)
		.sort({ backoffAt: -1 })
		.lean();
	if (!backingOff?.restartAt) return null;
	return { at: new Date(backingOff.restartAt), cap: Math.min(GMAIL_WARMUP.firstDay, backingOff.restartCap), dayStart: backingOff.dayStart ?? 0 };
}

function latest(...dates) {
	const times = dates.filter(Boolean).map((date) => new Date(date).getTime());
	return times.length > 0 ? new Date(Math.max(...times)) : null;
}

// How a domain's Gmail emails are paced now (lib/send-spread.js getSenderPace): its history counts, from the last
// GMAIL_WARMUP.lookbackDays, an admin's start over, or its last restart, whichever is latest; an admin's start sets where
// it begins; a restart in the future holds Gmail back until then. Its days start at its day start (dayStart), or for a
// send starting now (isStarting), at the send's own time when nothing of the domain's waits: no restart to come, no
// Gmail email sent since its day started and none queued, so no day starts less than a day after the one before.
// { cap, best, floor, sentToday, sentThisHour, resumeAt, dayStart }.
export async function getSenderWarmup(account, domain, now = new Date(), { isStarting = false } = {}) {
	const [kept, newsletterIds] = await Promise.all([SenderDomain.findOne(scoped(account, { domain })).lean(), findDomainNewsletterIds(account, domain)]);
	const restart = await findRestart(account, kept, now);
	const dayStart = kept?.dayStart ?? restart?.dayStart ?? 0;
	const warmup = await readWarmup(account, { kept, restart, newsletterIds, dayStart }, now);
	if (!isStarting || warmup.resumeAt || warmup.sentToday > 0) return warmup;
	const own = getMinuteOfDay(now);
	if (own === dayStart || (await countInFlight(account, newsletterIds)).others > 0) return warmup;
	return readWarmup(account, { kept, restart, newsletterIds, dayStart: own }, now);
}

async function readWarmup(account, { kept, restart, newsletterIds, dayStart }, now) {
	const isRestartLast = Boolean(restart) && !(kept?.resetAt && new Date(kept.resetAt) > restart.at);
	const anchor = latest(kept?.resetAt, restart?.at);
	const todayStart = getDayStart(now, dayStart);
	const since = latest(new Date(todayStart.getTime() - GMAIL_WARMUP.lookbackDays * DAY_MS), anchor);
	const days = await readGmailDays(account, newsletterIds, since, todayStart, dayStart);
	const { cap, best, floor } = getGmailDayCap(days, { floor: isRestartLast ? restart.cap : (kept?.startAt ?? GMAIL_WARMUP.firstDay) });
	const dayFrom = latest(todayStart, anchor);
	const hourFrom = latest(getHourStart(now, dayStart), anchor);
	const gmail = gmailOf(newsletterIds);
	const [sentToday, sentThisHour] =
		dayFrom > now || newsletterIds.length === 0
			? [0, 0]
			: await Promise.all([
					Message.countDocuments(scoped(account, { ...gmail, sentAt: { $gte: dayFrom } })),
					Message.countDocuments(scoped(account, { ...gmail, sentAt: { $gte: hourFrom } })),
				]);
	const resumeAt = restart && restart.at > now ? restart.at : null;
	return { cap, best, floor, sentToday, sentThisHour, resumeAt, dayStart, newsletterIds };
}

// At a send: the domain kept from its first send, for every newsletter of the account sending from it, and the domain the
// newsletter sends from. A domain first kept while another of the account's backs off takes its restart and its days
// along. A send starting (not one going on, isResuming) sets when the domain's days start (getSenderWarmup).
export async function startSenderWarmup(account, newsletter, domain, now = new Date(), { isResuming = false } = {}) {
	const inherited = await findRestart(account, null, now);
	const restart = inherited && { restartAt: inherited.at, restartCap: inherited.cap, restartWhy: "backoff" };
	const { dayStart } = await getSenderWarmup(account, domain, now, { isStarting: !isResuming });
	const update = isResuming
		? { $setOnInsert: { startedAt: now, dayStart, ...restart } }
		: { $setOnInsert: { startedAt: now, ...restart }, $set: { dayStart } };
	try {
		await SenderDomain.updateOne(scoped(account, { domain }), update, { upsert: true });
	} catch (error) {
		// Another send of the domain kept it first.
		if (error?.code !== 11000) throw error;
	}
	if (newsletter.sendingDomain !== domain) {
		await Newsletter.updateOne(scoped(account, { _id: newsletter._id }), { $set: { sendingDomain: domain } });
	}
}

// The Gmail emails the account's other sends going out from the domain have queued (others), which go before a new
// send's unless they share the line (lib/sending.js publishGmailLine): a paused send's hold no one back, and are paced
// again when it goes on, and new contacts a send still holds join the line when their step goes. campaign: the send being
// scheduled, whose own don't count; isReleasing: a step of it, after its own already queued too. { inFlight, others }.
async function countInFlight(account, newsletterIds, { campaignId = null, isReleasing = false } = {}) {
	const going = await Campaign.find(scoped(account, { newsletterId: { $in: newsletterIds }, status: "sending", ...(campaignId && { _id: { $ne: campaignId } }) }))
		.select({ _id: 1 })
		.lean();
	const queued = { ...gmailOf(newsletterIds), sentAt: null, status: "queued" };
	const [others, own] = await Promise.all([
		going.length > 0 ? Message.countDocuments(scoped(account, { ...queued, campaignId: { $in: going.map(({ _id }) => _id) } })) : 0,
		campaignId && isReleasing ? Message.countDocuments(scoped(account, { ...queued, campaignId })) : 0,
	]);
	return { inFlight: others + own, others };
}

// What the dashboard needs for the pace of the domain a newsletter sends from (getSenderPace). isStarting: for a send
// about to start, whose own time its days may start at.
export async function getSenderVolumes(account, newsletter, domain, { now = new Date(), isStarting = false } = {}) {
	const { newsletterIds, ...warmup } = await getSenderWarmup(account, domain, now, { isStarting });
	return { ...warmup, inFlight: (await countInFlight(account, newsletterIds)).inFlight, domain };
}

// For a send's batches: the domain its newsletter sent from when it was queued, with what it sent today, what the
// account's other sends going out from it have queued, and its newsletters. null before its first send.
export async function getCampaignSenderVolumes(campaign, { isReleasing = false, now = new Date() } = {}) {
	const account = { _id: campaign.accountId };
	const newsletter = await Newsletter.findOne(scoped(account, { _id: campaign.newsletterId })).select({ sendingDomain: 1 }).lean();
	const domain = newsletter?.sendingDomain;
	if (!domain) return null;
	const { newsletterIds, ...warmup } = await getSenderWarmup(account, domain, now);
	return { ...warmup, ...(await countInFlight(account, newsletterIds, { campaignId: campaign._id, isReleasing })), newsletterIds, domain };
}

// A day the inbox answered the domain badly (the opens check): its Gmail emails wait for its next day's start, which
// starts again from half of what it sent today.
export async function restartDomainTomorrow(account, domain, { why, now = new Date() }) {
	const [kept, newsletterIds] = await Promise.all([SenderDomain.findOne(scoped(account, { domain })).select({ dayStart: 1 }).lean(), findDomainNewsletterIds(account, domain)]);
	const todayStart = getDayStart(now, kept?.dayStart ?? 0);
	const sentToday = await Message.countDocuments(scoped(account, { ...gmailOf(newsletterIds), sentAt: { $gte: todayStart } }));
	const restartAt = new Date(todayStart.getTime() + DAY_MS);
	await SenderDomain.updateOne(
		scoped(account, { domain }),
		{ $set: { restartAt, restartCap: getRestartCap(sentToday), restartWhy: why }, $setOnInsert: { startedAt: now } },
		{ upsert: true }
	);
	return restartAt;
}

// An account hold an admin (or a recheck) let go on with clean bounce, complaint and refusal rates: drop the opens
// check's Gmail restart so the domain keeps the pace it had before the hold, instead of starting again from the low cap.
export async function clearCheckRestarts(account) {
	await SenderDomain.updateMany(scoped(account, { restartWhy: "check" }), { $unset: { restartAt: 1, restartCap: 1, restartWhy: 1 } });
}

// For an admin about to let a held send go on: how long the domain's Gmail readers still wait, after a back-off or a day
// the inbox answered badly. { domain, time }, or null when they don't.
export async function getGmailWait(account, domain, now = new Date()) {
	if (!isCloud() || !domain) return null;
	const { resumeAt } = await getSenderWarmup(account, domain, now);
	return resumeAt ? { domain, time: formatPaceTime((resumeAt.getTime() - now.getTime()) / HOUR_MS) } : null;
}

// An admin's start for a domain moving from another platform: its Gmail days begin at startAt emails instead of
// GMAIL_WARMUP.firstDay, and grow from there. note: why, for the next admin. false: no such domain.
export async function setDomainStart({ accountId, domain, startAt, note, by, now = new Date() }) {
	const emails = Number(startAt);
	if (!Number.isInteger(emails) || emails < 1 || emails > GMAIL_WARMUP.maxStartAt) return { error: `Start between 1 and ${GMAIL_WARMUP.maxStartAt.toLocaleString("en-US")} Gmail emails a day` };
	const text = String(note ?? "").trim().slice(0, MAX_NOTE_LENGTH);
	if (!text) return { error: "Say why, for the next admin" };
	const { matchedCount } = await SenderDomain.updateOne(
		scoped({ _id: accountId }, { domain }),
		{ $set: { startAt: emails, startNote: text, startBy: by, startSetAt: now } }
	);
	return matchedCount ? { ok: true } : { error: "Domain not found" };
}

// An admin starting a domain over: its days before are forgotten, and it begins again at GMAIL_WARMUP.firstDay.
export async function startDomainOver({ accountId, domain, by, now = new Date() }) {
	const { matchedCount } = await SenderDomain.updateOne(
		scoped({ _id: accountId }, { domain }),
		{ $set: { resetAt: now, startBy: by }, $unset: { startAt: 1, startNote: 1, startSetAt: 1, restartAt: 1, restartCap: 1, restartWhy: 1 } }
	);
	return matchedCount ? { ok: true } : { error: "Domain not found" };
}

// An account's sending domains for the admin page: where each is, today's Gmail cap and what it sent, and an admin's start.
export async function listSenderDomains(accountId, now = new Date()) {
	const account = { _id: accountId };
	const kept = await SenderDomain.find(scoped(account)).sort({ updatedAt: -1 }).limit(20).lean();
	return Promise.all(
		kept.map(async (domain) => {
			const { cap, best, sentToday, resumeAt, dayStart } = await getSenderWarmup(account, domain.domain, now);
			return {
				domain: domain.domain,
				cap,
				best,
				sentToday,
				resumeAt,
				dayStart,
				startAt: domain.startAt ?? null,
				startNote: domain.startNote ?? null,
				restartWhy: domain.restartAt && new Date(domain.restartAt) > new Date(now.getTime() - DAY_MS) ? (domain.restartWhy ?? null) : null,
			};
		})
	);
}
