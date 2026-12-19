"use server";

import { isValidObjectId } from "mongoose";
import { revalidatePath } from "next/cache";
import { blockAccount, unblockAccount } from "@/lib/account-blocks";
import { makeNeverEngagedDormant, releaseBlockCleanup } from "@/lib/block-cleanup";
import { setLimitOverrides } from "@/lib/accounts";
import { dismissAlertType, dismissAttention, getAttentionDetails } from "@/lib/admin-alerts";
import { requireAdmin } from "@/lib/auth";
import { grantFreePlan, revokeFreePlan } from "@/lib/billing";
import { BILLING_PAUSE_FIELDS, pauseBillingQuietly, resumeBillingQuietly } from "@/lib/billing-pause";
import { isCloud } from "@/lib/config";
import { approveNewAccountRefund, declineNewAccountRefund } from "@/lib/new-account-refund";
import Account from "@/models/Account";
import {
	approveAutomationEmailReview,
	approveReview,
	approveSignupEmailReview,
	rejectAutomationEmailReview,
	rejectReview,
	rejectSignupEmailReview,
} from "@/lib/content-review-decisions";
import { getGlobalSuppression, removeGlobalSuppression } from "@/lib/global-suppressions";
import { getPlan } from "@/lib/plans";
import { approveSenderReview, askSenderQuestions, rejectSenderReview, revokeSenderApproval } from "@/lib/sender-review-decisions";
import { setDomainStart, startDomainOver } from "@/lib/sender-warmup";
import { queueCampaign } from "@/lib/sending";
import { endSendHold, releaseAccountHold, releaseSendHold, stopTrustingAccount, trustAccount } from "@/lib/sending-checks";
import { serialize } from "@/lib/serialize";
import { endSignupHold } from "@/lib/signup-bounces";
import { siteExtensions } from "@/lib/site-extensions";
import { normalizeEmail } from "@/lib/validation";

const MAX_REASON_LENGTH = 200;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

// Empty means the plan's number; anything else must be a whole number.
function readLimit(value) {
	const text = String(value ?? "")
		.replaceAll(",", "")
		.trim();
	if (!text) return undefined;
	const number = Number(text);
	return Number.isInteger(number) && number >= 0 ? number : Number.NaN;
}

// A day from the date field: the plan ends as that day starts, at midnight UTC. Empty means no end.
function readEndDate(value) {
	const text = String(value ?? "").trim();
	if (!text) return null;
	return DATE_PATTERN.test(text) ? new Date(`${text}T00:00:00Z`) : new Date(Number.NaN);
}

// An item of "Needs a look" (kind: alert, account or campaign) for its dialog: what happened, who was told, and
// what happened around it.
export async function loadAttention(kind, id) {
	await requireAdmin();
	const details = await getAttentionDetails({ kind: String(kind), id: String(id) });
	return details ? { details: serialize(details) } : { error: "Not found" };
}

// It leaves "Needs a look" until it happens again.
export async function dismissAttentionAction(kind, id) {
	const admin = await requireAdmin();
	if (!(await dismissAttention({ kind: String(kind), id: String(id), by: admin.email }))) return { error: "Not found" };
	console.info(`[admin] ${admin.email} dismissed ${kind} ${id}`);
	revalidatePath("/admin");
	return { ok: true };
}

// The alert and every other one of its kind still showing.
export async function dismissAlertTypeAction(id) {
	const admin = await requireAdmin();
	const count = await dismissAlertType({ id: String(id), by: admin.email });
	if (count === null) return { error: "Not found" };
	console.info(`[admin] ${admin.email} dismissed ${count} alerts like ${id}`);
	revalidatePath("/admin");
	return { ok: true, count };
}

// reason: what the account's owner reads on their dashboard.
export async function blockAccountAction(accountId, reason) {
	const admin = await requireAdmin();
	if (!isValidObjectId(accountId)) return { error: "Account not found" };
	const text = String(reason ?? "").trim().slice(0, MAX_REASON_LENGTH);
	const isBlocked = await blockAccount(accountId, { reason: text, by: "admin", detail: `Blocked by ${admin.email}` });
	console.info(`[admin] ${admin.email} blocked account ${accountId}`);
	revalidatePath("/admin");
	return isBlocked ? { ok: true } : { error: "Already blocked" };
}

