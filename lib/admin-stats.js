import "server-only";
import mongoose from "mongoose";
import { unstable_cache } from "next/cache";
import { ACCESS_FIELDS, hasActiveSubscription } from "@/lib/account-state";
import { hasAskedForReview } from "@/lib/block-cleanup-rules";
import { AUTH_MODELS } from "@/lib/accounts";
import { findDismissals, getDismissal, isDismissed } from "@/lib/admin-dismissals";
import { getAdminEmails } from "@/lib/config";
import { REVIEW_PAUSE_CODE } from "@/lib/content-review-codes";
import { HOLD_PAUSE_CODES } from "@/lib/sending-check-codes";
import { CUSTOMER_BLOCKED_KIND } from "@/lib/customer-blocks";
import { connectDb } from "@/lib/db";
import { PAID_SUBSCRIPTION_STATUSES, PLAN_IDS, getAccountPlan } from "@/lib/plans";
import { SENDER_HOLD_ORDER, listSenderReviews, wasNewerHoldDiscarded } from "@/lib/sender-review";
import { SENDER_CODES } from "@/lib/sender-review-codes";
import { siteExtensions } from "@/lib/site-extensions";
import { isObjectIdString } from "@/lib/validation";
import Account from "@/models/Account";
import Alert from "@/models/Alert";
import Automation from "@/models/Automation";
import Campaign from "@/models/Campaign";
import Message from "@/models/Message";
import Newsletter from "@/models/Newsletter";
import Segment from "@/models/Segment";

const DAY_MS = 86_400_000;
const STATS_DAYS = 30;
const EMAIL_STATS_SECONDS = 600;
const STATS_READ = "secondaryPreferred";
// "Needs a look" reads this many of each before setting aside the dismissed ones.
const ATTENTION_CANDIDATES = 100;
const DISMISSED_SHOWN = 20;
const CUSTOMER_BLOCKED_KEY = new RegExp(`^${CUSTOMER_BLOCKED_KIND}:`);
const PROVIDER_NAME = /(\b[Tt]he )?\b(?:Amazon SES|PostShiba|SES)\b/g;
const isSet = (field) => ({ $gt: [`$${field}`, null] });

// Alert titles and pause reasons can quote the email provider by name, which the admin page never shows.
export function hideProviderName(text) {
	return text ? text.replace(PROVIDER_NAME, (_match, _article, offset) => (offset === 0 ? "Email provider" : "the email provider")) : null;
}

function countWhen(condition) {
	return { $sum: { $cond: [condition, 1, 0] } };
}

function toDayKey(date) {
	return new Date(date).toISOString().slice(0, 10);
}

function unique(ids) {
	return [...new Set(ids.filter(Boolean).map(String))].map((id) => new mongoose.Types.ObjectId(id));
}

// The accounts the admins (ADMIN_EMAILS) own and test with: their emails aren't customers'.
async function findAdminAccountIds() {
	const admins = await mongoose.connection.db
		.collection(AUTH_MODELS.user)
		.find({ email: { $in: getAdminEmails() } }, { projection: { _id: 1 } })
		.toArray();
	return Account.distinct("_id", { ownerId: { $in: admins.map(({ _id }) => _id) } });
}

// Each account's owner email, by account id.
export async function findOwnerEmails(accountIds) {
	const accounts = await Account.find({ _id: { $in: unique(accountIds) } })
		.select({ ownerId: 1 })
		.lean();
	const users = await mongoose.connection.db
		.collection(AUTH_MODELS.user)
		.find({ _id: { $in: accounts.map(({ ownerId }) => ownerId) } }, { projection: { email: 1 } })
		.toArray();
	const emails = new Map(users.map(({ _id, email }) => [String(_id), email]));
	return new Map(accounts.map(({ _id, ownerId }) => [String(_id), emails.get(String(ownerId)) ?? null]));
}

