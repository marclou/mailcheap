import ListAttentionItems from "@/components/ListAttentionItems";
import { describeBlocker } from "@/lib/account-state";
import { ALERT_OCCURRENCES_KEPT } from "@/lib/alert-rules";
import { formatCount } from "@/lib/format";

// What may need a look (lib/admin-stats.js listAttention): customers the email provider stops from sending and blocked
// accounts, in red when they have a plan, then customers' paused campaigns and the alerts of the last 7 days, each
// newest first. Each opens its details, and can be dismissed until it happens again.
export default function ListAttention({ attention, now }) {
	const items = [
		...(attention.senderReviews ?? []).map(describeSenderReview),
		...attention.blockedSends.map(describeBlockedSend),
		...attention.blockedAccounts.map(describeBlocked),
		...attention.pausedCampaigns.map(describePaused),
		...attention.alerts.map(describeAlert),
	];
	const dismissed = attention.dismissed.map((item) => ({
		...(item.kind === "account" ? describeBlocked(item) : item.kind === "campaign" ? describePaused(item) : describeAlert(item)),
		dismissedAt: item.dismissedAt,
		dismissedBy: item.dismissedBy,
	}));
	const more = attention.moreSenderReviews ?? 0;
	return (
		<>
			<ListAttentionItems items={items} dismissed={dismissed} now={now} />
			{more > 0 && (
				<p className="px-1 text-xs text-pretty text-muted-foreground">
					{formatCount(more, "more newsletter")} {more === 1 ? "waits" : "wait"} for your review, after these: each shows here as you decide on the ones
					before it.
				</p>
			)}
		</>
	);
}

// A newsletter whose review of who sends it waits (lib/sender-review.js): for an admin, or for its owner's answers.
function describeSenderReview(review) {
	const titles = {
		questions: `${review.name}: waiting for its owner's answers`,
		answered: `${review.name} answered your questions`,
	};
	return {
		kind: "newsletter",
		id: review.id,
		icon: "review",
		title: titles[review.status] ?? `${review.name} waits for your review`,
		detail: [review.ownerEmail, review.summary].filter(Boolean).join(" · "),
		at: review.at,
		href: `/admin/newsletters/${review.id}`,
		isUrgent: review.status !== "questions",
	};
}

function describeBlockedSend(alert) {
	return {
		kind: "alert",
		id: alert.id,
		icon: "cantSend",
		title: alert.title,
		detail: [alert.ownerEmail, alert.detail].filter(Boolean).join(" · "),
		at: alert.at,
		isUrgent: true,
	};
}

function describeBlocked(account) {
	return {
		kind: "account",
		id: account.id,
		icon: "blocked",
		title: account.ownerEmail ?? "Unknown owner",
		detail: `${account.reviewAskedAt ? "Asks for a review · " : ""}${account.plan ? `${account.plan} plan · ` : ""}Blocked by ${describeBlocker(account.by)}${account.reason ? `: ${account.reason}` : ""}`,
		at: account.at,
		isUrgent: Boolean(account.hasPlan),
	};
}

function describePaused(campaign) {
	return {
		kind: "campaign",
		id: campaign.id,
		icon: "paused",
		title: campaign.subject || "Untitled",
		detail: [campaign.ownerEmail, campaign.reason].filter(Boolean).join(" · "),
		at: campaign.at,
	};
}

// Counted from the occurrences kept, so the cap reads as at least that.
function describeTimes(count) {
	if (!(count > 1)) return null;
	return count >= ALERT_OCCURRENCES_KEPT ? `${ALERT_OCCURRENCES_KEPT}+ times this week` : `${count} times this week`;
}

function describeAlert(alert) {
	return {
		kind: "alert",
		id: alert.id,
		icon: "alert",
		title: alert.title,
		detail: [alert.ownerEmail, describeTimes(alert.timesThisWeek)].filter(Boolean).join(" · "),
		at: alert.at,
	};
}