// An issue the content check held (lib/content-review.js): approving sends it now, as its owner sent it.
export async function approveContentReview(campaignId) {
	const admin = await requireAdmin();
	if (!isValidObjectId(campaignId)) return { error: "Campaign not found" };
	const result = await approveReview({ campaignId: String(campaignId), admin });
	revalidatePath("/admin");
	revalidatePath(`/admin/campaigns/${campaignId}`);
	return result;
}

// note: what its owner reads. block: the account too, as blocking it from the admin page does.
export async function rejectContentReview(campaignId, { note, block } = {}) {
	const admin = await requireAdmin();
	if (!isValidObjectId(campaignId)) return { error: "Campaign not found" };
	const result = await rejectReview({ campaignId: String(campaignId), admin, note: typeof note === "string" ? note : "", block: block === true });
	revalidatePath("/admin");
	revalidatePath(`/admin/campaigns/${campaignId}`);
	return result;
}

// A newsletter's own welcome, confirmation or last-chance email the content check holds (lib/signup-email-review.js):
// approving lets it go out.
export async function approveSignupEmail(newsletterId, kind) {
	const admin = await requireAdmin();
	if (!isValidObjectId(newsletterId)) return { error: "Newsletter not found" };
	const result = await approveSignupEmailReview({ newsletterId: String(newsletterId), kind: String(kind), admin });
	revalidatePath("/admin");
	revalidatePath(`/admin/newsletters/${newsletterId}`);
	return result;
}

// note: what its owner reads. block: the account too.
export async function rejectSignupEmail(newsletterId, kind, { note, block } = {}) {
	const admin = await requireAdmin();
	if (!isValidObjectId(newsletterId)) return { error: "Newsletter not found" };
	const result = await rejectSignupEmailReview({
		newsletterId: String(newsletterId),
		kind: String(kind),
		admin,
		note: typeof note === "string" ? note : "",
		block: block === true,
	});
	revalidatePath("/admin");
	revalidatePath(`/admin/newsletters/${newsletterId}`);
	return result;
}

// An automation's email the content check holds (lib/automation-review.js): approving sends it to the people who wait for
// it.
export async function approveAutomationEmail(automationId, stepId) {
	const admin = await requireAdmin();
	if (!isValidObjectId(automationId) || !isValidObjectId(stepId)) return { error: "Automation not found" };
	const result = await approveAutomationEmailReview({ automationId: String(automationId), stepId: String(stepId), admin });
	revalidatePath("/admin");
	revalidatePath(`/admin/automations/${automationId}`);
	return result;
}

// note: what its owner reads. block: the account too.
export async function rejectAutomationEmail(automationId, stepId, { note, block } = {}) {
	const admin = await requireAdmin();
	if (!isValidObjectId(automationId) || !isValidObjectId(stepId)) return { error: "Automation not found" };
	const result = await rejectAutomationEmailReview({
		automationId: String(automationId),
		stepId: String(stepId),
		admin,
		note: typeof note === "string" ? note : "",
		block: block === true,
	});
	revalidatePath("/admin");
	revalidatePath(`/admin/automations/${automationId}`);
	return result;
}

// A newsletter the review of who sends it holds (lib/sender-review.js): approving sends the issues that wait.
export async function approveSenderReviewAction(newsletterId) {
	const admin = await requireAdmin();
	if (!isValidObjectId(newsletterId)) return { error: "Newsletter not found" };
	const result = await approveSenderReview({ newsletterId: String(newsletterId), admin });
	revalidatePath("/admin");
	revalidatePath(`/admin/newsletters/${newsletterId}`);
	return result;
}

