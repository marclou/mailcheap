import "server-only";
import mongoose from "mongoose";
import { scoped } from "@/lib/account-scope";
import { BLOCKED_BY, isBlocked } from "@/lib/account-state";
import { sendAlert } from "@/lib/alerts";
import { BLOCK_REVIEW_NOTE_MAX, REACTIVATION_REVIEW, canAskForReview, getCleanupSignedUpBefore } from "@/lib/block-cleanup-rules";
import { isCloud } from "@/lib/config";
import { MAX_CHANGED_AT_ONCE, changeContactsStatus, contactListFilter, readDay } from "@/lib/contacts";
import { connectDb } from "@/lib/db";
import { formatNumber } from "@/lib/format";
import { holdAccount } from "@/lib/sending-checks";
import Account from "@/models/Account";
import Contact from "@/models/Contact";

const DAY_MS = 24 * 60 * 60 * 1000;
const CLEANUPS_KEPT = 200;
// The status changes that are someone cleaning the list: the team's own, and an admin's for them.
const CLEANUP_VIAS = ["dashboard", "api", "mcp", "admin"];
// The admin's cleanup stops after this many, in case the filter is wrong: run it again for more.
const MAX_ADMIN_CLEANUP = 50_000;

// What the team or an admin took off a blocked account's list, kept on the account for the review of the block. action:
// dormant, unsubscribed or deleted. via: dashboard, api, mcp or admin. by: the admin's email, for an admin's.
export async function recordBlockCleanup(account, { action, count, via, by = null }) {
	if (!isBlocked(account) || !(count > 0)) return;
	await Account.updateOne(
		{ _id: account._id },
		{ $push: { blockCleanups: { $each: [{ at: new Date(), action, count, via, ...(by && { by }) }], $slice: -CLEANUPS_KEPT } } }
	);
}

// What was taken off the list since the account's block started, for the admins: each status change by who made it,
// the deletions, and the active contacts left, with those of them who never engaged. null when it isn't blocked.
export async function getBlockCleanupSummary(account) {
	if (!isBlocked(account)) return null;
	await connectDb();
	const since = account.pausedAt ? new Date(account.pausedAt) : new Date(0);
	const accountId = new mongoose.Types.ObjectId(String(account._id));
	const [changes, active, neverEngaged] = await Promise.all([
		Contact.aggregate([
			{ $match: { accountId, statusChanges: { $elemMatch: { at: { $gte: since }, via: { $in: CLEANUP_VIAS } } } } },
			{ $project: { statusChanges: 1 } },
			{ $unwind: "$statusChanges" },
			{ $match: { "statusChanges.at": { $gte: since }, "statusChanges.via": { $in: CLEANUP_VIAS }, "statusChanges.to": { $in: ["dormant", "unsubscribed"] } } },
			{ $group: { _id: { to: "$statusChanges.to", via: "$statusChanges.via" }, count: { $sum: 1 }, last: { $max: "$statusChanges.at" } } },
		]),
		Contact.countDocuments({ accountId, status: "active" }),
		Contact.countDocuments(contactListFilter(account, { status: "active", engaged: false })),
	]);
	const deletions = (account.blockCleanups ?? []).filter(({ at, action }) => action === "deleted" && new Date(at) >= since);
	const lastAt = [...changes.map(({ last }) => last), ...deletions.map(({ at }) => at)].map((at) => new Date(at).getTime());
	return {
		since,
		changes: changes
			.map(({ _id, count }) => ({ to: _id.to, via: _id.via, count }))
			.sort((a, b) => b.count - a.count),
		deleted: deletions.reduce((sum, { count }) => sum + count, 0),
		lastAt: lastAt.length > 0 ? new Date(Math.max(...lastAt)) : null,
		active,
		neverEngaged,
		review: account.blockReview?.requestedAt && new Date(account.blockReview.requestedAt) >= since ? account.blockReview : null,
	};
}

// "1,203 made dormant (dashboard), 40 unsubscribed (api), 12 deleted"
export function describeCleanup(summary) {
	const parts = summary.changes.map(({ to, via, count }) => `${formatNumber(count)} ${to === "dormant" ? "made dormant" : "unsubscribed"} (${via})`);
	if (summary.deleted > 0) parts.push(`${formatNumber(summary.deleted)} deleted`);
	return parts.length > 0 ? parts.join(", ") : "nothing taken off the list";
}

