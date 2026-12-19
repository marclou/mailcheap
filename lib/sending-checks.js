import "server-only";
import mongoose from "mongoose";
import { scoped } from "@/lib/account-scope";
import { COUNTED_KINDS, countRecentSends } from "@/lib/account-health";
import { sendAlert } from "@/lib/alerts";
import { connectDb } from "@/lib/db";
import { formatNumber } from "@/lib/format";
import { getAccountPlan } from "@/lib/plans";
import { judgeRates } from "@/lib/rate-levels";
import { REVIEW_REPLY } from "@/lib/review-reply";
import { getReviewerAside } from "@/lib/reviewer";
import { clearCheckRestarts } from "@/lib/sender-warmup";
import { ACCOUNT_HOLD_PAUSE_CODE, ACCOUNT_HOLD_REASON, SEND_HOLD_PAUSE_CODE, SEND_HOLD_REASON } from "@/lib/sending-check-codes";
import { getAccountCheckWindow } from "@/lib/sending-rules";
import { siteExtensions } from "@/lib/site-extensions";
import Account from "@/models/Account";
import Campaign from "@/models/Campaign";
import Message from "@/models/Message";

// Recent bounce, complaint and Gmail refusal rates under the account's health pause thresholds (lib/rate-levels.js):
// unsubscribes don't count here. Shared-inbox refusals are adjusted the same way as the health check. accountId as an
// ObjectId: countRecentSends aggregates, which don't cast strings.
async function hasCleanSendingRates(accountId) {
	const id = new mongoose.Types.ObjectId(String(accountId));
	const account = await Account.findById(id).select({ unblockedAt: 1 }).lean();
	const { since } = getAccountCheckWindow(new Date(), account?.unblockedAt);
	const counts = await countRecentSends(id, since);
	const adjusted = await siteExtensions.adjustRates(counts, { accountId: id, kinds: COUNTED_KINDS, sentSince: since });
	return !judgeRates({
		sent: adjusted.sent,
		bounced: adjusted.bounced,
		complained: adjusted.complained,
		refused: adjusted.refused,
		signupComplained: adjusted.signupComplained,
		signupBounced: adjusted.signupBounced,
	});
}

const MAX_REASON_LENGTH = 500;
const ENDED_SEND_REASON = "Its send ended before it reached them";

function quote(text) {
	return `“${String(text ?? "").trim()}”`;
}

// What the admins read of a hold a recheck looks at again (recheckAt), so it only reaches Telegram if it stays.
function recheckLine(recheckAt) {
	return ` It's read again at ${recheckAt.toISOString().slice(11, 16)} UTC, once its readers had longer: it goes on by itself if enough of them opened it, and you hear of it otherwise.`;
}

// A send MailCheap Cloud's checks during it hold for an admin (lib/sending.js checkSend): the rest of it waits, paused
// where it was, and only an admin's release or a recheck's (recheckAt) lets it go on. Its owner hears of it by email and
// in the dashboard, the admins with why. pausedCodes: pauses its owner could resume, which it takes the place of. false
// when it wasn't going out, or paused for one of those.
export async function holdSend({ account, campaign, reason, pausedCodes = [], recheckAt = null }) {
	await connectDb();
	const holdable = pausedCodes.length > 0 ? { $or: [{ status: "sending" }, { status: "paused", pauseCode: { $in: pausedCodes } }] } : { status: "sending" };
	const { modifiedCount } = await Campaign.updateOne(
		{ accountId: campaign.accountId, _id: campaign._id, ...holdable },
		{ $set: { status: "paused", pauseCode: SEND_HOLD_PAUSE_CODE, pauseReason: SEND_HOLD_REASON, "sendCheck.holdReason": String(reason).slice(0, MAX_REASON_LENGTH) } }
	);
	if (!modifiedCount) return false;
	const plan = getAccountPlan(account)?.name ?? "no plan";
	await Promise.all([
		sendAlert({
			accountId: campaign.accountId,
			key: `send-review:${campaign._id}`,
			title: "An issue is in review",
			detail: `A person at MailCheap${getReviewerAside()} takes a look before the rest of ${quote(campaign.subject)} goes out. ${REVIEW_REPLY}, and it goes on as soon as it's approved.`,
			path: `/campaigns/${campaign._id}`,
			cooldownMinutes: 1,
			isUrgent: true,
		}),
		sendAlert({
			accountId: null,
			key: `${recheckAt ? "send-review-waiting" : "send-review"}:${campaign._id}`,
			title: "A send waits for your review",
			detail: `${quote(campaign.subject)}, account ${campaign.accountId} (${plan}): ${String(reason).slice(0, MAX_REASON_LENGTH)}${recheckAt ? `.${recheckLine(recheckAt)}` : ""}`,
			action: "Let it go on or end it from its admin page, or block the account.",
			path: `/admin/campaigns/${campaign._id}`,
			cooldownMinutes: 1,
		}),
	]);
	return true;
}