// questions: what its owner reads and answers on their overview, one to three.
export async function askSenderQuestionsAction(newsletterId, questions) {
	const admin = await requireAdmin();
	if (!isValidObjectId(newsletterId)) return { error: "Newsletter not found" };
	const texts = Array.isArray(questions) ? questions.map((question) => String(question ?? "")) : [];
	const result = await askSenderQuestions({ newsletterId: String(newsletterId), admin, questions: texts });
	revalidatePath("/admin");
	revalidatePath(`/admin/newsletters/${newsletterId}`);
	return result;
}

// note: what its owner reads. block: the account too.
export async function rejectSenderReviewAction(newsletterId, { note, block } = {}) {
	const admin = await requireAdmin();
	if (!isValidObjectId(newsletterId)) return { error: "Newsletter not found" };
	const result = await rejectSenderReview({
		newsletterId: String(newsletterId),
		admin,
		note: typeof note === "string" ? note : "",
		block: block === true,
	});
	revalidatePath("/admin");
	revalidatePath(`/admin/newsletters/${newsletterId}`);
	return result;
}

// One that passed, or was approved, back to review: its next issues wait for an admin again.
export async function revokeSenderApprovalAction(newsletterId) {
	const admin = await requireAdmin();
	if (!isValidObjectId(newsletterId)) return { error: "Newsletter not found" };
	const result = await revokeSenderApproval({ newsletterId: String(newsletterId), admin });
	revalidatePath("/admin");
	revalidatePath(`/admin/newsletters/${newsletterId}`);
	return result;
}

// A send a check during it held for an admin (lib/sending-checks.js): it goes on where it stopped, its numbers until now
// not judged again.
export async function releaseSendHoldAction(campaignId) {
	const admin = await requireAdmin();
	if (!isValidObjectId(campaignId)) return { error: "Campaign not found" };
	const result = await releaseSendHold({ campaignId: String(campaignId), admin, queue: queueCampaign });
	revalidatePath("/admin");
	revalidatePath(`/admin/campaigns/${campaignId}`);
	return result;
}

// The same send ended where it stopped instead: what still waits is left out, and its owner hears it finished.
export async function endSendHoldAction(campaignId) {
	const admin = await requireAdmin();
	if (!isValidObjectId(campaignId)) return { error: "Campaign not found" };
	const result = await endSendHold({ campaignId: String(campaignId), admin });
	revalidatePath("/admin");
	revalidatePath(`/admin/campaigns/${campaignId}`);
	return result;
}

// Every send of an account a check held: each goes on where it stopped.
export async function releaseAccountHoldAction(accountId) {
	const admin = await requireAdmin();
	if (!isValidObjectId(accountId)) return { error: "Account not found" };
	const result = await releaseAccountHold({ accountId: String(accountId), admin, queue: queueCampaign });
	revalidatePath("/admin");
	return result;
}

// A newsletter's form signups' emails held after many bounced (lib/signup-bounces.js): sent (send), or the signups deleted
// as a script's.
export async function endSignupHoldAction(newsletterId, { send = false } = {}) {
	const admin = await requireAdmin();
	if (!isValidObjectId(newsletterId)) return { error: "Newsletter not found" };
	const result = await endSignupHold({ newsletterId: String(newsletterId), admin, send: send === true });
	revalidatePath("/admin");
	revalidatePath(`/admin/newsletters/${newsletterId}`);
	return result;
}

// An account whose sends no check or review holds for an admin again (lib/sending-checks.js): the ones waiting go on.
export async function trustAccountAction(accountId) {
	const admin = await requireAdmin();
	if (!isValidObjectId(accountId)) return { error: "Account not found" };
	const result = await trustAccount({ accountId: String(accountId), admin, queue: queueCampaign });
	revalidatePath("/admin");
	return result;
}

export async function stopTrustingAccountAction(accountId) {
	const admin = await requireAdmin();
	if (!isValidObjectId(accountId)) return { error: "Account not found" };
	const result = await stopTrustingAccount({ accountId: String(accountId), admin });
	revalidatePath("/admin");
	return result;
}

