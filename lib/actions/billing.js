import "server-only";
import * as z from "zod";
import { BLOCKED_PLAN_DAYS, getAccountStatus, hasActiveSubscription, isPaidStatus } from "@/lib/account-state";
import { findOwnerEmail } from "@/lib/accounts";
import { defineAction } from "@/lib/actions/define-action";
import { actionError } from "@/lib/actions/errors";
import { UsageSchema, dateOutput, getUsageOutput, toIso } from "@/lib/actions/shared";
import { isCloud } from "@/lib/config";
import { SIGNUP_DAYS, cancelPlan, getCancelPreview, keepPlan, remindBeforeRenewal } from "@/lib/plan-cancellation";
import {
	CANCEL_REASON_IDS,
	MAX_CANCEL_COMMENT_LENGTH,
	MAX_TOOL_LENGTH,
	PLAN_REMINDER_DAYS,
	canCancelPlan,
	isPlanEnding,
	isStartedPlan,
} from "@/lib/plan-cancellation-rules";
import { INTERVALS, PLAN_IDS, getAccountPlan, getPlan, getPrice, hasActiveFreePlan, isOnFreePlan } from "@/lib/plans";
import { siteExtensions } from "@/lib/site-extensions";
import { createCheckoutSession, createPortalSession, findPlansOnSale, isStripeConfigured } from "@/lib/stripe";

const GROUP = "Billing";
const OFF_NOTE = " A self-hosted server has no billing and answers billing_off.";

function assertBillingOn() {
	if (!isCloud()) throw actionError("billing_off", "Billing is off on this server: every account has every feature, without plan limits");
}

function assertStripe() {
	if (!isStripeConfigured()) throw actionError("unavailable", "Billing isn't set up on this server");
}

async function openStripe(open) {
	assertStripe();
	try {
		return await open();
	} catch (error) {
		console.error("[billing] Couldn't open Stripe:", error.message);
		throw actionError("unavailable", "Stripe can't be reached right now. Try again in a minute.");
	}
}

function getFreePlanOutput(account) {
	if (!hasActiveFreePlan(account)) return null;
	const { id, name } = getPlan(account.comp.plan);
	return { id, name, grantedAt: toIso(account.comp.grantedAt), until: toIso(account.comp.until) };
}

// Only a plan Stripe bills is canceled or kept here: a free plan from MailCheap isn't billed.
function assertStartedPlan(account) {
	if (!isStartedPlan(account)) throw actionError("conflict", "The account has no plan Stripe bills: there's nothing to cancel");
}

const PlanOfferSchema = z.object({ id: z.enum(PLAN_IDS), name: z.string(), interval: z.enum(INTERVALS), price: z.number().describe("USD per interval") });

function toPreviewOutput(preview) {
	return {
		endsAt: toIso(preview.endsAt),
		isEnding: preview.isEnding,
		plan: preview.plan,
		websites: preview.websites.map(({ name, url, issues, views }) => ({ newsletter: name, url, issues, views })),
		formSignups: preview.formSignups,
		apiSignups: preview.apiSignups,
		subscribers: preview.subscribers,
		scheduled: preview.scheduled.map(({ id, subject, scheduledAt }) => ({ id, subject, scheduledAt: toIso(scheduledAt) })),
		apiKeys: preview.apiKeys,
		connectedApps: preview.connectedApps,
		reason: preview.reason,
		offers: preview.offers,
	};
}

