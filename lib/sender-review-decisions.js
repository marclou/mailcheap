import "server-only";
import { BLOCKED_CAMPAIGN_REASON, blockAccount } from "@/lib/account-blocks";
import { ERROR_CODES, getBlockedPlanEnd, hasActiveSubscription, isBlocked } from "@/lib/account-state";
import { sendAlert } from "@/lib/alerts";
import { connectDb } from "@/lib/db";
import { formatDate } from "@/lib/format";
import { BILLING_PAUSE_FIELDS, pauseBillingQuietly } from "@/lib/billing-pause";
import { PENDING_REFUND_LINE, REFUNDED_LINE, requestNewAccountRefund } from "@/lib/new-account-refund";
import { REVIEW_REPLY, REVIEW_REPLY_HOURS } from "@/lib/review-reply";
import { getReviewerAside } from "@/lib/reviewer";
import { SENDER_HOLD_ORDER, describeDeadline, getReviewOverviewPath, wasNewerHoldDiscarded } from "@/lib/sender-review";
import {
	MAX_REVIEW_QUESTIONS,
	SENDER_CODES,
	SENDER_PASSED_STATUSES,
	SENDER_PAUSE_REASONS,
	SENDER_PENDING_STATUSES,
	SENDER_REJECTED_PAUSE_CODE,
	SENDER_REVIEW_PAUSE_CODE,
	SIGNUPS_MEANWHILE,
} from "@/lib/sender-review-codes";
import { queueCampaign } from "@/lib/sending";
import { releaseWaitingSignups } from "@/lib/signup-holds";
import { siteExtensions } from "@/lib/site-extensions";
import Account from "@/models/Account";
import Campaign from "@/models/Campaign";
import Newsletter from "@/models/Newsletter";

const MAX_NOTE_LENGTH = 300;
const MAX_QUESTION_LENGTH = 300;
const MAX_ANSWER_LENGTH = 1000;
// What the admins' alert, emailed and sent to Telegram, quotes of the answers: the admin page has them whole.
const MAX_ALERT_ANSWERS_LENGTH = 1500;
const ACCEPTABLE_USE = "It doesn't follow MailCheap's acceptable use policy";
const NO_PLAN_REASON = "the account has no active plan";
// An admin approves one that waits, or one rejected, which undoes the rejection. One that passed, an admin approved, or
// whose review couldn't run sends: an admin can send it back to review or reject it.
const APPROVABLE_STATUSES = new Set([...SENDER_PENDING_STATUSES, "rejected"]);
const REJECTABLE_STATUSES = new Set([...SENDER_PENDING_STATUSES, ...SENDER_PASSED_STATUSES]);
// What an older issue that had started going out says on its page once an approval sent a later one (releaseHeld).
const OLDER_HELD_REASON = "a later issue went out when its newsletter was approved";

function clean(text, max) {
	return String(text ?? "").trim().slice(0, max);
}