// Across the whole database. paying: Stripe bills them; billingPaused: their plan's billing waits for them to be
// unblocked (lib/billing-pause.js); onFreePlan: an admin's free plan is in charge instead.
export async function getAccountTotals({ now = new Date() } = {}) {
	await connectDb();
	const [accounts, newThisWeek, paying, pastDue, billingPaused, onFreePlan, blocked] = await Promise.all([
		Account.countDocuments(),
		Account.countDocuments({ createdAt: { $gte: new Date(now.getTime() - 7 * DAY_MS) } }),
		Account.countDocuments({ subscriptionStatus: { $in: PAID_SUBSCRIPTION_STATUSES }, billingPausedAt: null }),
		Account.countDocuments({ subscriptionStatus: "past_due" }),
		Account.countDocuments({ subscriptionStatus: { $in: PAID_SUBSCRIPTION_STATUSES }, billingPausedAt: { $ne: null } }),
		Account.countDocuments({
			subscriptionStatus: { $nin: PAID_SUBSCRIPTION_STATUSES },
			"comp.plan": { $in: PLAN_IDS },
			"comp.grantedAt": { $ne: null },
			$or: [{ "comp.until": null }, { "comp.until": { $gt: now } }],
		}),
		Account.countDocuments({ status: "paused" }),
	]);
	return { accounts, newThisWeek, paying, pastDue, billingPaused, onFreePlan, blocked };
}

// Customers' emails over the last 30 UTC days, today's so far included, and ever: test emails and the admins' accounts
// stay out. Rates are out of emails sent, as the sending limits count them. Kept EMAIL_STATS_SECONDS and read from a
// secondary: the 30 days are hundreds of thousands of emails, too many to read on the primary for each admin page.
export function getEmailStats({ now = new Date() } = {}) {
	return readCachedEmailStats(toDayKey(now));
}

const readCachedEmailStats = unstable_cache(readEmailStats, ["admin-email-stats"], { revalidate: EMAIL_STATS_SECONDS });

async function readEmailStats(today) {
	await connectDb();
	// The customers' accounts by name, not every account but the admins': the accountId and sentAt index then reads only
	// the 30 days, and counts every email ever without reading one.
	const adminIds = await findAdminAccountIds();
	const counted = { accountId: { $in: await Account.distinct("_id", { _id: { $nin: adminIds } }) } };
	const first = toDayKey(new Date(`${today}T00:00:00.000Z`).getTime() - (STATS_DAYS - 1) * DAY_MS);
	const [rows, sentEver, testsEver] = await Promise.all([
		Message.aggregate([
			{ $match: { ...counted, sentAt: { $gte: new Date(`${first}T00:00:00.000Z`) }, kind: { $ne: "test" } } },
			{
				$group: {
					_id: { $dateToString: { format: "%Y-%m-%d", date: "$sentAt" } },
					sent: { $sum: 1 },
					hardBounces: countWhen(isSet("bouncedAt")),
					complaints: countWhen(isSet("complainedAt")),
				},
			},
		])
			.option({ crossAccount: true })
			.read(STATS_READ),
		Message.countDocuments({ ...counted, sentAt: { $ne: null } })
			.setOptions({ crossAccount: true })
			.read(STATS_READ),
		Message.countDocuments({ ...counted, kind: "test", sentAt: { $ne: null } })
			.setOptions({ crossAccount: true })
			.read(STATS_READ),
	]);
	const total = sentEver - testsEver;
	const byDay = new Map(rows.map(({ _id, ...counts }) => [_id, counts]));
	const days = Array.from({ length: STATS_DAYS }, (_, index) => {
		const day = toDayKey(new Date(`${first}T00:00:00.000Z`).getTime() + index * DAY_MS);
		return { day, sent: byDay.get(day)?.sent ?? 0 };
	});
	const sum = (key) => rows.reduce((total, row) => total + row[key], 0);
	const sent = sum("sent");
	return {
		days,
		sent,
		total,
		bounceRate: sent > 0 ? sum("hardBounces") / sent : null,
		complaintRate: sent > 0 ? sum("complaints") / sent : null,
	};
}

