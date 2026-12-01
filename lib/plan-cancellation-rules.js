import { isCloud } from "./config.js";

// Why an owner cancels (app/(account)/billing/cancel, cancel_plan), each with Stripe's own reason, so Stripe's churn
// reports keep them.
export const CANCEL_REASONS = [
	{ id: "not_using_yet", label: "I'm not using it yet", feedback: "unused" },
	{ id: "between_issues", label: "I'm between issues", feedback: "unused" },
	{ id: "too_expensive", label: "It costs too much", feedback: "too_expensive" },
	{ id: "other_tool", label: "I'm moving to another tool", feedback: "switched_service" },
	{ id: "missing_feature", label: "Something I need is missing", feedback: "missing_features" },
	{ id: "not_working", label: "Something isn't working", feedback: "low_quality" },
	{ id: "other", label: "Something else", feedback: "other" },
];
export const CANCEL_REASON_IDS = CANCEL_REASONS.map(({ id }) => id);
// The tools the cancel page names for "I'm moving to another tool"; the API takes any.
export const OTHER_TOOLS = ["beehiiv", "Kit", "Substack", "Mailchimp", "Ghost"];
// Stripe keeps 500 characters of a cancellation's comment, the tool they're moving to included.
export const MAX_CANCEL_COMMENT_LENGTH = 500;
export const MAX_TOOL_LENGTH = 40;
// "Remind me instead" on the cancel page: its owner hears this many days before the plan renews.
export const PLAN_REMINDER_DAYS = 3;
// A plan Stripe bills: past due while a renewal's payment is retried. One that never started (lib/legacy-pending-plans.js)
// is trialing, and ends on its own.
const STARTED_STATUSES = new Set(["active", "past_due"]);

export function getCancelReason(id) {
	return CANCEL_REASONS.find((reason) => reason.id === id) ?? null;
}

// What Stripe keeps as the cancellation's comment: the tool they're moving to, then their own words.
export function toStripeComment({ tool, comment }) {
	return [tool && `Moving to ${tool}.`, comment].filter(Boolean).join(" ").slice(0, MAX_CANCEL_COMMENT_LENGTH);
}

// A plan Stripe bills that started, whether it renews or ends.
export function isStartedPlan(account) {
	return isCloud() && Boolean(account?.stripeSubscriptionId) && STARTED_STATUSES.has(account.subscriptionStatus);
}

export function canCancelPlan(account) {
	return isStartedPlan(account) && !account.cancelAt;
}

// Canceled, and running until account.cancelAt.
export function isPlanEnding(account) {
	return isStartedPlan(account) && Boolean(account.cancelAt);
}
