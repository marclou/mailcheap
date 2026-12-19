import { normalizeEmail } from "./validation.js";

export const APP_NAME = "MailCheap";
export const MIN_SECRET_LENGTH = 32;
export const SUPPORT_EMAIL = "hello@mailcheap.ai";
// MailCheap Cloud's own emails go out from a subdomain, so their sending reputation stays apart from mailcheap.ai's.
const CLOUD_SENDER = "hello@r.mailcheap.ai";

// MailCheap Cloud (mailcheap.ai) is this same code with MAILCHEAP_CLOUD=true: billing, the public site and its
// branding. Anything else is a self-hosted server: no billing, and only the allowlist signs in.
export function isCloud(env = process.env) {
	return env.MAILCHEAP_CLOUD === "true";
}

// Without them the cloud couldn't bill, its own emails (sign-in codes, alerts) would have no way out, and every issue and
// new sender would go out unchecked (lib/content-review.js getReviewApiKey). A list names keys that each do.
const CLOUD_REQUIRED = ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "RESEND_API_KEY", ["OPENAI_MODERATION_API_KEY", "OPENAI_API_KEY"]];

// BETTER_AUTH_SECRET signs sessions and, through keys derived from it, every link in sent emails, and
// SUPPRESSION_HASH_KEY keys the never-email list every account shares, so a short one keeps the server from starting.
export function getConfigProblems(env = process.env) {
	const problems = [];
	for (const name of ["BETTER_AUTH_SECRET", "SUPPRESSION_HASH_KEY"]) {
		if ((env[name] ?? "").length >= MIN_SECRET_LENGTH) continue;
		problems.push(`${name} must be at least ${MIN_SECRET_LENGTH} characters (generate one with: openssl rand -base64 48).`);
	}
	const missing = isCloud(env)
		? CLOUD_REQUIRED.map((names) => [names].flat()).filter((names) => names.every((name) => !String(env[name] ?? "").trim()))
		: [];
	if (missing.length > 0) {
		const names = missing.map(([name, ...others]) => (others.length ? `${name} (or ${others.join(", ")})` : name));
		problems.push(
			`MAILCHEAP_CLOUD is true, so ${names.join(", ")} ${missing.length === 1 ? "has" : "have"} to be set: the cloud bills through Stripe, sends its own emails through Resend and checks issues and who sends them through OpenAI.`
		);
	}
	return problems;
}

// Rotating it signs everyone out, breaks the unsubscribe, confirmation and tracking links in sent emails, forgets
// which deleted contacts had unsubscribed (lib/contacts.js), and changes the TXT record of website domains still
// being set up (lib/website-domain-rules.js).
export function getAppSecret() {
	const secret = process.env.BETTER_AUTH_SECRET;
	if (!secret) throw new Error("BETTER_AUTH_SECRET is required to sign sessions and links");
	return secret;
}

// Its own secret, never BETTER_AUTH_SECRET. Changing it forgets the never-email list (lib/global-suppressions.js).
export function getSuppressionHashKey() {
	const key = process.env.SUPPRESSION_HASH_KEY;
	if (!key) throw new Error("SUPPRESSION_HASH_KEY is required to hash the never-email list");
	return key;
}

// From address of MailCheap's own emails (sign-in codes, alerts). A self-hosted server has no default: its
// EMAIL_FROM has to be on a domain its Resend account or email provider verified.
export function getEmailFrom(env = process.env) {
	const from = String(env.EMAIL_FROM ?? "").trim();
	if (from) return from;
	return isCloud(env) ? `${APP_NAME} <${CLOUD_SENDER}>` : null;
}

// Replies to MailCheap Cloud's own emails reach support; a self-hosted server leaves them to EMAIL_FROM.
export function getEmailReplyTo(env = process.env) {
	return isCloud(env) ? SUPPORT_EMAIL : null;
}

// Replies to the emails telling an owner they can't send and only an admin can change it (lib/alerts.js isUrgent) go
// to URGENT_REPLY_TO, an admin's own inbox. One that isn't an address would make those emails fail: the usual one then.
export function getUrgentReplyTo(env = process.env) {
	const address = String(env.URGENT_REPLY_TO ?? "").trim();
	return isReplyAddress(address) ? address : getEmailReplyTo(env);
}

