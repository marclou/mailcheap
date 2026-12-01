import "server-only";
import { isPaidStatus } from "@/lib/account-state";
import { sendAlert } from "@/lib/alerts";
import { applySubscription } from "@/lib/billing";
import { isCloud } from "@/lib/config";
import { connectDb } from "@/lib/db";
import { formatStripeAmount } from "@/lib/format";
import { siteExtensions } from "@/lib/site-extensions";
import { getStripe, isStripeConfigured } from "@/lib/stripe";
import Account from "@/models/Account";
import Campaign from "@/models/Campaign";

// A new account MailCheap can't take on board gets back what it paid. When its newsletter is rejected after a review, or
// the account is blocked, by an admin or on its own, before a second issue went out by email and before its plan renewed,
// its plan is canceled at once and what its first month or year paid is refunded in full: nobody pays for a plan they
// couldn't use, or has a chargeback to file. Once per account. An account past that is blocked without a refund, its
// plan's billing paused (lib/billing-pause.js).

// Stripe's billing_reason for an invoice that renews a plan.
const RENEWAL = "subscription_cycle";
const RECENT_INVOICES = 24;
const RETRIED_PER_RUN = 25;
// A refund that keeps failing reaches the admins at once, then once a day while the hourly check retries it.
const RETRY_ALERT_COOLDOWN_MINUTES = 24 * 60;
const COMMENTS = {
	rejected: "Newsletter rejected before its second issue: canceled and refunded in full",
	blocked: "Account blocked before its second issue: canceled and refunded in full",
};
const WHY = { rejected: "its newsletter was rejected", blocked: "it was blocked" };
export const REFUNDED_LINE = "We canceled your plan and refunded your payment in full: it's back on your card within 5 to 10 business days.";

function stripeId(value) {
	return typeof value === "string" ? value : (value?.id ?? null);
}

// At most one issue out by email: the one it's rejected or blocked for.
async function hasOneIssueAtMost(accountId) {
	const issues = await Campaign.countDocuments({ accountId, publishTo: { $ne: "web" }, $or: [{ startedAt: { $type: "date" } }, { status: "sent" }] });
	return issues <= 1;
}

// A plan Stripe bills, never refunded before, and at most one issue out by email.
async function isNewAccount(account) {
	if (!isCloud() || !isStripeConfigured() || !account?.stripeSubscriptionId) return false;
	if (!isPaidStatus(account.subscriptionStatus) || account.newAccountRefund?.requestedAt) return false;
	return hasOneIssueAtMost(account._id);
}

// What the plan's first month or year paid, an upgrade's proration included: its paid invoices, when none renewed it.
// null once it renewed, or when nothing was paid, like a first period a coupon made free.
async function readFirstPeriodInvoices(subscriptionId) {
	const { data } = await getStripe().invoices.list({ subscription: subscriptionId, status: "paid", limit: RECENT_INVOICES });
	if (data.some(({ billing_reason }) => billing_reason === RENEWAL)) return null;
	const paid = data.filter(({ amount_paid }) => amount_paid > 0);
	return paid.length > 0 ? paid : null;
}

// Each payment of the invoice refunded in full, unless its bank already took it back in a dispute. Each refund has its
// charge's key, so a retry never refunds twice. What it refunded, in the currency it was paid in.
async function refundInvoice(invoice) {
	const stripe = getStripe();
	const { data: payments } = await stripe.invoicePayments.list({ invoice: invoice.id, status: "paid", limit: 10 });
	const refunded = [];
	for (const { payment } of payments) {
		const intentId = stripeId(payment?.payment_intent);
		const charge = intentId
			? (await stripe.paymentIntents.retrieve(intentId, { expand: ["latest_charge"] })).latest_charge
			: payment?.charge
				? await stripe.charges.retrieve(stripeId(payment.charge))
				: null;
		if (!charge || typeof charge !== "object" || charge.disputed) continue;
		const left = charge.amount - (charge.amount_refunded ?? 0);
		if (left > 0) await stripe.refunds.create({ charge: charge.id }, { idempotencyKey: `new-account-refund-${charge.id}` });
		refunded.push({ amount: charge.amount, currency: charge.currency });
	}
	return refunded;
}

// "$19.00", or each currency's total when the payments were in several.
function describeRefunded(refunded) {
	const totals = new Map();
	for (const { amount, currency } of refunded) totals.set(currency, (totals.get(currency) ?? 0) + amount);
	return [...totals].map(([currency, amount]) => formatStripeAmount(amount, currency)).join(" and ");
}

