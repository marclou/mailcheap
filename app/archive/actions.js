"use server";

import { headers } from "next/headers";
import { after } from "next/server";
import { sendAlert } from "@/lib/alerts";
import { readBotCheck } from "@/lib/bot-check";
import { isSendingEnabled } from "@/lib/config";
import { cleanFirstName } from "@/lib/contact-fields";
import { getSignupProblem, upsertContact } from "@/lib/contacts";
import { readCountry } from "@/lib/countries";
import { connectDb } from "@/lib/db";
import { formatNumber } from "@/lib/format";
import { resolveArchiveHost } from "@/lib/host-routing";
import { getInbox } from "@/lib/inbox-links";
import { isFromPage } from "@/lib/link-pages";
import { findSignupNewsletterWithScale } from "@/lib/public-newsletters";
import { getClientIp, isRateLimited } from "@/lib/rate-limit";
import { MAX_FORM_AGE_MS, MIN_FILL_MS, createSubscribeToken, readSubscribeToken } from "@/lib/signup-form-token";
import { queueSignupEmail } from "@/lib/signup-holds";
import { readSignedAgent } from "@/lib/signed-agents";
import { confirmReturningSignup, getSignupInboxProblem, markFormSignup } from "@/lib/signups";
import { normalizeEmail } from "@/lib/validation";
import { readWebsiteFirstName } from "@/lib/website-signup";

const PER_IP = { name: "subscribe-ip", limit: 5, window: "10 m" };
// The form asks for a token each time someone starts filling it in, so a visitor asks for a few at most.
const TOKENS_PER_IP = { name: "subscribe-token-ip", limit: 60, window: "10 m" };
const PER_TOKEN = { name: "subscribe-token", limit: 1, window: "1 d" };
// Only alerts: refusing signups past a shared limit would let one flooder block every real signup.
// A flood from many IPs (list bombing) still needs a look: it fills the list with spam traps. Starter's: bigger plans
// multiply it (lib/plans.js getSignupScale), so a bigger list's viral moment isn't a flood.
const PER_NEWSLETTER = { name: "subscribe-newsletter", limit: 300, window: "10 m" };
const NOT_TAKING_SIGNUPS = "This newsletter is not taking signups";
const TOO_MANY = "Too many signups from your network. Try again in a few minutes.";
const RELOAD = "Couldn't sign you up. Reload the page and try again.";

// The token the form sends with its signup, asked for once someone starts filling it in (components/FormSubscribe.jsx):
// its page is cached, so the token can't come with it. wait: how long after it the form can send, as a person takes that
// long to type an address.
export async function startSubscribe(slug) {
	if (await isRateLimited({ ...TOKENS_PER_IP, key: getClientIp(await headers()) })) return { error: TOO_MANY };
	return { token: createSubscribeToken(String(slug ?? "").slice(0, 100)), wait: MIN_FILL_MS };
}

export async function subscribe(_state, formData) {
	// People never see this field; bots fill in every input they find.
	if (formData.get("website")) return { ok: true };

	const email = normalizeEmail(formData.get("email"));
	if (!email) return { error: "Enter a valid email" };

	// Before the rate limit, so a script doesn't use up the signups of the network it shares with readers. Browsers send the
	// page's origin with its form, and the form's token from when someone started filling it in.
	const requestHeaders = await headers();
	if (!isFromPage(requestHeaders)) return { error: RELOAD };
	const slug = String(formData.get("newsletter") ?? "");
	const formToken = readSubscribeToken(formData.get("token"), { slug });
	if (!formToken || formToken.age > MAX_FORM_AGE_MS) return { error: RELOAD };
	if (formToken.age < MIN_FILL_MS) return { error: "One second, then try again." };
	// The signature is for the newsletter's host. Off Vercel, where Host can be anything, BotID is off and the agent only
	// adds a confirmation.
	const agent = await readSignedAgent(requestHeaders, { authority: requestHeaders.get("host") });
	const bot = await readBotCheck("signup", { agent });
	if (bot.isBot) return { error: "Couldn't sign you up. Try again in a minute." };
	if (await isRateLimited({ ...PER_IP, key: getClientIp(requestHeaders) })) return { error: TOO_MANY };
	const emailProblem = await getSignupProblem(email);
	if (emailProblem) return { error: emailProblem };

	// A newsletter's website takes its own signups only, so a script on one can't sign people up to another.
	const site = await resolveArchiveHost(requestHeaders.get("host"));
	if (site.isArchiveHost && site.slug !== slug) return { error: NOT_TAKING_SIGNUPS };

	await connectDb();
	const found = await findSignupNewsletterWithScale({ slug, archiveEnabled: true });
	if (!found) return { error: NOT_TAKING_SIGNUPS };
	const { newsletter, signupScale } = found;
	// Only a form that showed the field can miss it: a page opened before its owner asked for names still signs people up.
	const asksFirstName = readWebsiteFirstName(newsletter);
	const firstName = asksFirstName === "off" ? "" : cleanFirstName(formData.get("firstName"));
	if (asksFirstName === "required" && !firstName && formData.has("firstName")) return { error: "Enter your first name" };

	const perNewsletter = { ...PER_NEWSLETTER, limit: PER_NEWSLETTER.limit * signupScale };
	if (await isRateLimited({ ...perNewsletter, key: newsletter.slug })) {
		after(() =>
			sendAlert({
				accountId: newsletter.accountId,
				key: `signup-flood:${newsletter.slug}`,
				title: "Website signup flood",
				detail: `Over ${formatNumber(perNewsletter.limit)} signups to ${newsletter.name} in 10 minutes. They still go through (${PER_IP.limit} per visitor per 10 minutes); check new contacts for junk.`,
				path: "/contacts",
			})
		);
	}
	// A typo doesn't use up the token, and two posts of the same token can't both get through.
	if (await isRateLimited({ ...PER_TOKEN, key: formToken.id })) return { error: RELOAD };
	const inboxProblem = await getSignupInboxProblem(email);
	if (inboxProblem) return { error: inboxProblem };

	const { contact: upserted, created } = await upsertContact({
		newsletter: agent ? await confirmReturningSignup(newsletter, email) : newsletter,
		email,
		source: "website",
		resubscribe: true,
		profile: { ...(firstName && { firstName }) },
		country: readCountry(requestHeaders),
	});
	const contact = created ? await markFormSignup(newsletter, upserted) : upserted;
	const isPending = contact.status === "pending";
	if (isSendingEnabled() && (isPending || (created && contact.status === "active"))) {
		after(() =>
			queueSignupEmail({ newsletter, contact, kind: isPending ? "confirmation" : "welcome", isVerified: bot.isVerified }).catch((error) =>
				console.error(`[subscribe] Signup email for ${contact._id} failed:`, error.message)
			)
		);
	}
	if (!isPending) return { ok: true };
	return { ok: true, pending: true, email, inbox: getInbox({ email, fromEmail: newsletter.fromEmail }) };
}
