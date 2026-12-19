import "server-only";
import { enterNewSubscriber } from "@/lib/automations";
import { getAppUrl, isSendingEnabled } from "@/lib/config";
import { connectDb } from "@/lib/db";
import { isRateLimited } from "@/lib/rate-limit";
import { isSenderReviewOn, loadSenderReview, reviewBeforeSignupEmails } from "@/lib/sender-review";
import { SENDER_PENDING_STATUSES } from "@/lib/sender-review-codes";
import { countSignupEmailsLeft, publishJob, queueConfirmationEmail, queueWelcomeEmail } from "@/lib/sending";
import { isRecentSignup } from "@/lib/sending-rules";
import { siteExtensions } from "@/lib/site-extensions";
import { isObjectIdString } from "@/lib/validation";
import Account from "@/models/Account";
import Contact from "@/models/Contact";
import Newsletter from "@/models/Newsletter";

// Welcome and confirmation emails while MailCheap Cloud's review of who sends a newsletter hasn't passed it
// (lib/sender-review.js). People who signed up themselves, on a form Vercel BotID checked (lib/bot-check.js) or by
// confirming their address, get theirs at once. Those added through the API, MCP or by hand wait until it passes, as
// nothing proves they asked, and a newsletter never reviewed is reviewed first. A rejected newsletter sends none.
// What waits goes out once it passes, within its signup caps (lib/sending.js). A newsletter whose form signups' emails
// bounced a lot holds the next ones too, until an admin decides (lib/signup-bounces.js), and so does one whose
// confirmation emails almost nobody confirms, whose confirmation emails to contacts added through the API also go a few an
// hour until enough were judged (lib/confirmation-rates.js).

export const SIGNUP_RELEASE_PATH = "/api/jobs/release-signups";
// What one run of the job sends at most, within the newsletter's 10-minute cap; the rest wait for its next run.
const RELEASED_PER_RUN = 200;
const NEXT_RUN_SECONDS = 10 * 60;
// Once the day's confirmation emails are used up: the cap's window slides, so an hour later some room is back.
const NEXT_DAY_RUN_SECONDS = 60 * 60;
// Signups of the same minute share one run of the job, scheduled by the minute's first for after it ends.
const SCHEDULE_MINUTE_MS = 60_000;
const SCHEDULED = { name: "signup-release", limit: 1, window: "2 m" };
// What queueing a confirmation email answers when it waits rather than being skipped (lib/confirmation-rates.js).
const WAITING_SKIPS = new Set(["held", "paced"]);

function waitingFilter(newsletter) {
	return { accountId: newsletter.accountId, newsletterId: newsletter._id, signupHeldAt: { $exists: true } };
}

// How a signup email goes: now ("send"), once the review passes the newsletter ("wait"), or once a review that never ran,
// or couldn't run yet, has had its look ("check"). isVerified: the person signed up themselves. hasPassed: nothing holds
// the newsletter's signup emails back, so any that waited can go.
export async function readSignupGate({ newsletter, isVerified = false }) {
	if (!siteExtensions.senderReview) return { gate: "send", hasPassed: true };
	const stored = await loadSenderReview(newsletter);
	if (stored?.status === "rejected") return { gate: "wait", hasPassed: false };
	if (stored && stored.status !== "checking") {
		const isPending = SENDER_PENDING_STATUSES.has(stored.status);
		return { gate: isPending && !isVerified ? "wait" : "send", hasPassed: !isPending };
	}
	if (!(await isSenderReviewOn())) return { gate: "send", hasPassed: true };
	return { gate: isVerified ? "send" : "check", hasPassed: false };
}

// The welcome or confirmation email (kind) a signup made due, now or once the newsletter's review passes it: the way every
// signup reaches them. { held } when it waits. A welcome email is someone joining: the automations it starts take them
// in at once, and their own job waits for the review (lib/automations.js).
export async function queueSignupEmail({ newsletter, contact, kind, isVerified = false }) {
	await connectDb();
	if (kind === "welcome") {
		await enterNewSubscriber({ newsletter, contact }).catch((error) =>
			console.error(`[automations] ${contact._id} couldn't enter the newsletter's automations:`, error.message)
		);
	}
	// A confirmed address can't be one a bot made up.
	if (isRecentSignup(contact) && !contact.confirmedAt && (await isHeldForBounces(newsletter))) {
		await Contact.updateOne({ accountId: newsletter.accountId, _id: contact._id }, { $set: { signupHeldAt: new Date() } });
		return { held: "bounces" };
	}
	const { gate, hasPassed } = await readSignupGate({ newsletter, isVerified });
	if (gate === "send") {
		const result = await (kind === "confirmation" ? queueConfirmationEmail : queueWelcomeEmail)({ newsletter, contact });
		// A confirmation email that waits for a person, or for the hour's others to the API's contacts to be judged
		// (lib/confirmation-rates.js).
		if (WAITING_SKIPS.has(result?.skipped)) {
			await Contact.updateOne({ accountId: newsletter.accountId, _id: contact._id }, { $set: { signupHeldAt: new Date() } });
			if (result.skipped === "paced") await scheduleSignupRelease(newsletter, { delaySeconds: NEXT_RUN_SECONDS, isShared: true });
			return { held: result.skipped };
		}
		// Some may still wait from before it passed, signed up while its review ran.
		if (hasPassed && (await Contact.exists(waitingFilter(newsletter)))) await scheduleSignupRelease(newsletter, { isShared: true });
		return result;
	}
	await Contact.updateOne({ accountId: newsletter.accountId, _id: contact._id }, { $set: { signupHeldAt: new Date() } });
	if (gate === "check") await scheduleSignupRelease(newsletter, { isShared: true });
	return { held: gate };
}

