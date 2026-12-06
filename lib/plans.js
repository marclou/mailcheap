import { isCloud } from "./config.js";
import { formatNumber } from "./format.js";

// Prices in USD. Yearly costs 10 months. Stripe prices are found by lookup key
// (mailcheap_<plan>_<monthly|yearly>), and checkout refuses a price whose amount differs from this file. A plan is
// only offered once Stripe has both of its prices (findPlansOnSale in lib/stripe.js).
export const YEARLY_MONTHS = 10;
export const INTERVALS = ["month", "year"];

// signupScale: how many times Starter's signup limits the plan gets (getSignupScale).
export const PLANS = [
	{ id: "starter", name: "Starter", monthlyPrice: 19, emailsPerMonth: 20_000, subscribers: 10_000, signupScale: 1 },
	{ id: "growth", name: "Growth", monthlyPrice: 39, emailsPerMonth: 75_000, subscribers: 40_000, signupScale: 2 },
	{ id: "pro", name: "Pro", monthlyPrice: 79, emailsPerMonth: 200_000, subscribers: 100_000, signupScale: 5 },
	{ id: "scale", name: "Scale", monthlyPrice: 149, emailsPerMonth: 500_000, subscribers: 250_000, signupScale: 10 },
	{ id: "max", name: "Max", monthlyPrice: 349, emailsPerMonth: 2_000_000, subscribers: 1_000_000, signupScale: 25 },
	{ id: "ultra", name: "Ultra", monthlyPrice: 799, emailsPerMonth: 5_000_000, subscribers: 2_500_000, signupScale: 50 },
];

export const PLAN_IDS = PLANS.map(({ id }) => id);

const LOOKUP_KEY_PATTERN = /^mailcheap_([a-z]+)_(monthly|yearly)$/;

export function getPlan(id) {
	return PLANS.find((plan) => plan.id === id) ?? null;
}

export function readInterval(value) {
	return INTERVALS.includes(value) ? value : "month";
}

export function getPrice(plan, interval) {
	return plan.monthlyPrice * (interval === "year" ? YEARLY_MONTHS : 1);
}

// What a month costs per 1,000 emails of the plan's allowance; yearly plans spread their price over 12 months.
export function getPricePerThousand(plan, interval) {
	const monthlyCost = getPrice(plan, interval) / (interval === "year" ? 12 : 1);
	return monthlyCost / (plan.emailsPerMonth / 1000);
}

export function getLookupKey(planId, interval) {
	return `mailcheap_${planId}_${interval === "year" ? "yearly" : "monthly"}`;
}

export function parseLookupKey(lookupKey) {
	const match = LOOKUP_KEY_PATTERN.exec(String(lookupKey ?? ""));
	if (!match || !getPlan(match[1])) return null;
	return { plan: match[1], interval: match[2] === "yearly" ? "year" : "month" };
}

// Plan buttons on the public pages link here; signed-out visitors come back to it after signing in.
export const CHECKOUT_PATH = "/billing/checkout";

export function getCheckoutPath(planId, interval) {
	return `${CHECKOUT_PATH}?plan=${planId}&interval=${readInterval(interval)}`;
}

// Change plan is a dialog on the billing page (components/DialogChangePlan.jsx): the dashboard's Upgrade links open it
// with this in their URL.
export const CHANGE_PLAN_PARAM = "plans";
export const CHANGE_PLAN_PATH = `/billing?${CHANGE_PLAN_PARAM}=open`;

// Stripe keeps a subscription past_due while it retries the card; the account keeps working meanwhile.
export const PAID_SUBSCRIPTION_STATUSES = ["active", "trialing", "past_due"];
const PAID_STATUSES = new Set(PAID_SUBSCRIPTION_STATUSES);

export function isPaidStatus(status) {
	return PAID_STATUSES.has(status);
}

