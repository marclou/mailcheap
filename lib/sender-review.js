import "server-only";
import { scoped } from "@/lib/account-scope";
import { codedError, isTrustedAccount } from "@/lib/account-state";
import { sendAlert } from "@/lib/alerts";
import { connectDb } from "@/lib/db";
import { formatNumber, formatScheduledTime } from "@/lib/format";
import { getAccountPlan } from "@/lib/plans";
import { REVIEW_REPLY } from "@/lib/review-reply";
import { getReviewerAside } from "@/lib/reviewer";
import {
	SENDER_CODES,
	SENDER_PAUSE_REASONS,
	SENDER_PENDING_STATUSES,
	SENDER_REJECTED_PAUSE_CODE,
	SENDER_REVIEW_PAUSE_CODE,
	SIGNUPS_MEANWHILE,
} from "@/lib/sender-review-codes";
import { siteExtensions } from "@/lib/site-extensions";
import Campaign from "@/models/Campaign";
import Newsletter from "@/models/Newsletter";

export async function loadSenderReview(newsletter) {
	const stored = await Newsletter.findOne({ accountId: newsletter.accountId, _id: newsletter._id }).select("+senderReview").lean();
	return stored?.senderReview ?? null;
}

// Keep discarded issues in the ordering, never in the release queue. Removing the latest hold mustn't
// turn an older issue into the one that goes out. A fresh send gets its own, later heldAt.
export const SENDER_HOLD_ORDER = { heldAt: -1, createdAt: -1, _id: -1 };

export async function wasNewerHoldDiscarded({ accountId, newsletterId, _id }) {
	const latest = await Campaign.findOne({
		accountId,
		newsletterId,
		$or: [{ _id }, { status: "canceled", pauseCode: { $in: [...SENDER_CODES] } }],
	})
		.sort(SENDER_HOLD_ORDER)
		.select({ status: 1 })
		.lean();
	return latest?.status === "canceled";
}

// Only over the review it was asked with (stored): one a run kept meanwhile, like a scheduled send's job delivered twice,
// or an admin's decision, is never written over. True once kept.
async function saveSenderReview(newsletter, review, stored) {
	const revision = stored?.revision ?? null;
	const { modifiedCount } = await Newsletter.updateOne(
		{ accountId: newsletter.accountId, _id: newsletter._id, "senderReview.revision": revision },
		{ $set: { senderReview: { ...review, revision: (revision ?? 0) + 1 } } }
	);
	return modifiedCount > 0;
}

// Waiting for a person, or rejected: its newsletter's issues wait.
function isHolding(review) {
	return review?.status === "rejected" || SENDER_PENDING_STATUSES.has(review?.status);
}

// A send of a newsletter in review waits, paused, where it was (heldStatuses), and a rejected one's waits for good. Without
// heldStatuses, like sending a sent issue to more contacts, it refuses instead.
async function holdCampaign({ campaign, status, heldStatuses }) {
	const reason = SENDER_PAUSE_REASONS[status] ?? SENDER_PAUSE_REASONS.review;
	if (!heldStatuses) throw codedError({ code: "conflict", message: reason });
	const { modifiedCount } = await Campaign.updateOne(
		{ accountId: campaign.accountId, _id: campaign._id, status: { $in: heldStatuses } },
		{
			$set: {
				status: "paused",
				pauseCode: status === "rejected" ? SENDER_REJECTED_PAUSE_CODE : SENDER_REVIEW_PAUSE_CODE,
				pauseReason: reason,
				heldAt: new Date(),
			},
		}
	);
	if (!modifiedCount) throw codedError({ code: "conflict", message: "The campaign changed, refresh and try again" });
	return { held: true };
}

function quote(text) {
	return `“${String(text ?? "").trim()}”`;
}

export function getReviewOverviewPath(newsletterId) {
	return `/?newsletter=${newsletterId}`;
}

// The newsletter's next issue scheduled ahead, for the admins' alerts: what a decision has until for it to go out on time.
// "" without one.
export async function describeDeadline(newsletter, now = new Date()) {
	const next = await Campaign.findOne({ accountId: newsletter.accountId, newsletterId: newsletter._id, status: "scheduled", scheduledAt: { $gt: now } })
		.sort({ scheduledAt: 1 })
		.select({ subject: 1, scheduledAt: 1 })
		.lean();
	return next ? `${quote(next.subject || "Untitled")} is scheduled for ${formatScheduledTime(next.scheduledAt, "UTC")}.` : "";
}

