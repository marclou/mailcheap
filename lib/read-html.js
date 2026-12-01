import { Parser, parseFragment } from "parse5";
import { findTagSpans, withoutMergeTags } from "./merge-tags.js";
import { UNSUBSCRIBE_PLACEHOLDER } from "./render-email.js";

// What an HTML email shows its readers, read as their mail apps read it, by the HTML standard's own rules (parse5): the
// content check reads this (lib/content-review.js), so nothing shows in an email that it didn't read. Simpler readings,
// like the one that writes an email's plain-text copy (htmlToText in lib/render-email.js), can be made to skip words a
// mail app shows.

// The parser, keeping where each tag starts and ends in the source, those it then ignores included.
class TagParser extends Parser {
	tags = new Map();

	onStartTag(token) {
		this.tags.set(token.location.startOffset, token.location.endOffset);
		super.onStartTag(token);
	}

	onEndTag(token) {
		this.tags.set(token.location.startOffset, token.location.endOffset);
		super.onEndTag(token);
	}
}

function parseWithTags(html) {
	const parser = new TagParser(PARSE_OPTIONS);
	parser.tokenizer.write(html, true);
	return parser;
}

const BLOCKS = new Set(
	"address article aside blockquote caption center dd details div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr li main nav ol option p pre section summary table td th title tr ul".split(" ")
);
// Attributes whose words show: in place of a picture that doesn't load, in a tooltip, in a form's field or on its button.
const SHOWN_ATTRIBUTES = ["alt", "title", "placeholder", "value"];
// Attributes that send a reader somewhere.
const LINK_ATTRIBUTES = new Set(["href", "action", "formaction", "ping"]);
// Only Outlook reads what's in these comments, as HTML.
const CONDITIONAL_COMMENT = /^\[if\s[^\]]*\]>([\s\S]*)<!\[endif\]$/i;
// Words a stylesheet prints, like p::after { content: "…" }.
const CSS_CONTENT = /content\s*:\s*([^;}]+)/gi;
const REFRESH_URL = /url\s*=\s*["']?([^"'\s]+)/i;
// Stands for the page an email has none of: a link that needs one goes nowhere.
const NO_PAGE = "https://no-page.invalid/";
const NO_HOST = "no-page.invalid";
// What a tag's value could turn into markup or a stylesheet's rule: script and style elements.
const UNSAFE_PARENTS = new Set(["script", "style"]);
// Elements whose text only ends at their own end tag: a tag printing nothing could complete one written in pieces.
const RAW_PARENTS = new Set(["title", "textarea", "iframe", "xmp", "noembed", "noframes", "noscript", "plaintext"]);
const HTML_NAMESPACE = "http://www.w3.org/1999/xhtml";
const PARSE_OPTIONS = { sourceCodeLocationInfo: true, scriptingEnabled: false };
// Where MailCheap adds to a whole HTML email by what its source looks like: what goes above its content and the pixel
// that counts opens after its <body>, the footer before its </body> (withFooter in lib/render-email.js, lib/tracking.js).
const ADDED_AT = [/<body[^>]*>/i, /<body\b[^>]*>/i, /<\/body>/i];

function toHost(href, base) {
	try {
		const url = new URL(href.trim(), base);
		return (url.protocol === "http:" || url.protocol === "https:") && url.hostname !== NO_HOST ? url.hostname.toLowerCase() : null;
	} catch {
		// A broken link points nowhere a reader could be sent.
		return null;
	}
}

// Where a link goes, as written and with its merge tags' fallbacks, as readers without a value get it.
function readLinkHosts(href, base) {
	return [toHost(href, base), href.includes("{{") ? toHost(withoutMergeTags(href), base) : null].filter(Boolean);
}

function getAttribute(node, name) {
	return node.attrs?.find((attribute) => attribute.name === name && !attribute.prefix)?.value ?? null;
}

// Each part of the source a merge tag can sit in and only ever change the words of: an element's text, or an attribute's
// value between quotes. Anywhere else what it prints could change the email's markup: in a tag's own name or an
// attribute's, a value without quotes (isUnquoted), a comment, a stylesheet or a script. isRaw: text a tag could end
// early, in a drawing or a formula, whose text can be a CDATA section, or with a "<" in an element that reads its text
// raw.
function readSafeSpans(node, html, spans) {
	const location = node.sourceCodeLocation;
	if (!location) return;
	if (node.nodeName === "#text") {
		const parent = node.parentNode;
		if (UNSAFE_PARENTS.has(parent?.nodeName)) return;
		const { startOffset: start, endOffset: end } = location;
		const isRaw = parent?.namespaceURI !== HTML_NAMESPACE || (RAW_PARENTS.has(parent.nodeName) && html.slice(start, end).includes("<"));
		spans.push({ start, end, isText: true, isRaw });
		return;
	}
	for (const { startOffset, endOffset } of Object.values(location.attrs ?? {})) {
		const value = /^[^=]*=\s*(["']?)/.exec(html.slice(startOffset, endOffset));
		if (!value) continue;
		const start = startOffset + value[0].length;
		spans.push(value[1] ? { start, end: endOffset - 1 } : { start, end: endOffset, isUnquoted: true });
	}
}

// Whether a merge tag sits where what it prints could change the email's markup (readSafeSpans), or right after a <,
// alone or with other tags, which it would turn into a tag. Each tag is looked at once, however many there are.
function hasTagInMarkup(html, spans) {
	if (!html.includes("{{")) return false;
	const sorted = spans.sort((a, b) => a.start - b.start);
	let index = 0;
	let runStart = 0;
	let previousEnd = -1;
	for (const { start, end } of findTagSpans(html)) {
		while (index < sorted.length - 1 && sorted[index + 1].start <= start) index += 1;
		const span = sorted[index];
		if (!span || span.start > start || span.end < end) return true;
		// The unsubscribe link alone is always an address, without a space, a quote or a ">", to end the value early: no
		// field takes its key, and pages fill it as "#". {{confirm_url}} and {{keep_url}} print nothing in an issue.
		if (span.isUnquoted && html.slice(start, end) !== UNSUBSCRIBE_PLACEHOLDER) return true;
		if (start !== previousEnd) runStart = start;
		previousEnd = end;
		if (!span.isText) continue;
		if (span.isRaw || html.slice(start, end).includes("<") || (runStart > span.start && html[runStart - 1] === "<")) return true;
	}
	return false;
}

// Whether the HTML reads another way than the check read it once it's sent. What MailCheap adds to a whole HTML email
// (ADDED_AT) goes where the source looks like a tag: in a comment or an attribute's value, it would end them, and what
// was hidden there would show. And a frameset, which no email has, reads as frames here and as content in a mail app.
function hasOddMarkup(html, { tags, hasFrameset, isDocument }) {
	if (hasFrameset || !isDocument) return hasFrameset;
	// No tag ends after the last ">", and a pattern that looks for one there would read to the end again and again.
	const part = html.slice(0, html.lastIndexOf(">") + 1);
	return ADDED_AT.some((pattern) => {
		const found = pattern.exec(part);
		return found && tags.get(found.index) !== found.index + found[0].length;
	});
}

// The words and links of HTML: { text, links, hasTagInMarkup, hasOddMarkup }. text: every word a mail app could show,
// in the order it's written, merge tags as written, each link as "its words (where it goes)". Hidden ones too: what a
// style hides from a reader, the check still reads. links: the hosts its links go to. Scripts aren't read: no mail app
// runs or shows one. isDocument: a whole HTML email, sent as it is with MailCheap's footer added.
export function readHtml(html, { isDocument = false } = {}) {
	const source = String(html ?? "");
	const parts = [];
	const links = new Set();
	const spans = [];
	const { document, tags } = parseWithTags(source);
	const { hasFrameset } = readNodes(document, { source, parts, links, spans });
	const text = parts
		.join("")
		.replace(/[^\S\n]+/g, " ")
		.replace(/ ?\n ?/g, "\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
	return {
		text,
		links: [...links],
		hasTagInMarkup: hasTagInMarkup(source, spans),
		hasOddMarkup: hasOddMarkup(source, { tags, hasFrameset, isDocument }),
	};
}

// Without recursion: HTML can nest deeper than a call stack goes.
function readNodes(root, { source, parts, links, spans }) {
	let base = NO_PAGE;
	let hasFrameset = false;
	const stack = [{ node: root }];
	while (stack.length > 0) {
		const { node, words } = stack.pop();
		if (!node) {
			parts.push(words);
			continue;
		}
		readSafeSpans(node, source, spans);
		const name = node.nodeName;
		if (name === "#text") {
			const parent = node.parentNode?.nodeName;
			if (parent === "style") for (const [, shown] of node.value.matchAll(CSS_CONTENT)) parts.push(`\n${shown}\n`);
			else if (parent !== "script") parts.push(node.value);
			continue;
		}
		if (name === "#comment") {
			// Read without its place in the source: a merge tag in a comment is one hasTagInMarkup refuses.
			const inside = CONDITIONAL_COMMENT.exec(node.data)?.[1];
			if (inside) stack.push({ words: "\n" }, { node: parseFragment(inside, { scriptingEnabled: false }) }, { words: "\n" });
			continue;
		}
		if (name === "br") parts.push("\n");
		if (name === "frameset") hasFrameset = true;
		const isBlock = BLOCKS.has(name);
		let closing = isBlock ? "\n" : "";
		if (node.attrs) {
			if (name === "base") base = toBase(getAttribute(node, "href")) ?? base;
			for (const { name: attribute, value } of node.attrs) {
				if (LINK_ATTRIBUTES.has(attribute) && name !== "link") for (const host of readLinkHosts(value, base)) links.add(host);
				if (SHOWN_ATTRIBUTES.includes(attribute) && value.trim()) parts.push(` ${value} `);
			}
			const refresh = name === "meta" && /^refresh$/i.test(getAttribute(node, "http-equiv") ?? "") ? REFRESH_URL.exec(getAttribute(node, "content") ?? "")?.[1] : null;
			if (refresh) for (const host of readLinkHosts(refresh, base)) links.add(host);
			const href = name === "a" ? getAttribute(node, "href")?.trim() : null;
			if (href) closing = ` (${href})${closing}`;
			if (isBlock) parts.push(name === "li" ? "\n• " : "\n");
		}
		if (closing) stack.push({ words: closing });
		const children = name === "template" && node.content ? node.content.childNodes : (node.childNodes ?? []);
		for (let index = children.length - 1; index >= 0; index--) stack.push({ node: children[index] });
	}
	return { hasFrameset };
}

function toBase(href) {
	try {
		const url = new URL(String(href ?? "").trim());
		return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
	} catch {
		return null;
	}
}