// A free plan an admin gave (account.comp) runs from grantedAt until `until`, or for good without one.
export function hasActiveFreePlan(account, now = new Date()) {
	const comp = account?.comp;
	return Boolean(getPlan(comp?.plan) && comp.grantedAt) && (!comp.until || new Date(comp.until) > now);
}

// A plan Stripe bills is in charge while it lasts; a free plan still running takes over when it ends.
export function isOnFreePlan(account, now = new Date()) {
	return !isPaidStatus(account?.subscriptionStatus) && hasActiveFreePlan(account, now);
}

// The free plan while the account is on it, else the plan it pays for, or paid for last.
export function getAccountPlan(account) {
	return getPlan(isOnFreePlan(account) ? account.comp.plan : account?.plan);
}

// The limits on signups that send email (lib/actions/contacts.js, lib/sending.js, the forms) keep a leaked key or a script
// from flooding strangers. Starter's are the base, and a bigger plan multiplies them, so a bigger list's viral moment still
// gets through. A self-hosted server has no plans: its accounts get the largest plan's.
export function getSignupScale(account) {
	if (!isCloud()) return PLANS.at(-1).signupScale;
	return getAccountPlan(account)?.signupScale ?? 1;
}

// A rate limit (lib/rate-limit.js) as the account's plan has it.
export function scaleSignupLimit(limit, account) {
	return { ...limit, limit: limit.limit * getSignupScale(account) };
}

// An admin's numbers win over the plan's. A self-hosted server has no plans, so nothing is limited: null.
export function getAccountLimits(account) {
	if (!isCloud()) return null;
	const plan = getAccountPlan(account);
	return {
		emails: account?.limitOverrides?.emailsPerMonth ?? plan?.emailsPerMonth ?? 0,
		subscribers: account?.limitOverrides?.subscribers ?? plan?.subscribers ?? 0,
	};
}

// The smallest plan whose subscribers cover the list. limit: the account's effective subscriber cap
// (getAccountLimits().subscribers), which honours limitOverrides — when the list already fits that, nothing is needed.
// plans: the ones on sale. null when every plan is too small.
export function getSmallestPlanForSubscribers(count, { plans = PLANS, limit = null } = {}) {
	const subscribers = Math.max(0, Number(count) || 0);
	if (limit != null && subscribers <= limit) return null;
	return plans.find((plan) => plan.subscribers >= subscribers) ?? null;
}

// Where the plan picker starts: the preferred plan (current, or the onboarding suggestion) unless the list needs a
// bigger one; the largest on sale when nothing covers it. limit: getAccountLimits().subscribers.
export function getPlanIdForList(subscribers, preferredId, { plans = PLANS, limit = null } = {}) {
	const preferred = plans.find((plan) => plan.id === preferredId) ?? plans[0];
	const count = Math.max(0, Number(subscribers) || 0);
	if (limit != null && count <= limit) return preferred.id;
	const needed = getSmallestPlanForSubscribers(count, { plans });
	if (!needed) return plans.at(-1).id;
	return preferred.subscribers >= needed.subscribers ? preferred.id : needed.id;
}

// What the billing plan picker says when the list is over the plan being looked at. plan: that plan's raw numbers
// (PLANS), or null. The UI adds "Chat with us" when exceedsAll is true.
export function getPlanFitNote(subscribers, plan, { plans = PLANS } = {}) {
	const count = Math.max(0, Number(subscribers) || 0);
	if (!count) return null;
	if (plan && count <= plan.subscribers) return null;
	const needed = getSmallestPlanForSubscribers(count, { plans });
	const list = `Your list: ${formatNumber(count)} contacts.`;
	if (!needed) {
		return {
			neededId: null,
			exceedsAll: true,
			text: `${list} No plan covers a list that large.`,
		};
	}
	return {
		neededId: needed.id,
		exceedsAll: false,
		text: `${list} You need ${needed.name} (up to ${formatNumber(needed.subscribers)}).`,
	};
}