// Every send of an account waits for an admin: the ones going out pause where they are, and the ones it starts wait,
// paused, until an admin or a recheck (recheckAt) releases them (releaseAccountHold). Its automations wait too
// (lib/automations.js). campaign: the send that led to it, none when an automation's new contacts did. check: the floor
// that held it, the account's or the send's. false when it already waits.
export async function holdAccount({ account, campaign, reason, check = "account", recheckAt = null }) {
	await connectDb();
	const { modifiedCount } = await Account.updateOne(
		{ _id: account._id, "sendingHold.at": null },
		{ $set: { sendingHold: { at: new Date(), reason: String(reason).slice(0, MAX_REASON_LENGTH), campaignId: campaign?._id, check } } }
	);
	if (!modifiedCount) return false;
	await Campaign.updateMany(
		scoped(account, { status: "sending" }),
		{ $set: { status: "paused", pauseCode: ACCOUNT_HOLD_PAUSE_CODE, pauseReason: ACCOUNT_HOLD_REASON } }
	);
	const plan = getAccountPlan(account)?.name ?? "no plan";
	await Promise.all([
		sendAlert({
			accountId: account._id,
			key: "sending-review",
			title: "Your sending is in review",
			detail: `A person at MailCheap${getReviewerAside()} takes a look before your next emails go out. ${REVIEW_REPLY}, and your issues and automations go on as soon as it's approved. Welcome and confirmation emails keep going out meanwhile, and so do automation emails to people who just signed up on your forms.`,
			path: campaign ? `/campaigns/${campaign._id}` : "/",
			cooldownMinutes: 1,
			isUrgent: true,
		}),
		sendAlert({
			accountId: null,
			key: `${recheckAt ? "account-review-waiting" : "account-review"}:${account._id}`,
			title: "An account's sends wait for your review",
			detail: `Account ${account._id} (${plan})${campaign ? `, after ${quote(campaign.subject)}` : ""}: ${String(reason).slice(0, MAX_REASON_LENGTH)}${recheckAt ? `.${recheckLine(recheckAt)}` : ""}`,
			action: "Let its sends go on from a campaign's or a newsletter's admin page, or block the account.",
			path: campaign ? `/admin/campaigns/${campaign._id}` : `/admin?account=${account._id}`,
			cooldownMinutes: 1,
		}),
	]);
	return true;
}

// A send an account hold reaches as it starts or goes on: it waits, paused, with the others. { held }.
export async function holdIfAccountHeld(account, campaign, heldStatuses) {
	if (!account.sendingHold?.at) return { held: false };
	await Campaign.updateOne(
		{ accountId: campaign.accountId, _id: campaign._id, status: { $in: heldStatuses } },
		{ $set: { status: "paused", pauseCode: ACCOUNT_HOLD_PAUSE_CODE, pauseReason: ACCOUNT_HOLD_REASON } }
	);
	return { held: true };
}

