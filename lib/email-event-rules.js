import { isAllowlistedDomain } from "./domain-reputation.js";

// Every provider's events come in one shape, made by its normalizer (lib/ses-event-mapping.js,
// lib/email-provider/postshiba-events.js):
//   type: sent, delivered, bounce, complaint, unsubscribe, dropped, deferred, open or click
//   bounce: hard or soft, on bounces. undeliverable: on hard bounces, the provider's own class says the address or its
//   domain doesn't exist. feedback: the complaint's feedback type. link: the clicked URL.
//   accountId, messageId: MailCheap's ids, from the email's tags or unique args. providerMessageId, providerEventId.
//   ip: the sending IP, where the provider gives it.
//   email, emails: the recipient, and the addresses a bounce or complaint names. occurredAt.
//   reason: why it bounced or was deferred. detail: what the suppression records. error: why it was dropped.
//   suppressed: a drop because the provider suppresses the address. recordAs: the provider's own event name.
export const EMAIL_EVENT_TYPES = ["sent", "delivered", "bounce", "complaint", "unsubscribe", "dropped", "deferred", "open", "click"];

// Every send produces a delivery event; storing those raw would fill a small cluster within months.
const RECORDED_TYPES = new Set(["bounce", "complaint", "dropped", "deferred"]);

// Providers never un-deliver: later events only move a message to a worse status.
const BEFORE_DELIVERY = ["queued", "sent", "failed"];
const BEFORE_BOUNCE = [...BEFORE_DELIVERY, "delivered"];
const BEFORE_COMPLAINT = [...BEFORE_BOUNCE, "bounced"];

const OPEN = { field: "openedAt", stat: "opened", contactStat: "opens" };
const CLICK = { field: "clickedAt", stat: "clicked", contactStat: "clicks" };

// A receiving server that names a spam trap in a hard bounce: the address exists only to catch bought, scraped or
// old lists. Only a mailbox provider's word for it, or a known trap operator's, counts: any server can say it, and a
// company's own one can say it to stop a newsletter. Never with words about the IP or a blocklist: a trap hit counted
// against the sending IP, which every sender shares, isn't one sender's.
const SPAM_TRAP = /spam[\s_-]?trap|honey[\s_-]?pot/i;
const TRAP_OPERATORS = /\b(abusix|cloudmark|mailshell|proofpoint|validity)\b/i;
const IP_OR_BLOCKLIST = /\bIP\b|block ?list|black ?list|\bRBL\b|DNSBL|\blisted\b|spamhaus|spamcop|barracuda|uceprotect|sorbs/i;

function isMailboxProviderAddress(email) {
	return isAllowlistedDomain(String(email ?? "").split("@")[1]?.toLowerCase());
}

export function isSpamTrapBounce(reason, email) {
	const text = String(reason ?? "");
	if (!SPAM_TRAP.test(text) || IP_OR_BLOCKLIST.test(text)) return false;
	return isMailboxProviderAddress(email) || TRAP_OPERATORS.test(text);
}

// A mailbox its provider calls abandoned: disabled, inactive, full and inactive, or at a Microsoft 365 domain that has
// no mailboxes left. Providers answer with a soft bounce, but the address doesn't come back: old lists are full of them,
// and providers turn some into spam traps. It stops like a hard bounce, for every account.
const ABANDONED_MAILBOX =
	/account that you tried to reach is (inactive|disabled)|out of storage space and inactive|OverQuotaPerm|mailbox is (disabled|inactive|deactivated)|no mail-enabled subscriptions/i;
export function isAbandonedMailbox(reason) {
	return ABANDONED_MAILBOX.test(String(reason ?? ""));
}

// A full mailbox, which may empty again; one that stays full stops (FULL_MAILBOX in lib/config.js).
const MAILBOX_FULL = /mailbox ?(is )?full|inbox is full|over ?quota|quota ?exceeded|out of storage space|insufficient (system )?storage/i;