// The newest customer campaigns that went out, are going out or are scheduled: upcoming ones first, then by when they
// started.
export async function listRecentCampaigns({ limit = 10 } = {}) {
	await connectDb();
	const campaigns = await Campaign.aggregate([
		{ $match: { accountId: { $nin: await findAdminAccountIds() }, status: { $in: ["scheduled", "sending", "sent"] } } },
		{ $set: { at: { $ifNull: ["$startedAt", "$scheduledAt"] } } },
		{ $sort: { at: -1, _id: -1 } },
		{ $limit: limit },
		{ $project: { subject: 1, status: 1, accountId: 1, at: 1, stats: 1 } },
	]).option({ crossAccount: true });
	const owners = await findOwnerEmails(campaigns.map(({ accountId }) => accountId));
	return campaigns.map(({ _id, accountId, subject, status, at, stats }) => ({
		id: String(_id),
		accountId: String(accountId),
		ownerEmail: owners.get(String(accountId)) ?? null,
		subject,
		status,
		at,
		recipients: stats?.recipients ?? 0,
		delivered: stats?.delivered ?? 0,
		bounced: stats?.bounced ?? 0,
		complained: stats?.complained ?? 0,
	}));
}

// Any account's campaign, for its admin page: the campaign, its account and newsletter, the segment it goes to and the
// account's alerts of the last 7 days. Only what describes them: never a contact.
export async function getCampaignForAdmin(id, { now = new Date() } = {}) {
	await connectDb();
	const campaign = await Campaign.findById(id).select("+review +draftReview").setOptions({ crossAccount: true }).lean();
	if (!campaign) return null;
	const { accountId } = campaign;
	const [account, newsletter, segment, alerts, owners] = await Promise.all([
		Account.findById(accountId).lean(),
		Newsletter.findOne({ _id: campaign.newsletterId, accountId }).lean(),
		campaign.segmentId ? Segment.findOne({ _id: campaign.segmentId, accountId }).select({ name: 1 }).lean() : null,
		Alert.find({ accountId, lastSentAt: { $gte: new Date(now.getTime() - 7 * DAY_MS) } })
			.sort({ lastSentAt: -1 })
			.limit(5)
			.select({ title: 1, key: 1, lastSentAt: 1 })
			.lean(),
		findOwnerEmails([accountId]),
	]);
	if (!account || !newsletter) return null;
	return {
		campaign: { ...campaign, pauseReason: hideProviderName(campaign.pauseReason) },
		account: { ...account, pauseReason: hideProviderName(account.pauseReason) },
		ownerEmail: owners.get(String(accountId)) ?? null,
		newsletter,
		segmentName: segment?.name ?? null,
		alerts: alerts.map(({ _id, title, key, lastSentAt }) => ({ id: String(_id), title: hideProviderName(title ?? key), at: lastSentAt })),
	};
}

// What MailCheap Cloud adds about who sends it (siteExtensions.getSenderAdminRows): none when it can't be read.
async function findSenderRows({ account, newsletter }) {
	try {
		return await siteExtensions.getSenderAdminRows({ account, newsletter });
	} catch (error) {
		console.error(`[admin] newsletter ${newsletter._id}'s sender rows weren't read: ${error?.message}`);
		return { account: [], review: [] };
	}
}