// The send an admin lets go on: what it sent until now isn't judged again, then it goes on where it stopped. queue:
// lib/sending.js queueCampaign, passed in so this module doesn't import the send's.
export async function releaseSendHold({ campaignId, admin, queue }) {
	await connectDb();
	const campaign = await Campaign.findById(campaignId).select({ accountId: 1, status: 1, pauseCode: 1 }).setOptions({ crossAccount: true }).lean();
	if (!(campaign?.status === "paused" && campaign.pauseCode === SEND_HOLD_PAUSE_CODE)) return { error: "Nothing waits for a review here" };
	const { modifiedCount } = await Campaign.updateOne(
		{ accountId: campaign.accountId, _id: campaign._id, status: "paused", pauseCode: SEND_HOLD_PAUSE_CODE },
		{ $set: { "sendCheck.releasedAt": new Date() }, $unset: { pauseCode: 1, pauseReason: 1 } }
	);
	if (!modifiedCount) return { error: "It changed, refresh and try again" };
	console.info(`[admin] ${admin.email} let campaign ${campaign._id} go on after a check during its send`);
	return resume(campaign, queue);
}

// The send an admin ends where it stopped instead, held on its own or with its account's sends, when the rest would
// only reach readers who barely open its newsletter: it counts as sent, the emails still waiting are skipped for good,
// and its owner hears it finished. An account hold stays until an admin lets its sends go on.
export async function endSendHold({ campaignId, admin }) {
	await connectDb();
	const campaign = await Campaign.findById(campaignId).select({ accountId: 1 }).setOptions({ crossAccount: true }).lean();
	if (!campaign) return { error: "Nothing waits for a review here" };
	const now = new Date();
	const ended = await Campaign.findOneAndUpdate(
		{ accountId: campaign.accountId, _id: campaign._id, status: "paused", pauseCode: { $in: [SEND_HOLD_PAUSE_CODE, ACCOUNT_HOLD_PAUSE_CODE] } },
		{
			$set: { status: "sent", finishedAt: now, "sendCheck.endedAt": now },
			$min: { sentAt: now },
			$unset: { pauseCode: 1, pauseReason: 1, sendingUntil: 1 },
		},
		{ returnDocument: "after", projection: { accountId: 1, subject: 1, stats: 1 } }
	).lean();
	if (!ended) return { error: "Nothing waits for a review here" };
	const { modifiedCount: skipped } = await Message.updateMany(
		{ accountId: campaign.accountId, campaignId: campaign._id, status: { $in: ["queued", "held"] } },
		{ $set: { status: "skipped", error: ENDED_SEND_REASON } }
	);
	console.info(`[admin] ${admin.email} ended campaign ${campaign._id}'s send after a check during it, ${skipped} emails left out`);
	const sent = ended.stats?.sent ?? 0;
	const readers = (count) => `${formatNumber(count)} ${count === 1 ? "reader" : "readers"}`;
	const howFar = !sent
		? "ended before it went out"
		: `went out to ${readers(sent)}${skipped ? `, and ended there, before the ${readers(skipped)} left` : ""}`;
	await sendAlert({
		accountId: campaign.accountId,
		key: `send-ended:${campaign._id}`,
		title: "Your issue finished sending",
		detail: `${quote(ended.subject)} ${howFar}. Your next issue goes out as usual.`,
		path: `/campaigns/${campaign._id}`,
		cooldownMinutes: 1,
	});
	return { ok: true, skipped };
}

