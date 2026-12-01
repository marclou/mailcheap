import "server-only";
import { scoped } from "@/lib/account-scope";
import { isBlocked } from "@/lib/account-state";
import { sendAlert } from "@/lib/alerts";
import { getArchiveUrls } from "@/lib/archive-hosts";
import { applySubscription } from "@/lib/billing";
import { isCloud } from "@/lib/config";
import { connectDb } from "@/lib/db";
import { formatDate, formatUsd } from "@/lib/format";
import { listConnectedApps } from "@/lib/oauth";
import { PLAN_REMINDER_DAYS, canCancelPlan, getCancelReason, isPlanEnding, toStripeComment } from "@/lib/plan-cancellation-rules";
import { getAccountPlan, getPrice } from "@/lib/plans";
import { PUBLISHED_STATUSES, WEB_FILTER } from "@/lib/publish-to";
import { findPlansOnSale, getStripe, isStripeConfigured } from "@/lib/stripe";
import Account from "@/models/Account";
import ApiKey from "@/models/ApiKey";
import Campaign from "@/models/Campaign";
import Contact from "@/models/Contact";
import Newsletter from "@/models/Newsletter";

const DAY_MS = 24 * 60 * 60 * 1000;
// The cancel page counts the signups of this many days.
export const SIGNUP_DAYS = 30;
const FORM_SOURCES = ["website", "embed"];
// Every other source is an API caller's: "api", or the one it named.
const NOT_API_SOURCES = [...FORM_SOURCES, "import", "dashboard"];
const MAX_SCHEDULED = 3;
const REMINDED_PER_RUN = 50;

// What canceling turns off on the plan's last day, with the account's own numbers (app/(account)/billing/cancel,
// preview_plan_cancellation): its websites with their issues and views, the signups its forms and the API brought in,
// who stops hearing from it, sends scheduled past the end, and its API keys and connected apps. And what fits it better
// than leaving: a smaller plan its list and this month's emails fit, else yearly billing, or a reminder before renewing.
export async function getCancelPreview(account, now = new Date()) {
	await connectDb();
	const since = new Date(now.getTime() - SIGNUP_DAYS * DAY_MS);
	const endsAt = account.cancelAt ?? account.currentPeriodEnd ?? null;
	const [newsletters, formSignups, apiSignups, subscribers, scheduled, apiKeys, connectedApps, hasSent, plans] = await Promise.all([
		Newsletter.find(scoped(account, { archiveEnabled: true })).select({ name: 1, slug: 1, archiveHost: 1 }).lean(),
		Contact.countDocuments(scoped(account, { source: { $in: FORM_SOURCES }, subscribedAt: { $gte: since } })),
		Contact.countDocuments(scoped(account, { source: { $type: "string", $nin: NOT_API_SOURCES }, subscribedAt: { $gte: since } })),
		Contact.countDocuments(scoped(account, { status: "active" })),
		Campaign.find(scoped(account, { status: "scheduled", ...(endsAt && { scheduledAt: { $gte: endsAt } }) }))
			.sort({ scheduledAt: 1 })
			.limit(MAX_SCHEDULED + 1)
			.select({ subject: 1, scheduledAt: 1, timeZone: 1 })
			.lean(),
		ApiKey.countDocuments(scoped(account, { revokedAt: null })),
		listConnectedApps(account)
			.then((apps) => apps.length)
			.catch(() => 0),
		Campaign.exists(scoped(account, { status: { $in: PUBLISHED_STATUSES } })),
		findPlansOnSale(),
	]);
	const plan = getAccountPlan(account);
	const interval = account.interval ?? "month";
	return {
		endsAt,
		daysLeft: endsAt ? Math.max(1, Math.ceil((new Date(endsAt).getTime() - now.getTime()) / DAY_MS)) : 1,
		isEnding: isPlanEnding(account),
		plan: plan ? { id: plan.id, name: plan.name, interval, price: getPrice(plan, interval) } : null,
		websites: await listLiveWebsites(account, newsletters),
		formSignups,
		apiSignups,
		subscribers,
		scheduled: scheduled
			.slice(0, MAX_SCHEDULED)
			.map(({ _id, subject, scheduledAt, timeZone }) => ({ id: String(_id), subject: String(subject ?? "").trim(), scheduledAt, timeZone: timeZone ?? null })),
		moreScheduled: scheduled.length > MAX_SCHEDULED,
		apiKeys,
		connectedApps,
		hasSent: Boolean(hasSent),
		reason: account.cancellation?.reason ?? null,
		offers: getOffers(account, { plan, interval, plans, subscribers, now }),
	};
}

