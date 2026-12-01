import "server-only";
import { scoped } from "@/lib/account-scope";
import { sendAlert } from "@/lib/alerts";
import { BACKOFF, isCloud } from "@/lib/config";
import { connectDb } from "@/lib/db";
import { formatNumber } from "@/lib/format";
import { getRestartCap } from "@/lib/send-spread";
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
export const RATE_LIMIT_REASON = `Gmail asked to slow down, so this newsletter's sends wait ${BACKOFF.hours} hours, then go on by themselves, more slowly at first`;

// Gmail's verdict on a domain, not its queue: enough of the domain's Gmail emails deferred within the window, and enough
// of the ones it sent then. deferred: distinct emails.
export function isBackoffEpisode({ deferred, sent }) {
	return deferred >= BACKOFF.minDeferred && deferred >= BACKOFF.minDeferredShare * sent;
}

function gmailOf(newsletterIds) {
	return { newsletterId: { $in: newsletterIds }, kind: { $in: CAMPAIGN_MESSAGE_KINDS }, provider: "gmail" };
}

async function countEpisode(account, newsletterIds, now) {
	const since = new Date(now.getTime() - BACKOFF.windowMinutes * MINUTE_MS);
	const [deferred, sent] = await Promise.all([
		Message.countDocuments(scoped(account, { ...gmailOf(newsletterIds), rateLimitedAt: { $gte: since } })),
		Message.countDocuments(scoped(account, { ...gmailOf(newsletterIds), sentAt: { $gte: since } })),
	]);
	return { deferred, sent };
}

// The domain's back-off, started now unless one already runs: BACKOFF.hours to wait, then its Gmail day starts again from
// half the Gmail emails the account's newsletters sent from it in the day before.
async function claimBackoff(account, domain, newsletterIds, now) {
	const gmailLastDay = await Message.countDocuments(scoped(account, { ...gmailOf(newsletterIds), sentAt: { $gte: new Date(now.getTime() - DAY_MS) } }));
	const resumeAt = new Date(now.getTime() + BACKOFF.hours * HOUR_MS);
	const firstDay = getRestartCap(gmailLastDay);
	try {
		// A domain sending since before domains were kept has none yet.
		await SenderDomain.updateOne(scoped(account, { domain }), { $setOnInsert: { startedAt: now } }, { upsert: true });
	} catch (error) {
		if (error?.code !== 11000) throw error;
	}
	const { modifiedCount } = await SenderDomain.updateOne(
		scoped(account, { domain, $or: [{ backoffAt: null }, { backoffAt: { $lte: new Date(now.getTime() - BACKOFF.hours * HOUR_MS) } }] }),
		{ $set: { restartAt: resumeAt, restartCap: firstDay, restartWhy: "backoff", backoffAt: now } }
	);
	if (modifiedCount) return { isNew: true, resumeAt, firstDay };
	const running = await SenderDomain.findOne(scoped(account, { domain })).lean();
	return { isNew: false, resumeAt: running.restartAt ?? running.startedAt, firstDay: running.restartCap ?? running.firstDay };
}

// Gmail rate limiting the domain a newsletter sent from (lib/email-event-rules.js), many of its emails within the hour
// (isBackoffEpisode): sending on would only tell it nobody listens. So the sends of every newsletter of the account sending
// from that domain pause, and BACKOFF.hours later its Gmail day starts again from half the emails it sent Gmail in the day
// before, growing from there as any day does (lib/send-spread.js). Gmail saying it again in those hours, about emails
// still in the provider's queue, only pauses a send resumed early again. MailCheap Cloud only.
export async function backOffSender({ accountId, newsletterId, reason, now = new Date() }) {
	if (!isCloud()) return { skipped: "self-hosted" };
	await connectDb();
	const account = { _id: accountId };
	const newsletter = await Newsletter.findOne(scoped(account, { _id: newsletterId })).select({ name: 1, fromEmail: 1, slug: 1, sendingDomain: 1 }).lean();
	if (!newsletter) return { skipped: "newsletter not found" };
	const domain = newsletter.sendingDomain ?? getSendingDomain(newsletter);
	const newsletterIds = await findDomainNewsletterIds(account, domain);
	const running = await SenderDomain.exists(scoped(account, { domain, backoffAt: { $gt: new Date(now.getTime() - BACKOFF.hours * HOUR_MS) } }));
	if (!running && !isBackoffEpisode(await countEpisode(account, newsletterIds, now))) return { skipped: "too few deferrals" };
	const backoff = await claimBackoff(account, domain, newsletterIds, now);
	const paused = await pauseRateLimitedSends({ accountId, newsletterIds, reason: RATE_LIMIT_REASON, resumeAt: backoff.resumeAt });
	if (!backoff.isNew) return { paused, skipped: "already backing off" };

	const sends = paused.length === 1 ? "Its send paused" : `Its ${paused.length} sends paused`;
	await sendAlert({
		accountId: null,
		key: `gmail-backoff:${newsletterId}`,
		title: "Gmail is rate limiting a newsletter",
		detail: `${newsletter.name} (${domain}), account ${accountId}. Gmail answered: ${reason}`,
		action: `${paused.length ? sends : "Nothing was going out"} for ${BACKOFF.hours} hours, then Gmail gets ${formatNumber(backoff.firstDay)} of its emails that day, and twice as many each day after as long as Gmail takes them well. If it happens again, look at where its contacts came from.`,
		path: `/admin/newsletters/${newsletterId}`,
	});
	return { paused, firstDay: backoff.firstDay, resumeAt: backoff.resumeAt };
}