// Who asks a review's questions on its own, as the review's decidedBy and the logs name it.
const QUESTIONS_ASKED_BY = { email: "MailCheap's review" };

// A review unsure only of whether its list signed up (review.ask) sends its owner its questions at once: their email takes
// the place of the one saying it's in review, and the admins hear of it when the answers come
// (lib/sender-review-decisions.js), on Telegram, only seeing on the admin page that it asked. True once they're asked.
async function askOnItsOwn({ account, newsletter, review }) {
	if (!review.ask?.length) return false;
	// Imported here: lib/sender-review-decisions.js imports this file.
	const { askSenderQuestions } = await import("./sender-review-decisions.js");
	const asked = await askSenderQuestions({ newsletterId: newsletter._id, admin: QUESTIONS_ASKED_BY, questions: review.ask });
	if (asked.error) return false;
	const plan = getAccountPlan(account)?.name ?? "no plan";
	await sendAlert({
		accountId: null,
		key: `sender-review-asked:${newsletter._id}`,
		title: "A newsletter's owner got the review's questions",
		detail: [
			`${newsletter.name} (/${newsletter.slug}, ${plan}${Number.isFinite(review.contacts) ? `, ${formatNumber(review.contacts)} contacts` : ""}):`,
			review.summary,
			`Asked: ${review.ask.map((question, index) => `${index + 1}. ${question}`).join(" ")}`,
		]
			.filter(Boolean)
			.join(" "),
		action: ["Nothing to do until the answers come, or approve or reject it on its admin page before.", await describeDeadline(newsletter)].filter(Boolean).join(" "),
		path: `/admin/newsletters/${newsletter._id}`,
		cooldownMinutes: 1,
	});
	return true;
}

// Its owner hears of it by email and in the dashboard, with what goes on meanwhile; the admins on Telegram and by email,
// with what the review found and when its next issue is scheduled, unless its owner got its questions at once
// (askOnItsOwn). campaign: the issue it holds, the one it refused to send to more contacts (isRefused), or the one just
// scheduled (isScheduled). The status its issues wait under: "questions" or "review".
async function alertHeld({ account, newsletter, review, campaign, isRefused = false, isScheduled = false }) {
	if (await askOnItsOwn({ account, newsletter, review })) return "questions";
	const subject = String(campaign?.subject ?? "").trim();
	const next = !subject
		? "its issues go out as soon as it's approved"
		: isRefused
			? `you can send ${quote(subject)} to more contacts as soon as it's approved`
			: isScheduled
				? `${quote(subject)} goes out as scheduled once it's approved`
				: `${quote(subject)} goes out as soon as it's approved`;
	const plan = getAccountPlan(account)?.name ?? "no plan";
	const deadline = await describeDeadline(newsletter);
	await Promise.all([
		sendAlert({
			accountId: newsletter.accountId,
			key: `newsletter-review:${newsletter._id}`,
			title: "Your newsletter is in review",
			detail: `A person at MailCheap${getReviewerAside()} takes a look at ${quote(newsletter.name)} before its next issues go out. ${REVIEW_REPLY}, and ${next}. ${SIGNUPS_MEANWHILE}`,
			path: getReviewOverviewPath(newsletter._id),
			cooldownMinutes: 1,
			isReview: true,
		}),
		sendAlert({
			accountId: null,
			key: `sender-review:${newsletter._id}`,
			title: "A newsletter waits for your review",
			detail: [
				`${newsletter.name} (/${newsletter.slug}, ${plan}${Number.isFinite(review.contacts) ? `, ${formatNumber(review.contacts)} contacts` : ""}):`,
				review.summary,
				...(review.reasons ?? []),
			]
				.filter(Boolean)
				.join(" "),
			action: ["Approve it, ask its owner a few questions or reject it on its admin page.", deadline].filter(Boolean).join(" "),
			path: `/admin/newsletters/${newsletter._id}`,
			cooldownMinutes: 1,
		}),
	]);
	return "review";
}

// what: what went out unreviewed, or what waits for the review (isWaiting).
function alertFailed(newsletter, review, what = "Its issue", { isWaiting = false } = {}) {
	const next = isWaiting ? `${what} wait, and the review runs again at its next try.` : `${what} went out as usual once it stopped waiting for it, and the review runs again at its next send.`;
	return sendAlert({
		accountId: null,
		key: "sender-review-failed",
		title: "A sender review didn't run",
		detail: `${newsletter.name} (/${newsletter.slug}): ${review.reasons?.[0] ?? "it failed"}. ${next}`,
		path: `/admin/newsletters/${newsletter._id}`,
		cooldownMinutes: 60,
	});
}

