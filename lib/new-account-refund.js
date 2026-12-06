import "server-only";
import { isPaidStatus } from "@/lib/account-state";
import { sendAlert } from "@/lib/alerts";
import { applySubscription } from "@/lib/billing";
import { isCloud, getAppUrl } from "@/lib/config";
import { connectDb } from "@/lib/db";
import { formatStripeAmount } from "@/lib/format";
import { getAccountPlan } from "@/lib/plans";
import { siteExtensions } from "@/lib/site-extensions";
import { getStripe, isStripeConfigured } from "@/lib/stripe";
import Account from "@/models/Account";
import Campaign from "@/models/Campaign";
import Newsletter from "@/models/Newsletter";

// A new account MailCheap can't take on board may get its first payment back, once: at most one email issue sent, and
// not yet renewed. That refund is never automatic. A block or a rejection records a pending request on the account
// (pendingAt) and alerts Marc ("Refund decision needed"); he approves (cancel + refund in Stripe) or declines (billing
// stays as the non-refund block path: paused, lib/billing-pause.js). The hourly check only creates a missing request and
// finishes Stripe work after an approval; it never decides.

const RENEWAL = "subscription_cycle";
const RECENT_INVOICES = 24;
const RETRIED_PER_RUN = 25;
const RETRY_ALERT_COOLDOWN_MINUTES = 24 * 60;
const COMMENTS = {
	rejected: "Newsletter rejected before its second issue: canceled and refunded in full",
	blocked: "Account blocked before its second issue: canceled and refunded in full",
};
const WHY = { rejected: "its newsletter was rejected", blocked: "it was blocked" };
export const REFUNDED_LINE = "We canceled your plan and refunded your payment in full: it's back on your card within 5 to 10 business days.";
// While Marc decides: reuse the blocked/review tone, never promise a refund.
export const PENDING_REFUND_LINE = "A person at MailCheap is reviewing your account. We're happy to talk about it in the chat.";

function stripeId(value) {
	return typeof value === "string" ? value : (value?.id ?? null);
}

export function isNewAccountRefundPending(claim) {
	return Boolean(claim?.pendingAt) && !claim?.approvedAt && !claim?.declinedAt && !claim?.refundedAt;
}

export function isNewAccountRefundApproved(claim) {
	return Boolean(claim?.approvedAt) && !claim?.refundedAt && !claim?.declinedAt;
}

async function hasOneIssueAtMost(accountId) {
	const issues = await Campaign.countDocuments({ accountId, publishTo: { $ne: "web" }, $or: [{ startedAt: { $type: "date" } }, { status: "sent" }] });
	return issues <= 1;
}

// Another newsletter already passed or was approved: a rejection alone shouldn't ask for a refund of the whole plan.
async function hasKeptNewsletter(accountId, exceptNewsletterId = null) {
	return Boolean(
		await Newsletter.exists({
			accountId,
			...(exceptNewsletterId && { _id: { $ne: exceptNewsletterId } }),
			"senderReview.status": { $in: ["clear", "approved"] },
		})
	);
}

async function isNewAccount(account) {
	if (!isCloud() || !isStripeConfigured() || !account?.stripeSubscriptionId) return false;
	if (!isPaidStatus(account.subscriptionStatus) || account.newAccountRefund?.pendingAt || account.newAccountRefund?.refundedAt) return false;
	return hasOneIssueAtMost(account._id);
}

async function readFirstPeriodInvoices(subscriptionId) {
	const { data } = await getStripe().invoices.list({ subscription: subscriptionId, status: "paid", limit: RECENT_INVOICES });
	if (data.some(({ billing_reason }) => billing_reason === RENEWAL)) return null;
	const paid = data.filter(({ amount_paid }) => amount_paid > 0);
	return paid.length > 0 ? paid : null;
}

function summarizePaid(invoices) {
	if (!invoices?.length) return null;
	const totals = new Map();
	for (const { amount_paid, currency } of invoices) totals.set(currency, (totals.get(currency) ?? 0) + amount_paid);
	const [[currency, amount]] = totals;
	return { amount, currency, label: [...totals].map(([code, total]) => formatStripeAmount(total, code)).join(" and ") };
}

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

function describeRefunded(refunded) {
	const totals = new Map();
	for (const { amount, currency } of refunded) totals.set(currency, (totals.get(currency) ?? 0) + amount);
	return [...totals].map(([currency, amount]) => formatStripeAmount(amount, currency)).join(" and ");
}