function clip(text, max) {
	return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function quote(text) {
	return `“${String(text ?? "").trim()}”`;
}

// A newsletter whose review is where an admin's decision needs it (statuses), whatever its account: admins decide on any
// of them (app/admin/actions.js).
async function findPending(newsletterId, statuses = SENDER_PENDING_STATUSES) {
	await connectDb();
	const newsletter = await Newsletter.findById(newsletterId).select("+senderReview").setOptions({ crossAccount: true }).lean();
	return newsletter && statuses.has(newsletter.senderReview?.status) ? newsletter : null;
}

// Only while the review is still where the admin saw it, and a new revision, so a review that ran meanwhile can't write over
// the decision (lib/sender-review.js). removed: fields it no longer has.
function updateReview(newsletter, changes, removed = []) {
	return Newsletter.updateOne(
		{ accountId: newsletter.accountId, _id: newsletter._id, "senderReview.status": newsletter.senderReview.status },
		{
			$set: Object.fromEntries(Object.entries(changes).map(([key, value]) => [`senderReview.${key}`, value])),
			$inc: { "senderReview.revision": 1 },
			...(removed.length > 0 && { $unset: Object.fromEntries(removed.map((key) => [`senderReview.${key}`, 1])) }),
		}
	);
}

function hasHeldIssues(newsletter) {
	return Campaign.exists({ accountId: newsletter.accountId, newsletterId: newsletter._id, status: "paused", pauseCode: { $in: [...SENDER_CODES] } });
}

// One that waits, one rejected, or one that passed with issues still held for it, like one held as an admin approved it.
async function findApprovable(newsletterId) {
	const newsletter = await findPending(newsletterId, new Set([...APPROVABLE_STATUSES, ...SENDER_PASSED_STATUSES]));
	if (!newsletter || APPROVABLE_STATUSES.has(newsletter.senderReview.status)) return newsletter;
	return (await hasHeldIssues(newsletter)) ? newsletter : null;
}

function setHeldReason(newsletter, status) {
	return Campaign.updateMany(
		{ accountId: newsletter.accountId, newsletterId: newsletter._id, status: "paused", pauseCode: SENDER_REVIEW_PAUSE_CODE },
		{ $set: { pauseReason: SENDER_PAUSE_REASONS[status] } }
	);
}

// The latest issue the review held, or its rejection kept, goes on as its owner sent it: one that hadn't started is sent,
// one that had resumes. The content check still reads one it never read. The older ones may be out of date by now, so
// they wait for their owner: back in their drafts, or paused for them to resume one that had started. An account that
// can't send (stop: blocked, or without a plan, like one a rejection refunded) sends none of them: one that had started
// waits under that stop's code like its other sends, and the others go back to drafts. released: the latest, once it's
// on its way. older: the older ones.
async function releaseHeld(newsletter, { stop = null } = {}) {
	const held = await Campaign.find({ accountId: newsletter.accountId, newsletterId: newsletter._id, status: "paused", pauseCode: { $in: [...SENDER_CODES] } })
		.sort(SENDER_HOLD_ORDER)
		.select({ accountId: 1, newsletterId: 1, startedAt: 1, subject: 1, pauseCode: 1 })
		.lean();
	const discarded = held.length > 0 && await wasNewerHoldDiscarded(held[0]);
	const result = { released: null, older: [] };
	for (const [index, campaign] of held.entries()) {
		const isLatest = index === 0 && !discarded;
		const update = !campaign.startedAt
			? { $set: { status: "draft" }, $unset: { pauseCode: 1, pauseReason: 1, scheduledAt: 1, heldAt: 1 } }
			: stop
				? { $set: { pauseCode: stop.code, pauseReason: stop.reason }, $unset: { heldAt: 1 } }
				: isLatest
					? { $unset: { pauseCode: 1, pauseReason: 1, heldAt: 1 } }
					: { $set: { pauseReason: discarded ? "a later issue was discarded during review" : OLDER_HELD_REASON }, $unset: { pauseCode: 1, heldAt: 1 } };
		const { modifiedCount } = await Campaign.updateOne(
			{ accountId: newsletter.accountId, _id: campaign._id, status: "paused", pauseCode: campaign.pauseCode },
			update
		);
		if (!modifiedCount || stop) continue;
		if (!isLatest) {
			result.older.push(campaign);
			continue;
		}
		try {
			await queueCampaign({ accountId: String(newsletter.accountId), campaignId: String(campaign._id) });
			result.released = campaign;
		} catch (error) {
			await sendAlert({
				accountId: newsletter.accountId,
				key: `content-approved:${campaign._id}`,
				title: "Send didn't start",
				detail: `Your newsletter was approved, but ${quote(campaign.subject)} couldn't go out: ${String(error?.message ?? error).replace(/\.$/, "")}.`,
				path: `/campaigns/${campaign._id}`,
				cooldownMinutes: 1,
			});
		}
	}
	return result;
}

// “One”, “Two” and “Three”, or the first two and how many more.
function listIssues(campaigns) {
	const names = campaigns.map(({ subject }) => quote(subject || "Untitled"));
	const shown = names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} more`] : names;
	return shown.length > 1 ? `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}` : shown[0];
}

// What its owner reads of the older issues an approval left to them (releaseHeld).
function describeOlder(older) {
	const drafted = older.filter(({ startedAt }) => !startedAt);
	const paused = older.filter(({ startedAt }) => startedAt);
	return [
		drafted.length > 0 &&
			`${drafted.length === 1 ? "An older issue that waited" : "Older issues that waited"}, ${listIssues(drafted)}, ${drafted.length === 1 ? "is" : "are"} back in your drafts, so you can check ${drafted.length === 1 ? "it" : "them"} before sending.`,
		paused.length > 0 && `${listIssues(paused)} had started going out: ${paused.length === 1 ? "it stays" : "they stay"} paused until you resume ${paused.length === 1 ? "it" : "them"}.`,
	]
		.filter(Boolean)
		.join(" ");
}

// What the review keeps for itself (details), field by field: a key that isn't a plain name can't reach another field.
function toDetailChanges(details) {
	const entries = Object.entries(details ?? {}).filter(([key, value]) => /^[A-Za-z][A-Za-z0-9]*$/.test(key) && value !== undefined && value !== null);
	return Object.fromEntries(entries.map(([key, value]) => [`details.${key}`, value]));
}

// What the review keeps of an approval (siteExtensions.senderReview.onApprove): what held the newsletter then, so the
// issues the approval releases aren't held again for it. One that fails leaves the approval as it is.
async function readApproval({ account, newsletter }) {
	try {
		return (await siteExtensions.senderReview?.onApprove?.({ account, newsletter })) ?? null;
	} catch (error) {
		console.error(`[sender-review] newsletter ${newsletter._id}'s approval wasn't read: ${error?.message}`);
		return null;
	}
}

// One that waits, or one rejected: approving it undoes the rejection. One that passed while issues stayed held for it sends
// them the same way (findApprovable). It never unblocks the account, which only an admin does (unblockAccount): meanwhile
// its issues wait for that.
export async function approveSenderReview({ newsletterId, admin }) {
	const newsletter = await findApprovable(newsletterId);
	if (!newsletter) return { error: "Nothing waits for a review here" };
	const wasRejected = newsletter.senderReview.status === "rejected";
	const account = await Account.findById(newsletter.accountId).lean();
	const approval = await readApproval({ account, newsletter });
	const { modifiedCount } = await updateReview(
		newsletter,
		{ status: "approved", decidedBy: admin.email, decidedAt: new Date(), ...toDetailChanges(approval?.details) },
		["note"]
	);
	if (!modifiedCount) return { error: "It changed, refresh and try again" };
	console.info(`[admin] ${admin.email} approved newsletter ${newsletter._id}${wasRejected ? ", undoing its rejection" : " after its sender review"}`);
	const isAccountBlocked = isBlocked(account);
	// Like after its rejection left a new account's refund for Marc (rejectSenderReview).
	const isWithoutPlan = !isAccountBlocked && !hasActiveSubscription(account);
	const stop = isAccountBlocked
		? { code: ERROR_CODES.accountBlocked, reason: BLOCKED_CAMPAIGN_REASON }
		: isWithoutPlan
			? { code: ERROR_CODES.subscriptionRequired, reason: NO_PLAN_REASON }
			: null;
	const { released, older } = await releaseHeld(newsletter, { stop });
	await releaseWaitingSignups(newsletter).catch((error) =>
		console.error(`[sender-review] newsletter ${newsletter._id}'s waiting signup emails weren't scheduled: ${error?.message}`)
	);
	await sendAlert({
		accountId: newsletter.accountId,
		key: `newsletter-review:${newsletter._id}`,
		kind: "newsletter-approved",
		title: "Your newsletter is approved",
		detail: isAccountBlocked
			? `Thanks for your patience: ${quote(newsletter.name)} is approved, and can send as soon as your account is unblocked.${account?.billingPausedAt ? ` Your plan isn't billed until then, and ends on ${formatDate(getBlockedPlanEnd(account.billingPausedAt))} if it's still blocked then.` : ""}`
			: isWithoutPlan
				? `Thanks for your patience: ${quote(newsletter.name)} is approved. Pick a plan on the billing page to send it, and its issues that waited are in your drafts, ready to go.`
				: [
						`Thanks for your patience: ${quote(newsletter.name)} sends as usual now${released ? `, and ${released.subject ? quote(released.subject) : "its latest issue"} is on the way` : ""}.`,
						describeOlder(older),
					]
						.filter(Boolean)
						.join(" "),
		path: isWithoutPlan ? "/billing" : getReviewOverviewPath(newsletter._id),
		cooldownMinutes: 0,
	});
	return {
		ok: true,
		released: released ? 1 : 0,
		...(older.length > 0 && { older: older.length }),
		...(isAccountBlocked && { isAccountBlocked }),
		...(isWithoutPlan && { isWithoutPlan }),
	};
}

// Its owner answers on the overview; meanwhile its issues keep waiting. questions: one to MAX_REVIEW_QUESTIONS.
export async function askSenderQuestions({ newsletterId, admin, questions }) {
	const texts = (Array.isArray(questions) ? questions : [])
		.map((question) => clean(question, MAX_QUESTION_LENGTH))
		.filter(Boolean)
		.slice(0, MAX_REVIEW_QUESTIONS);
	if (texts.length === 0) return { error: "Write a question" };
	const newsletter = await findPending(newsletterId, new Set(["review", "answered"]));
	if (!newsletter) return { error: "Nothing waits for a review here" };
	const { modifiedCount } = await updateReview(newsletter, {
		status: "questions",
		questions: texts.map((text) => ({ text })),
		askedAt: new Date(),
		decidedBy: admin.email,
	});
	if (!modifiedCount) return { error: "It changed, refresh and try again" };
	await setHeldReason(newsletter, "questions");
	console.info(`[admin] ${admin.email} asked ${texts.length} questions about newsletter ${newsletter._id}`);
	await sendAlert({
		accountId: newsletter.accountId,
		key: `newsletter-review:${newsletter._id}`,
		kind: "newsletter-questions",
		title: "A few questions about your newsletter",
		detail: `To finish the review of ${quote(newsletter.name)}, we'd like to know: ${texts.map((text, index) => `${index + 1}. ${text}`).join(" ")} Answer them on your overview, it takes a minute: your answers go straight to a person at MailCheap${getReviewerAside()}, and we typically reply within ${REVIEW_REPLY_HOURS} hours.`,
		path: getReviewOverviewPath(newsletter._id),
		cooldownMinutes: 0,
		isReview: true,
	});
	return { ok: true };
}