// The plan canceled at once, then what its first period paid refunded. A Stripe failure leaves the claim for the hourly
// check. isTold: its owner hears of it with the rejection or the block; the hourly check tells them itself.
async function finishRefund(accountId, { invoices = undefined, isTold = true } = {}) {
	const account = await Account.findById(accountId).lean();
	const claim = account?.newAccountRefund;
	if (!claim?.requestedAt || claim.refundedAt) return null;
	try {
		const stripe = getStripe();
		const paid = (await hasOneIssueAtMost(accountId)) ? (invoices ?? (await readFirstPeriodInvoices(account.stripeSubscriptionId))) : null;
		if (!paid) {
			// It renewed, sent again or paid nothing since the claim: like any account's, a block pauses its billing.
			await Account.updateOne({ _id: accountId, "newAccountRefund.requestedAt": claim.requestedAt }, { $unset: { newAccountRefund: 1 } });
			return null;
		}
		const current = await stripe.subscriptions.retrieve(account.stripeSubscriptionId);
		const subscription = isPaidStatus(current.status)
			? await stripe.subscriptions.cancel(
					current.id,
					{ cancellation_details: { comment: COMMENTS[claim.reason] } },
					{ idempotencyKey: `new-account-refund-end-${current.id}` }
				)
			: current;
		const refunded = [];
		for (const invoice of paid) refunded.push(...(await refundInvoice(invoice)));
		const total = refunded.reduce((sum, { amount }) => sum + amount, 0);
		const { modifiedCount } = await Account.updateOne(
			{ _id: accountId, "newAccountRefund.requestedAt": claim.requestedAt, "newAccountRefund.refundedAt": null },
			{ $set: { "newAccountRefund.refundedAt": new Date(), "newAccountRefund.amount": total, "newAccountRefund.currency": refunded[0]?.currency } }
		);
		await applySubscription(account, subscription);
		if (modifiedCount) await alertRefunded(account, { reason: claim.reason, refunded, isTold });
		return { refunded: true };
	} catch (error) {
		console.error(`[billing] Account ${accountId}'s plan wasn't canceled and refunded: ${error.message}`);
		await sendAlert({
			accountId: null,
			key: `new-account-refund-failed:${accountId}`,
			title: "New account not refunded",
			detail: `Account ${accountId} is new and ${WHY[claim.reason] ?? "can't stay"}, so its plan is canceled and its payment refunded in full, but Stripe didn't: ${error.message}`,
			action: "The hourly check tries again. If it keeps failing, cancel its subscription and refund its payments in Stripe.",
			path: "/admin",
			cooldownMinutes: RETRY_ALERT_COOLDOWN_MINUTES,
		});
		return { pending: true };
	}
}

async function alertRefunded(account, { reason, refunded, isTold }) {
	const what = refunded.length > 0 ? `refunded ${describeRefunded(refunded)} in full` : "had nothing to refund: its bank took back what it paid in a dispute";
	await Promise.all([
		sendAlert({
			accountId: null,
			key: `new-account-refunded:${account._id}`,
			title: "New account refunded",
			detail: `Account ${account._id} was new when ${WHY[reason] ?? "it was stopped"}, so MailCheap canceled its plan and ${what}.`,
			path: "/admin",
			cooldownMinutes: 0,
		}),
		!isTold &&
			sendAlert({
				accountId: account._id,
				key: "plan-refunded",
				title: "Your payment is refunded",
				detail: `Since we couldn't take your newsletter on board, ${REFUNDED_LINE.charAt(0).toLowerCase()}${REFUNDED_LINE.slice(1)} We're happy to talk about it in the chat.`,
				path: siteExtensions.supportChatPath ?? "/billing",
				cooldownMinutes: 0,
			}),
	]);
}

// From a rejection (reason "rejected") or a block ("blocked"): a new account's plan canceled and refunded in full, once.
// { refunded } when it's done, { pending } when Stripe failed and the hourly check finishes it, null when the account
// isn't new. When Stripe can't say what the plan paid, a block pauses its billing like any other, and the hourly check
// asks again before it does (lib/billing-pause.js); a rejection, which pauses nothing, leaves the question to the
// hourly check. isTold: false when nothing else tells its owner. Never throws: a block or a rejection never waits on
// Stripe.
export async function refundNewAccount(accountId, { reason, isTold = true, now = new Date() }) {
	try {
		await connectDb();
		const account = await Account.findById(accountId).lean();
		if (!(await isNewAccount(account))) return null;
		let invoices;
		try {
			invoices = await readFirstPeriodInvoices(account.stripeSubscriptionId);
			if (!invoices) return null;
		} catch (error) {
			console.error(`[billing] Couldn't read account ${accountId}'s payments: ${error.message}`);
			if (reason === "blocked") return null;
		}
		const { modifiedCount } = await Account.updateOne(
			{ _id: account._id, stripeSubscriptionId: account.stripeSubscriptionId, "newAccountRefund.requestedAt": null },
			{ $set: { newAccountRefund: { requestedAt: now, reason } } }
		);
		if (!modifiedCount) return null;
		return await finishRefund(account._id, { invoices, isTold });
	} catch (error) {
		console.error(`[billing] Account ${accountId}'s refund as a new account stopped: ${error.message}`);
		return null;
	}
}

// Every hour (app/api/cron/hourly): the refunds Stripe didn't finish, each owner told once it's done.
export async function retryNewAccountRefunds() {
	if (!isCloud() || !isStripeConfigured()) return { skipped: "billing is off" };
	await connectDb();
	const accounts = await Account.find({ "newAccountRefund.requestedAt": { $ne: null }, "newAccountRefund.refundedAt": null })
		.select({ _id: 1 })
		.limit(RETRIED_PER_RUN)
		.lean();
	let refunded = 0;
	for (const { _id } of accounts) if ((await finishRefund(_id, { isTold: false }))?.refunded) refunded += 1;
	return { refunded };
}