// After Marc approves: cancel the plan, refund what the first period paid. A Stripe failure leaves approvedAt for the
// hourly check. isTold: its owner already heard of the block/rejection; the retry tells them of the refund itself.
async function finishRefund(accountId, { invoices = undefined, isTold = true } = {}) {
	const account = await Account.findById(accountId).lean();
	const claim = account?.newAccountRefund;
	if (!isNewAccountRefundApproved(claim)) return null;
	try {
		const stripe = getStripe();
		const paid = (await hasOneIssueAtMost(accountId)) ? (invoices ?? (await readFirstPeriodInvoices(account.stripeSubscriptionId))) : null;
		if (!paid) {
			await Account.updateOne({ _id: accountId, "newAccountRefund.approvedAt": claim.approvedAt }, { $unset: { newAccountRefund: 1 } });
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
			{ _id: accountId, "newAccountRefund.approvedAt": claim.approvedAt, "newAccountRefund.refundedAt": null },
			{
				$set: { "newAccountRefund.refundedAt": new Date(), "newAccountRefund.amount": total, "newAccountRefund.currency": refunded[0]?.currency },
				$unset: { billingPausedAt: 1 },
			}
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
			detail: `Account ${accountId} was approved for a new-account refund (${WHY[claim.reason] ?? "stopped"}), but Stripe didn't cancel its plan and refund it: ${error.message}`,
			action: "The hourly check tries again. If it keeps failing, cancel its subscription and refund its payments in Stripe.",
			path: `/admin?account=${accountId}`,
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
			path: `/admin?account=${account._id}`,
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

async function findRefundContext(accountId, { reason, detail, newsletterId } = {}) {
	const newsletters = await Newsletter.find({ accountId })
		.select({ name: 1, slug: 1, socialLinks: 1, "websiteDomain.host": 1, "senderReview.status": 1, "senderReview.summary": 1, "senderReview.note": 1, "senderReview.details": 1 })
		.setOptions({ crossAccount: true })
		.lean();
	const focus =
		(newsletterId && newsletters.find(({ _id }) => String(_id) === String(newsletterId))) ||
		newsletters.find(({ senderReview }) => senderReview?.status === "rejected") ||
		newsletters[0] ||
		null;
	const websiteDomain =
		focus?.senderReview?.details?.website?.domain ||
		focus?.senderReview?.details?.websiteFacts?.domain ||
		focus?.websiteDomain?.host ||
		null;
	const website = websiteDomain
		? `https://${String(websiteDomain).replace(/^https?:\/\//, "")}`
		: focus?.socialLinks?.find((url) => /^https?:\/\//i.test(url)) || null;
	const summary = focus?.senderReview?.summary || focus?.senderReview?.details?.afterAnswers?.summary || null;
	return {
		newsletter: focus,
		website,
		summary,
		why: detail || focus?.senderReview?.note || null,
		reasonLabel: reason === "rejected" ? "Newsletter rejected" : "Account blocked",
	};
}

async function alertRefundDecision(account, { reason, paid, requestedBy, detail, newsletterId }) {
	const plan = getAccountPlan(account);
	const context = await findRefundContext(account._id, { reason, detail, newsletterId });
	const amount = paid?.label ?? (account.newAccountRefund?.amount != null ? formatStripeAmount(account.newAccountRefund.amount, account.newAccountRefund.currency) : null);
	const lines = [
		`Account ${account._id}${plan ? `, ${plan.name}` : ""}${amount ? `, paid ${amount}` : ""}.`,
		`${context.reasonLabel}${context.why ? `: ${context.why}` : ""}.`,
		context.summary && `Review: ${context.summary}`,
		context.website && `Website: ${context.website}`,
		requestedBy && requestedBy !== "system" && `Requested by ${requestedBy}.`,
	].filter(Boolean);
	await sendAlert({
		accountId: null,
		key: `refund-decision:${account._id}`,
		title: "Refund decision needed",
		detail: lines.join(" "),
		action: `Open the account on the admin page and Approve or Decline refund from its menu: ${getAppUrl()}/admin?account=${account._id}`,
		path: `/admin?account=${account._id}`,
		cooldownMinutes: 0,
	});
}

// From a rejection ("rejected") or a block ("blocked"): record a pending refund for Marc, once. Never cancels or
// refunds. { pending } when recorded, null when the account isn't new (or a rejection whose sibling newsletter passed).
// Callers pause billing so nothing renews while he decides; the 30-day plan end skips these accounts
// (lib/billing-pause.js). The owner never hears of a refund until it's approved.
export async function requestNewAccountRefund(accountId, { reason, requestedBy = "system", detail = "", newsletterId = null, now = new Date() } = {}) {
	try {
		await connectDb();
		const account = await Account.findById(accountId).lean();
		if (!(await isNewAccount(account))) return null;
		if (reason === "rejected" && (await hasKeptNewsletter(accountId, newsletterId))) return null;
		let paid = null;
		try {
			const invoices = await readFirstPeriodInvoices(account.stripeSubscriptionId);
			if (!invoices) return null;
			paid = summarizePaid(invoices);
		} catch (error) {
			console.error(`[billing] Couldn't read account ${accountId}'s payments: ${error.message}`);
			// Leave it for the hourly check once Stripe answers (lib/billing-pause.js).
			return null;
		}
		const claim = {
			pendingAt: now,
			reason,
			requestedBy: String(requestedBy || "system").slice(0, 200),
			...(detail && { detail: String(detail).trim().slice(0, 500) }),
			...(newsletterId && { newsletterId }),
			...(paid && { amount: paid.amount, currency: paid.currency }),
		};
		const { modifiedCount } = await Account.updateOne(
			{ _id: account._id, stripeSubscriptionId: account.stripeSubscriptionId, "newAccountRefund.pendingAt": null },
			{ $set: { newAccountRefund: claim } }
		);
		if (!modifiedCount) return null;
		const fresh = await Account.findById(accountId).select({ plan: 1, newAccountRefund: 1 }).lean();
		await alertRefundDecision(fresh, { reason, paid, requestedBy: claim.requestedBy, detail: claim.detail, newsletterId });
		return { pending: true };
	} catch (error) {
		console.error(`[billing] Account ${accountId}'s refund request stopped: ${error.message}`);
		return null;
	}
}

// Kept for callers that still import the old name: request only, never refund.
export async function refundNewAccount(accountId, options) {
	return requestNewAccountRefund(accountId, options);
}

// Marc approves: cancel + refund through the existing Stripe path. Guarded by requireAdmin at the action.
export async function approveNewAccountRefund(accountId, { admin, now = new Date() } = {}) {
	await connectDb();
	const account = await Account.findById(accountId).lean();
	if (!isNewAccountRefundPending(account?.newAccountRefund)) return { error: "No refund waits for a decision" };
	const { modifiedCount } = await Account.updateOne(
		{ _id: accountId, "newAccountRefund.pendingAt": account.newAccountRefund.pendingAt, "newAccountRefund.approvedAt": null, "newAccountRefund.declinedAt": null },
		{ $set: { "newAccountRefund.approvedAt": now, "newAccountRefund.approvedBy": "admin" }, $unset: { "newAccountRefund.declinedAt": 1, "newAccountRefund.declinedBy": 1 } }
	);
	if (!modifiedCount) return { error: "It changed, refresh and try again" };
	console.info(`[admin] ${admin?.email ?? "admin"} approved the new-account refund of account ${accountId}`);
	const result = await finishRefund(accountId, { isTold: false });
	return result?.refunded ? { ok: true, refunded: true } : result?.pending ? { ok: true, pending: true } : { ok: true };
}

// Marc declines: no cancel, no refund. Callers leave billing as the non-refund path (paused while blocked;
// lib/billing-pause.js). Returns { ok, declined, wasBlocked } so the action can pause or resume.
export async function declineNewAccountRefund(accountId, { admin, now = new Date() } = {}) {
	await connectDb();
	const account = await Account.findById(accountId).lean();
	if (!isNewAccountRefundPending(account?.newAccountRefund)) return { error: "No refund waits for a decision" };
	const { modifiedCount } = await Account.updateOne(
		{ _id: accountId, "newAccountRefund.pendingAt": account.newAccountRefund.pendingAt, "newAccountRefund.approvedAt": null, "newAccountRefund.declinedAt": null },
		{
			$set: {
				"newAccountRefund.declinedAt": now,
				"newAccountRefund.declinedBy": "admin",
			},
		}
	);
	if (!modifiedCount) return { error: "It changed, refresh and try again" };
	console.info(`[admin] ${admin?.email ?? "admin"} declined the new-account refund of account ${accountId}`);
	await sendAlert({
		accountId: null,
		key: `refund-decision-declined:${accountId}`,
		title: "New-account refund declined",
		detail: `Account ${accountId}'s new-account refund was declined by ${admin?.email ?? "an admin"}. Billing stays as a non-refund block when the account is blocked.`,
		path: `/admin?account=${accountId}`,
		cooldownMinutes: 0,
	});
	return { ok: true, declined: true, wasBlocked: account.status === "paused", billingPausedAt: account.billingPausedAt ?? null };
}

// Every hour: only Stripe work after an approval, never a decision.
export async function retryNewAccountRefunds() {
	if (!isCloud() || !isStripeConfigured()) return { skipped: "billing is off" };
	await connectDb();
	const accounts = await Account.find({ "newAccountRefund.approvedAt": { $ne: null }, "newAccountRefund.refundedAt": null, "newAccountRefund.declinedAt": null })
		.select({ _id: 1 })
		.limit(RETRIED_PER_RUN)
		.lean();
	let refunded = 0;
	for (const { _id } of accounts) if ((await finishRefund(_id, { isTold: false }))?.refunded) refunded += 1;
	return { refunded };
}
