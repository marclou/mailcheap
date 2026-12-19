import "server-only";
import { scoped } from "@/lib/account-scope";
import { REVIEW_PAUSE_CODE } from "@/lib/content-review-codes";
import { PROVIDER_HOLD_PAUSE_CODE, getProviderHoldTitle } from "@/lib/customer-blocks";
import { connectDb } from "@/lib/db";
import { getSenderReviewNotice } from "@/lib/sender-review";
import { SENDER_CODES } from "@/lib/sender-review-codes";
import { ACCOUNT_HOLD_PAUSE_CODE, SEND_HOLD_PAUSE_CODE } from "@/lib/sending-check-codes";
import Account from "@/models/Account";
import Campaign from "@/models/Campaign";
import Contact from "@/models/Contact";
import Newsletter from "@/models/Newsletter";

const ISSUE_KINDS = { [REVIEW_PAUSE_CODE]: "review", [SEND_HOLD_PAUSE_CODE]: "check", [PROVIDER_HOLD_PAUSE_CODE]: "provider" };
// The held issues a card lists, the latest first, and how many it counts at most.
const LISTED_ISSUES = 5;
const COUNTED_ISSUES = 100;

function describeIssueHold(kind, newsletter) {
	return { kind, ...(kind === "provider" && { title: getProviderHoldTitle(newsletter) }) };
}

function toListed(campaigns) {
	return campaigns.slice(0, LISTED_ISSUES).map(({ _id, subject }) => ({ id: String(_id), subject: String(subject ?? "").trim() }));
}

// What keeps a newsletter's emails waiting on someone else, for its cards on the overview and the campaigns page
// (components/ListSendingHolds.jsx): the review of who sends it (lib/sender-review.js), the account's sends waiting for an
// admin (lib/sending-checks.js), then its issues the content check or a check during their send holds for a person
// ("review", "check") and those the email provider holds ("provider"), each kind with its latest issues, and its form
// signups' emails held after many bounced (signups, lib/signup-bounces.js). Null when nothing waits.
export async function findSendingHolds(account, newsletter) {
	if (!newsletter) return null;
	await connectDb();
	const [sender, held, stored, signups] = await Promise.all([
		getSenderReviewNotice(account, newsletter),
		Campaign.find(
			scoped(account, { newsletterId: newsletter._id, status: "paused", pauseCode: { $in: [...Object.keys(ISSUE_KINDS), ACCOUNT_HOLD_PAUSE_CODE] } })
		)
			.sort({ updatedAt: -1 })
			.limit(COUNTED_ISSUES)
			.select({ subject: 1, pauseCode: 1 })
			.lean(),
		Account.findById(account._id).select({ sendingHold: 1 }).lean(),
		findSignupHold(account, newsletter),
	]);
	const issues = Object.entries(ISSUE_KINDS).flatMap(([code, kind]) => {
		const campaigns = held.filter(({ pauseCode }) => pauseCode === code);
		if (campaigns.length === 0) return [];
		return [{ ...describeIssueHold(kind, newsletter), campaigns: toListed(campaigns), count: campaigns.length }];
	});
	const accountHeld = held.filter(({ pauseCode }) => pauseCode === ACCOUNT_HOLD_PAUSE_CODE);
	const accountHold = stored?.sendingHold?.at ? { campaigns: toListed(accountHeld), count: accountHeld.length } : null;
	return sender || accountHold || issues.length > 0 || signups ? { sender, account: accountHold, issues, signups } : null;
}

// A newsletter's held signup emails, for its owner and its team, the API and MCP: why (reason), how many of the last emails
// bounced (lib/signup-bounces.js) or were confirmed (lib/confirmation-rates.js), and how many signups wait. Null when
// nothing holds them.
export async function findSignupHold(account, newsletter) {
	const stored = await Newsletter.findOne(scoped(account, { _id: newsletter._id })).select({ signupHold: 1 }).lean();
	const hold = stored?.signupHold;
	if (!hold?.at) return null;
	const waiting = await Contact.countDocuments(scoped(account, { newsletterId: newsletter._id, signupHeldAt: { $exists: true } }));
	return {
		since: hold.at,
		reason: hold.reason ?? "bounces",
		from: hold.from ?? (hold.reason === "confirmations" ? "api" : "form"),
		sent: hold.sent,
		bounced: hold.bounced ?? 0,
		confirmed: hold.confirmed ?? 0,
		provider: hold.provider ?? null,
		waiting,
	};
}

// What a held issue's own page shows in place of its pause reason: its newsletter's review, listing the other issues
// that wait, its account's sends waiting for an admin, or the content check's, a check during its send's or the email
// provider's hold on it. Null for any other pause.
export async function findCampaignHold(account, newsletter, campaign) {
	if (campaign.status !== "paused") return null;
	if (SENDER_CODES.has(campaign.pauseCode)) {
		const sender = await getSenderReviewNotice(account, newsletter);
		if (!sender) return null;
		return { sender: { ...sender, campaigns: sender.campaigns.filter(({ id }) => id !== String(campaign._id)) }, issues: [] };
	}
	if (campaign.pauseCode === ACCOUNT_HOLD_PAUSE_CODE) return { sender: null, account: { campaigns: null, count: 1 }, issues: [] };
	const kind = ISSUE_KINDS[campaign.pauseCode];
	return kind ? { sender: null, issues: [describeIssueHold(kind, newsletter)] } : null;
}