// An account's sends an admin lets go on: the hold ends, what the account sent until now isn't judged again, and each
// send it held goes on where it stopped, or starts as its owner sent it when the hold reached it before it began. Its
// automations go on too. With clean bounce, complaint and refusal rates, its domains keep the Gmail pace they had before
// the hold (the opens check's low restart is cleared); otherwise that restart stays.
export async function releaseAccountHold({ accountId, admin, queue }) {
	await connectDb();
	const { modifiedCount } = await Account.updateOne(
		{ _id: accountId, "sendingHold.at": { $ne: null } },
		{ $set: { holdReleasedAt: new Date() }, $unset: { sendingHold: 1 } }
	);
	if (!modifiedCount) return { error: "Nothing waits for a review here" };
	console.info(`[admin] ${admin.email} let account ${accountId}'s sends go on after a check during a send`);
	if (await hasCleanSendingRates(accountId)) await clearCheckRestarts({ _id: accountId });
	const held = await Campaign.find({ accountId, status: "paused", pauseCode: ACCOUNT_HOLD_PAUSE_CODE }).select({ _id: 1, accountId: 1, startedAt: 1 }).lean();
	const errors = [];
	for (const campaign of held) {
		const update = campaign.startedAt
			? { $unset: { pauseCode: 1, pauseReason: 1 } }
			: { $set: { status: "draft" }, $unset: { pauseCode: 1, pauseReason: 1, scheduledAt: 1 } };
		await Campaign.updateOne({ accountId, _id: campaign._id, status: "paused", pauseCode: ACCOUNT_HOLD_PAUSE_CODE }, update);
		const result = await resume(campaign, queue);
		if (result.error) errors.push(result.error);
	}
	// Imported here: lib/automations.js holds accounts through this file.
	await import("./automations.js")
		.then(({ resumeAccountAutomations }) => resumeAccountAutomations(accountId))
		.catch((error) => console.error(`[admin] Account ${accountId}'s automations wait for their next try:`, error.message));
	await sendAlert({
		accountId,
		key: "review-released",
		title: "Your sending is back on",
		detail: held.length ? "Your issues that waited go on now." : "Your next issues go out as usual.",
		path: "/campaigns",
		cooldownMinutes: 1,
	});
	return errors.length ? { error: `Released, but ${errors.length} ${errors.length === 1 ? "send" : "sends"} didn't go on: ${errors[0]}` } : { ok: true, resumed: held.length };
}

async function resume(campaign, queue) {
	try {
		await queue({ accountId: String(campaign.accountId), campaignId: String(campaign._id) });
		return { ok: true };
	} catch (error) {
		await sendAlert({
			accountId: campaign.accountId,
			key: `review-not-resumed:${campaign._id}`,
			title: "Send didn't go on",
			detail: `It was approved, but it couldn't go on: ${String(error.message).replace(/\.$/, "")}. Resume it from its page.`,
			path: `/campaigns/${campaign._id}`,
			cooldownMinutes: 1,
		});
		return { error: error.message };
	}
}

// What the owner of a held account sees: whether its sends wait for an admin.
export async function isAccountHeld(accountId) {
	await connectDb();
	return Boolean(await Account.exists({ _id: accountId, "sendingHold.at": { $ne: null } }));
}

// An account an admin vouches for: neither the checks during a send nor the review of who sends (lib/sender-review.js)
// holds its sends for an admin again. The content check, and its bounces, complaints and refusals, still stop them like
// anyone's. Its sends a check holds now go on (releaseAccountHold). queue: as releaseAccountHold's.
export async function trustAccount({ accountId, admin, queue }) {
	await connectDb();
	const { modifiedCount } = await Account.updateOne(
		{ _id: accountId, "sendingTrust.at": null },
		{ $set: { sendingTrust: { at: new Date(), by: admin.email } } }
	);
	if (!modifiedCount) return { error: (await Account.exists({ _id: accountId })) ? "Already trusted" : "Account not found" };
	console.info(`[admin] ${admin.email} trusted account ${accountId}'s sends`);
	return (await isAccountHeld(accountId)) ? releaseAccountHold({ accountId, admin, queue }) : { ok: true };
}

// Its sends are checked and reviewed like anyone's again.
export async function stopTrustingAccount({ accountId, admin }) {
	await connectDb();
	const { modifiedCount } = await Account.updateOne({ _id: accountId, "sendingTrust.at": { $ne: null } }, { $unset: { sendingTrust: 1 } });
	if (!modifiedCount) return { error: "It isn't trusted" };
	console.info(`[admin] ${admin.email} stopped trusting account ${accountId}'s sends`);
	return { ok: true };
}