// Replies to the emails of a newsletter's review while it waits for a person, in review or with questions to answer
// (lib/sender-review.js, lib/alerts.js isReview), go to REVIEW_REPLY_TO, the inbox of whoever reviews. Else the urgent
// emails' address, as before it was set.
export function getReviewReplyTo(env = process.env) {
	const address = String(env.REVIEW_REPLY_TO ?? "").trim();
	return isReplyAddress(address) ? address : getUrgentReplyTo(env);
}

function isReplyAddress(address) {
	return /^[^\s@<>",]+@[^\s@<>",]+\.[^\s@<>",]+$/.test(address);
}

function readList(value) {
	return String(value ?? "")
		.split(",")
		.map((item) => item.trim().toLowerCase())
		.filter(Boolean);
}

export function getAdminEmails(env = process.env) {
	return readList(env.ADMIN_EMAILS);
}

// Where the admins' alerts are emailed (lib/alerts.js): ADMIN_ALERT_EMAILS, an inbox they read, which needn't be the
// address they sign in with. What isn't an address is left out, and without one, ADMIN_EMAILS get them.
export function getAdminAlertEmails(env = process.env) {
	const listed = readList(env.ADMIN_ALERT_EMAILS).map(normalizeEmail).filter(Boolean);
	return listed.length > 0 ? listed : getAdminEmails(env);
}

// The demo account that the reviewers of ChatGPT's and Claude's app directories sign in to: REVIEW_SIGNIN_EMAIL's sign-in
// code is always REVIEW_SIGNIN_CODE, 6 digits, and no email goes out for it. Both set, or neither. The code is checked like
// any other, 3 tries each within the sign-in form's limits, and the address gets 20 wrong tries a month at most
// (app/signin/actions.js). Never an admin's address.
export function getReviewSignin(env = process.env) {
	const email = normalizeEmail(env.REVIEW_SIGNIN_EMAIL);
	const code = String(env.REVIEW_SIGNIN_CODE ?? "").trim();
	if (!email || !/^\d{6}$/.test(code) || getAdminEmails(env).includes(email)) return null;
	return { email, code };
}

// Who signs in to a self-hosted server: ALLOWED_EMAILS (addresses, and @example.com for a whole domain) and
// ADMIN_EMAILS. Nobody else, so with both empty nobody does. MailCheap Cloud takes anyone.
export function isEmailAllowed(email, env = process.env) {
	if (isCloud(env)) return true;
	const address = String(email ?? "").trim().toLowerCase();
	const at = address.lastIndexOf("@");
	if (at < 1 || at === address.length - 1) return false;
	const domain = address.slice(at);
	return [...readList(env.ALLOWED_EMAILS), ...getAdminEmails(env)].some((entry) => entry === address || entry === domain);
}

export function isSendingEnabled() {
	return process.env.SENDING_ENABLED === "true";
}

export const EMAIL_PROVIDER_IDS = ["postshiba", "ses"];

// Customer emails go through PostShiba once its key is set, else Amazon SES. EMAIL_PROVIDER picks one
// explicitly; anything else is null, and sending refuses to guess.
export function getEmailProviderId(env = process.env) {
	const id = String(env.EMAIL_PROVIDER ?? "").trim().toLowerCase();
	if (!id) return env.POSTSHIBA_API_KEY ? "postshiba" : "ses";
	return EMAIL_PROVIDER_IDS.includes(id) ? id : null;
}

// On Vercel, the project's production domain stands in until APP_URL is set.
export function getAppUrl() {
	const vercelUrl = process.env.VERCEL_PROJECT_PRODUCTION_URL;
	return (process.env.APP_URL || (vercelUrl ? `https://${vercelUrl}` : "http://localhost:3000")).replace(/\/$/, "");
}

export function getAppHost() {
	return new URL(getAppUrl()).host.toLowerCase();
}

// Customers without their own domain send from hello@<slug>.<shared domain>, a subdomain in their own tenant,
// and get <slug>.<shared domain> for their archive and links. Unset, newsletters send from a domain of their
// own, and links and archives stay on APP_URL until a website domain goes live.
export function getSharedDomain() {
	return String(process.env.SHARED_DOMAIN ?? "").trim().toLowerCase() || null;
}

// The domain Google Postmaster Tools reads: one that DKIM-signs every customer email. MailCheap Cloud's shared domain,
// mailcheap.ai, is PostShiba's primary domain, which co-signs every one, own domains included.
export function getPostmasterDomain(env = process.env) {
	return String(env.POSTMASTER_DOMAIN || env.SHARED_DOMAIN || "").trim().toLowerCase() || null;
}

// What a newsletter's website domain points at with a CNAME. Unset, the server doesn't put websites on customers'
// domains.
export function getArchiveCnameTarget() {
	return String(process.env.ARCHIVE_CNAME_TARGET ?? "").trim().toLowerCase() || null;
}

// The SES account's rate, shared by every customer and every kind of email: a new production account
// starts at 14 emails/s. Each email costs about 9 database operations.
function readSendRate() {
	const rate = Number.parseInt(process.env.SEND_RATE_PER_SECOND, 10);
	return Number.isInteger(rate) && rate >= 1 && rate <= 1000 ? rate : 14;
}

// Hard bounces, spam complaints and inboxes refusing emails as spam (lib/email-event-rules.js) out of emails sent
// (lib/rate-levels.js), each level with a minimum count so one complaint or a few bounces never stop anything. pause: a
// campaign pauses and its owner is warned. block: clear abuse, the whole account stops until an admin unblocks it; 0.3%
// is Gmail's spam rate line, 5% where SES reviews. A list its readers signed up for gets nearly no refusals: they come
// from lists that weren't asked, and inboxes refuse them before anyone can complain. Refusals pause a send and alert the
// admins, and never block: Gmail could refuse every sender at once if it turned on MailCheap's shared IPs or domain.
// hold: far over the pause level, refusals hold the send for an admin's look instead of its owner's resume. Unsubscribes
// only pause: readers leave lists they asked for too, but one in 50 leaving a send is a list that didn't expect it.
export const LIMITS = {
	pause: {
		bounceRate: 0.025,
		minBounces: 5,
		complaintRate: 0.0008,
		minComplaints: 2,
		refusalRate: 0.02,
		minRefusals: 10,
		unsubscribeRate: 0.02,
		minUnsubscribes: 20,
	},
	hold: { refusalRate: 0.05, minRefusals: 25 },
	block: { bounceRate: 0.05, minBounces: 10, complaintRate: 0.003, minComplaints: 3 },
	maxEmailBytes: 100_000,
	get sendRatePerSecond() {
		return readSendRate();
	},
	// Each newsletter's, on Starter: bigger plans multiply them (lib/plans.js getSignupScale). The day's cap on confirmation
	// emails bounds what a script typing strangers' addresses gets them, however slowly it goes.
	welcomeEmailsPer10Minutes: 100,
	confirmationEmailsPerDay: 1_000,
	// A form on someone's site takes any address a script types in: complaints, spam traps and bounced welcome and
	// confirmation emails from contacts who signed up through one in the last signupDays only pause, so strangers signed up
	// by a script can't get a sender blocked.
	signupDays: 3,
	// Those bounces still cost every sender's reputation: once a newsletter's welcome and confirmation emails to its form
	// signups bounce this much over the last hours, the next ones wait for a person at MailCheap (lib/signup-bounces.js).
	signupBounces: { hours: 24, minBounces: 5, rate: 0.2 },
	// People who never asked almost never confirm, while Gmail quietly learns to file the sender as spam. A newsletter's last
	// `judged` confirmation emails, judgeAfterHours old and within `days`, are counted every checkMinutes, each person once,
	// apart for contacts added through the API and form signups (lib/confirmation-rates.js). Under minRate of minSent people
	// or more confirmed, overall or at one inbox provider, the next ones wait for a person at MailCheap; until minSent were
	// counted, those to contacts added through the API go out minSent an hour at most. From the first two months: lists
	// people asked for confirmed at 39 to 100%, lists they didn't at 0 to 12%; people added through the API took longer to
	// confirm than form signups, 45% of them within the hour against 87%, and 62% within 6 hours.
	confirmationRates: { minSent: 100, minRate: 0.1, judgeAfterHours: 6, days: 7, judged: 1000, checkMinutes: 10 },
};

// Gmail never reports a single complaint, only spam rates out of the emails it delivered to the inbox, through Google
// Postmaster Tools (lib/postmaster.js). Google asks senders to stay under 0.1% and never reach 0.3%. The domain's rate at
// alertRate alerts the admins; an account Gmail's feedback loop flags pauses and blocks at the complaint levels above.
// Gmail's data for a day comes a day or two later, so the check reads the last week and acts on its newest day once. It
// keeps the domain's rate for each day it read, the last keepDays.
// Each rate is a single day's, out of what Gmail put in the inbox, so a dozen readers pressing spam instead of
// unsubscribing can put one issue of a list they asked for over blockRate. Under spareUnder, a day whose Gmail emails
// were at least spareOpenRate opened warns instead, once every spareDays: another day at blockRate in that time blocks,
// whether an admin unblocked the account in between or not. Of the first Gmail blocks (Nov 29 to Dec 13, 2026), all
// but one were at 0.66% and up, one of them 60% opened; the other was at 0.36%, 75% opened.
export const POSTMASTER = {
	alertRate: 0.001,
	pauseRate: LIMITS.pause.complaintRate,
	blockRate: LIMITS.block.complaintRate,
	spareUnder: 0.006,
	spareOpenRate: 0.5,
	spareDays: 30,
	lookbackDays: 7,
	keepDays: 120,
};

// Contacts an account never emailed go out in steps (lib/first-send.js): a random 1,000 first, enough to read a list's
// bounce rate, then 30% more, then the rest, each step only if the new contacts so far have few bounces, complaints and
// refusals, so a bought or scraped list stops before it costs the sending reputation every other customer shares. With
// no more than the first step, they all go at once. Each step waits at least waitMinutes, and until resultsShare of the
// emails out so far have a result, delivered, bounced or refused, or minResultsShare of them resultsWaitMinutes after the
// last went out: nearly every bounce comes within the hour, and what comes after is Gmail delivering late. With less by
// then, the provider or its events are late: the admins hear of it and the step keeps waiting.
export const FIRST_SEND = {
	steps: [
		{ share: 0, min: 1000, max: 1000 },
		{ share: 0.3, min: 1000, max: 5000 },
	],
	waitMinutes: 30,
	recheckMinutes: 10,
	resultsShare: 0.9,
	resultsWaitMinutes: 60,
	minResultsShare: 0.5,
	// New contacts the account's other sends emailed this many days before count as a send's first ones.
	accountDays: 7,
};

// An inbox refusing this many emails within an hour over the sending IP, a blocklist or the sending domain's reputation
// tells the admins (lib/inbox-refusals.js): those refusals count against no sender.
export const SERVER_REFUSALS = { perHour: 10 };

// Receiving servers of this many recipient domains refusing or deferring emails within the hour because a sending IP is
// on a blocklist tell the admins (lib/inbox-refusals.js), at most once every `hours` for each list: a server alone can be
// wrong about its own list, and a listing goes on for days.
export const BLOCKLIST_REFUSALS = { domains: 3, hours: 24 };

// A mailbox still full this many days after its first full bounce, with nothing delivered to it since, is likely
// abandoned: its contact becomes bounced (lib/email-events.js).
export const FULL_MAILBOX = { days: 7 };

// Gmail judges a domain by how fast its volume grows (lib/send-spread.js): a sending domain's Gmail emails in a day are
// at most firstDay on its first, then twice its best day of the last lookbackDays up to fastUntil, slowGrowth times its
// best day above it, and an hour takes at most hourlyShare of its day, never fewer than minHourly. Its days start at the
// time of day its send started, so a later day's Gmail readers get it at the time its owner sent it, and a day never
// starts less than a day after the one before. A day the inbox answered badly (refusals or complaints over the pause
// levels, the opens check, Gmail rate limiting it) isn't a best day: the next one starts again from half of what it sent,
// at least BACKOFF.minFirstDay. After a back-off, it starts again within the first restartHours of its day, else at the
// next day's start. A domain's history counts, so one that already sends its volume goes on at it, and an admin can start
// a domain moving from another platform higher, up to maxStartAt. Other inboxes aren't held back.
export const GMAIL_WARMUP = {
	firstDay: 2000,
	growth: 2,
	slowGrowth: 1.5,
	fastUntil: 16_000,
	lookbackDays: 45,
	hourlyShare: 1 / 8,
	minHourly: 1000,
	restartHours: 12,
	maxStartAt: 1_000_000,
};

// A domain registered in the last newDomainDays counts as new (lib/domain-age.js).
export const SENDER_WARMUP = { newDomainDays: 30 };

// Gmail rate limiting a newsletter's domain (lib/send-backoff.js): at least minDeferred of its Gmail emails deferred within
// windowMinutes, and at least minDeferredShare of the Gmail emails it sent then. One deferral is Gmail's queue, many are its
// verdict. Its sends pause for hours, then its Gmail day starts again from half the Gmail emails it sent in the day before,
// at least minFirstDay, and grows like any day (GMAIL_WARMUP), at its day's start when the hours end late in its day.
export const BACKOFF = { hours: 6, minFirstDay: 200, minDeferred: 20, minDeferredShare: 0.1, windowMinutes: 60 };
