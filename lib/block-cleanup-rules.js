import { isBlocked } from "./account-state.js";
import { NEVER_ENGAGED } from "./cleanup.js";
import { getReturnLockMessage } from "./contact-status.js";

const DAY_MS = 24 * 60 * 60 * 1000;

// Contacts taken off the list during a block (Contact.blockCleanupAt) wait this long after the unblock before their
// newsletter's team can bring them back, one at a time and with their word.
export const BLOCK_CLEANUP_LOCK_DAYS = 90;

// So long after an unblock, bringing back this many contacts to active, all together, puts the account's sends in
// review before they go out (lib/block-cleanup.js checkReactivations, which leaves new signups out).
export const REACTIVATION_REVIEW = { days: 30, contacts: 100 };

// What a deleted contact leaves while its account was blocked lasts long enough to outlive any block and its wait.
export const BLOCK_DELETION_DAYS = 120;

// Blocks its owner fixes by cleaning the list, then asks for a review of (Account.pausedBy). An admin's and the email
// provider's are sorted out in the support chat.
export const SELF_FIX_BLOCKERS = ["gmail", "rates", "campaign", "automation", "slice", "trap"];

export const BLOCK_REVIEW_NOTE_MAX = 1000;

export function canAskForReview(account) {
	return isBlocked(account) && SELF_FIX_BLOCKERS.includes(account?.pausedBy);
}

// Whether the owner asked for a review of this block, since it started.
export function hasAskedForReview(account) {
	const requestedAt = account?.blockReview?.requestedAt;
	if (!requestedAt || !isBlocked(account)) return false;
	return !account.pausedAt || new Date(requestedAt) >= new Date(account.pausedAt);
}

function toTime(value) {
	const time = value ? new Date(value).getTime() : Number.NaN;
	return Number.isFinite(time) ? time : 0;
}

// Why a contact taken off the list during a block can't come back yet: { until }, null while the account is blocked;
// null once it can. account: its status, unblockedAt and blockCleanupReleasedAt.
export function getReturnLock(contact, account, now = new Date()) {
	const cleanedAt = toTime(contact?.blockCleanupAt);
	if (!cleanedAt) return null;
	if (toTime(account?.blockCleanupReleasedAt) >= cleanedAt) return null;
	if (isBlocked(account)) return { until: null };
	const until = Math.max(toTime(account?.unblockedAt), cleanedAt) + BLOCK_CLEANUP_LOCK_DAYS * DAY_MS;
	return toTime(now) < until ? { until: new Date(until) } : null;
}

// What a contact's menu says instead of bringing them back, while getReturnLock holds them; null once it doesn't.
export function getReturnLockText(contact, account, now = new Date()) {
	const lock = getReturnLock(contact, account, now);
	return lock ? getReturnLockMessage(lock.until) : null;
}

// The day the one-click cleanup's never engaged contacts joined before: those who joined since get their chance first, as
// the list cleanup gives them (NEVER_ENGAGED.days).
export function getCleanupSignedUpBefore(now = new Date()) {
	return new Date(toTime(now) - NEVER_ENGAGED.days * DAY_MS).toISOString().slice(0, 10);
}
