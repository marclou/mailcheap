import "server-only";
import { scoped } from "@/lib/account-scope";
import { sendAlert } from "@/lib/alerts";
import { BACKOFF, isCloud } from "@/lib/config";
import { connectDb } from "@/lib/db";
import { formatNumber, formatSendTime } from "@/lib/format";
import { getBackoffRestart, getRestartCap } from "@/lib/send-spread";
import { getSendingDomain } from "@/lib/sender-rules";
import { findDomainNewsletterIds } from "@/lib/sender-warmup";
import { CAMPAIGN_MESSAGE_KINDS } from "@/lib/sending-rules";
import { pauseRateLimitedSends } from "@/lib/sending";
import Message from "@/models/Message";
import Newsletter from "@/models/Newsletter";
import SenderDomain from "@/models/SenderDomain";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const RATE_LIMIT_REASONS = {
	gmail: `Gmail asked to slow down, so this newsletter's sends wait ${BACKOFF.hours} hours, then go on by themselves, more slowly at first`,
	yahoo: `Yahoo asked to slow down, so this newsletter's sends wait ${BACKOFF.hours} hours, then go on by themselves`,
};
// The field of the sending domain (models/SenderDomain.js) its back-off from each inbox started at.
const BACKOFF_FIELDS = { gmail: "backoffAt", yahoo: "yahooBackoffAt" };

// The inbox's verdict on a domain, not its queue: enough of the domain's emails to it deferred within the window, and
// enough of the ones it sent it then. deferred: distinct emails.
export function isBackoffEpisode({ deferred, sent }) {
	return deferred >= BACKOFF.minDeferred && deferred >= BACKOFF.minDeferredShare * sent;
}

function inboxOf(newsletterIds, inbox = "gmail") {
	return { newsletterId: { $in: newsletterIds }, kind: { $in: CAMPAIGN_MESSAGE_KINDS }, provider: inbox };
}

async function countEpisode(account, newsletterIds, inbox, now) {
	const since = new Date(now.getTime() - BACKOFF.windowMinutes * MINUTE_MS);
	const [deferred, sent] = await Promise.all([
		Message.countDocuments(scoped(account, { ...inboxOf(newsletterIds, inbox), rateLimitedAt: { $gte: since } })),
		Message.countDocuments(scoped(account, { ...inboxOf(newsletterIds, inbox), sentAt: { $gte: since } })),
	]);
	return { deferred, sent };
}

async function keepSenderDomain(account, domain, now) {
	try {
		// A domain sending since before domains were kept has none yet.
		await SenderDomain.updateOne(scoped(account, { domain }), { $setOnInsert: { startedAt: now } }, { upsert: true });
	} catch (error) {
		if (error?.code !== 11000) throw error;
	}
}

// The domain's back-off, started now unless one already runs: BACKOFF.hours to wait (resumeAt), then its Gmail day
// starts again (restartAt, lib/send-spread.js getBackoffRestart) from half the Gmail emails the account's newsletters sent
// from it in the day before.
async function claimBackoff(account, domain, newsletterIds, now) {
	const gmailLastDay = await Message.countDocuments(scoped(account, { ...inboxOf(newsletterIds), sentAt: { $gte: new Date(now.getTime() - DAY_MS) } }));
	const resumeAt = new Date(now.getTime() + BACKOFF.hours * HOUR_MS);
	const firstDay = getRestartCap(gmailLastDay);
	await keepSenderDomain(account, domain, now);
	const kept = await SenderDomain.findOne(scoped(account, { domain })).select({ dayStart: 1 }).lean();
	const restartAt = getBackoffRestart(resumeAt, kept?.dayStart ?? 0);
	const { modifiedCount } = await SenderDomain.updateOne(
		scoped(account, { domain, $or: [{ backoffAt: null }, { backoffAt: { $lte: new Date(now.getTime() - BACKOFF.hours * HOUR_MS) } }] }),
		{ $set: { restartAt, restartCap: firstDay, restartWhy: "backoff", backoffAt: now } }
	);
	if (modifiedCount) return { isNew: true, resumeAt, restartAt, firstDay };
	const running = await SenderDomain.findOne(scoped(account, { domain })).lean();
	return {
		isNew: false,
		resumeAt: running.backoffAt ? new Date(running.backoffAt.getTime() + BACKOFF.hours * HOUR_MS) : resumeAt,
		restartAt: running.restartAt ?? running.startedAt,
		firstDay: running.restartCap ?? running.firstDay,
	};
}