export const billingActions = [
	defineAction({
		name: "get_billing",
		title: "Get the plan and usage",
		group: GROUP,
		description: `The account's plan, subscription status and this month's usage against the plan's limits, with every plan on sale for comparison. Works without an active plan.${OFF_NOTE}`,
		http: { method: "GET", path: "/billing" },
		readOnly: true,
		requiresPlan: false,
		output: z.object({
			plan: z
				.object({
					id: z.enum(PLAN_IDS),
					name: z.string(),
					interval: z.enum(INTERVALS),
					price: z.number().describe("USD per interval: 0 on a free plan"),
				})
				.nullable(),
			status: z.string().describe("active, past_due, canceled… blocked while the account is blocked, no_plan before the first payment"),
			isActive: z.boolean().describe("The plan is paid, or free from MailCheap: everything works"),
			freePlan: z
				.object({
					id: z.enum(PLAN_IDS),
					name: z.string(),
					grantedAt: dateOutput,
					until: dateOutput.describe("When it ends; null: no end date"),
				})
				.nullable()
				.describe("A plan MailCheap gave the account, without Stripe; null without one. A paid plan takes over while there's one"),
			currentPeriodEnd: dateOutput.describe("The paid period's end; null on a free plan"),
			cancelAt: dateOutput.describe("When a canceled plan stops"),
			billingPaused: z
				.boolean()
				.describe(
					`The account is blocked, so its plan isn't billed: renewals are skipped until it's unblocked, and the plan stays active meanwhile. It ends if the account is still blocked ${BLOCKED_PLAN_DAYS} days after the block paused it`
				),
			usage: UsageSchema,
			plans: z.array(
				z.object({
					id: z.enum(PLAN_IDS),
					name: z.string(),
					monthlyPrice: z.number(),
					yearlyPrice: z.number(),
					emailsPerMonth: z.number().int(),
					subscribers: z.number().int(),
				})
			),
		}),
		handler: async ({ account }) => {
			assertBillingOn();
			const isFree = isOnFreePlan(account);
			const plan = getAccountPlan(account);
			const interval = isFree ? "month" : (account.interval ?? "month");
			return {
				plan: plan ? { id: plan.id, name: plan.name, interval, price: isFree ? 0 : getPrice(plan, interval) } : null,
				status: getAccountStatus(account),
				isActive: hasActiveSubscription(account),
				freePlan: getFreePlanOutput(account),
				currentPeriodEnd: isFree ? null : toIso(account.currentPeriodEnd),
				cancelAt: isFree ? null : toIso(account.cancelAt),
				billingPaused: Boolean(account.billingPausedAt),
				usage: await getUsageOutput(account),
				plans: (await findPlansOnSale()).map(({ id, name, monthlyPrice, emailsPerMonth, subscribers }) => ({
					id,
					name,
					monthlyPrice,
					yearlyPrice: getPrice({ monthlyPrice }, "year"),
					emailsPerMonth,
					subscribers,
				})),
			};
		},
	}),
	defineAction({
		name: "change_plan",
		title: "Change plan",
		group: GROUP,
		description: `Returns a Stripe page where the account owner picks up the change: Checkout without a paid plan (on a free plan too: the paid plan takes over), which charges the plan's first month or year and starts it, the Customer Portal's confirmation page with one. Nothing changes until they confirm there. A blocked account's plan can't change until it's unblocked.${OFF_NOTE}`,
		http: { method: "POST", path: "/billing/change-plan" },
		additive: true,
		requiresPlan: false,
		openWorld: true,
		rateLimit: { limit: 30, window: "1 h" },
		example: { plan: "growth", interval: "year" },
		input: z.object({
			plan: z.enum(PLAN_IDS).describe("starter, growth, pro, scale, max or ultra"),
			interval: z.enum(INTERVALS).optional().describe("month (default) or year, which costs 10 months"),
		}),
		output: z.object({ url: z.string(), kind: z.enum(["checkout", "portal"]) }),
		handler: async ({ account, user, input, via }) => {
			assertBillingOn();
			if (!(await findPlansOnSale()).some(({ id }) => id === input.plan)) {
				throw actionError("validation_failed", `plan: ${getPlan(input.plan).name} isn't on sale yet. get_billing lists the plans on sale`);
			}
			const interval = input.interval ?? "month";
			if (isPaidStatus(account.subscriptionStatus) && !account.pendingPlan?.since) {
				return { url: await openStripe(() => createPortalSession({ account, planId: input.plan, interval })), kind: "portal" };
			}
			const email = user?.email ?? (await findOwnerEmail(account._id));
			const attribution = via === "dashboard" ? await siteExtensions.readCheckoutAttribution() : {};
			return {
				url: await openStripe(() => createCheckoutSession({ account, user: { email }, planId: input.plan, interval, attribution })),
				kind: "checkout",
			};
		},
	}),
	defineAction({
		name: "open_billing_portal",
		title: "Open the billing portal",
		group: GROUP,
		description: `Returns a Stripe Customer Portal link for the account owner: payment method, invoices and plan changes. No portal cancels a plan: cancel_plan does. A blocked account's portal has the payment method and invoices only.${OFF_NOTE}`,
		http: { method: "POST", path: "/billing/portal" },
		additive: true,
		requiresPlan: false,
		whileBlocked: true,
		openWorld: true,
		rateLimit: { limit: 30, window: "1 h" },
		output: z.object({ url: z.string() }),
		handler: async ({ account }) => {
			assertBillingOn();
			if (!account.stripeCustomerId) throw actionError("conflict", "Pick a plan first: the account has no billing details yet");
			return { url: await openStripe(() => createPortalSession({ account })) };
		},
	}),
	defineAction({
		name: "preview_plan_cancellation",
		title: "Preview canceling the plan",
		group: GROUP,
		description: `What stops when the account's plan ends if it's canceled, with the account's own numbers: its websites with their issues and views, signups through its forms and through the API in the last ${SIGNUP_DAYS} days, the active subscribers who stop hearing from it, sends scheduled after the end, and its API keys and connected apps. offers: what may fit better than leaving, a smaller plan its list and this month's emails fit, else yearly billing (change_plan), or a reminder before it renews (remind_before_renewal). Tell the user what stops before cancel_plan.${OFF_NOTE}`,
		http: { method: "GET", path: "/billing/cancel" },
		readOnly: true,
		requiresPlan: false,
		rateLimit: { limit: 60, window: "1 h" },
		output: z.object({
			endsAt: dateOutput.describe("When the plan would end, or ends once canceled: the end of the month or year it paid for"),
			isEnding: z.boolean().describe("Already canceled: it ends on endsAt unless keep_plan undoes it"),
			plan: PlanOfferSchema.nullable(),
			websites: z.array(
				z.object({
					newsletter: z.string(),
					url: z.string(),
					issues: z.number().int().describe("Issues on the website"),
					views: z.number().int().describe("Views of their pages"),
				})
			),
			formSignups: z.number().int().describe(`Signups through the newsletters' forms in the last ${SIGNUP_DAYS} days`),
			apiSignups: z.number().int().describe(`Contacts added through the API in the last ${SIGNUP_DAYS} days`),
			subscribers: z.number().int().describe("Active subscribers"),
			scheduled: z.array(z.object({ id: z.string(), subject: z.string(), scheduledAt: dateOutput })).describe("Sends scheduled after the end, which won't go out"),
			apiKeys: z.number().int(),
			connectedApps: z.number().int(),
			reason: z.enum(CANCEL_REASON_IDS).nullable().describe("The reason given when it was canceled"),
			offers: z.object({
				smallerPlan: PlanOfferSchema.nullable(),
				yearly: z.object({ price: z.number(), monthsPrice: z.number().describe("12 months at the monthly price") }).nullable(),
				canRemind: z.boolean(),
			}),
		}),
		handler: async ({ account }) => {
			assertBillingOn();
			assertStartedPlan(account);
			return toPreviewOutput(await getCancelPreview(account));
		},
	}),
	defineAction({
		name: "cancel_plan",
		title: "Cancel the plan",
		group: GROUP,
		description: `Cancels the account's plan at the end of the month or year it paid for, without a refund: everything works until then, and keep_plan undoes it before that day. Then sending stops, its websites and signup forms go offline, and its API keys and connected apps stop working, while newsletters, contacts and campaigns are kept. preview_plan_cancellation says what stops with the account's numbers: tell the user, and ask them to confirm first. Called again once it's canceled, it only records the reason.${OFF_NOTE}`,
		http: { method: "POST", path: "/billing/cancel" },
		requiresPlan: false,
		whileBlocked: true,
		destructive: true,
		idempotent: true,
		openWorld: true,
		rateLimit: { limit: 10, window: "1 h" },
		example: { reason: "too_expensive" },
		input: z.object({
			reason: z
				.enum(CANCEL_REASON_IDS)
				.optional()
				.describe("Why, if the user says: not_using_yet, between_issues, too_expensive, other_tool, missing_feature, not_working or other"),
			tool: z.string().trim().max(MAX_TOOL_LENGTH).optional().describe("With other_tool: the tool they're moving to, like beehiiv or Kit"),
			comment: z.string().trim().max(MAX_CANCEL_COMMENT_LENGTH).optional().describe("Anything else the user wants to say about leaving"),
		}),
		output: z.object({
			endsAt: dateOutput.describe("When the plan ends"),
			reason: z.enum(CANCEL_REASON_IDS).nullable(),
		}),
		handler: async ({ account, input }) => {
			assertBillingOn();
			assertStartedPlan(account);
			const canceled = await openStripe(() => cancelPlan(account, { reason: input.reason, tool: input.tool, comment: input.comment }));
			return { endsAt: toIso(canceled.cancelAt), reason: canceled.cancellation?.reason ?? null };
		},
	}),
	defineAction({
		name: "keep_plan",
		title: "Keep the plan",
		group: GROUP,
		description: `Undoes a cancellation (cancel_plan, or one made in Stripe) before the plan ends: it renews as before, on the same day and at the same price. A blocked account's plan can't change until it's unblocked, and a plan that already ended takes a new one: change_plan.${OFF_NOTE}`,
		http: { method: "POST", path: "/billing/keep" },
		requiresPlan: false,
		idempotent: true,
		openWorld: true,
		rateLimit: { limit: 10, window: "1 h" },
		output: z.object({ renewsAt: dateOutput }),
		handler: async ({ account }) => {
			assertBillingOn();
			assertStartedPlan(account);
			if (isPlanEnding(account) && !(await openStripe(() => keepPlan(account)))) {
				throw actionError("conflict", "The plan already ended: pick a new one with change_plan");
			}
			return { renewsAt: toIso(account.currentPeriodEnd) };
		},
	}),
	defineAction({
		name: "remind_before_renewal",
		title: "Get a reminder before the plan renews",
		group: GROUP,
		description: `Emails the account's owner ${PLAN_REMINDER_DAYS} days before the plan's next renewal, with its price and how to cancel, so someone unsure whether to stay doesn't have to cancel now to avoid a surprise charge. Once, for that renewal.${OFF_NOTE}`,
		http: { method: "POST", path: "/billing/renewal-reminder" },
		requiresPlan: false,
		idempotent: true,
		rateLimit: { limit: 10, window: "1 h" },
		limitDashboard: true,
		output: z.object({ renewsAt: dateOutput, remindAt: dateOutput }),
		handler: async ({ account }) => {
			assertBillingOn();
			assertStartedPlan(account);
			if (!canCancelPlan(account)) throw actionError("conflict", "The plan is canceled, so it won't renew: keep_plan undoes that");
			const { renewsAt, remindAt } = await remindBeforeRenewal(account);
			return { renewsAt: toIso(renewsAt), remindAt: toIso(remindAt) };
		},
	}),
];