// What the review makes of the answers (siteExtensions.senderReview.reread): its own details to keep, and a line for the
// admins. One that fails leaves the answers with the admins all the same.
async function rereadAnswers({ account, newsletter, answers }) {
	try {
		return (await siteExtensions.senderReview?.reread({ account, newsletter, answers })) ?? null;
	} catch (error) {
		console.error(`[sender-review] newsletter ${newsletter._id}'s answers weren't read again: ${error?.message}`);
		return null;
	}
}

// The owner's answers, in the order of the questions, then the review reads it all again for the admins, who decide.
// account: the owner's, which the newsletter belongs to.
export async function answerSenderQuestions({ account, newsletter, answers }) {
	await connectDb();
	const stored = await Newsletter.findOne({ accountId: account._id, _id: newsletter._id }).select("+senderReview").lean();
	if (stored?.senderReview?.status !== "questions") return { error: "There's nothing to answer for this newsletter" };
	const questions = stored.senderReview.questions ?? [];
	const texts = (Array.isArray(answers) ? answers : []).map((answer) => clean(answer, MAX_ANSWER_LENGTH));
	if (questions.length === 0 || texts.length !== questions.length || texts.some((text) => !text)) return { error: "Answer every question" };
	const answered = questions.map(({ text }, index) => ({ text, answer: texts[index] }));
	const { modifiedCount } = await updateReview(stored, { status: "answered", questions: answered, answeredAt: new Date() });
	if (!modifiedCount) return { error: "It changed, refresh and try again" };
	await setHeldReason(stored, "answered");
	const reread = await rereadAnswers({ account, newsletter: stored, answers: answered });
	const details = Object.entries(toDetailChanges(reread?.details));
	if (details.length > 0) {
		await Newsletter.updateOne(
			{ accountId: stored.accountId, _id: stored._id, "senderReview.status": "answered" },
			{ $set: Object.fromEntries(details.map(([path, value]) => [`senderReview.${path}`, value])) }
		);
	}
	const said = clip(answered.map(({ text, answer }) => `${text} ${quote(answer)}`).join(" "), MAX_ALERT_ANSWERS_LENGTH);
	await sendAlert({
		accountId: null,
		key: `sender-answered:${stored._id}`,
		title: "Answers to a review",
		detail: [`${stored.name} (/${stored.slug}) answered:`, said, reread?.note ?? null].filter(Boolean).join(" "),
		action: ["Approve or reject it on its admin page.", await describeDeadline(stored)].filter(Boolean).join(" "),
		path: `/admin/newsletters/${stored._id}`,
		cooldownMinutes: 1,
	});
	await sendAlert({
		accountId: stored.accountId,
		key: `newsletter-review:${stored._id}`,
		kind: "newsletter-answered",
		title: "Thanks for your answers",
		detail: `A person at MailCheap${getReviewerAside()} reads your answers about ${quote(stored.name)}. ${REVIEW_REPLY}, and its issues wait until then. ${SIGNUPS_MEANWHILE}`,
		path: getReviewOverviewPath(stored._id),
		cooldownMinutes: 0,
		isReview: true,
	});
	return { ok: true };
}