// Any account's newsletter, for its admin page: the newsletter with the content checks of its own welcome and
// confirmation emails, its account, the alerts of the last 7 days about either, and what MailCheap Cloud adds about who
// sends it. Never a contact.
export async function getNewsletterForAdmin(id, { now = new Date() } = {}) {
	await connectDb();
	const newsletter = await Newsletter.findById(id).select("+reviews +senderReview").setOptions({ crossAccount: true }).lean();
	if (!newsletter) return null;
	const { accountId } = newsletter;
	const since = new Date(now.getTime() - 7 * DAY_MS);
	// An alert only for the admin page is never emailed, so it has no lastSentAt.
	const [account, alerts, owners, otherSender] = await Promise.all([
		Account.findById(accountId).lean(),
		Alert.find({
			$and: [
				{ $or: [{ accountId }, { key: { $regex: String(newsletter._id) } }] },
				{ $or: [{ lastSeenAt: { $gte: since } }, { lastSentAt: { $gte: since } }] },
			],
		})
			.sort({ lastSeenAt: -1, lastSentAt: -1 })
			.limit(5)
			.select({ title: 1, key: 1, lastSeenAt: 1, lastSentAt: 1 })
			.lean(),
		findOwnerEmails([accountId]),
		Newsletter.exists({ accountId, _id: { $ne: newsletter._id }, "senderReview.status": { $ne: "rejected" } }),
	]);
	if (!account) return null;
	return {
		newsletter,
		// Rejecting it leaves the account nothing to send with, while its plan is billed unless it's blocked too.
		isLastSender: !otherSender,
		account: { ...account, pauseReason: hideProviderName(account.pauseReason) },
		senderRows: await findSenderRows({ account, newsletter }),
		ownerEmail: owners.get(String(accountId)) ?? null,
		alerts: alerts.map(({ _id, title, key, lastSeenAt, lastSentAt }) => ({ id: String(_id), title: hideProviderName(title ?? key), at: lastSeenAt ?? lastSentAt })),
	};
}

// Any account's automation, for its admin page: its emails with what the content check found in each, its newsletter and
// account. Never a contact.
export async function getAutomationForAdmin(id) {
	await connectDb();
	const automation = await Automation.findOne({ _id: id, deletedAt: null }).select("+reviews").setOptions({ crossAccount: true }).lean();
	if (!automation) return null;
	const { accountId } = automation;
	const [account, newsletter, owners] = await Promise.all([
		Account.findById(accountId).lean(),
		Newsletter.findOne({ _id: automation.newsletterId, accountId }).lean(),
		findOwnerEmails([accountId]),
	]);
	if (!account || !newsletter) return null;
	return {
		automation: { ...automation, pauseReason: hideProviderName(automation.pauseReason) },
		account: { ...account, pauseReason: hideProviderName(account.pauseReason) },
		newsletter,
		ownerEmail: owners.get(String(accountId)) ?? null,
	};
}

// How many issues the newsletter page shows in full, and how many more it links. The review can hold far more than that.
const ISSUE_PREVIEWS = 3;
const ISSUE_LINKS = 5;
const ISSUES_READ = ISSUE_PREVIEWS + ISSUE_LINKS;

// The issues an admin reads on a newsletter's page, so a review of who sends it is about the newsletter itself. The ones
// its review holds come first, the latest held first (an approval sends that one), then other recent issues as links.
// Full content only for the ones the page shows. Never a contact.
export async function listIssuesForAdmin(newsletter) {
	const base = { accountId: newsletter.accountId, newsletterId: newsletter._id };
	const meta = { subject: 1, previewText: 1, status: 1, pauseCode: 1, heldAt: 1, startedAt: 1, createdAt: 1 };
	const heldFilter = { ...base, status: "paused", pauseCode: { $in: [...SENDER_CODES] } };
	const [held, recent] = await Promise.all([
		Campaign.find(heldFilter).sort(SENDER_HOLD_ORDER).limit(ISSUES_READ).select(meta).lean(),
		Campaign.find(base).sort({ createdAt: -1, _id: -1 }).limit(ISSUES_READ).select(meta).lean(),
	]);
	const heldIds = new Set(held.map((campaign) => String(campaign._id)));
	const discarded = held.length > 0 && await wasNewerHoldDiscarded({ ...base, _id: held[0]._id });
	const chosen = held.length > 0 ? held.slice(0, ISSUE_PREVIEWS) : recent.slice(0, 1);
	const chosenIds = new Set(chosen.map((campaign) => String(campaign._id)));
	const full = chosen.length
		? await Campaign.find({ ...base, _id: { $in: chosen.map((campaign) => campaign._id) } })
				.select({ format: 1, markdown: 1, html: 1 })
				.lean()
		: [];
	const content = new Map(full.map((campaign) => [String(campaign._id), campaign]));
	const previews = chosen.flatMap((campaign, index) => {
		const body = content.get(String(campaign._id));
		if (!body) return [];
		return [
			{
				id: String(campaign._id),
				subject: campaign.subject ?? "",
				previewText: campaign.previewText ?? "",
				format: body.format,
				markdown: body.markdown ?? "",
				html: body.html ?? "",
				status: campaign.status,
				started: Boolean(campaign.startedAt),
				role: held.length === 0 ? "other" : index === 0 && !discarded ? "latest" : "older",
			},
		];
	});
	const links = [...held.slice(ISSUE_PREVIEWS), ...recent.filter((campaign) => !heldIds.has(String(campaign._id)) && !chosenIds.has(String(campaign._id)))]
		.slice(0, ISSUE_LINKS)
		.map((campaign) => ({ id: String(campaign._id), subject: campaign.subject ?? "", status: campaign.status }));
	const more = held.length === ISSUES_READ ? Math.max(0, (await Campaign.countDocuments(heldFilter)) - ISSUES_READ) : 0;
	return { previews, links, more };
}