// An inbox refusing an email it reads as spam, in a soft bounce: Gmail's "likely unsolicited mail", Mail.ru's "spam
// message rejected". The address exists, but its owner likely never asked for the email, so it counts against the send
// (LIMITS in lib/config.js) and the contact stays as it is. Only a mailbox provider's (lib/domain-reputation.js): a server
// of one's own can answer with the same words, for addresses it signed up to someone's newsletter, to stop it. A refusal
// over the sending IP, a blocklist or the sending domain's reputation is about MailCheap's shared IPs and domains, or a
// domain still new: it counts against no one, and the admins hear when an inbox gives many (lib/inbox-refusals.js).
const SPAM_REFUSAL = /\bspam\b|unsolicited/i;
const NOT_THE_SENDERS = /\bIP\b|block ?list|black ?list|\bRBL\b|DNSBL|spamhaus|spamcop|barracuda|spam[\s_-]?trap|low reputation|reputation of the sending/i;
const REFUSED = { field: "refusedAt", stat: "refused" };
// A receiving server refusing or deferring an email because the sending IP is on a blocklist: a list's, named here, or
// its own. Every sender shares MailCheap's sending IPs, so it counts against no one, and the admins hear when servers of
// several domains do (lib/inbox-refusals.js). A list of domains, like Spamhaus's DBL, is about the sender's own domain
// or links instead. Barracuda's servers name themselves without naming its list.
const IP_BLOCKLISTS = [
	["Invaluement", /invaluement|ivmSIP|inv-sip/i],
	["Spamhaus", /spamhaus/i],
	["Validity", /ReturnPath|Return Path\b|senderscore|\bRPBL\b/i],
	["LinuxMagic", /linuxmagic/i],
	["SpamRATS", /spamrats/i],
	["Barracuda", /barracudacentral|barracuda reputation|\bBRBL\b/i],
	["SpamCop", /spamcop/i],
	["Abusix", /abusix/i],
	["UCEPROTECT", /uceprotect/i],
	["SORBS", /\bsorbs\b/i],
	["PSBL", /\bpsbl\b/i],
	["Mailspike", /mailspike/i],
	["Microsoft", /\bS3(140|150)\b/],
];
const DOMAIN_BLOCKLIST = /\bDBL\b|dbl\.spamhaus|ivmURI|\bURIBL\b|\bSURBL\b/i;
const UNNAMED_BLOCKLIST = /\b(block ?list|black ?list|blacklisted|RBL|DNSBL)\b/i;
const ABOUT_THE_IP = /\bIP\b|client host|\bnetwork\b|\b\d{1,3}(\.\d{1,3}){3}\b/i;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

// { lists, ip, reason } of such a refusal, or null. lists: the names of the lists it names, none for a server's own.
// ip: the sending IP, as the provider reports it.
export function readBlocklistRefusal(reason, ip = null) {
	const text = String(reason ?? "");
	if (!text || DOMAIN_BLOCKLIST.test(text)) return null;
	const lists = IP_BLOCKLISTS.filter(([, pattern]) => pattern.test(text)).map(([name]) => name);
	if (lists.length === 0 && !(UNNAMED_BLOCKLIST.test(text) && ABOUT_THE_IP.test(text))) return null;
	return { lists, ip: typeof ip === "string" && IPV4.test(ip) ? ip : null, reason: text.slice(0, 300) };
}

// Gmail deferring a sender it rate limits: 4.7.28, "Gmail has detected an unusual rate of mail" from its domain or IP,
// with a link to its UnsolicitedRateLimitError page. Proton Mail defers with "an unusual rate of mail" too, as 4.7.0.
const GMAIL_RATE_LIMIT = /4\.7\.28|UnsolicitedRateLimitError|Gmail has detected an unusual rate/i;
// Yahoo and AOL deferring mail for its volume or readers' complaints: [TSS04], and [TS01] and [TS02] before it. Not
// [TSS09] or [TS03], which defer the sending IP for good: no sender slowing down lifts those. Nor Yahoo closing the
// connection while the provider resets it, which the provider retries and delivers.
const YAHOO_RATE_LIMIT = /\[(TSS04|TS0[12])\]|temporarily deferred due to (unexpected volume or )?user complaints/i;

function getRateLimiter(reason) {
	if (GMAIL_RATE_LIMIT.test(reason)) return "gmail";
	if (YAHOO_RATE_LIMIT.test(reason)) return "yahoo";
	return null;
}

function isUnsubscribeLink(link) {
	try {
		const url = new URL(link);
		return /^\/(api\/)?unsubscribe\/?$/.test(url.pathname) && url.searchParams.has("token");
	} catch {
		return false;
	}
}

// A click implies an open: the reader may have images blocked.
function engagementOf(type, occurredAt) {
	return type === "click"
		? { firsts: [OPEN, CLICK], engagement: { lastOpenAt: occurredAt, lastClickAt: occurredAt } }
		: { firsts: [OPEN], engagement: { lastOpenAt: occurredAt } };
}

// Opens and clicks from MailCheap's own pixel and links (lib/tracking.js): "Open" or "Click".
export function getTrackingPlan(type, occurredAt = new Date()) {
	return {
		type,
		occurredAt,
		status: null,
		error: null,
		suppression: null,
		unsubscribe: false,
		...engagementOf(type.toLowerCase(), occurredAt),
	};
}