// The owner of an account blocked for spam signals cleaned the list and asks for a review: the admins hear of it, with
// what was cleaned, and the account keeps when and the owner's note until it's unblocked or blocked again. An admin's
// block, or the email provider's, is sorted out in the support chat instead.
export async function requestBlockReview(account, { note = "" } = {}) {
	if (!isBlocked(account)) return { problem: { code: "conflict", message: "This account isn't blocked" } };
	if (!canAskForReview(account)) {
		return { problem: { code: "conflict", message: "This block isn't one you can ask a review of: chat with us instead" } };
	}
	await connectDb();
	const requestedAt = new Date();
	const text = String(note ?? "").trim().slice(0, BLOCK_REVIEW_NOTE_MAX);
	await Account.updateOne(
		{ _id: account._id, status: "paused" },
		{ $set: { blockReview: { requestedAt, ...(text && { note: text }) } } }
	);
	const summary = await getBlockCleanupSummary({ ...account, blockReview: { requestedAt } });
	await sendAlert({
		accountId: null,
		key: `block-review:${account._id}`,
		title: "A blocked account asks for a review",
		detail: `Account ${account._id}, blocked by ${BLOCKED_BY[account.pausedBy] ?? account.pausedBy}, cleaned its list: ${describeCleanup(summary)}. ${formatNumber(summary.active)} active contacts left, ${formatNumber(summary.neverEngaged)} of them never engaged.${text ? " Its owner left a note on the admin page." : ""}`,
		action: "Look at what it cleaned on its newsletter's admin page, then unblock it or tell its owner what's left.",
		path: `/admin?account=${account._id}`,
		cooldownMinutes: 60,
	});
	return { requestedAt };
}

// An admin cleans a blocked account's list for its owner: the active contacts of a newsletter who never opened, clicked
// or confirmed anything and joined before NEVER_ENGAGED.days ago become dormant, like the owner's own cleanup, kept with
// who did it. How many changed.
export async function makeNeverEngagedDormant({ accountId, newsletterId, admin }) {
	await connectDb();
	const account = await Account.findById(accountId).lean();
	if (!isBlocked(account)) return { error: "Only a blocked account's list is cleaned here" };
	const filter = contactListFilter(account, {
		newsletterId,
		status: "active",
		engaged: false,
		signedUpBefore: readDay(getCleanupSignedUpBefore()),
	});
	const actor = { via: "admin", ...(mongoose.isValidObjectId(admin.id) && { userId: admin.id }) };
	let changed = 0;
	while (changed < MAX_ADMIN_CLEANUP) {
		const result = await changeContactsStatus({ account, filter, status: "dormant", actor });
		changed += result.changed;
		if (result.changed < MAX_CHANGED_AT_ONCE || result.remaining === 0) break;
	}
	await recordBlockCleanup(account, { action: "dormant", count: changed, via: "admin", by: admin.email });
	return { changed };
}

// An admin lets the contacts an account's blocks took off its list come back before their wait ends.
export async function releaseBlockCleanup(accountId) {
	await connectDb();
	const { modifiedCount } = await Account.updateOne({ _id: accountId, status: { $ne: "paused" } }, { $set: { blockCleanupReleasedAt: new Date() } });
	return modifiedCount > 0;
}

// The contacts still waiting after an account's blocks: how many can't come back yet.
export function countWaitingContacts(account) {
	return Contact.countDocuments(
		scoped(account, {
			blockCleanupAt: { $ne: null, ...(account.blockCleanupReleasedAt && { $gt: new Date(account.blockCleanupReleasedAt) }) },
			status: { $in: ["dormant", "unsubscribed", "pending"] },
		})
	);
}

// Soon after an unblock, bringing back many contacts to active puts the account's sends in review before they go out:
// that's how a list cleaned for the review would come straight back. Counted since the unblock, or since an admin last
// let its sends go on. On MailCheap Cloud, whose checks hold sends.
export async function checkReactivations(account, now = new Date()) {
	if (!isCloud() || !account?.unblockedAt) return false;
	const unblockedAt = new Date(account.unblockedAt);
	if (now.getTime() - unblockedAt.getTime() > REACTIVATION_REVIEW.days * DAY_MS) return false;
	const fresh = await Account.findById(account._id).select({ holdReleasedAt: 1, sendingHold: 1, unblockedAt: 1 }).lean();
	if (!fresh || fresh.sendingHold?.at) return false;
	const since = new Date(Math.max(unblockedAt.getTime(), fresh.holdReleasedAt ? new Date(fresh.holdReleasedAt).getTime() : 0));
	const count = await Contact.countDocuments({
		accountId: account._id,
		statusChanges: { $elemMatch: { to: "active", at: { $gt: since }, via: { $in: ["dashboard", "api", "mcp"] } } },
	});
	if (count < REACTIVATION_REVIEW.contacts) return false;
	return holdAccount({
		account: { ...account, ...fresh },
		reason: `${formatNumber(count)} contacts brought back to active since ${since.getTime() === unblockedAt.getTime() ? "its unblock" : "its sends were last let go on"}, ${Math.max(1, Math.round((now.getTime() - unblockedAt.getTime()) / DAY_MS))} days after the unblock`,
	});
}
