import "server-only";
import { isPaidStatus } from "@/lib/account-state";
import { sendAlert } from "@/lib/alerts";
import { applySubscription, isLegacyPendingSubscription } from "@/lib/billing";
import { isCloud } from "@/lib/config";
import { connectDb } from "@/lib/db";
import { formatDate } from "@/lib/format";
import { getStripe, isStripeConfigured } from "@/lib/stripe";
import Account from "@/models/Account";

// For a while, a new account's first plan waited for its first issue in a Stripe trial that charged nothing, and the
// plan's price was set aside on the card as that issue went out (a manual-capture PaymentIntent). Plans start at checkout
// again, so what's left of those ends here without a charge: the trial is canceled at once, what the bank set aside is
// released (a payment already taken from it is refunded), and the owner is told to pick a plan, which starts that day.
// A checkout opened before the change and completed after ends the same way (lib/billing.js applySubscription). Once no
// account has a pendingPlan, this file, the hourly check's call and Account.pendingPlan can go.

const PER_RUN = 50;
const RELEASABLE_STATUSES = new Set(["requires_capture", "requires_payment_method", "requires_confirmation", "requires_action"]);

// What its bank set aside, released. isRefunded: the plan never started, so a payment already taken from it is refunded
// too. null when there was nothing to give back.
async function settleHold(hold, { isRefunded }) {
	if (!hold?.id) return null;
	const stripe = getStripe();
	const intent = await stripe.paymentIntents.retrieve(hold.id);
	if (RELEASABLE_STATUSES.has(intent.status)) {
		await stripe.paymentIntents.cancel(hold.id, {}, { idempotencyKey: `legacy-hold-release-${hold.id}` });
		return "released";
	}
	if (!isRefunded || intent.status !== "succeeded") return null;
	await stripe.refunds.create({ payment_intent: hold.id }, { idempotencyKey: `legacy-hold-refund-${hold.id}` });
	return "refunded";
}

async function alertEnded(accountId, { since, hold }) {
	const picked = since ? ` on ${formatDate(since)}` : "";
	const card =
		hold === "refunded"
			? ", and what it took from your card is refunded in full"
			: hold === "released"
				? " and your card was never charged: what your bank set aside for it is released"
				: " and your card was never charged";
	await sendAlert({
		accountId,
		key: "plan-not-started",
		title: "Pick your plan to start sending",
		detail: `Plans now start the day you pick them, so the plan you picked${picked} ended before it started${card}. Your newsletters, contacts and drafts are all here: pick a plan on the billing page, and you can send right away.`,
		path: "/billing",
		cooldownMinutes: 0,
	});
}

// A first payment its hold took just before plans started at checkout: the invoice its trial's end opened is paid with
// it, as Stripe would otherwise charge the card for it again.
async function payWithHold(subscription, hold) {
	const stripe = getStripe();
	const invoiceId = typeof subscription.latest_invoice === "string" ? subscription.latest_invoice : subscription.latest_invoice?.id;
	const invoice = invoiceId ? await stripe.invoices.retrieve(invoiceId) : null;
	if (invoice?.status === "open") {
		await stripe.invoices.attachPayment(invoiceId, { payment_intent: hold.id }, { idempotencyKey: `first-payment-attach-${hold.id}` });
	}
	return stripe.subscriptions.retrieve(subscription.id);
}

// subscription: as Stripe has it now. A legacy trial is canceled, without a charge, one its hold already paid for starts,
// and one that already started or ended is only mirrored. Only the account's own subscription clears its plan and tells
// its owner that one never started, once, whichever event or hourly check gets there first, unless they're deleting
// their account.
export async function endLegacyPendingPlan(account, subscription) {
	const isTrial = isLegacyPendingSubscription(subscription);
	const isCurrent = !account.stripeSubscriptionId || account.stripeSubscriptionId === subscription.id;
	const captured = account.pendingPlan?.hold?.capturedAt ? account.pendingPlan.hold : null;
	let ended = subscription;
	if (isTrial) {
		ended = await getStripe().subscriptions.cancel(
			subscription.id,
			{ cancellation_details: { comment: "Picked before plans started at checkout: ended without a charge" } },
			{ idempotencyKey: `legacy-pending-end-${subscription.id}` }
		);
	} else if (isCurrent && captured && subscription.status === "past_due") {
		ended = await payWithHold(subscription, captured);
	}
	if (!isCurrent) return { ignored: "an older subscription" };
	const before = await Account.findOneAndUpdate({ _id: account._id, pendingPlan: { $ne: null } }, { $unset: { pendingPlan: 1 } }, { projection: { pendingPlan: 1 } }).lean();
	const pending = before?.pendingPlan ?? null;
	const isStarted = !isTrial && isPaidStatus(ended.status);
	const hold = await settleHold(pending?.hold, { isRefunded: !isStarted }).catch((error) => {
		console.error(`[billing] Account ${account._id}'s first payment hold wasn't settled: ${error.message}`);
		return null;
	});
	const result = await applySubscription({ ...account, pendingPlan: undefined }, ended);
	const isLeaving = Boolean(account.deletion?.requestedAt);
	if (pending?.since && !pending.endedBy && !isStarted && !isLeaving) await alertEnded(account._id, { since: pending.since, hold });
	return result;
}

// A plan picked at checkout took over from one that never started (lib/billing.js applySubscription): its trial ends at
// once, what its bank set aside is released, and its owner, who just paid, hears nothing of it. Never throws: the trial
// ends on its own without a charge anyway.
export async function endReplacedTrial(account) {
	try {
		const stripe = getStripe();
		const trial = await stripe.subscriptions.retrieve(account.stripeSubscriptionId);
		if (isLegacyPendingSubscription(trial)) {
			await stripe.subscriptions.cancel(
				trial.id,
				{ cancellation_details: { comment: "Replaced by a plan picked at checkout: ended without a charge" } },
				{ idempotencyKey: `legacy-pending-end-${trial.id}` }
			);
		}
		await settleHold(account.pendingPlan?.hold, { isRefunded: true });
	} catch (error) {
		console.error(`[billing] Account ${account._id}'s plan that never started didn't end: ${error.message}`);
	}
}

// Every hour (app/api/cron/hourly), the accounts still holding one: each ended as its subscription stands at Stripe.
export async function endLegacyPendingPlans() {
	if (!isCloud() || !isStripeConfigured()) return { skipped: "billing is off" };
	await connectDb();
	const accounts = await Account.find({ pendingPlan: { $ne: null } }).limit(PER_RUN).lean();
	let ended = 0;
	for (const account of accounts) {
		try {
			if (account.stripeSubscriptionId) {
				await endLegacyPendingPlan(account, await getStripe().subscriptions.retrieve(account.stripeSubscriptionId));
			} else {
				await settleHold(account.pendingPlan.hold, { isRefunded: true });
				await Account.updateOne({ _id: account._id }, { $unset: { pendingPlan: 1 } });
			}
			ended += 1;
		} catch (error) {
			console.error(`[billing] Account ${account._id}'s plan from before plans started at checkout didn't end: ${error.message}`);
		}
	}
	return { ended };
}
