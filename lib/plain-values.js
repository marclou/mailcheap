// What a reader's own value may print where a merge tag is (lib/merge-tags.js). The content check reads an email's words
// and where its links go (lib/content-review.js), never its readers' values, which can change after it: so a value is a
// few words, and it never brings a link, on its own or joined to what's written around it. One that would gives way to
// the tag's fallback, which the check read.

// As long as a first name (lib/contact-fields.js).
export const MAX_PRINTED_TEXT = 80;
// How far around a tag its link is looked for: an address longer than this isn't one.
export const MAX_AROUND = 2000;
const AROUND_END = /[ \u00a0"'<>]/;
// Characters that show nothing, which an address reads through.
const UNSEEN = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufe00-\ufe0f\ufeff]/g;
// Dots an address reads as a dot.
const DOTS = /[\u3002\uff0e\uff61\u2024]/g;
const DOMAIN = String.raw`(?:[\p{L}\p{N}_-]+\.)+(?:xn--[a-z0-9-]+|\p{L}{2,})`;
const IP_ADDRESS = String.raw`(?<![\d.])\d{1,3}(?:\.\d{1,3}){3}(?![\d.])`;
const LINK_SCHEMES = "https?|ftp|wss?|file|mailto|tel|sms|callto|facetime|skype|whatsapp|javascript|vbscript|data|blob";
// How an address starts: a scheme with //, one of those a mail app opens, or // alone, which takes the page's scheme.
const SCHEME = String.raw`[a-z][a-z0-9+.-]*:[/\\]{2}|(?<![a-z])(?:${LINK_SCHEMES}):(?=\S)`;
const ADDRESS_START = new RegExp(String.raw`^(?:${SCHEME}|[/\\]{2})`, "i");
const HOLDS_LINK = new RegExp(`${SCHEME}|${DOMAIN}|${IP_ADDRESS}`, "iu");
const EACH_SCHEME = new RegExp(SCHEME, "gi");
const EACH_DOMAIN = new RegExp(DOMAIN, "giu");
const EACH_IP_ADDRESS = new RegExp(IP_ADDRESS, "g");
// Schemes whose address names a host.
const HOST_SCHEMES = new Set(["http:", "https:", "ftp:", "ws:", "wss:"]);
const MAX_DECODES = 3;
// Every named character reference that reads as an ASCII character, with a semicolon, and those HTML reads without one.
const NAMED = {
	Tab: "\t", NewLine: "\n", excl: "!", quot: '"', QUOT: '"', num: "#", dollar: "$", percnt: "%", amp: "&", AMP: "&", apos: "'",
	lpar: "(", rpar: ")", ast: "*", midast: "*", plus: "+", comma: ",", period: ".", sol: "/", colon: ":", semi: ";", lt: "<", LT: "<",
	equals: "=", bne: "=", gt: ">", GT: ">", nvlt: "<", nvgt: ">", quest: "?", commat: "@", lsqb: "[", lbrack: "[", bsol: "\\",
	rsqb: "]", rbrack: "]", Hat: "^", lowbar: "_", UnderBar: "_", grave: "`", DiacriticalGrave: "`", fjlig: "fj", lcub: "{",
	lbrace: "{", verbar: "|", vert: "|", VerticalLine: "|", rcub: "}", rbrace: "}", nbsp: " ", NonBreakingSpace: " ",
};
const REFERENCE = /&(?:#x([0-9a-f]+);?|#(\d+);?|([a-z0-9]+);|(amp|AMP|lt|LT|gt|GT|quot|QUOT|nbsp))/gi;

// HTML's character references as a browser reads them. One this doesn't know reads as a letter: it can't be told from
// part of an address, so a value next to it is taken as joined to it.
function decodeReferences(html) {
	if (!html.includes("&")) return html;
	return html.replace(REFERENCE, (reference, hex, decimal, name, bare) => {
		if (name || bare) return NAMED[name ?? bare] ?? (name ? "x" : reference);
		const code = hex ? Number.parseInt(hex, 16) : Number(decimal);
		return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "x";
	});
}

function toPlainText(text) {
	return text.normalize("NFKC").replace(UNSEEN, "").replace(DOTS, ".");
}

function readHost(address) {
	try {
		const { protocol, hostname } = new URL(address);
		return HOST_SCHEMES.has(protocol) && hostname ? hostname : toPlainText(address).toLowerCase();
	} catch {
		return null;
	}
}

// Where a run of characters without a space would send a reader: the host of the address it is, as an attribute holds
// one, and in text the host of each address, domain and IP address in it, which mail apps turn into links.
function readTargets(run, { isAttribute = false } = {}) {
	const targets = [];
	const start = ADDRESS_START.exec(run)?.[0];
	if (start) targets.push(readHost(/^[/\\]/.test(start) ? `http:${run}` : run));
	if (isAttribute) return targets;
	for (const { index } of run.matchAll(EACH_SCHEME)) if (index > 0) targets.push(readHost(run.slice(index)));
	const plain = toPlainText(run);
	for (const [domain] of plain.matchAll(EACH_DOMAIN)) targets.push(readHost(`http://${domain}`) ?? domain.toLowerCase());
	for (const [address] of plain.matchAll(EACH_IP_ADDRESS)) targets.push(address);
	return targets;
}

// Text reads each run between spaces. An attribute's address reads through tabs and line breaks, as browsers do.
function readAllTargets(text, { isHtml }) {
	const toSet = (targets) => new Set(targets.filter(Boolean));
	const inText = toSet(text.split(/\s+/).flatMap((run) => readTargets(run)));
	if (!isHtml || !/[\t\n\r]/.test(text)) return [inText];
	const joined = text.replace(/[\t\n\r]/g, "");
	return [inText, toSet(joined.split(/\s+/).flatMap((run) => readTargets(run, { isAttribute: true })))];
}

function decodeAddress(text) {
	let decoded = text;
	for (let pass = 0; pass < MAX_DECODES && decoded.includes("%"); pass++) {
		try {
			const next = decodeURIComponent(decoded);
			if (next === decoded) break;
			decoded = next;
		} catch {
			break;
		}
	}
	return decoded;
}

// A value that holds an address, written out or percent-encoded as a link's parameter would be.
export function holdsLink(value) {
	return HOLDS_LINK.test(decodeAddress(toPlainText(String(value ?? ""))));
}

// The characters up to a tag, back to the last space, quote or angle bracket, and null past MAX_AROUND of them.
function readBefore(text) {
	for (let index = text.length - 1; index >= 0; index--) {
		if (AROUND_END.test(text[index])) return text.slice(index + 1);
		if (text.length - index > MAX_AROUND) return null;
	}
	return text;
}

function readAfter(text, isCut) {
	const end = text.search(AROUND_END);
	if (end === -1) return isCut ? null : text;
	return text.slice(0, end);
}

// Whether a value in place of its tag's fallback would send a reader somewhere the email doesn't with the fallback: a
// host it completes with what's written around it, like evil-bank + .com, or one it moves, like @evil after a host.
// before: what's filled in so far up to the tag. after: the MAX_AROUND characters that follow it, their tags' fallbacks
// in, and isCut when more follow. isHtml: both are HTML. A value in a written address's path or query changes nothing
// of where it goes, and prints.
export function addsLink({ before, after, isCut = false, value, fallback, isHtml = false }) {
	const start = readBefore(before);
	const end = readAfter(after, isCut);
	if (start === null || end === null) return true;
	const read = (text) => (isHtml ? decodeReferences(text) : text);
	const withValue = readAllTargets(`${read(start)}${value}${read(end)}`, { isHtml });
	const withFallback = readAllTargets(`${read(start)}${fallback}${read(end)}`, { isHtml });
	return withValue.some((targets, index) => [...targets].some((target) => !withFallback[index]?.has(target)));
}
