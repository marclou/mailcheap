import crypto from "node:crypto";
import { getAppSecret } from "./config.js";

// Opens: a 1×1 image. Clicks: links through MailCheap that redirect to the original URL. Both carry
// the message ID and an HMAC, so they can't be forged or used to redirect anywhere else.
const SIGNATURE_LENGTH = 22;
const OPEN_TOKEN_PATTERN = /^([a-f0-9]{24})\.([A-Za-z0-9_-]{22})$/;
const CLICK_TOKEN_PATTERN = /^([a-f0-9]{24})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{4,4000})$/;
const LINK_PATTERN = /(<a\b[^>]*?\shref\s*=\s*)(["'])(https?:\/\/[^"'\s]+)\2/gi;
const PIXEL_STYLE = "display:block;width:1px;height:1px;border:0;";
// On any host: each newsletter's links are on its own (lib/archive-hosts.js).
const OPEN_PIXEL_PATTERN = /<img\b[^>]*?\ssrc\s*=\s*(["'])https?:\/\/[^"'\s]+\/o\/[a-f0-9]{24}\.[A-Za-z0-9_-]{22}\1[^>]*>/gi;
const CLICK_URL_PATTERN = /https?:\/\/[^"'\s]+\/c\/([a-f0-9]{24}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{4,4000})/g;
// Security gateways (Microsoft, Proofpoint, Mimecast…) open every link as the email arrives, which can be hours after
// it's sent when an inbox takes it slowly: most clicks in its first two minutes there open three links or more.
const SCANNER_PATTERN =
	/bot|crawl|spider|preview|scan|proofpoint|mimecast|barracuda|safelinks|python|curl|wget|java\/|okhttp|go-http|headless/i;
const SCANNER_WINDOW_MS = 120_000;

// Rotating the secret breaks the signatures of links in already-sent emails (see readClickToken).
function getSigningKey() {
	return Buffer.from(crypto.hkdfSync("sha256", getAppSecret(), "", "mailcheap-tracking-v1", 32));
}

function sign(value) {
	return crypto.createHmac("sha256", getSigningKey()).update(value).digest("base64url").slice(0, SIGNATURE_LENGTH);
}

function isSigned(value, signature) {
	const expected = Buffer.from(sign(value));
	const provided = Buffer.from(signature);
	return expected.length === provided.length && crypto.timingSafeEqual(expected, provided);
}

function isHttpUrl(value) {
	try {
		return ["http:", "https:"].includes(new URL(value).protocol);
	} catch {
		return false;
	}
}

function isUnsubscribeUrl(value) {
	try {
		return /^\/(api\/)?unsubscribe\/?$/.test(new URL(value).pathname);
	} catch {
		return false;
	}
}

export function getOpenUrl(baseUrl, messageId) {
	const id = String(messageId).toLowerCase();
	return `${baseUrl}/o/${id}.${sign(`open:${id}`)}`;
}

export function getClickUrl(baseUrl, messageId, url) {
	const id = String(messageId).toLowerCase();
	return `${baseUrl}/c/${id}.${sign(`click:${id}:${url}`)}.${Buffer.from(url).toString("base64url")}`;
}

export function readOpenToken(token) {
	const match = OPEN_TOKEN_PATTERN.exec(String(token ?? ""));
	return match && isSigned(`open:${match[1]}`, match[2]) ? match[1] : null;
}

// A link whose signature doesn't match still decodes, so its page can be offered with a plain link.
export function readClickToken(token) {
	const match = CLICK_TOKEN_PATTERN.exec(String(token ?? ""));
	if (!match) return null;
	const url = Buffer.from(match[3], "base64url").toString("utf8");
	if (!isHttpUrl(url)) return null;
	return { messageId: match[1], url, isSigned: isSigned(`click:${match[1]}:${url}`, match[2]) };
}

// The address a link's click leads to: its href with the ampersands HTML escapes decoded.
export function decodeHref(href) {
	return href.replace(/&amp;|&#0*38;|&#x0*26;/gi, "&");
}

// Unsubscribe links stay direct, as inbox providers expect. The pixel goes first so it still loads
// when Gmail clips a long email.
export function addTracking(html, { baseUrl, messageId }) {
	const withLinks = html.replace(LINK_PATTERN, (link, start, quote, href) => {
		const url = decodeHref(href);
		if (isUnsubscribeUrl(url)) return link;
		return `${start}${quote}${getClickUrl(baseUrl, messageId, url)}${quote}`;
	});
	const pixel = `<img src="${getOpenUrl(baseUrl, messageId)}" width="1" height="1" alt="" style="${PIXEL_STYLE}">`;
	return /<body\b[^>]*>/i.test(withLinks)
		? withLinks.replace(/<body\b[^>]*>/i, (tag) => `${tag}${pixel}`)
		: `${pixel}${withLinks}`;
}

// For reading an email without being one of its readers (the admin's preview): open pixels go and tracked links point
// where they lead, so looking at it counts as no open and no click. A pasted copy of a sent email can carry them.
export function removeTracking(html) {
	return html
		.replace(OPEN_PIXEL_PATTERN, "")
		.replace(CLICK_URL_PATTERN, (_link, token) => (readClickToken(token)?.url ?? "#").replaceAll("&", "&amp;").replaceAll('"', "&quot;"));
}

// Scanners still get redirected; their visits just don't count as clicks. deliveredAt: when the inbox took it, if its
// provider said; otherwise sentAt stands for it.
export function isLikelyScanner({ userAgent, sentAt, deliveredAt = null, now = Date.now() }) {
	if (!userAgent || SCANNER_PATTERN.test(userAgent)) return true;
	const arrivedAt = deliveredAt ?? sentAt;
	return Boolean(arrivedAt) && now - new Date(arrivedAt).getTime() < SCANNER_WINDOW_MS;
}
