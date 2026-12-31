import "server-only";
import { createHmac } from "node:crypto";
import { after } from "next/server";
import { getAppSecret, isSendingEnabled } from "@/lib/config";
import { upsertContact } from "@/lib/contacts";
import { getCanonicalEmail } from "@/lib/email-aliases";
import { getInbox } from "@/lib/inbox-links";
import { isRateLimited } from "@/lib/rate-limit";
import { SIGNUP_FORM_RATE_LIMITS } from "@/lib/signup-form";
import { queueSignupEmail } from "@/lib/signup-holds";
import Contact from "@/models/Contact";
import SignupInboxLimit from "@/models/SignupInboxLimit";

const RETURNING_STATUSES = ["unsubscribed", "dormant"];
const DAY_MS = 24 * 60 * 60 * 1000;
const INBOX_LIMIT_MESSAGE = "This address signed up too many times today. Try again tomorrow.";

export async function getSignupInboxProblem(email) {
	const { perEmail } = SIGNUP_FORM_RATE_LIMITS;
	const key = createHmac("sha256", getAppSecret()).update(`embed-email:${getCanonicalEmail(email)}`).digest("base64url").slice(0, 32);
	// Keep the embed form's existing counters and stop repeat requests before they reach MongoDB.
	if (await isRateLimited({ ...perEmail, key })) return INBOX_LIMIT_MESSAGE;

	// MongoDB enforces one rolling window across servers even when Redis is unavailable.
	const now = new Date();
	const since = new Date(now.getTime() - DAY_MS);
	const recent = { $filter: { input: { $ifNull: ["$signups", []] }, as: "at", cond: { $gt: ["$$at", since] } } };
	const hasRoom = { $lt: [{ $size: "$signups" }, perEmail.limit] };
	const nextSignups = { $cond: [hasRoom, { $concatArrays: ["$signups", [now]] }, "$signups"] };
	const before = await SignupInboxLimit.findOneAndUpdate(
		{ _id: key },
		[
			{ $set: { signups: recent } },
			{ $set: { signups: nextSignups, expiresAt: new Date(now.getTime() + DAY_MS) } },
		],
		{ upsert: true, updatePipeline: true, returnDocument: "before", projection: { signups: 1 } }
	).lean();
	const used = (before?.signups ?? []).filter((at) => at > since).length;
	return used >= perEmail.limit ? INBOX_LIMIT_MESSAGE : null;
}

// The newsletter a signup from someone who unsubscribed or went dormant goes to: one that asks them to confirm by email,
// even where new signups join at once, when the form doesn't say a person typed their own address.
export async function confirmReturningSignup(newsletter, email) {
	if (newsletter.requireConfirmation) return newsletter;
	const { accountId, _id: newsletterId } = newsletter;
	const isReturning = await Contact.exists({ accountId, newsletterId, email, status: { $in: RETURNING_STATUSES } });
	return isReturning ? { ...newsletter, requireConfirmation: true } : newsletter;
}

// A signup from a form: the contact, then its confirmation or welcome email once the response is out. confirmReturning:
// confirmReturningSignup, for forms on other sites, which a script can fill in with a stranger's address. sourceDomain and sourceFormId: the site
// the form was on, and which form.
// firstName: cleaned already; a contact who had one keeps theirs. tags: cleaned already, added to theirs. country: the visitor's (lib/countries.js). isVerified:
// Vercel BotID said a person sent the form, so its email goes out while the newsletter waits for its review
// (lib/signup-holds.js).
export async function addSignup({
	newsletter,
	email,
	source,
	sourceDomain = null,
	sourceFormId = null,
	firstName = "",
	tags = [],
	country = null,
	confirmReturning = false,
	isVerified = false,
}) {
	const { contact: upserted, created } = await upsertContact({
		newsletter: confirmReturning ? await confirmReturningSignup(newsletter, email) : newsletter,
		email,
		source,
		resubscribe: true,
		profile: { ...(firstName && { firstName }), ...(tags.length > 0 && { tags }) },
		country,
	});
	const contact = created ? await markFormSignup(newsletter, upserted, { sourceDomain, sourceFormId }) : upserted;

	const isPending = contact.status === "pending";
	if (isSendingEnabled() && (isPending || (created && contact.status === "active"))) {
		after(() =>
			queueSignupEmail({ newsletter, contact, kind: isPending ? "confirmation" : "welcome", isVerified }).catch((error) =>
				console.error(`[signup] Signup email for ${contact._id} failed:`, error.message)
			)
		);
	}
	return { isPending, inbox: isPending ? getInbox({ email, fromEmail: newsletter.fromEmail }) : null };
}

// A contact a form just created, which a script can fill in with any address: a recent form signup for LIMITS.signupDays,
// whose complaints and spam traps only pause its send. The API and imports never set it: what they add is the account's
// own doing. sourceDomain and sourceFormId: the site the form was on, and which form.
export async function markFormSignup(newsletter, contact, { sourceDomain = null, sourceFormId = null } = {}) {
	const formSignupAt = new Date();
	await Contact.updateOne(
		{ accountId: newsletter.accountId, _id: contact._id },
		{ $set: { formSignupAt, ...(sourceDomain && { sourceDomain }), ...(sourceFormId && { sourceFormId }) } }
	);
	return { ...contact, formSignupAt };
}