// Whether MailCheap Cloud's review looks at anything now: one switched off holds nothing new (siteExtensions.senderReview).
export async function isSenderReviewOn() {
	const { senderReview } = siteExtensions;
	if (!senderReview) return false;
	return senderReview.isEnabled ? Boolean(await senderReview.isEnabled()) : true;
}

// Before the signup emails of a newsletter never reviewed, or whose review couldn't run yet ("checking"), go out to people
// nothing proves signed up themselves (lib/signup-holds.js): the review runs as before a first issue, and a person's look
// holds them like an issue. Its status, or null when there's nothing to look at, as for an account an admin trusts.
export async function reviewBeforeSignupEmails({ account, newsletter, now = new Date() }) {
	if (!siteExtensions.senderReview) return null;
	await connectDb();
	const stored = await loadSenderReview(newsletter);
	if (stored && stored.status !== "checking") return stored.status;
	if (isTrustedAccount(account)) return null;
	const review = await siteExtensions.senderReview.review({ account, newsletter, campaign: null, stored, now });
	if (!review) return stored?.status ?? null;
	if (!(await saveSenderReview(newsletter, review, stored))) return (await loadSenderReview(newsletter))?.status ?? null;
	if (review.status === "error") await alertFailed(newsletter, review, "Its signup emails");
	if (review.status === "review") await alertHeld({ account, newsletter, review, campaign: null });
	return review.status;
}

// Before an automation's next emails to contacts the account never emailed (lib/automations.js), as before an issue: the
// review runs when it never did, or when who sends the newsletter or its list changed since, whatever it found before.
// True while they wait: for a person, its owner's answers or its classifier, or for good once it's rejected. Unlike an
// issue its owner sends, an automation keeps emailing new contacts on its own, so a classifier that doesn't answer keeps
// them waiting rather than letting them go after a while: its people who signed up themselves still get theirs.
export async function reviewBeforeAutomationEmails({ account, newsletter, now = new Date() }) {
	if (!newsletter || !siteExtensions.senderReview) return false;
	await connectDb();
	const stored = await loadSenderReview(newsletter);
	if (isHolding(stored)) return true;
	if (isTrustedAccount(account)) return false;
	const review = await siteExtensions.senderReview.review({ account, newsletter, campaign: null, stored, now });
	if (!review) return false;
	if (!(await saveSenderReview(newsletter, review, stored))) {
		const latest = await loadSenderReview(newsletter);
		return isHolding(latest) || ["checking", "error"].includes(latest?.status);
	}
	if (review.status === "error") await alertFailed(newsletter, review, "Its automations' emails to new contacts", { isWaiting: true });
	if (review.status === "review") await alertHeld({ account, newsletter, review, campaign: null });
	return ["review", "checking", "error"].includes(review.status);
}

// Imported when needed: lib/sender-check.js queues sends through lib/sending.js, which imports this file.
async function holdForCheck({ campaign, heldStatuses, now }) {
	return (await import("./sender-check.js")).holdForSenderCheck({ campaign, heldStatuses, now });
}

// Runs before a newsletter's issue goes out (lib/sending.js), on MailCheap Cloud (siteExtensions.senderReview): once, then
// again when who sends it changes. A newsletter in review holds the issue until an admin decides, and one rejected stays
// held. One whose review couldn't run yet holds it while it's tried again (lib/sender-check.js). An account an admin
// trusts isn't reviewed anymore, though a review already waiting for an admin, or a rejection, still holds. Another run
// that kept its review first, or an admin's decision meanwhile, decides instead, without alerting again. Returns
// { held }.
export async function ensureSenderReview({ account, campaign, newsletter, heldStatuses = null, now = new Date() }) {
	if (!newsletter || !siteExtensions.senderReview) return { held: false };
	await connectDb();
	const stored = await loadSenderReview(newsletter);
	if (isHolding(stored)) return holdCampaign({ campaign, status: stored.status, heldStatuses });
	if (isTrustedAccount(account)) return { held: false };
	const review = await siteExtensions.senderReview.review({ account, newsletter, campaign, stored, now });
	if (!review) return { held: false };
	if (!(await saveSenderReview(newsletter, review, stored))) {
		const latest = await loadSenderReview(newsletter);
		if (isHolding(latest)) return holdCampaign({ campaign, status: latest.status, heldStatuses });
		return latest?.status === "checking" ? holdForCheck({ campaign, heldStatuses, now }) : { held: false };
	}
	if (review.status === "checking") return holdForCheck({ campaign, heldStatuses, now });
	if (review.status === "error") {
		await alertFailed(newsletter, review);
		return { held: false };
	}
	if (review.status !== "review") return { held: false };
	// Before the hold: a send to more contacts is refused rather than held, and the review waits for a person all the same.
	const status = await alertHeld({ account, newsletter, review, campaign, isRefused: !heldStatuses });
	return holdCampaign({ campaign, status, heldStatuses });
}

