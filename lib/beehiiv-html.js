import { parseFragment, serialize } from "parse5";
import { getButtonAttributes } from "./buttons.js";
import { HTML_BLOCK_MARKER, cleanBlockHtml, cleanRichHtml } from "./clean-html.js";
import { escapeHtml } from "./render-email.js";
import { readVideoLink } from "./video-links.js";

// A beehiiv post's content, from the markup of its RSS feeds, as the blocks an issue is written with in MailCheap's
// editor, so it takes the newsletter's own design and can be edited. Headings, lists, quotes, pictures with their
// captions, buttons, videos and boxes become MailCheap's; custom HTML and tables stay as they are, in HTML blocks.
const DROPPED = new Set(["style", "script", "noscript", "template", "svg", "form", "input", "link", "meta", "title", "#comment", "#documentType"]);
const INLINE = { b: "strong", strong: "strong", i: "em", em: "em", u: "u", s: "s", del: "s", strike: "s", code: "code", sub: "sub", sup: "sup" };
const BLOCKS = new Set(["p", "div", "section", "article", "figure", "figcaption", "ul", "ol", "li", "blockquote", "hr", "table", "iframe", "img", "pre", "h1", "h2", "h3", "h4", "h5", "h6"]);
// A box longer than this is a design for the whole issue, not a part set apart in it.
const MAX_BOX_TEXT = 1200;
const MAX_DEPTH = 60;
const MAX_WALK_DEPTH = 500;
// Many times the longest posts. Past it, none of it comes: half a post would look like a whole one.
const MAX_HTML = 1_000_000;
// The ones after keep their address.
const MAX_PICTURES = 100;
const PARALLEL_IMAGES = 6;
// An issue's column.
const MAX_IMAGE_WIDTH = 600;
const PLAIN_BACKGROUND = /^(?:|transparent|none|inherit|white|#fff(?:fff)?|rgba?\(255,\s*255,\s*255.*\))$/i;
// What beehiiv adds to every link of a post to say where its clicks come from.
const TRACKING_PARAMS = ["utm_source", "utm_medium", "utm_campaign", "_bhlid", "last_resource_guid"];

function attribute(node, name) {
	return node.attrs?.find((item) => item.name === name)?.value ?? "";
}

function setAttribute(node, name, value) {
	const found = node.attrs.find((item) => item.name === name);
	if (found) found.value = value;
	else node.attrs.push({ name, value });
}

function hasClass(node, name) {
	return attribute(node, "class").split(/\s+/).includes(name);
}

function readStyle(node, name) {
	return new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`, "i").exec(attribute(node, "style"))?.[1].trim() ?? "";
}

// Everything in a node, in the order it reads.
function* walk(node) {
	const waiting = [{ node, depth: 0 }];
	while (waiting.length > 0) {
		const { node: current, depth } = waiting.pop();
		if (current !== node) yield current;
		if (depth > MAX_WALK_DEPTH) continue;
		for (let index = (current.childNodes?.length ?? 0) - 1; index >= 0; index--) waiting.push({ node: current.childNodes[index], depth: depth + 1 });
	}
}

function textOf(node) {
	let text = node.nodeName === "#text" ? node.value : "";
	for (const child of walk(node)) if (child.nodeName === "#text") text += child.value;
	return text.replace(/\s+/g, " ").trim();
}

function find(node, accepts) {
	for (const child of walk(node)) if (accepts(child)) return child;
	return null;
}

function parseUrl(link) {
	try {
		const url = new URL(String(link ?? "").trim());
		return ["https:", "http:"].includes(url.protocol) ? url : null;
	} catch {
		return null;
	}
}

// A link without what beehiiv added to it, and one to another of the publication's posts on the newsletter's own
// website. site: { host: the publication's, slugs: its imported posts', getPostUrl }.
export function cleanLink(link, site = {}) {
	const value = String(link ?? "").trim();
	if (/^mailto:/i.test(value)) return value;
	const url = parseUrl(value);
	if (!url) return null;
	const slug = /^\/p\/([^/]+)\/?$/.exec(url.pathname)?.[1];
	if (site.host && url.host === site.host && slug && site.slugs?.has(slug)) return site.getPostUrl(slug);
	if (site.host && url.searchParams.get("utm_source") === site.host) for (const name of TRACKING_PARAMS) url.searchParams.delete(name);
	return url.href;
}

// storeImage(url): the picture once it's copied, { url, width, height }, or null to keep its own address. makeVideo(video):
// a video block's HTML, or null for a plain link.
export async function convertBeehiivHtml(html, { site = {}, storeImage = async () => null, makeVideo = async () => null } = {}) {
	const source = String(html ?? "");
	if (source.length > MAX_HTML) return "";
	const root = parseFragment(source);
	const body = find(root, (node) => hasClass(node, "beehiiv__body")) ?? root;
	const nodes = [...walk(body)];
	const pictures = nodes.filter(({ nodeName }) => nodeName === "img");
	const sources = [...new Set(pictures.map((node) => parseUrl(attribute(node, "src"))?.href).filter(Boolean))];
	const images = new Map(await mapInParallel(sources.slice(0, MAX_PICTURES), async (src) => [src, await storeImage(src)]));
	for (const node of pictures) {
		const src = parseUrl(attribute(node, "src"))?.href;
		const image = images.get(src);
		setAttribute(node, "src", image?.url ?? src ?? "");
		if (image?.width && !attribute(node, "width")) {
			setAttribute(node, "width", String(image.width));
			setAttribute(node, "height", String(image.height));
		}
	}
	for (const node of nodes) if (node.nodeName === "a") setAttribute(node, "href", cleanLink(attribute(node, "href"), site) ?? "");
	const videos = new Map();
	for (const node of nodes) {
		const video = node.nodeName === "iframe" && readVideoLink(attribute(node, "src"));
		if (video && !videos.has(video.url)) videos.set(video.url, await makeVideo(video));
	}
	return cleanRichHtml(writeBlocks(body, { videos, depth: 0 }).join(""));
}

async function mapInParallel(items, run) {
	const results = [];
	for (let index = 0; index < items.length; index += PARALLEL_IMAGES) {
		results.push(...(await Promise.all(items.slice(index, index + PARALLEL_IMAGES).map(run))));
	}
	return results;
}

function isBlock(node) {
	if (BLOCKS.has(node.nodeName)) return true;
	return ["a", "span", "b", "strong", "i", "em", "u", "center"].includes(node.nodeName) && Boolean(find(node, (child) => BLOCKS.has(child.nodeName)));
}

function paragraph(content) {
	let trimmed = content.trim();
	while (trimmed.startsWith("<br>")) trimmed = trimmed.slice("<br>".length).trimStart();
	while (trimmed.endsWith("<br>")) trimmed = trimmed.slice(0, -"<br>".length).trimEnd();
	return trimmed ? [`<p>${trimmed}</p>`] : [];
}

// A container's blocks. Words and links straight in it, outside any paragraph, make one of their own.
function writeBlocks(parent, context) {
	if (context.depth > MAX_DEPTH) return paragraph(escapeHtml(textOf(parent)));
	const inner = { ...context, depth: context.depth + 1 };
	const blocks = [];
	let inline = "";
	const flush = () => {
		blocks.push(...paragraph(inline));
		inline = "";
	};
	for (const node of parent.childNodes ?? []) {
		if (DROPPED.has(node.nodeName) || hasClass(node, "beehiiv__footer")) continue;
		if (!isBlock(node)) {
			inline += writeInline(node);
			continue;
		}
		flush();
		blocks.push(...writeBlock(node, inner));
	}
	flush();
	return blocks;
}

function writeBlock(node, context) {
	const name = node.nodeName;
	if (hasClass(node, "custom_html")) return writeHtmlBlock(node);
	if (hasClass(node, "button")) return writeButton(node);
	if (hasClass(node, "twitter-tweet")) return writeLink(find(node, (child) => child.nodeName === "a"), "See the post on X");
	if (/^h[1-6]$/.test(name)) {
		const text = writeInlines(node).trim();
		return text ? [`<h${Math.min(Number(name[1]), 3)}>${text}</h${Math.min(Number(name[1]), 3)}>`] : [];
	}
	if (name === "ul" || name === "ol") return writeList(node, context);
	if (name === "blockquote") return writeQuote(node, context);
	if (name === "hr") return ["<hr>"];
	if (name === "img") return writeImage(node);
	if (name === "iframe") return writeFrame(node, context);
	if (name === "pre") return paragraph(`<code>${escapeHtml(textOf(node))}</code>`);
	if (name === "table") return writeTable(node, context);
	if (name === "a") return writeLinked(node, context);
	if (hasClass(node, "image__source") || name === "figcaption") return writeCaption(node);
	if (isBox(node)) {
		const blocks = writeBlocks(node, context);
		return blocks.length > 0 ? [`<div data-callout="">${blocks.join("")}</div>`] : [];
	}
	return writeBlocks(node, context);
}

// A colored section becomes a box, unless it's long enough to be the issue's own background, or holds another.
function isBox(node) {
	const background = readStyle(node, "background-color") || readStyle(node, "background");
	if (!hasClass(node, "section") || PLAIN_BACKGROUND.test(background)) return false;
	return textOf(node).length <= MAX_BOX_TEXT && !find(node, (child) => hasClass(child, "section"));
}

function writeInlines(node) {
	return (node.childNodes ?? []).map(writeInline).join("");
}

function writeInline(node) {
	const name = node.nodeName;
	if (name === "#text") return escapeHtml(node.value.replace(/[\t\n\r ]+/g, " "));
	if (name === "br") return "<br>";
	if (DROPPED.has(name)) return "";
	const content = writeInlines(node);
	if (!content.trim()) return content;
	const href = name === "a" ? attribute(node, "href") : "";
	if (href) return `<a href="${escapeHtml(href)}">${content}</a>`;
	return INLINE[name] ? `<${INLINE[name]}>${content}</${INLINE[name]}>` : content;
}

function writeButton(node) {
	const link = find(node, (child) => child.nodeName === "a");
	const label = link && textOf(link);
	const href = link && attribute(link, "href");
	if (!label || !href) return link ? writeBlocks(link, { videos: new Map(), depth: 1 }) : [];
	return [`<div${getButtonAttributes(readStyle(node, "text-align"))}><a href="${escapeHtml(href)}">${escapeHtml(label)}</a></div>`];
}

function writeImage(node, href = "") {
	const src = attribute(node, "src");
	if (!src) return [];
	const [width, height] = ["width", "height"].map((name) => attribute(node, name)).map((value) => (/^\d{1,4}$/.test(value) ? Number(value) : 0));
	const size = width > 0 && width <= MAX_IMAGE_WIDTH ? ` width="${width}"${height > 0 ? ` height="${height}"` : ""}` : "";
	const image = `<img src="${escapeHtml(src)}" alt="${escapeHtml(attribute(node, "alt"))}"${size}>`;
	return [href ? `<a href="${escapeHtml(href)}">${image}</a>` : image];
}

// A link around blocks: a picture keeps it, and anything else loses it rather than its layout.
function writeLinked(node, context) {
	const image = find(node, (child) => child.nodeName === "img");
	return image && !textOf(node) ? writeImage(image, attribute(node, "href")) : writeBlocks(node, context);
}

function writeCaption(node) {
	const text = (node.childNodes ?? []).map(writeInline).join("").trim();
	return text ? [`<p><em>${text}</em></p>`] : [];
}

function writeQuote(node, context) {
	const byline = find(node, (child) => hasClass(child, "blockquote__byline"));
	const blocks = writeBlocks({ childNodes: node.childNodes.filter((child) => child !== byline) }, context);
	const name = byline && textOf(byline);
	if (name) blocks.push(`<p>- ${escapeHtml(name)}</p>`);
	return blocks.length > 0 ? [`<blockquote>${blocks.join("")}</blockquote>`] : [];
}

function writeList(node, context) {
	const start = Number.parseInt(attribute(node, "start"), 10);
	const items = (node.childNodes ?? [])
		.filter((child) => child.nodeName === "li")
		.map((item) => writeBlocks(item, context).join(""))
		.filter(Boolean)
		.map((item) => `<li>${item}</li>`);
	if (items.length === 0) return [];
	return [`<${node.nodeName}${node.nodeName === "ol" && start > 1 ? ` start="${start}"` : ""}>${items.join("")}</${node.nodeName}>`];
}

// Columns read one after the other, as they do on a phone. A real table keeps its layout in an HTML block.
function writeTable(node, context) {
	if (!hasClass(node, "bh__column_wrapper")) return writeHtmlBlock(node, { isSelf: true });
	const cells = [...walk(node)].filter((child) => child.nodeName === "td" && hasClass(child, "bh__column"));
	return cells.flatMap((cell) => writeBlocks(cell, context));
}

function writeFrame(node, { videos }) {
	const src = attribute(node, "src");
	const video = readVideoLink(src);
	if (video) return videos.get(video.url) ? [videos.get(video.url)] : [`<p><a href="${escapeHtml(video.url)}">Watch the video</a></p>`];
	const url = parseUrl(src);
	return url ? [`<p><a href="${escapeHtml(url.href)}">Open on ${escapeHtml(url.hostname.replace(/^www\./, ""))}</a></p>`] : [];
}

function writeLink(link, label) {
	const href = link && attribute(link, "href");
	return href ? [`<p><a href="${escapeHtml(href)}">${label}</a></p>`] : [];
}

function writeHtmlBlock(node, { isSelf = false } = {}) {
	const markup = cleanBlockHtml(serialize(isSelf ? { nodeName: "#document-fragment", childNodes: [node] } : node));
	return markup ? [`<div${HTML_BLOCK_MARKER}>${escapeHtml(markup)}</div>`] : [];
}