// The alerts of the last 7 days that match, newest first, with how often each fired and what it said last.
function findRecentAlerts(match, since) {
	return Alert.aggregate([
		{ $match: { ...match, $or: [{ lastSeenAt: { $gte: since } }, { lastSentAt: { $gte: since } }] } },
		{ $set: { at: { $max: ["$lastSeenAt", "$lastSentAt"] } } },
		{ $sort: { at: -1, _id: -1 } },
		{ $limit: ATTENTION_CANDIDATES },
		{
			$project: {
				accountId: 1,
				title: 1,
				key: 1,
				at: 1,
				detail: { $arrayElemAt: ["$occurrences.detail", -1] },
				recent: { $size: { $filter: { input: { $ifNull: ["$occurrences", []] }, cond: { $gte: ["$$this.at", since] } } } },
			},
		},
	]);
}

// The account of each campaign or newsletter a customer-blocked alert names in its key, by the alert's id.
async function findBlockedSendAccounts(alerts) {
	const ids = new Map(alerts.map(({ _id, key }) => [String(_id), key.slice(CUSTOMER_BLOCKED_KIND.length + 1)]));
	const targets = [...new Set(ids.values())].filter(isObjectIdString);
	const [campaigns, newsletters] = await Promise.all([
		Campaign.find({ _id: { $in: targets } }).select({ accountId: 1 }).setOptions({ crossAccount: true }).lean(),
		Newsletter.find({ _id: { $in: targets } }).select({ accountId: 1 }).setOptions({ crossAccount: true }).lean(),
	]);
	const accounts = new Map([...campaigns, ...newsletters].map(({ _id, accountId }) => [String(_id), accountId]));
	return new Map([...ids].map(([alertId, target]) => [alertId, accounts.get(target) ?? null]));
}

