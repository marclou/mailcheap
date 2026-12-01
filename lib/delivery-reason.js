// A short, safe reason for why an email wasn't delivered, for the dashboard and the API. Only Soft/Hard bounce lines
// from the provider: MailCheap's own skip/fail strings, API paths and other internals stay out.

const BOUNCE_LINE = /^(?:Soft|Hard) bounce:\s*(.+)$/i;
const CLASSIFICATION = /^(Unclassified|Mailbox Unavailable|Invalid Address|Reputation|Content|Policy|General)\s*,\s*/i;
const IPV4 = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
const IPV6 = /\b(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}\b/gi;
const ANGLE = /<[^>]*>/g;
const EMAIL = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const HEX_ID = /\b[0-9a-f]{24,}\b/gi;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
// Provider API paths (with or without /api), auth material, and connection strings: never show those.
const INTERNAL =
	/\/api\/v1\/|\/v1\/(?:teams|clusters|sends)\b|clusters?\/[a-z0-9]+|teams\/[a-z0-9]+|inject_timeout|domain_suspended|\b(?:api\.)?postshiba\.com\b|\bBearer\s+\S+|AKIA[0-9A-Z]{16}|\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b|(?:mongodb(?:\+srv)?|redis|amqp|postgres(?:ql)?):\/\//i;
const URL = /\bhttps?:\/\/\S+/gi;
const CTRL = /[\u0000-\u001F\u007F-\u009F]/g;
const MAX_LENGTH = 160;

// null when there's nothing safe to show. Call with the message's error string after Soft/Hard bounce was recorded.
export function sanitizeDeliveryReason(error) {
	if (typeof error !== "string" || !error.trim()) return null;
	const match = BOUNCE_LINE.exec(error.trim());
	if (!match) return null;
	let text = match[1].replace(CLASSIFICATION, "");
	if (INTERNAL.test(text)) return null;
	text = text
		.replace(CTRL, " ")
		.replace(URL, " ")
		.replace(ANGLE, " ")
		.replace(EMAIL, " ")
		.replace(IPV4, " ")
		.replace(IPV6, " ")
		.replace(HEX_ID, " ")
		.replace(UUID, " ");
	text = text.replace(/\s+/g, " ").replace(/^[\s,;:-]+|[\s,;:-]+$/g, "").trim();
	// After stripping addresses and IPs, drop orphaned from/for/to/at at the edges or next to each other.
	text = text.replace(/\b(?:from|for|to|at)(?:\s+(?:from|for|to|at))*\s*$/gi, "").replace(/^\s*(?:from|for|to|at)\b\s*/gi, "").trim();
	text = text.replace(/\b(?:from|for|to|at)(?:\s+(?:from|for|to|at))+\b/gi, " ").replace(/\s+/g, " ").trim();
	if (text.length < 8) return null;
	if (text.length > MAX_LENGTH) {
		text = `${text.slice(0, MAX_LENGTH - 1).replace(/\s+\S*$/, "").trimEnd()}…`;
	}
	return text || null;
}
