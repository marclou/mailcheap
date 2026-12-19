import "server-only";
import { blockAccount } from "@/lib/account-blocks";
import { sendAlert } from "@/lib/alerts";
import { connectDb } from "@/lib/db";
import { SIGNUP_MESSAGE_KINDS, getAccountCheckWindow, getAccountRateProblem } from "@/lib/sending-rules";
import { siteExtensions } from "@/lib/site-extensions";
import Account from "@/models/Account";
import Message from "@/models/Message";

// A burst of bounces runs the check once a minute at most, not once per event.
const CHECK_INTERVAL_MS = 60_000;
const WARNING_COOLDOWN_MINUTES = 24 * 60;
const UNSUBSCRIBE_ALERT_COOLDOWN_MINUTES = 7 * 24 * 60;
export const COUNTED_KINDS = ["campaign", "last-chance", "welcome", "confirmation", "automation"];

async function claimCheck(accountId, now) {
	const cutoff = new Date(now.getTime() - CHECK_INTERVAL_MS);
	const { modifiedCount } = await Account.updateOne(
		{ _id: accountId, $or: [{ "health.checkedAt": { $lt: cutoff } }, { "health.checkedAt": null }] },
		{ $set: { "health.checkedAt": now } }
	);
	return modifiedCount > 0;
}

export async function countRecentSends(accountId, since) {
	const [counts] = await Message.aggregate([
		{ $match: { accountId, sentAt: { $gte: since }, kind: { $in: COUNTED_KINDS } } },
		{
			$group: {
				_id: null,
				sent: { $sum: 1 },
				delivered: { $sum: { $cond: [{ $ifNull: ["$deliveredAt", false] }, 1, 0] } },
				bounced: { $sum: { $cond: [{ $ifNull: ["$bouncedAt", false] }, 1, 0] } },
				complained: { $sum: { $cond: [{ $ifNull: ["$complainedAt", false] }, 1, 0] } },
				signupComplained: { $sum: { $cond: [{ $and: [{ $ifNull: ["$complainedAt", false] }, { $eq: ["$recentSignup", true] }] }, 1, 0] } },
				// A bounced signup email to someone a form just signed up: likely an address a stranger typed (lib/rate-levels.js).
				signupBounced: {
					$sum: {
						$cond: [{ $and: [{ $ifNull: ["$bouncedAt", false] }, { $eq: ["$recentSignup", true] }, { $in: ["$kind", SIGNUP_MESSAGE_KINDS] }] }, 1, 0],
					},
				},
				refused: { $sum: { $cond: [{ $ifNull: ["$refusedAt", false] }, 1, 0] } },
				unsubscribed: { $sum: { $cond: [{ $ifNull: ["$unsubscribedAt", false] }, 1, 0] } },
			},
		},
	]);
	return {
		sent: counts?.sent ?? 0,
		delivered: counts?.delivered ?? 0,
		bounced: counts?.bounced ?? 0,
		complained: counts?.complained ?? 0,
		signupComplained: counts?.signupComplained ?? 0,
		signupBounced: counts?.signupBounced ?? 0,
		refused: counts?.refused ?? 0,
		unsubscribed: counts?.unsubscribed ?? 0,
	};
}

// After each bounce, complaint, refusal or unsubscribe: per-campaign limits catch one bad send, this catches an account
// whose sends are each just under them, and the unsubscribes that come once a send is out. Over the block level, the
// whole account is blocked until an admin unblocks it; over the pause level, its owner is warned at most once a day, and
// for unsubscribes the admin page shows it once a week. isUrgent: runs even within a minute of the last check.
export async function checkAccountHealth(accountId, { now = new Date(), isUrgent = false } = {}) {
	await connectDb();
	if (!(await claimCheck(accountId, now)) && !isUrgent) return null;
	const account = await Account.findById(accountId).select({ unblockedAt: 1 }).lean();
	const { since, where } = getAccountCheckWindow(now, account?.unblockedAt);
	const counts = await countRecentSends(accountId, since);
	const ratio = (value) => (counts.sent ? value / counts.sent : 0);
	await Account.updateOne(
		{ _id: accountId },
		{
			$set: {
				"health.sent": counts.sent,
				"health.delivered": counts.delivered,
				"health.bounceRate": ratio(counts.bounced),
				"health.complaintRate": ratio(counts.complained),
				"health.refusalRate": ratio(counts.refused),
				"health.unsubscribeRate": ratio(counts.unsubscribed),
			},
		}
	);
	const problem = getAccountRateProblem(await siteExtensions.adjustRates(counts, { accountId, kinds: COUNTED_KINDS, sentSince: since }), where);
	if (problem?.level === "block") await blockAccount(accountId, { reason: problem.reason, by: "rates" });
	if (problem?.level === "pause") {
		const isUnsubscribes = problem.metric === "unsubscribe";
		await sendAlert({
			accountId,
			key: "rates-warning",
			title: isUnsubscribes ? "Unsubscribes are high" : "Bounces, complaints or refusals are high",
			detail: problem.reason,
			path: "/",
			cooldownMinutes: WARNING_COOLDOWN_MINUTES,
		});
		if (isUnsubscribes) {
			await sendAlert({
				accountId: null,
				key: `unsubscribe-rate:${accountId}`,
				title: "An account's readers unsubscribe a lot",
				detail: `Account ${accountId}: ${problem.reason}`,
				action: "Its owner was warned and nothing is paused. Many readers leaving is a list that didn't expect these emails: look at where it came from.",
				path: `/admin?account=${accountId}`,
				cooldownMinutes: UNSUBSCRIBE_ALERT_COOLDOWN_MINUTES,
			});
		}
	}
	return { ...counts, level: problem?.level ?? null, reason: problem?.reason ?? null };
}