// A new account (lib/new-account-refund.js) gets a pending refund request for a rejected newsletter, unless another of
// its newsletters passed its review or was approved, which keeps the plan. Marc decides. null otherwise.
async function refundRejected(newsletter, { admin, detail } = {}) {
	const refund = await requestNewAccountRefund(newsletter.accountId, {
		reason: "rejected",
		requestedBy: "admin",
		detail: detail || "",
		newsletterId: newsletter._id,
	});
	if (refund?.pending) {
		const account = await Account.findById(newsletter.accountId).select(BILLING_PAUSE_FIELDS).lean();
		await pauseBillingQuietly(account);
	}
	return refund;
}

// Its issues stay held for good; its owner reads the note, or a plain line, and can reach us in the chat. block: the
// account too. One that passed, or was approved, can be rejected all the same: an issue going out stops where it is. A
// new account may get a full refund after Marc approves it (refundRejected).
export async function rejectSenderReview({ newsletterId, admin, note = "", block = false }) {
	const newsletter = await findPending(newsletterId, REJECTABLE_STATUSES);
	if (!newsletter) return { error: "Nothing waits for a review here" };
	const text = clean(note, MAX_NOTE_LENGTH).replace(/\.+$/, "");
	const { modifiedCount } = await updateReview(newsletter, {
		status: "rejected",
		decidedBy: admin.email,
		decidedAt: new Date(),
		...(text && { note: text }),
	});
	if (!modifiedCount) return { error: "It changed, refresh and try again" };
	const pauseReason = text ? `${SENDER_PAUSE_REASONS.rejected}: ${text}` : SENDER_PAUSE_REASONS.rejected;
	await Campaign.updateMany(
		{ accountId: newsletter.accountId, newsletterId: newsletter._id, status: "paused", pauseCode: SENDER_REVIEW_PAUSE_CODE },
		{ $set: { pauseCode: SENDER_REJECTED_PAUSE_CODE, pauseReason } }
	);
	await Campaign.updateMany(
		{ accountId: newsletter.accountId, newsletterId: newsletter._id, status: "sending" },
		{ $set: { status: "paused", pauseCode: SENDER_REJECTED_PAUSE_CODE, pauseReason, heldAt: new Date() } }
	);
	const previous = newsletter.senderReview.status;
	console.info(
		`[admin] ${admin.email} rejected newsletter ${newsletter._id} ${SENDER_PENDING_STATUSES.has(previous) ? "after its sender review" : `after it ${previous === "approved" ? "was approved" : "passed"}`}${block ? " and blocked its account" : ""}`
	);
	// Block first when asked: it records the pending refund itself. Otherwise the rejection does.
	if (block) {
		await blockAccount(newsletter.accountId, {
			reason: text || "Your account is under review",
			by: "admin",
			detail: `Blocked by ${admin.email} after the sender review of newsletter ${newsletter._id}`,
		});
	}
	const refund = block ? null : await refundRejected(newsletter, { admin, detail: text });
	const account = await Account.findById(newsletter.accountId).select({ newAccountRefund: 1 }).lean();
	const wasRefunded = Boolean(account?.newAccountRefund?.refundedAt);
	const isPending = Boolean(account?.newAccountRefund?.pendingAt) && !account?.newAccountRefund?.refundedAt && !account?.newAccountRefund?.declinedAt;
	await sendAlert({
		accountId: newsletter.accountId,
		key: `newsletter-review:${newsletter._id}`,
		kind: "newsletter-rejected",
		title: wasRefunded ? "We can't take your newsletter on board" : "Your newsletter can't send for now",
		detail: wasRefunded
			? `We can't take ${quote(newsletter.name)} on board. ${text || ACCEPTABLE_USE}. ${REFUNDED_LINE} We're happy to talk about it in the chat.`
			: isPending || refund?.pending
				? `We can't take ${quote(newsletter.name)} on board. ${text || ACCEPTABLE_USE}. ${PENDING_REFUND_LINE}`
				: `${text || ACCEPTABLE_USE}. Its issues stay unsent, and we're happy to talk about it in the chat.`,
		path: getReviewOverviewPath(newsletter._id),
		cooldownMinutes: 0,
		isUrgent: true,
	});
	return { ok: true };
}