// What may need an admin: customers the email provider stops from sending (lib/customer-blocks.js), blocked accounts,
// customers' paused campaigns, and the other alerts of the last 7 days, each newest first. Customers who can't send and
// blocked accounts with a plan are never cut by the limit, and a paused campaign one of them is about isn't listed
// again. An item an admin dismissed (lib/admin-dismissals.js) moves to dismissed until it happens again.
export async function listAttention({ now = new Date(), limit = 10 } = {}) {
	await connectDb();
	const since = new Date(now.getTime() - 7 * DAY_MS);
	const [paused, blocked, blockedSends, alerts, { reviews: senderReviews, more: moreSenderReviews }] = await Promise.all([
		// The review of who sends it lists a newsletter whose issues it holds once, on its own.
		Campaign.find({ accountId: { $nin: await findAdminAccountIds() }, status: "paused", pauseCode: { $nin: [...SENDER_CODES] } })
			.sort({ updatedAt: -1 })
			.limit(ATTENTION_CANDIDATES)
			.select({ accountId: 1, subject: 1, pauseReason: 1, pauseCode: 1, updatedAt: 1 })
			.setOptions({ crossAccount: true })
			.lean(),
		Account.find({ status: "paused" })
			.sort({ pausedAt: -1 })
			.limit(ATTENTION_CANDIDATES)
			.select({ pausedBy: 1, pauseReason: 1, pausedAt: 1, plan: 1, status: 1, "blockReview.requestedAt": 1, ...ACCESS_FIELDS })
			.lean(),
		findRecentAlerts({ key: CUSTOMER_BLOCKED_KEY }, since),
		findRecentAlerts({ key: { $not: CUSTOMER_BLOCKED_KEY } }, since),
		listSenderReviews(),
	]);
	const blockedSendAccounts = await findBlockedSendAccounts(blockedSends);
	const owners = await findOwnerEmails(
		[...paused, ...alerts, ...senderReviews]
			.map(({ accountId }) => accountId)
			.concat(blocked.map(({ _id }) => _id), [...blockedSendAccounts.values()])
	);
	const ownerOf = (accountId) => (accountId ? (owners.get(String(accountId)) ?? null) : null);
	const blockedTargets = new Set(blockedSends.map(({ key }) => key.slice(CUSTOMER_BLOCKED_KIND.length + 1)));
	const items = {
		blockedSends: blockedSends.map(({ _id, title, key, at, detail, recent }) => ({
			kind: "alert",
			id: String(_id),
			ownerEmail: ownerOf(blockedSendAccounts.get(String(_id))),
			title: hideProviderName(title ?? key),
			detail: hideProviderName(detail),
			at,
			timesThisWeek: recent,
		})),
		pausedCampaigns: paused
			.filter(({ _id }) => !blockedTargets.has(String(_id)))
			.map(({ _id, accountId, subject, pauseReason, pauseCode, updatedAt }) => ({
				kind: "campaign",
				id: String(_id),
				ownerEmail: ownerOf(accountId),
				subject,
				reason: pauseCode === REVIEW_PAUSE_CODE || HOLD_PAUSE_CODES.has(pauseCode) ? "Waiting for your review" : hideProviderName(pauseReason),
				at: updatedAt,
			})),
		blockedAccounts: blocked.map((account) => ({
			kind: "account",
			id: String(account._id),
			ownerEmail: ownerOf(account._id),
			by: account.pausedBy ?? null,
			reason: hideProviderName(account.pauseReason),
			at: account.pausedAt ?? null,
			plan: hasActiveSubscription(account) ? (getAccountPlan(account)?.name ?? null) : null,
			hasPlan: hasActiveSubscription(account),
			reviewAskedAt: hasAskedForReview(account) ? account.blockReview.requestedAt : null,
		})),
		alerts: alerts.map(({ _id, accountId, title, key, at, recent }) => ({
			kind: "alert",
			id: String(_id),
			ownerEmail: ownerOf(accountId),
			title: hideProviderName(title ?? key),
			at,
			// Over the last 7 days, from the occurrences kept (lib/alerts.js keeps 20).
			timesThisWeek: recent,
		})),
	};
	const dismissals = await findDismissals(Object.values(items).flat());
	const dismissed = [];
	const keep = (list, cap = limit) =>
		list
			.filter((item) => {
				const dismissal = getDismissal(dismissals, item.kind, item.id);
				if (!isDismissed(dismissal, item.at)) return true;
				dismissed.push({ ...item, dismissedAt: dismissal.dismissedAt, dismissedBy: dismissal.dismissedBy ?? null });
				return false;
			})
			.slice(0, cap);
	return {
		// Never dismissed: each waits for a decision, the longest waiting first, and how many more wait past them.
		senderReviews: senderReviews.map((review) => ({ ...review, ownerEmail: ownerOf(review.accountId) })),
		moreSenderReviews,
		blockedSends: keep(items.blockedSends, ATTENTION_CANDIDATES),
		blockedAccounts: [
			...keep(
				items.blockedAccounts.filter(({ hasPlan }) => hasPlan),
				ATTENTION_CANDIDATES
			),
			...keep(items.blockedAccounts.filter(({ hasPlan }) => !hasPlan)),
		],
		pausedCampaigns: keep(items.pausedCampaigns),
		alerts: keep(items.alerts),
		dismissed: dismissed.sort((a, b) => new Date(b.dismissedAt) - new Date(a.dismissedAt)).slice(0, DISMISSED_SHOWN),
	};
}