// The newsletters whose website is online: on with an issue on it. Where each one lives, and its issues and views.
async function listLiveWebsites(account, newsletters) {
	if (newsletters.length === 0) return [];
	const rows = await Campaign.aggregate([
		{ $match: scoped(account, { newsletterId: { $in: newsletters.map(({ _id }) => _id) }, archiveSlug: { $type: "string" }, ...WEB_FILTER }) },
		{ $group: { _id: "$newsletterId", issues: { $sum: 1 }, views: { $sum: { $ifNull: ["$webViews", 0] } } } },
	]);
	const byNewsletter = new Map(rows.map((row) => [String(row._id), row]));
	return newsletters.flatMap((newsletter) => {
		const row = byNewsletter.get(String(newsletter._id));
		if (!row) return [];
		const { host, siteIndex } = getArchiveUrls(newsletter);
		return [{ name: newsletter.name, url: siteIndex, host: host ?? new URL(siteIndex).host, issues: row.issues, views: row.views }];
	});
}

// plans: the ones on sale, cheapest first. A reminder is only worth asking for while the renewal is further away than it.
// A blocked account's plan can't change until it's unblocked (change_plan and remind_before_renewal refuse it), so it's
// offered none of them.
function getOffers(account, { plan, interval, plans, subscribers, now }) {
	if (isBlocked(account)) return { smallerPlan: null, yearly: null, canRemind: false };
	const renewsAt = account.currentPeriodEnd ? new Date(account.currentPeriodEnd) : null;
	const canRemind =
		!isPlanEnding(account) && Boolean(renewsAt) && renewsAt.getTime() - now.getTime() > PLAN_REMINDER_DAYS * DAY_MS && !account.renewalReminder?.for;
	if (!plan) return { smallerPlan: null, yearly: null, canRemind };
	const emailsSent = account.usage?.emailsSent ?? 0;
	const smaller = plans.find(
		(candidate) => candidate.monthlyPrice < plan.monthlyPrice && candidate.subscribers >= subscribers && candidate.emailsPerMonth >= emailsSent
	);
	const isOnSale = plans.some(({ id }) => id === plan.id);
	return {
		smallerPlan: smaller ? { id: smaller.id, name: smaller.name, interval, price: getPrice(smaller, interval) } : null,
		yearly: !smaller && interval === "month" && isOnSale ? { price: getPrice(plan, "year"), monthsPrice: plan.monthlyPrice * 12 } : null,
		canRemind,
	};
}

// The plan ends at the end of the month or year it paid for, and everything works until then: applySubscription
// mirrors it, and tells the owner. Asked again once it's ending, as the page does after a skipped question, it only
// records the reason. A date Stripe was given by hand that comes before the period's end stays.
export async function cancelPlan(account, { reason = null, tool = null, comment = null } = {}, now = new Date()) {
	const stripe = getStripe();
	const id = account.stripeSubscriptionId;
	const current = await stripe.subscriptions.retrieve(id);
	const feedback = getCancelReason(reason)?.feedback;
	const text = toStripeComment({ tool, comment });
	const details = feedback || text ? { cancellation_details: { ...(feedback && { feedback }), ...(text && { comment: text }) } } : {};
	const isEnding = Boolean(current.cancel_at || current.cancel_at_period_end);
	const keepsItsDate = Boolean(current.cancel_at) && !current.cancel_at_period_end;
	const subscription = keepsItsDate
		? Object.keys(details).length > 0
			? await stripe.subscriptions.update(id, details)
			: current
		: await stripe.subscriptions.update(id, { cancel_at_period_end: true, ...details });
	await applySubscription(account, subscription);
	const record = { reason, tool, comment };
	if (!isEnding || !account.cancellation?.requestedAt) {
		await Account.updateOne({ _id: account._id }, { $set: { cancellation: { requestedAt: now, ...record } } });
	} else if (reason || tool || comment) {
		const given = Object.entries(record).filter(([, value]) => value);
		await Account.updateOne({ _id: account._id }, { $set: Object.fromEntries(given.map(([key, value]) => [`cancellation.${key}`, value])) });
	}
	return Account.findById(account._id).select({ cancelAt: 1, cancellation: 1 }).lean();
}