// Pure: turns one normalized event into the updates lib/email-events.js applies, so the mapping is testable.
export function getEventPlan(event) {
	if (!event || !EMAIL_EVENT_TYPES.includes(event.type)) return null;
	const rateLimiter = event.type === "deferred" ? getRateLimiter(event.reason ?? "") : null;
	const plan = {
		type: event.recordAs ?? event.type,
		providerMessageId: event.providerMessageId ?? null,
		providerEventId: event.providerEventId ?? null,
		messageId: event.messageId ?? null,
		accountId: event.accountId ?? null,
		email: event.email ?? null,
		occurredAt: event.occurredAt ?? new Date(),
		firsts: [],
		status: null,
		error: null,
		engagement: null,
		suppression: null,
		globalSuppression: null,
		unsubscribe: false,
		isSpamTrap: false,
		// An inbox refusing the email as spam (withRefusal).
		isRefusal: false,
		// A mailbox provider's words when it refuses MailCheap's sending servers, not the sender.
		serverRefusal: null,
		// Any receiving server's refusal over a blocklist of the sending IP (readBlocklistRefusal), for the admins.
		blocklist: event.type === "bounce" || event.type === "deferred" ? readBlocklistRefusal(event.reason, event.ip) : null,
		// Gmail's or Yahoo's words when it rate limits the sender (lib/send-backoff.js), and which of them said it.
		rateLimit: rateLimiter ? event.reason.slice(0, 300) : null,
		rateLimiter,
		// A soft bounce from a full mailbox (MAILBOX_FULL).
		isMailboxFull: false,
		isRecorded: RECORDED_TYPES.has(event.type),
		data: event.data,
	};
	const emails = event.emails?.length ? event.emails : [event.email].filter(Boolean);

	if (event.type === "delivered") {
		plan.firsts = [{ field: "deliveredAt", stat: "delivered" }];
		plan.status = { to: "delivered", from: BEFORE_DELIVERY };
	}

	if (event.type === "bounce") {
		const isAbandoned = event.bounce !== "hard" && isAbandonedMailbox(event.reason);
		const isHard = event.bounce === "hard" || isAbandoned;
		plan.error = `${isHard ? "Hard" : "Soft"} bounce: ${event.reason || "unknown"}`;
		if (isHard) {
			plan.firsts = [{ field: "bouncedAt", stat: "bounced" }];
			plan.status = { to: "bounced", from: BEFORE_BOUNCE };
			plan.suppression = {
				emails,
				reason: "bounce",
				detail: event.detail ?? "bounce",
				contactStatus: "bounced",
				contactStatusFrom: ["active", "dormant", "unsubscribed"],
			};
			plan.isSpamTrap = isSpamTrapBounce(event.reason, event.email);
			if (plan.isSpamTrap || event.undeliverable || isAbandoned) {
				plan.globalSuppression = { emails, reason: plan.isSpamTrap ? "trap" : "bounce", detail: plan.suppression.detail };
			}
		} else {
			plan.isMailboxFull = MAILBOX_FULL.test(event.reason ?? "");
			if (isMailboxProviderAddress(event.email)) {
				if (NOT_THE_SENDERS.test(event.reason ?? "")) plan.serverRefusal = event.reason.slice(0, 300);
				else plan.isRefusal = SPAM_REFUSAL.test(event.reason ?? "");
			}
		}
	}

	// "not-spam" is a recipient taking the email out of spam, not a complaint.
	if (event.type === "complaint" && event.feedback !== "not-spam") {
		plan.firsts = [{ field: "complainedAt", stat: "complained" }];
		plan.status = { to: "complained", from: BEFORE_COMPLAINT };
		plan.suppression = {
			emails,
			reason: "complaint",
			detail: event.detail ?? "abuse",
			contactStatus: "complained",
			contactStatusFrom: ["active", "dormant", "unsubscribed", "bounced"],
		};
	}

	// The provider's own one-click link; MailCheap's links unsubscribe through /api/unsubscribe.
	if (event.type === "unsubscribe") plan.unsubscribe = true;

	// Unsubscribe clicks aren't engagement.
	if (event.type === "open" || (event.type === "click" && !isUnsubscribeLink(event.link))) {
		Object.assign(plan, engagementOf(event.type, plan.occurredAt));
	}

	if (event.type === "dropped") {
		plan.status = { to: "failed", from: ["queued", "sent"], stat: "failed" };
		plan.error = event.error ?? "Dropped before sending";
		// Kept out of the account's sends; the contact's own status stays as it is.
		if (event.suppressed) plan.suppression = { emails, reason: "provider", detail: plan.error.slice(0, 200), contactStatus: null };
	}

	return plan;
}

// The plan with an inbox's refusal counted against its send, for an email MailCheap sent to recipient. Only an email to a
// mailbox provider's address: any other mail server can answer with Gmail's words, to pause a newsletter.
export function withRefusal(plan, recipient) {
	return plan.isRefusal && isMailboxProviderAddress(recipient) ? { ...plan, firsts: [...plan.firsts, REFUSED] } : plan;
}