// A sending domain moving from another platform starts its Gmail days at startAt emails (lib/sender-warmup.js). note: why.
export async function setDomainStartAction(accountId, domain, { startAt, note } = {}) {
	const admin = await requireAdmin();
	if (!isValidObjectId(accountId)) return { error: "Account not found" };
	const result = await setDomainStart({ accountId: String(accountId), domain: String(domain ?? "").toLowerCase(), startAt, note, by: admin.email });
	if (result.ok) console.info(`[admin] ${admin.email} started ${domain} of account ${accountId} at ${startAt} Gmail emails a day`);
	revalidatePath("/admin");
	return result;
}

// A sending domain's Gmail days start over from the first.
export async function startDomainOverAction(accountId, domain) {
	const admin = await requireAdmin();
	if (!isValidObjectId(accountId)) return { error: "Account not found" };
	const result = await startDomainOver({ accountId: String(accountId), domain: String(domain ?? "").toLowerCase(), by: admin.email });
	if (result.ok) console.info(`[admin] ${admin.email} started ${domain} of account ${accountId} over`);
	revalidatePath("/admin");
	return result;
}

// The only way a block ends. Its campaigns stay paused until their owner resumes them.
export async function unblockAccountAction(accountId) {
	const admin = await requireAdmin();
	if (!isValidObjectId(accountId)) return { error: "Account not found" };
	try {
		if (!(await unblockAccount(accountId))) return { error: "Not blocked" };
	} catch (error) {
		console.error(`[admin] The provider didn't resume account ${accountId}:`, error);
		return { error: `Still blocked, the tenant wasn't resumed: ${error.message}` };
	}
	console.info(`[admin] ${admin.email} unblocked account ${accountId}`);
	revalidatePath("/admin");
	return { ok: true };
}

// A blocked account's list cleaned for its owner: a newsletter's active contacts who never engaged become dormant.
export async function cleanBlockedListAction(accountId, newsletterId) {
	const admin = await requireAdmin();
	if (!isValidObjectId(accountId) || !isValidObjectId(newsletterId)) return { error: "Account not found" };
	const result = await makeNeverEngagedDormant({ accountId: String(accountId), newsletterId: String(newsletterId), admin });
	if (result.error) return result;
	console.info(`[admin] ${admin.email} made ${result.changed} contacts of account ${accountId} dormant`);
	revalidatePath("/admin", "layout");
	return result;
}

// The contacts an account's blocks took off its list can come back before their wait ends.
export async function releaseBlockCleanupAction(accountId) {
	const admin = await requireAdmin();
	if (!isValidObjectId(accountId)) return { error: "Account not found" };
	if (!(await releaseBlockCleanup(String(accountId)))) return { error: "Unblock it first" };
	console.info(`[admin] ${admin.email} let account ${accountId}'s cleaned contacts come back`);
	revalidatePath("/admin", "layout");
	return { ok: true };
}

// A new account's pending refund (lib/new-account-refund.js): cancel the plan and refund what it paid.
export async function approveRefundAction(accountId) {
	const admin = await requireAdmin();
	if (!isValidObjectId(accountId)) return { error: "Account not found" };
	const result = await approveNewAccountRefund(String(accountId), { admin });
	if (result?.error) return result;
	revalidatePath("/admin");
	return result;
}

// Leave billing as the non-refund block path: paused while blocked, resumed when only a newsletter was rejected.
export async function declineRefundAction(accountId) {
	const admin = await requireAdmin();
	if (!isValidObjectId(accountId)) return { error: "Account not found" };
	const result = await declineNewAccountRefund(String(accountId), { admin });
	if (result?.error) return result;
	const account = await Account.findById(accountId).select(BILLING_PAUSE_FIELDS).lean();
	if (result.wasBlocked) {
		if (!account?.billingPausedAt) await pauseBillingQuietly(account);
	} else if (account?.billingPausedAt) {
		await resumeBillingQuietly(account);
	}
	revalidatePath("/admin");
	return result;
}