export async function isHeldForBounces(newsletter) {
	return Boolean(await Newsletter.exists({ accountId: newsletter.accountId, _id: newsletter._id, "signupHold.at": { $ne: null } }));
}

// What waited goes out now that an admin approved the newsletter (lib/sender-review-decisions.js), or let its form
// signups' emails go on (lib/signup-bounces.js).
export async function releaseWaitingSignups(newsletter) {
	if (!(await Contact.exists(waitingFilter(newsletter)))) return false;
	return scheduleSignupRelease(newsletter);
}

// What waited goes out once the account's plan starts (lib/billing.js), like the signups that waited for a first plan
// that never started (lib/legacy-pending-plans.js): each newsletter's within its caps and once its review passes it. How
// many newsletters had some.
export async function releaseAccountSignups(accountId) {
	const newsletterIds = await Contact.distinct("newsletterId", { accountId, signupHeldAt: { $exists: true } });
	for (const _id of newsletterIds) await scheduleSignupRelease({ accountId, _id });
	return newsletterIds.length;
}

// The job that sends what waited (releaseSignupEmails), for one newsletter: QStash runs them one at a time, so a review
// that never ran runs once. delaySeconds: how long from now. isShared: from a signup, which shares the run of its minute,
// delaySeconds after it ends.
export async function scheduleSignupRelease(newsletter, { delaySeconds = 0, isShared = false } = {}) {
	const now = Date.now();
	let notBefore = Math.floor(now / 1000) + delaySeconds;
	if (isShared) {
		const minute = Math.floor(now / SCHEDULE_MINUTE_MS);
		if (await isRateLimited({ ...SCHEDULED, key: `${newsletter._id}:${minute}:${delaySeconds}` })) return false;
		notBefore = Math.ceil(((minute + 1) * SCHEDULE_MINUTE_MS) / 1000) + 5 + delaySeconds;
	}
	await publishJob({
		url: `${getAppUrl()}${SIGNUP_RELEASE_PATH}`,
		body: { accountId: String(newsletter.accountId), newsletterId: String(newsletter._id) },
		notBefore,
		flowControl: { key: `signups-${newsletter._id}`, parallelism: 1 },
	});
	return true;
}

// Once the newsletter passes its review, what waited goes out, the oldest first, within its 10-minute cap and its day's
// confirmation emails; a run that leaves some comes back for them. A review that never ran runs first. Nothing goes while
// it waits for a person or after a rejection: an approval schedules this again.
export async function releaseSignupEmails({ accountId, newsletterId }) {
	if (!isObjectIdString(String(accountId)) || !isObjectIdString(String(newsletterId))) return { skipped: "invalid job" };
	await connectDb();
	const newsletter = await Newsletter.findOne({ accountId, _id: newsletterId }).select("+senderReview").lean();
	if (!newsletter) return { skipped: "newsletter not found" };
	const waiting = waitingFilter(newsletter);
	if (!(await Contact.exists(waiting))) return { released: 0, isWaiting: false };
	// An admin's decision schedules this again.
	if (newsletter.signupHold?.at) return { released: 0, isWaiting: true, held: newsletter.signupHold.reason ?? "bounces" };
	if (!isSendingEnabled()) {
		await scheduleSignupRelease(newsletter, { delaySeconds: NEXT_RUN_SECONDS });
		return { skipped: "sending is off", isWaiting: true };
	}

	let status = newsletter.senderReview?.status ?? null;
	const isReviewOn = await isSenderReviewOn();
	if ((!status || status === "checking") && isReviewOn) {
		const account = await Account.findById(newsletter.accountId).lean();
		status = await reviewBeforeSignupEmails({ account, newsletter });
	}
	if (status === "rejected" || SENDER_PENDING_STATUSES.has(status)) return { released: 0, isWaiting: true, review: status };
	// The review couldn't run yet: it's asked again a little later, until it does or gives up and lets them go.
	if (status === "checking" && isReviewOn) {
		await scheduleSignupRelease(newsletter, { delaySeconds: NEXT_RUN_SECONDS });
		return { released: 0, isWaiting: true, review: status };
	}

	// An account that can't send them (blocked, or without a plan) leaves them waiting for the next signup or approval.
	const { room, problem } = await countSignupEmailsLeft(newsletter);
	if (problem) return { skipped: problem, isWaiting: true };
	const contacts = room > 0 ? await Contact.find(waiting).sort({ signupHeldAt: 1, _id: 1 }).limit(Math.min(room, RELEASED_PER_RUN)).lean() : [];
	let released = 0;
	let delaySeconds = NEXT_RUN_SECONDS;
	for (const contact of contacts) {
		const claimed = await Contact.findOneAndUpdate({ ...waiting, _id: contact._id }, { $unset: { signupHeldAt: 1 } }, { returnDocument: "after" }).lean();
		if (!claimed) continue;
		const queue = { pending: queueConfirmationEmail, active: queueWelcomeEmail }[claimed.status];
		if (!queue) continue;
		const result = await queue({ newsletter, contact: claimed });
		if (result?.skipped === "rate limited" || result?.skipped === "daily cap" || WAITING_SKIPS.has(result?.skipped)) {
			await Contact.updateOne({ accountId: newsletter.accountId, _id: claimed._id }, { $set: { signupHeldAt: contact.signupHeldAt } });
			if (result.skipped === "daily cap") delaySeconds = NEXT_DAY_RUN_SECONDS;
			// An admin's decision schedules it again.
			if (result.skipped === "held") return { released, isWaiting: true, held: "confirmations" };
			break;
		}
		if (!result?.skipped) released += 1;
	}
	const isWaiting = Boolean(await Contact.exists(waiting));
	if (isWaiting) await scheduleSignupRelease(newsletter, { delaySeconds });
	return { released, isWaiting };
}