// Undoes a cancellation: the plan renews as before. Stripe's portal ends a plan with a date (cancel_at), the cancel page
// at the period's end (cancel_at_period_end): either is taken off. false when the plan already ended.
export async function keepPlan(account, now = new Date()) {
	const stripe = getStripe();
	const id = account.stripeSubscriptionId;
	let subscription = await stripe.subscriptions.retrieve(id);
	if (!["active", "past_due"].includes(subscription.status)) {
		await applySubscription(account, subscription);
		return false;
	}
	if (subscription.cancel_at_period_end) subscription = await stripe.subscriptions.update(id, { cancel_at_period_end: false });
	if (subscription.cancel_at) subscription = await stripe.subscriptions.update(id, { cancel_at: "" });
	await applySubscription(account, subscription);
	await Account.updateOne({ _id: account._id, "cancellation.requestedAt": { $ne: null } }, { $set: { "cancellation.keptAt": now } });
	return true;
}

// "Remind me instead": an email PLAN_REMINDER_DAYS before the next renewal, so an owner unsure whether to stay doesn't
// cancel now to avoid a surprise charge.
export async function remindBeforeRenewal(account, now = new Date()) {
	const renewsAt = new Date(account.currentPeriodEnd);
	await Account.updateOne({ _id: account._id }, { $set: { renewalReminder: { for: renewsAt, requestedAt: now } } });
	return { renewsAt, remindAt: new Date(renewsAt.getTime() - PLAN_REMINDER_DAYS * DAY_MS) };
}

// Every hour (app/api/cron/hourly): the renewal reminders owners asked for. A canceled plan's owner hears when it's
// canceled and when it ends (lib/billing.js), not in between. Blocked accounts hear of their block instead.
export async function remindRenewals(now = new Date()) {
	if (!isCloud() || !isStripeConfigured()) return { skipped: "billing is off" };
	await connectDb();
	const soon = new Date(now.getTime() + PLAN_REMINDER_DAYS * DAY_MS);
	const renewing = await Account.find({
		subscriptionStatus: { $in: ["active", "past_due"] },
		status: { $ne: "paused" },
		"deletion.requestedAt": null,
		"renewalReminder.for": { $lte: soon },
	})
		.limit(REMINDED_PER_RUN)
		.lean();
	let reminded = 0;
	for (const account of renewing) if (await remindRenewal(account, now)) reminded += 1;
	return { reminded };
}

// Once: claimed by taking it off, then sent only when it's still for this renewal, which hasn't come yet, on a plan that
// wasn't canceled since the hourly check read it.
async function remindRenewal(found, now) {
	const { for: renewsAt } = found.renewalReminder;
	const { modifiedCount } = await Account.updateOne({ _id: found._id, "renewalReminder.for": renewsAt }, { $unset: { renewalReminder: 1 } });
	if (!modifiedCount) return false;
	const account = await Account.findById(found._id).lean();
	const isDue = new Date(renewsAt) > now && new Date(renewsAt).getTime() === new Date(account?.currentPeriodEnd).getTime() && canCancelPlan(account);
	if (!isDue) return false;
	const plan = getAccountPlan(account);
	const interval = account.interval ?? "month";
	const date = formatDate(renewsAt);
	await sendAlert({
		accountId: account._id,
		key: "plan-renews",
		title: `Your plan renews on ${date}`,
		detail: `Your ${plan ? `${plan.name} ` : ""}plan renews on ${date}${plan ? ` for ${formatUsd(getPrice(plan, interval))}` : ""}, and there's nothing to do to keep it. To stop it instead, use Cancel plan on the billing page before then: it runs until ${date} either way.`,
		path: "/billing",
		cooldownMinutes: 0,
	});
	return true;
}