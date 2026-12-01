import "server-only";
import { sendAlert } from "@/lib/alerts";
import { getStepId, listEmails } from "@/lib/automation-rules";
import {
	alertCheckFailed,
	alertHeldCheckFailed,
	alertOverCheckLimit,
	describeCategories,
	describeHold,
	getReviewInput,
	hashReviewInput,
	isCheckFailed,
	isContentReviewEnabled,
	isOverCheckLimit,
	runReview,
	toStoredReview,
} from "@/lib/content-review";
import { isHtmlDocument } from "@/lib/render-email";
import Automation from "@/models/Automation";

// Like the newsletter's welcome email (lib/signup-email-review.js), they keep going out once checked, so a check that
// couldn't run is tried again an hour later.
const RETRY_FAILED_MS = 60 * 60_000;
const REVIEWS_AT_ONCE = 5;

// An automation's email as it goes out (lib/sending.js) and as the check reads it. A whole HTML document, which the API
// takes, goes out as it is, like a campaign's.
export function toAutomationEmail(step) {
	const html = step?.html ?? "";
	return {
		format: isHtmlDocument(html) ? "html" : "rich",
		subject: String(step?.subject ?? "").trim(),
		previewText: String(step?.previewText ?? "").trim(),
		html,
	};
}

function readCheck(newsletter, step) {
	const input = getReviewInput({ campaign: toAutomationEmail(step), newsletter });
	return { input, hash: hashReviewInput(input) };
}

// Waiting for an admin, or rejected by one, until the content changes.
export function isHeldReview(review) {
	return review.decision === "rejected" || (review.outcome === "block" && review.decision !== "approved");
}

function getStoredReview(automation, stepId) {
	const reviews = automation?.reviews;
	if (!reviews) return null;
	return (reviews instanceof Map ? reviews.get(stepId) : reviews[stepId]) ?? null;
}

// The stored check of this email when it read its content as it is now, else null. automation: with its reviews.
export function getCurrentEmailReview(automation, newsletter, step) {
	const stored = getStoredReview(automation, getStepId(step));
	return stored?.hash === readCheck(newsletter, step).hash ? stored : null;
}

// Checks an automation's email once per version of its content, as an issue is (lib/content-review.js), and says whether
// it's held: the people who reach it wait until an admin approves it, or its owner changes it. automation: with its
// reviews.
export async function reviewAutomationEmail({ account, automation, newsletter, step, now = Date.now() }) {
	const stepId = getStepId(step);
	const check = readCheck(newsletter, step);
	const stored = getStoredReview(automation, stepId);
	const isSameContent = stored?.hash === check.hash;
	const hasFailed = isSameContent && (stored.outcome === "error" || (isCheckFailed(stored) && !stored.decision));
	const isRetry = hasFailed && now - new Date(stored.checkedAt).getTime() >= RETRY_FAILED_MS;
	if (isSameContent && !isRetry) return { held: isHeldReview(stored) };
	if (!isContentReviewEnabled()) return { held: false };

	const review = await runReview(account, check.input, check.hash, { reuse: false });
	console.info(`[content-review] automation ${automation._id} email ${stepId}: ${review.outcome}${review.categories?.length ? ` (${review.categories.join(", ")})` : ""}`);
	// Kept only in place of the check it read: a save or a run may have checked newer content meanwhile, or an admin decided.
	const field = `reviews.${stepId}`;
	const { modifiedCount } = await Automation.updateOne(
		{
			accountId: automation.accountId,
			_id: automation._id,
			[`${field}.hash`]: stored?.hash ?? null,
			[`${field}.checkedAt`]: stored?.checkedAt ?? null,
		},
		{ $set: { [field]: toStoredReview(check.hash, { ...review, tips: undefined }) } }
	);
	if (modifiedCount) await alertAdmins({ automation, stepId, review });
	return { held: isHeldReview(review) };
}

// Every email of the automation, before it turns on: its owner sees at once which ones wait. The ids of the held ones, in
// the path's order. A few checks run at once, so an automation with many new emails turns on within its request's time.
export async function reviewAutomationEmails({ account, automationId, newsletter }) {
	const automation = await Automation.findOne({ accountId: account._id, _id: automationId }).select("+reviews").lean();
	if (!automation) return [];
	const emails = listEmails(automation.steps);
	const held = new Set();
	let next = 0;
	const reviewNext = async () => {
		while (next < emails.length) {
			const step = emails[next++];
			if ((await reviewAutomationEmail({ account, automation, newsletter, step })).held) held.add(getStepId(step));
		}
	};
	await Promise.all(Array.from({ length: Math.min(REVIEWS_AT_ONCE, emails.length) }, reviewNext));
	return emails.map(getStepId).filter((id) => held.has(id));
}

// What its owner sees of the check of each email, by its step's id: in_review, or rejected with the admin's note, and
// nothing for one that goes out. Never why. automation: with its reviews.
export function getEmailReviewStatuses(automation, newsletter) {
	const statuses = {};
	for (const step of listEmails(automation.steps)) {
		const review = getCurrentEmailReview(automation, newsletter, step);
		if (!review || !isHeldReview(review)) continue;
		statuses[getStepId(step)] = review.decision === "rejected" ? { status: "rejected", note: review.note ?? null } : { status: "in_review", note: null };
	}
	return statuses;
}

// Admin alerts only (no account): its owner sees In review, never the check's reasons. They name the email, never its text.
async function alertAdmins({ automation, stepId, review }) {
	const what = `Email ${stepId} of automation ${automation._id}`;
	const where = `email ${stepId} of automation ${automation._id} of account ${automation.accountId}`;
	const path = `/admin/automations/${automation._id}`;
	if (isOverCheckLimit(review)) return alertOverCheckLimit({ accountId: automation.accountId, what, path });
	if (review.outcome === "block") {
		await alertHeldCheckFailed({ review, what: `${what} of account ${automation.accountId}` });
		return sendAlert({
			accountId: null,
			key: `automation-email-review:${automation._id}:${stepId}`,
			title: "Automation email held for review",
			detail: `${describeHold(review, where)}. The people who reach it wait until you decide${isCheckFailed(review) ? ", or the check runs again in an hour" : ""}.`,
			action: "Approve or reject it on the automation's admin page.",
			path,
			cooldownMinutes: 1,
		});
	}
	if (review.outcome === "flag") {
		return sendAlert({
			accountId: null,
			key: `automation-email-flagged:${automation._id}:${stepId}`,
			title: "Automation email flagged",
			detail: `The content check wasn't sure about ${where} (${describeCategories(review.categories)}). It goes out.`,
			action: "Take a look when you can.",
			path,
			cooldownMinutes: 1,
		});
	}
	if (review.outcome === "error") return alertCheckFailed({ review, what: `${what} of account ${automation.accountId}` });
	return null;
}