export async function saveLimits(_state, formData) {
	const admin = await requireAdmin();
	const accountId = String(formData.get("accountId") ?? "");
	if (!isValidObjectId(accountId)) return { error: "Account not found" };
	const limits = { emailsPerMonth: readLimit(formData.get("emailsPerMonth")), subscribers: readLimit(formData.get("subscribers")) };
	if (Object.values(limits).some(Number.isNaN)) return { error: "Use whole numbers, or leave empty for the plan's" };

	if (!(await setLimitOverrides(accountId, limits))) return { error: "Account not found" };
	console.info(`[admin] ${admin.email} set limits for account ${accountId}: ${JSON.stringify(limits)}`);
	revalidatePath("/admin");
	return { ok: true, savedAt: Date.now() };
}

export async function giveFreePlan(_state, formData) {
	const admin = await requireAdmin();
	if (!isCloud()) return { error: "There are no plans on a self-hosted server" };
	const accountId = String(formData.get("accountId") ?? "");
	if (!isValidObjectId(accountId)) return { error: "Account not found" };
	const plan = getPlan(String(formData.get("plan") ?? ""));
	if (!plan) return { error: "Pick a plan" };
	const until = readEndDate(formData.get("until"));
	if (until && !(until > new Date())) return { error: "Pick an end date after today, or none" };

	if (!(await grantFreePlan({ accountId, plan: plan.id, until, by: admin.email }))) return { error: "Account not found" };
	console.info(`[admin] ${admin.email} gave account ${accountId} a free ${plan.name} plan${until ? ` until ${until.toISOString()}` : ""}`);
	revalidatePath("/admin");
	return { ok: true, savedAt: Date.now() };
}

export async function endFreePlan(accountId) {
	const admin = await requireAdmin();
	if (!isValidObjectId(accountId)) return { error: "Account not found" };
	if (!(await revokeFreePlan(accountId))) return { error: "No free plan to end" };
	console.info(`[admin] ${admin.email} ended the free plan of account ${accountId}`);
	revalidatePath("/admin");
	return { ok: true };
}

// The never-email list's entry for an address. The address is a reader's, so the logs never name it.
export async function findUndeliverableAddress(email) {
	await requireAdmin();
	const address = normalizeEmail(email);
	if (!address) return { error: "Enter a valid email" };
	const entry = await getGlobalSuppression(address);
	if (!entry) return { email: address, entry: null };
	const { reason, detail, createdAt, expiresAt } = entry;
	return { email: address, entry: { reason, detail: detail ?? null, listedAt: createdAt.toISOString(), expiresAt: expiresAt?.toISOString() ?? null } };
}

// For a false positive: the contacts the list stopped with this address, in every account, are active again.
export async function removeUndeliverableAddress(email) {
	const admin = await requireAdmin();
	const address = normalizeEmail(email);
	if (!address) return { error: "Enter a valid email" };
	const removed = await removeGlobalSuppression(address);
	if (!removed) return { error: "Not on the list" };
	console.info(`[admin] ${admin.email} took an address off the never-email list: ${removed.restored} contacts active again`);
	revalidatePath("/admin");
	return { ok: true, restored: removed.restored };
}

// A part of one of MailCheap Cloud's one-off jobs (siteExtensions.adminTasks): the overview asks again with the cursor it
// got until there's none. Anything but dryRun: false is a dry run.
export async function runAdminTaskAction(id, { dryRun, cursor } = {}) {
	const admin = await requireAdmin();
	const task = isCloud() ? siteExtensions.adminTasks.find((task) => task.id === id) : null;
	if (!task) return { error: "Not found" };
	const isDryRun = dryRun !== false;
	const from = typeof cursor === "string" && cursor ? cursor : null;
	if (!from) console.info(`[admin] ${admin.email} started ${task.id}${isDryRun ? ", a dry run" : ""}`);
	try {
		const result = await task.run({ dryRun: isDryRun, cursor: from });
		if (result?.error) return { error: String(result.error) };
		return { rows: result?.rows ?? [], cursor: typeof result?.cursor === "string" ? result.cursor : null };
	} catch (error) {
		console.error(`[admin] ${task.id} stopped:`, error?.message);
		return { error: "It stopped before the end: run it again" };
	}
}
