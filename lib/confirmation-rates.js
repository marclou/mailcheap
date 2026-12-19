import "server-only";
import { sendAlert } from "@/lib/alerts";
import { LIMITS, isCloud } from "@/lib/config";
import { connectDb } from "@/lib/db";
import { formatNumber } from "@/lib/format";
import { PROVIDER_LABELS } from "@/lib/providers";
import { isRateLimited } from "@/lib/rate-limit";
import { REVIEW_REPLY } from "@/lib/review-reply";
import Contact from "@/models/Contact";
import Message from "@/models/Message";
import Newsletter from "@/models/Newsletter";

// How many people a newsletter's confirmation emails get to confirm (LIMITS.confirmationRates), apart for contacts added
// through the API or MCP ("api") and form signups ("form", formSignupAt, lib/signups.js). Someone who never asked almost
// never confirms, bounces little and draws no complaint Gmail reports: an app's users or a bought list added one by one,
// or strangers' addresses a bot types into a form, stay under every cap otherwise. Only on MailCheap Cloud, like the hold
// after form signups' bounces (lib/signup-bounces.js), which this shares: an admin's decision ends either.

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const FROM = ["api", "form"];

export function isApiSignup(contact) {
	return !contact?.formSignupAt;
}

// What one group's counts say: "low" with the part under minRate (provider null for all of them), "unproven" while too
// few were counted, else "ok". "Other" mixes every smaller provider, so only the named ones are judged on their own.
export function judgeConfirmations({ sent = 0, confirmed = 0, providers = [] } = {}) {
	const { minSent, minRate } = LIMITS.confirmationRates;
	const parts = [{ provider: null, sent, confirmed }, ...providers.filter(({ provider }) => provider && provider !== "other")];
	const low = parts.find((part) => part.sent >= minSent && part.confirmed / part.sent < minRate);
	if (low) return { level: "low", provider: low.provider, sent: low.sent, confirmed: low.confirmed };
	return { level: sent >= minSent ? "ok" : "unproven" };
}

function addTo(group, provider, isConfirmed) {
	const part = group.providers.find((entry) => entry.provider === provider) ?? group.providers[group.providers.push({ provider, sent: 0, confirmed: 0 }) - 1];
	for (const counted of [group, part]) {
		counted.sent += 1;
		counted.confirmed += isConfirmed ? 1 : 0;
	}
}

// The people the newsletter's last judged confirmation emails went to, each once by their latest, old enough to have
// confirmed and sent since an admin's last decision on its signup emails: by group and inbox provider. A deleted contact
// counts as unconfirmed, so deleting those who didn't confirm doesn't hide them.
export async function countConfirmations(newsletter, now = new Date()) {
	const { days, judgeAfterHours, judged } = LIMITS.confirmationRates;
	const weekAgo = new Date(now.getTime() - days * DAY_MS);
	const since = newsletter.signupHoldEndedAt > weekAgo ? newsletter.signupHoldEndedAt : weekAgo;
	const messages = await Message.find({
		accountId: newsletter.accountId,
		newsletterId: newsletter._id,
		kind: "confirmation",
		sentAt: { $gte: since, $lte: new Date(now.getTime() - judgeAfterHours * 60 * MINUTE_MS) },
	})
		.sort({ sentAt: -1 })
		.limit(judged)
		.select({ contactId: 1, provider: 1, recentSignup: 1 })
		.lean();
	const contacts = await Contact.find({ accountId: newsletter.accountId, _id: { $in: messages.map(({ contactId }) => contactId).filter(Boolean) } })
		.select({ confirmedAt: 1, formSignupAt: 1 })
		.lean();
	const byId = new Map(contacts.map((contact) => [String(contact._id), contact]));
	const counts = { at: now, ...Object.fromEntries(FROM.map((from) => [from, { sent: 0, confirmed: 0, providers: [] }])) };
	const seen = new Set();
	for (const { contactId, provider, recentSignup } of messages) {
		if (seen.has(String(contactId))) continue;
		seen.add(String(contactId));
		const contact = byId.get(String(contactId));
		const isForm = contact ? !isApiSignup(contact) : Boolean(recentSignup);
		addTo(counts[isForm ? "form" : "api"], provider ?? "other", Boolean(contact?.confirmedAt));
	}
	for (const from of FROM) counts[from].providers.sort((a, b) => b.sent - a.sent || a.provider.localeCompare(b.provider));
	return counts;
}

