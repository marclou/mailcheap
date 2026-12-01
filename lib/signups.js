import "server-only";
import { after } from "next/server";
import { isSendingEnabled } from "@/lib/config";
import { upsertContact } from "@/lib/contacts";
import { getInbox } from "@/lib/inbox-links";
import { queueSignupEmail } from "@/lib/signup-holds";
import Contact from "@/models/Contact";

const RETURNING_STATUSES = ["unsubscribed", "dormant"];

// A signup from a form: the contact, then its confirmation or welcome email once the response is out. confirmReturning:
// someone who unsubscribed or went dormant confirms by email before they're back, even where new signups join at once,
// for forms on other sites, which a script can fill in with a stranger's address. sourceDomain and sourceFormId: the site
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
	const { accountId } = newsletter;
	const isReturning =
		confirmReturning &&
		!newsletter.requireConfirmation &&
		Boolean(await Contact.exists({ accountId, newsletterId: newsletter._id, email, status: { $in: RETURNING_STATUSES } }));
	const { contact: upserted, created } = await upsertContact({
		newsletter: isReturning ? { ...newsletter, requireConfirmation: true } : newsletter,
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