// Yahoo's back-off, started now unless one already runs: BACKOFF.hours to wait, then the sends go on at their pace.
async function claimYahooBackoff(account, domain, now) {
	const since = new Date(now.getTime() - BACKOFF.hours * HOUR_MS);
	await keepSenderDomain(account, domain, now);
	const { modifiedCount } = await SenderDomain.updateOne(
		scoped(account, { domain, $or: [{ yahooBackoffAt: null }, { yahooBackoffAt: { $lte: since } }] }),
		{ $set: { yahooBackoffAt: now } }
	);
	if (modifiedCount) return { isNew: true, resumeAt: new Date(now.getTime() + BACKOFF.hours * HOUR_MS) };
	const running = await SenderDomain.findOne(scoped(account, { domain })).lean();
	return { isNew: false, resumeAt: new Date(running.yahooBackoffAt.getTime() + BACKOFF.hours * HOUR_MS) };
}

// Gmail or Yahoo (inbox) rate limiting the domain a newsletter sent from (lib/email-event-rules.js), many of its emails
// within the hour (isBackoffEpisode): sending on would only tell it nobody listens. So the sends of every newsletter of the
// account sending from that domain pause for BACKOFF.hours. After Gmail's, its Gmail day starts again from half the emails
// it sent Gmail in the day before, growing from there as any day does (lib/send-spread.js); after Yahoo's, the sends go on
// at their pace. The inbox saying it again in those hours, about emails still in the provider's queue, only pauses a send
// resumed early again. MailCheap Cloud only.
export async function backOffSender({ accountId, newsletterId, reason, inbox = "gmail", now = new Date() }) {
	if (!isCloud()) return { skipped: "self-hosted" };
	await connectDb();
	const account = { _id: accountId };
	const newsletter = await Newsletter.findOne(scoped(account, { _id: newsletterId })).select({ name: 1, fromEmail: 1, slug: 1, sendingDomain: 1 }).lean();
	if (!newsletter) return { skipped: "newsletter not found" };
	const domain = newsletter.sendingDomain ?? getSendingDomain(newsletter);
	const newsletterIds = await findDomainNewsletterIds(account, domain);
	if (!Object.hasOwn(BACKOFF_FIELDS, inbox)) return { skipped: "unknown inbox" };
	const running = await SenderDomain.exists(scoped(account, { domain, [BACKOFF_FIELDS[inbox]]: { $gt: new Date(now.getTime() - BACKOFF.hours * HOUR_MS) } }));
	if (!running && !isBackoffEpisode(await countEpisode(account, newsletterIds, inbox, now))) return { skipped: "too few deferrals" };
	const backoff = inbox === "yahoo" ? await claimYahooBackoff(account, domain, now) : await claimBackoff(account, domain, newsletterIds, now);
	const paused = await pauseRateLimitedSends({ accountId, newsletterIds, reason: RATE_LIMIT_REASONS[inbox], resumeAt: backoff.resumeAt });
	if (!backoff.isNew) return { paused, skipped: "already backing off" };

	const sends = paused.length === 1 ? "Its send paused" : `Its ${paused.length} sends paused`;
	if (inbox === "yahoo") {
		await sendAlert({
			accountId: null,
			key: `yahoo-backoff:${newsletterId}`,
			title: "Yahoo is rate limiting a newsletter",
			detail: `${newsletter.name} (${domain}), account ${accountId}. Yahoo answered: ${reason}`,
			action: `${paused.length ? sends : "Nothing was going out"} for ${BACKOFF.hours} hours, then go on. If it happens again, look at where its contacts came from.`,
			path: `/admin/newsletters/${newsletterId}`,
		});
		return { paused, resumeAt: backoff.resumeAt };
	}
	const restart = backoff.restartAt > backoff.resumeAt ? `from its next day's start, ${formatSendTime(backoff.restartAt, "UTC")} UTC` : "that day";
	await sendAlert({
		accountId: null,
		key: `gmail-backoff:${newsletterId}`,
		title: "Gmail is rate limiting a newsletter",
		detail: `${newsletter.name} (${domain}), account ${accountId}. Gmail answered: ${reason}`,
		action: `${paused.length ? sends : "Nothing was going out"} for ${BACKOFF.hours} hours, then Gmail gets ${formatNumber(backoff.firstDay)} of its emails ${restart}, and twice as many each day after as long as Gmail takes them well. If it happens again, look at where its contacts came from.`,
		path: `/admin/newsletters/${newsletterId}`,
	});
	return { paused, firstDay: backoff.firstDay, resumeAt: backoff.resumeAt, restartAt: backoff.restartAt };
}