// Before a confirmation email: "held" when it waits for a person, as its group's confirmations are too few or, for a form
// signup, while anything holds the newsletter's signup emails; "paced" for a contact added through the API past the hour's
// share while too few of theirs were judged; else null. The count runs once every checkMinutes at most, by whichever
// email claims it; the others read the last one. isTrusted: an admin trusts the account's sending
// (lib/account-state.js isTrustedAccount).
export async function checkConfirmationRates({ newsletter, contact, isTrusted = false }, now = new Date()) {
	if (!isCloud() || isTrusted) return null;
	await connectDb();
	const from = isApiSignup(contact) ? "api" : "form";
	const filter = { accountId: newsletter.accountId, _id: newsletter._id };
	const stored = await Newsletter.findOne(filter)
		.select({ accountId: 1, name: 1, slug: 1, signupHold: 1, signupHoldEndedAt: 1, confirmationRates: 1 })
		.lean();
	if (!stored) return null;
	// A hold after form signups' bounces, or their confirmations, leaves what the API adds alone.
	const hold = stored.signupHold;
	if (hold?.at && (from === "form" || (hold.reason === "confirmations" && hold.from !== "form"))) return "held";

	let counts = stored.confirmationRates;
	const staleBefore = new Date(now.getTime() - LIMITS.confirmationRates.checkMinutes * MINUTE_MS);
	const { modifiedCount } = await Newsletter.updateOne(
		{ ...filter, $or: [{ "confirmationRates.at": { $lt: staleBefore } }, { "confirmationRates.at": null }] },
		{ $set: { "confirmationRates.at": now } }
	);
	if (modifiedCount > 0) {
		counts = await countConfirmations(stored, now);
		await Newsletter.updateOne(filter, { $set: { confirmationRates: counts } });
	}
	const verdicts = Object.fromEntries(FROM.map((group) => [group, judgeConfirmations(counts?.[group])]));
	const low = FROM.find((group) => verdicts[group].level === "low");
	if (low) {
		await holdForConfirmations(stored, low, verdicts[low], now);
		if (from === "form" || low === "api") return "held";
	}
	if (from !== "api" || verdicts.api.level !== "unproven") return null;
	const share = { name: "api-confirmations-unjudged", limit: LIMITS.confirmationRates.minSent, window: "1 h", key: String(newsletter._id) };
	return (await isRateLimited(share)) ? "paced" : null;
}

// "Only 3 of the last 120 people added through the API at Gmail confirmed their subscription".
export function describeConfirmations({ from, provider, sent, confirmed }, { isOwner = false } = {}) {
	const who = from === "form" ? `people who signed up on ${isOwner ? "your" : "its"} forms` : `people ${isOwner ? "you added" : "added"} through the API`;
	const where = provider ? ` at ${PROVIDER_LABELS[provider] ?? provider}` : "";
	return `${formatNumber(confirmed)} of the last ${formatNumber(sent)} ${who}${where} confirmed their subscription`;
}

async function holdForConfirmations(newsletter, from, verdict, now) {
	const hold = { at: now, reason: "confirmations", from, sent: verdict.sent, confirmed: verdict.confirmed, ...(verdict.provider && { provider: verdict.provider }) };
	const { modifiedCount } = await Newsletter.updateOne(
		{ accountId: newsletter.accountId, _id: newsletter._id, "signupHold.at": null },
		{ $set: { signupHold: hold } }
	);
	if (!modifiedCount) return;
	const looksLike =
		from === "form" ? "what a bot signing up strangers' addresses on a form looks like" : `what a list that didn't sign up for ${newsletter.name} looks like`;
	await sendAlert({
		accountId: newsletter.accountId,
		key: `signup-emails-held:${newsletter.slug}`,
		title: "Signup emails in review",
		detail: `Only ${describeConfirmations(hold, { isOwner: true })}, which is ${looksLike}. New contacts are still added, and their confirmation emails wait until a person at MailCheap takes a look. ${REVIEW_REPLY}.`,
		path: "/",
		isUrgent: true,
	});
	await sendAlert({
		accountId: null,
		key: `confirmations-held:${newsletter._id}`,
		title: "Confirmation emails held: few confirm",
		detail: `Account ${newsletter.accountId}: only ${describeConfirmations(hold)}. Its next ${from === "form" ? "form signups'" : "confirmation"} emails wait for you.`,
		action:
			from === "form"
				? "Look at the addresses that wait on the newsletter's admin page: send their emails if people typed them, delete them if a script did."
				: "Look at where its contacts come from on the newsletter's admin page: send their emails if people asked for them, or don't if it's a list that never signed up.",
		path: `/admin/newsletters/${newsletter._id}`,
		cooldownMinutes: 60,
	});
}