// As an issue is scheduled (schedule_campaign), the review its send would run, so that a newsletter that needs a person
// gets one from then on: its owner hears of it at once, or gets the review's questions, and the admins with when it's
// scheduled. The issue keeps its time: approved by then, it goes out on time, and still waiting, it's held then
// (ensureSenderReview), which only reviews one that passed again when who sends it changed. A review that can't run yet,
// or an issue unscheduled meanwhile, keeps nothing, so the send runs it as before. Never throws: the schedule doesn't wait
// for it. The status kept, or null.
export async function reviewScheduled({ account, campaign, newsletter, now = new Date() }) {
	if (!newsletter || !siteExtensions.senderReview) return null;
	try {
		await connectDb();
		if (!(await Campaign.exists({ accountId: campaign.accountId, _id: campaign._id, status: "scheduled" }))) return null;
		const stored = await loadSenderReview(newsletter);
		if (isHolding(stored) || isTrustedAccount(account)) return null;
		const review = await siteExtensions.senderReview.review({ account, newsletter, campaign, stored, now });
		if (!review || ["checking", "error"].includes(review.status)) return null;
		if (!(await saveSenderReview(newsletter, review, stored))) return null;
		if (review.status === "review") await alertHeld({ account, newsletter, review, campaign, isScheduled: true });
		return review.status;
	} catch (error) {
		console.error(`[sender-review] newsletter ${newsletter._id} wasn't reviewed as its issue was scheduled: ${error?.message}`);
		return null;
	}
}

// What its owner sees of a newsletter's review while it waits or after a rejection: where it's at, what it asks and the
// issues that wait. Never the review's reasons. null when nothing waits: a review being checked only shows with an issue
// that waits for it.
export async function getSenderReviewNotice(account, newsletter) {
	if (!newsletter) return null;
	await connectDb();
	const stored = await loadSenderReview({ accountId: account._id, _id: newsletter._id });
	if (!stored || !(SENDER_PENDING_STATUSES.has(stored.status) || ["rejected", "checking"].includes(stored.status))) return null;
	const held = await Campaign.find(scoped(account, { newsletterId: newsletter._id, status: "paused", pauseCode: { $in: [...SENDER_CODES] } }))
		.sort({ updatedAt: -1 })
		.limit(5)
		.select({ subject: 1 })
		.lean();
	if (stored.status === "checking" && held.length === 0) return null;
	return {
		status: stored.status,
		newsletterId: String(newsletter._id),
		name: newsletter.name,
		questions: stored.status === "questions" ? (stored.questions ?? []).map(({ text }) => text) : [],
		note: stored.status === "rejected" ? (stored.note ?? null) : null,
		campaigns: held.map(({ _id, subject }) => ({ id: String(_id), subject: String(subject ?? "").trim() })),
	};
}

// Every account's newsletters waiting for an admin or for their owner's answers, the longest waiting first: the first
// limit of them, and how many more wait (more).
export async function listSenderReviews({ limit = 20 } = {}) {
	await connectDb();
	const pending = { "senderReview.status": { $in: [...SENDER_PENDING_STATUSES] } };
	const [newsletters, total] = await Promise.all([
		Newsletter.aggregate([
			{ $match: pending },
			{ $addFields: { waitingSince: { $ifNull: ["$senderReview.answeredAt", { $ifNull: ["$senderReview.askedAt", "$senderReview.checkedAt"] }] } } },
			{ $sort: { waitingSince: 1, _id: 1 } },
			{ $limit: limit },
			{ $project: { name: 1, slug: 1, accountId: 1, waitingSince: 1, "senderReview.status": 1, "senderReview.summary": 1 } },
		]).option({ crossAccount: true }),
		Newsletter.countDocuments(pending).setOptions({ crossAccount: true }),
	]);
	const reviews = newsletters.map(({ _id, accountId, name, slug, senderReview, waitingSince }) => ({
		id: String(_id),
		accountId: String(accountId),
		name,
		slug,
		status: senderReview.status,
		summary: senderReview.summary ?? null,
		at: waitingSince ?? null,
	}));
	return { reviews, more: Math.max(0, total - reviews.length) };
}