// One that passed, or was approved, waits for a person again: its next issues are held, and one going out pauses where it
// is, until an admin approves it, which sends the latest. Its owner hears of it like of any review.
export async function revokeSenderApproval({ newsletterId, admin }) {
	const newsletter = await findPending(newsletterId, SENDER_PASSED_STATUSES);
	if (!newsletter) return { error: "It hasn't passed its review" };
	const now = new Date();
	const { modifiedCount } = await updateReview(newsletter, { status: "review", revokedBy: admin.email, revokedAt: now }, ["decidedBy", "decidedAt", "note"]);
	if (!modifiedCount) return { error: "It changed, refresh and try again" };
	const { modifiedCount: paused } = await Campaign.updateMany(
		{ accountId: newsletter.accountId, newsletterId: newsletter._id, status: "sending" },
		{ $set: { status: "paused", pauseCode: SENDER_REVIEW_PAUSE_CODE, pauseReason: SENDER_PAUSE_REASONS.review, heldAt: now } }
	);
	console.info(`[admin] ${admin.email} revoked the approval of newsletter ${newsletter._id}`);
	await sendAlert({
		accountId: newsletter.accountId,
		key: `newsletter-review:${newsletter._id}`,
		title: "Your newsletter is in review",
		detail: `A person at MailCheap${getReviewerAside()} takes another look at ${quote(newsletter.name)} before its next issues go out. ${REVIEW_REPLY}, and its issues wait until then.${paused ? " What was going out paused where it was, and goes on once it's approved." : ""}`,
		path: getReviewOverviewPath(newsletter._id),
		cooldownMinutes: 0,
		isReview: true,
	});
	return { ok: true, ...(paused > 0 && { paused }) };
}
