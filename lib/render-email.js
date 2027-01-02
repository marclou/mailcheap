import { BUTTON_PROBLEM, BUTTON_START_PATTERN, EMAIL_BUTTON_CLASS, getEmailButtonHtml, readButton, readButtonAlign } from "./buttons.js";
import { BOX_COLORS, EMAIL_BOX_PATTERN, calloutExtension, getEmailBoxColors, inlineCalloutStyles, readBoxColor } from "./callouts.js";
import { beforeLastTagEnd, cleanBlockHtml, cleanRichHtml, decodeEntities, expandHtmlBlocks, replaceElements } from "./clean-html.js";
import { fillText, getTexts, getTextDirection, readLanguage } from "./languages.js";
import { createMarkdownParser } from "./markdown.js";
import { withAllSections } from "./sections.js";
import { getEmailTheme, resolveTheme } from "./themes.js";
import { withUtm } from "./utm-links.js";

export const UNSUBSCRIBE_PLACEHOLDER = "{{unsubscribe_url}}";
// Generated HTML prints these instead of its own copy, so editing the campaign changes the email too.
export const SUBJECT_PLACEHOLDER = "{{subject}}";
export const PREVIEW_TEXT_PLACEHOLDER = "{{preview_text}}";
// Parts only the email needs, like a headline the archive page already shows. One can't contain an
// element with its own tag name.
const EMAIL_ONLY_ELEMENT = {
	start: /<([a-z][a-z0-9]*)\b[^>]*>/gi,
	end: /<\/([a-z][a-z0-9]*)>/gi,
	accepts: ([tag]) => /\sdata-email-only\b/i.test(tag),
};
const HIDDEN_ELEMENT = { start: /<(style|script|head)/gi, end: /<\/(style|script|head)>/gi };
const PREHEADER_ELEMENT = { start: /<(div)\b[^>]*>/gi, end: /<\/(div)>/gi, accepts: ([tag]) => /\bdata-preheader\b/i.test(tag) };
const LINK_HREF_PATTERN = /^<a\s[^>]*href="([^"]+)"/i;
const WEB_ADDRESS_PATTERN = /^https?:\/\/\S+$/i;
const LINK_ELEMENT = { start: /<(a)\s[^>]*>/gi, end: /<\/(a)>/gi, accepts: ([tag]) => LINK_HREF_PATTERN.test(tag), replace: linkText };
const BUTTON_END_PATTERN = /<\/(div)>/gi;
const FONT_STACK = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const AUTHOR_IMAGE_PATTERN = /^https:\/\/[^\s"'<>]+$/;
const DEFAULT_EMAIL_THEME = getEmailTheme(resolveTheme(null));
const DARK_MODE_QUERY = "@media (prefers-color-scheme: dark)";
// An HTML document's start, after an XML declaration at most: whitespace and a byte order mark can come first.
const HTML_DOCUMENT_PATTERN = /^[\s\uFEFF]*(?:<\?xml[^>]*>\s*)?<(?:!doctype\s+html|html)\b/i;
// What preheaders pad themselves with so inboxes show nothing after them: shown as nothing, so plain text drops them too.
const INVISIBLE_ENTITY_PATTERN = /&(?:zwnj|zwj|shy|lrm|rlm);/gi;
const INVISIBLE_CHARACTER_PATTERN = /[\u00ad\u034f\u200b-\u200f\u2060\ufeff]/g;
// What's painted inline, which mail apps in dark mode repaint in the theme's dark colors (colorSchemeStyles).
const DARK = {
	page: "email-page",
	text: "email-text",
	muted: "email-muted",
	faint: "email-faint",
	rule: "email-rule",
	box: "email-box",
};

const parseMarkdown = createMarkdownParser(calloutExtension({ isEmail: true }));

// A gray box's class is the one boxes always had.
function getBoxClass(color) {
	const name = readBoxColor(color);
	return name === "gray" ? DARK.box : `${DARK.box}-${name}`;
}

// A box in the theme's color is a button's: what's in it takes its text color, and its buttons the colors swapped.
function themeBoxStyles(colors, { isRtl = false } = {}) {
	const box = `.body .${getBoxClass("theme")}`;
	const quoteBorder = isRtl ? "border-right-color" : "border-left-color";
	return `${["h1", "h2", "h3", "a", "blockquote"].map((tag) => `${box} ${tag}`).join(", ")} { color: inherit; }
${box} blockquote { ${quoteBorder}: currentColor; }
${box} .${EMAIL_BUTTON_CLASS}, ${box} .${EMAIL_BUTTON_CLASS} a { background: ${colors.buttonText} !important; color: ${colors.button} !important; }`;
}

// Each box color in the theme's dark colors.
function boxDarkStyles(dark, { isRtl = false } = {}) {
	const boxes = BOX_COLORS.map((color) => {
		const { background, text } = getEmailBoxColors(dark, color);
		return `.${getBoxClass(color)} { background: ${background} !important;${text ? ` color: ${text} !important;` : ""} }`;
	});
	return [...boxes, themeBoxStyles(dark, { isRtl })].join("\n");
}

export function escapeHtml(value) {
	return String(value ?? "")
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
}

function stripTags(html) {
	return beforeLastTagEnd(html, (part) => part.replace(/<[^>]+>/g, ""));
}

// A link written as its address shows once, as where it leads: with the UTM parameters it got (lib/utm-links.js).
function linkText([tag], label) {
	const href = LINK_HREF_PATTERN.exec(tag)[1];
	const text = stripTags(label).trim();
	return !text || text === href || WEB_ADDRESS_PATTERN.test(text) ? href : `${text} (${href})`;
}

export function htmlToText(html) {
	const visible = beforeLastTagEnd(replaceElements(String(html ?? ""), HIDDEN_ELEMENT), (part) =>
		replaceElements(replaceElements(part, PREHEADER_ELEMENT), LINK_ELEMENT)
	);
	const blocks = visible
		.replace(/<br\s*\/?>/gi, "\n")
		.replace(/<\/(p|div|h[1-6]|li|tr|table|blockquote)>/gi, "\n\n");
	const text = decodeEntities(stripTags(beforeLastTagEnd(blocks, (part) => part.replace(/<li[^>]*>/gi, "• "))).replace(INVISIBLE_ENTITY_PATTERN, ""));
	return (
		text
			.replace(INVISIBLE_CHARACTER_PATTERN, "")
			// HTML shows a run of spaces as one, and its indentation not at all.
			.replace(/[ \t\u00a0]+/g, " ")
			.replace(/ ?\n ?/g, "\n")
			.replace(/\n{3,}/g, "\n\n")
			.trim()
	);
}

// A whole HTML document, like an issue another app built, rather than the editor's HTML: it goes out as it is.
export function isHtmlDocument(html) {
	return HTML_DOCUMENT_PATTERN.test(String(html ?? ""));
}

// The editor saves "<p></p>" for an empty document, so content means words or a picture, an HTML block's included.
export function hasContent(body) {
	const html = expandHtmlBlocks(body);
	return /<img\b/i.test(html) || htmlToText(html).length > 0;
}

function hasText(html) {
	return stripTags(html).replace(/&nbsp;|\u00a0/g, " ").trim().length > 0;
}

// Each button of an issue's HTML (lib/buttons.js) through draw({ href, label, align }). A <div> marked as one that holds
// anything but one link stays as it is.
function replaceButtons(html, draw) {
	return replaceElements(html, {
		start: BUTTON_START_PATTERN,
		end: BUTTON_END_PATTERN,
		replace: (tag, content) => {
			const button = readButton(content);
			return button ? draw({ ...button, align: readButtonAlign(tag[2]) }) : `${tag[0]}${content}</div>`;
		},
	});
}

// A button without text has nothing to show.
function drawButtons(html, theme) {
	return replaceButtons(html, (button) => (hasText(button.label) ? getEmailButtonHtml(button, theme) : ""));
}

// A button readers couldn't use, without text or a link, holds the issue: what to do about it, or null. body: the
// editor's HTML or Markdown, whose buttons are its HTML. Those in a section count, whoever sees them.
export function findButtonProblem(body) {
	const html = String(body ?? "");
	if (!/data-button/i.test(html)) return null;
	let isBroken = false;
	replaceButtons(cleanRichHtml(withAllSections(html)), (button) => {
		isBroken ||= !button.href || !hasText(button.label);
		return "";
	});
	return isBroken ? BUTTON_PROBLEM : null;
}

// Some clients drop <style>, so editor content carries its layout inline. Images sit where the editor
// put them, centered unless aligned left or right, and the paragraph the editor puts inside each list
// item loses its margin. Buttons are drawn, and HTML blocks come in last, with their own styles.
function richEmailBody(html, theme) {
	const body = inlineCalloutStyles(cleanRichHtml(html))
		.replaceAll("<li><p>", '<li><p style="margin:0;">')
		.replace(/<img\b([^>]*)>/gi, (_, attributes) => {
			const align = attributes.match(/\sdata-align="(left|right)"/)?.[1];
			const margin = IMAGE_MARGINS[align] ?? IMAGE_MARGINS.center;
			const kept = attributes.replace(/\sdata-align="[^"]*"/, "");
			return `<img style="display:block;max-width:100%;height:auto;margin:${margin};border-radius:${theme.radius.image}px;"${kept}>`;
		});
	return expandHtmlBlocks(drawButtons(body, theme), cleanEmailBlockHtml);
}

// An HTML block's pictures have the corners its own styles give them, square without any, as on the website
// (app/globals.css), not the rounded ones the email's stylesheet gives pictures (headStyles). Cleaned, each <img> has no
// slash, its values no quote, and its style is name:value pairs.
function cleanEmailBlockHtml(html) {
	return cleanBlockHtml(html).replace(/<img\b([^>]*)>/gi, (tag, attributes) => {
		const style = /\sstyle="([^"]*)"/.exec(attributes);
		if (style && /(?:^|;)border-(?:[a-z]+-)*radius:/.test(style[1])) return tag;
		return style ? tag.replace(style[0], ` style="${style[1]};border-radius:0"`) : `<img${attributes} style="border-radius:0">`;
	});
}

const IMAGE_MARGINS = { left: "24px auto 24px 0", center: "24px auto", right: "24px 0 24px auto" };
// The built-in confirmation and last-chance buttons as they were before the editor, which the copies owners edited in
// Markdown still have (lib/confirmation-content.js).
const BUTTON_STYLE_PATTERN = /(<a\s[^>]*style="display:inline-block;)background:#18181b;color:#ffffff;([^"]*?)border-radius:\d+px;/gi;

// Boxes and buttons are written in MailCheap's colors: a theme repaints them, and a box takes its dark mode's class.
function themeInlineStyles(html, theme) {
	const boxed = html.replace(EMAIL_BOX_PATTERN, (_, color) => {
		const { background, text } = getEmailBoxColors(theme, color);
		const style = `margin:24px 0;padding:24px 24px ${Math.max(0, 24 - theme.gap)}px;border-radius:${theme.radius.box}px;background:${background};${text ? `color:${text};` : ""}`;
		return `<div class="${getBoxClass(color)}" style="${style}">`;
	});
	if (theme.isDefault) return boxed;
	return boxed.replace(
		BUTTON_STYLE_PATTERN,
		(_, start, middle) => `${start}background:${theme.button};color:${theme.buttonText};${middle}border-radius:${theme.radius.button}px;`
	);
}

// The footer's first sentence, in the newsletter's language, which the campaign editor shows under the issue too
// (components/FooterEmail.jsx). A confirmation email's reader hasn't subscribed yet, and may have been invited rather
// than signed up. name: escaped already for HTML.
export function getFooterReason(name, { isConfirmation = false, language } = {}) {
	const texts = getTexts(language);
	return fillText(isConfirmation ? texts.confirmReason : texts.reason, { name: name || texts.thisNewsletter });
}

// The footer runs the way its language does, whichever way the issue above it runs.
function footerHtml({ newsletter, unsubscribeUrl, theme, isConfirmation }) {
	const texts = getTexts(newsletter?.language);
	const direction = getTextDirection(newsletter);
	const address = newsletter?.postalAddress
		? `<br>${escapeHtml(newsletter.postalAddress)}`
		: "";
	return `<tr><td class="${DARK.muted} ${DARK.rule}"${direction === "rtl" ? ' dir="rtl" align="right"' : ""} style="padding:32px 0 0;font-size:12px;line-height:1.6;color:${theme.muted};border-top:1px solid ${theme.border};${direction === "rtl" ? "text-align:right;" : ""}">
${getFooterReason(escapeHtml(newsletter?.name), { isConfirmation, language: newsletter?.language })} <a class="${DARK.muted}" href="${unsubscribeUrl}" style="color:${theme.muted};text-decoration:underline;">${escapeHtml(texts.unsubscribe)}</a>${address}
</td></tr>`;
}

function footerText({ newsletter, unsubscribeUrl, isConfirmation }) {
	return [
		"—",
		getFooterReason(newsletter?.name, { isConfirmation, language: newsletter?.language }),
		`${getTexts(newsletter?.language).unsubscribe}: ${unsubscribeUrl}`,
		newsletter?.postalAddress,
	]
		.filter(Boolean)
		.join("\n");
}

function preheaderHtml(previewText) {
	if (!previewText) return "";
	// Padding characters stop clients from pulling body text into the inbox preview.
	return `<div style="display:none;max-height:0;overflow:hidden;opacity:0;" data-preheader>${escapeHtml(previewText)}${"&#847;&zwnj;&nbsp;".repeat(40)}</div>`;
}

function readOnlineLink(webUrl, color = "#a1a1aa", texts = getTexts()) {
	return `<a class="${DARK.faint}" href="${escapeHtml(webUrl)}" style="color:${color};text-decoration:none;">${escapeHtml(texts.readOnline)}</a>`;
}

// "By <name>", after their picture when they have one: an author's email never shows (lib/author-rules.js).
function bylineHtml(author, color, texts = getTexts(), { isRtl = false } = {}) {
	const imageGap = isRtl ? "margin-left:8px;" : "margin-right:8px;";
	const image = AUTHOR_IMAGE_PATTERN.test(author.imageUrl ?? "")
		? `<img src="${escapeHtml(author.imageUrl)}" width="24" height="24" alt="" style="display:inline-block;width:24px;height:24px;border:0;border-radius:12px;object-fit:cover;vertical-align:middle;${imageGap}">`
		: "";
	return `${image}<span class="${DARK.muted}" style="color:${color};vertical-align:middle;">${fillText(escapeHtml(texts.byline), { name: escapeHtml(author.name) })}</span>`;
}

// The row above the content: the byline at the start, the link to the issue's page at the end. Mail clients treat
// align left/right as physical, so rtl swaps them.
function topRowHtml({ webUrl, author, theme, texts }) {
	const isRtl = theme.dir === "rtl";
	const start = isRtl ? "right" : "left";
	const end = isRtl ? "left" : "right";
	const endGap = isRtl ? "padding-right:16px;" : "padding-left:16px;";
	if (!author) {
		return webUrl ? `<tr><td align="${end}" style="padding:0 0 24px;font-size:12px;line-height:1;">${readOnlineLink(webUrl, theme.faint, texts)}</td></tr>\n` : "";
	}
	const readOnline = webUrl
		? `<td align="${end}" valign="middle" style="font-size:12px;line-height:24px;white-space:nowrap;${endGap}">${readOnlineLink(webUrl, theme.faint, texts)}</td>`
		: "";
	return `<tr><td style="padding:0 0 24px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="${start}" valign="middle" style="font-size:14px;line-height:24px;">${bylineHtml(author, theme.muted, texts, { isRtl })}</td>${readOnline}</tr></table></td></tr>\n`;
}

// A whole HTML email with its own copies of the subject and the preview text in.
export function fillFields(html, { subject, previewText }) {
	return html
		.replaceAll(SUBJECT_PLACEHOLDER, escapeHtml(subject))
		.replaceAll(PREVIEW_TEXT_PLACEHOLDER, escapeHtml(previewText));
}

// Web fonts sit in @media screen, which Outlook on Windows skips: it would otherwise drop the fallbacks for Times New
// Roman. It gets its own fonts instead, in a block only it reads.
function headStyles(theme) {
	const { fonts, gap } = theme;
	const isRtl = theme.dir === "rtl";
	const quotePad = isRtl
		? `padding-right: 16px; border-right: 3px solid ${theme.border};`
		: `padding-left: 16px; border-left: 3px solid ${theme.border};`;
	const listPad = isRtl ? "padding-right: 1.4em; padding-left: 0;" : "";
	const heading = [
		fonts.heading && ` font-family: ${fonts.heading};`,
		theme.headingWeight && ` font-weight: ${theme.headingWeight};`,
		theme.headingTracking && ` letter-spacing: ${theme.headingTracking};`,
	].join("");
	const outlook = fonts.outlookBody
		? `\n<!--[if mso]><style>body, table, td, p, a, li, blockquote { font-family: ${fonts.outlookBody} !important; } h1, h2, h3 { font-family: ${fonts.outlookHeading} !important; }</style><![endif]-->`
		: "";
	return `<style>
${fonts.faces ? `@media screen { ${fonts.faces} }\n` : ""}.body a { color: ${theme.link}; }
.body img { max-width: 100%; height: auto; border-radius: ${theme.radius.image}px;${theme.mode === "dark" ? " background: #ffffff;" : ""} }
.body h1, .body h2, .body h3 { line-height: 1.3; margin: ${gap * 2}px 0 ${Math.round(gap * 0.75)}px; color: ${theme.heading};${heading} }
.body p, .body ul, .body ol { margin: 0 0 ${gap}px;${listPad ? ` ${listPad}` : ""} }
.body blockquote { margin: 0 0 ${gap}px; ${quotePad} color: ${theme.quote}; }
.body code { font-family: ui-monospace, Menlo, monospace; font-size: 14px; background: ${theme.surface}; padding: 2px 4px; border-radius: 4px; }
.body hr { border: 0; border-top: 1px solid ${theme.border}; margin: ${gap * 2}px 0; }
${BOX_COLORS.map((color) => `.body .${getBoxClass(color)} > :first-child`).join(", ")} { margin-top: 0; }
${themeBoxStyles(theme, { isRtl })}
.body .${getBoxClass("soft")} a { color: inherit; }
</style>${outlook}`;
}

// Mail apps that follow a reader's dark mode, like Apple Mail and Outlook, paint the theme's dark colors over the light
// ones, which only !important replaces where they're written inline, and give pictures the website's white backdrop.
// Gmail reads none of it and darkens the light colors itself. An HTML block keeps the colors written in it, as on the
// website. A <style> of its own, so an app that drops what it can't read keeps the email's other styles. An email in one
// mode for everyone has no dark colors, and only says which mode it's in.
function colorSchemeStyles({ scheme, dark, dir }) {
	const root = `:root { color-scheme: ${scheme}; supported-color-schemes: ${scheme}; }`;
	if (!dark) return `<style>\n${root}\n</style>`;
	const isRtl = dir === "rtl";
	const quoteBorder = isRtl ? "border-right-color" : "border-left-color";
	return `<style>
${root}
${DARK_MODE_QUERY} {
.${DARK.page} { background: ${dark.background} !important; }
.${DARK.text} { color: ${dark.text} !important; }
.${DARK.muted} { color: ${dark.muted} !important; }
.${DARK.faint} { color: ${dark.faint} !important; }
.${DARK.rule} { border-color: ${dark.border} !important; }
${boxDarkStyles(dark, { isRtl })}
.${EMAIL_BUTTON_CLASS}, .${EMAIL_BUTTON_CLASS} a { background: ${dark.button} !important; color: ${dark.buttonText} !important; }
.body a { color: ${dark.link}; }
.body h1, .body h2, .body h3 { color: ${dark.heading}; }
.body blockquote { ${quoteBorder}: ${dark.border}; color: ${dark.quote}; }
.body code { background: ${dark.surface}; }
.body hr { border-top-color: ${dark.border}; }
.body img { background: #ffffff; }
}
</style>`;
}

// The email as a mail app in mode shows it, for previews: its dark colors always apply, or never.
export function withEmailMode(html, mode) {
	return html.replaceAll(DARK_MODE_QUERY, mode === "dark" ? "@media all" : "@media not all");
}

function wrapMarkdownBody({ bodyHtml, subject, previewText, footer, webUrl, author, theme, newsletter }) {
	const language = readLanguage(newsletter?.language);
	const isRtl = theme.dir === "rtl";
	// ltr emails stay as they always were: no dir attribute, no text-align. rtl marks the document and the content.
	const htmlDir = isRtl ? ' dir="rtl"' : "";
	const bodyAlign = isRtl ? "text-align:right;" : "";
	const bodyDir = isRtl ? ' dir="rtl"' : "";
	const bodyStyle = bodyAlign ? ` style="${bodyAlign}"` : "";
	return `<!DOCTYPE html>
<html lang="${language}"${htmlDir}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="${theme.scheme}">
<meta name="supported-color-schemes" content="${theme.scheme}">
<title>${escapeHtml(subject)}</title>
${headStyles(theme)}
${colorSchemeStyles(theme)}
</head>
<body class="${DARK.page}" style="margin:0;padding:0;background:${theme.background};"${bodyDir}>
${preheaderHtml(previewText)}
<table role="presentation" class="${DARK.page}" width="100%" cellpadding="0" cellspacing="0" style="background:${theme.background};"${bodyDir}>
<tr><td align="${theme.align}" style="padding:${theme.padding};">
<table role="presentation" class="${DARK.text}" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;font-family:${theme.fonts.body};font-size:16px;line-height:${theme.lineHeight};color:${theme.text};${bodyAlign}"${bodyDir}>
${topRowHtml({ webUrl, author, theme, texts: getTexts(language) })}<tr><td class="body"${bodyDir}${bodyStyle}>${bodyHtml}</td></tr>
${footer}
</table>
</td></tr>
</table>
</body>
</html>`;
}

// The editor's preview of an HTML block (components/BlockHtml.jsx): cleaned as emails clean it, in the newsletter's
// email design. null when nothing of it is left.
export function renderBlockPreview(html, newsletter) {
	const block = cleanEmailBlockHtml(html);
	if (!block) return null;
	const theme = getEmailTheme(resolveTheme(newsletter?.theme));
	const isRtl = theme.dir === "rtl";
	const htmlDir = isRtl ? ' dir="rtl"' : "";
	const bodyAlign = isRtl ? "text-align:right;" : "";
	return `<!DOCTYPE html>
<html lang="en"${htmlDir}>
<head>
<meta charset="utf-8">
<meta name="color-scheme" content="${theme.mode}">
<base target="_blank">
${headStyles(theme)}
</head>
<body style="margin:0;background:${theme.background};font-family:${theme.fonts.body};font-size:16px;line-height:${theme.lineHeight};color:${theme.text};${bodyAlign}"${htmlDir}>
<div class="body" style="display:flow-root;${bodyAlign}"${htmlDir}>${themeInlineStyles(block, theme)}</div>
</body>
</html>`;
}

// Generated HTML (an issue built by another app) keeps its own design, theme aside, and gets the footer appended.
function withFooter({ html, newsletter, unsubscribeUrl, previewText, webUrl, author }) {
	const footer = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:0 20px 32px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;font-family:${FONT_STACK};">${footerHtml({ newsletter, unsubscribeUrl, theme: DEFAULT_EMAIL_THEME })}</table></td></tr></table>`;
	const texts = getTexts(newsletter?.language);
	const direction = getTextDirection(newsletter);
	const dirAttribute = direction === "rtl" ? ' dir="rtl"' : "";
	// Its column width is unknown, so the byline and the link sit centered above it.
	const byline = author
		? `<div style="padding:12px 16px 0;text-align:center;font-family:${FONT_STACK};font-size:13px;line-height:24px;"${dirAttribute}>${bylineHtml(author, DEFAULT_EMAIL_THEME.muted, texts, { isRtl: direction === "rtl" })}</div>`
		: "";
	const readOnline = webUrl
		? `<div style="padding:${author ? 4 : 12}px 16px 0;text-align:center;font-family:${FONT_STACK};font-size:12px;line-height:1.4;"${dirAttribute}>${readOnlineLink(webUrl, undefined, texts)}</div>`
		: "";
	const top = `${preheaderHtml(previewText)}${byline}${readOnline}`;
	// Only a <body before the last ">" can match; when one does, so does the first, where the replace stops.
	const hasBody = /<body[^>]*>/i.test(html.slice(0, html.lastIndexOf(">") + 1));
	const withTop = hasBody ? html.replace(/<body[^>]*>/i, (match) => `${match}${top}`) : `${top}${html}`;
	if (withTop.includes(UNSUBSCRIBE_PLACEHOLDER)) return withTop;
	return /<\/body>/i.test(withTop) ? withTop.replace(/<\/body>/i, `${footer}</body>`) : `${withTop}${footer}`;
}

// HTML issues built elsewhere may rely on their own site's CSS to keep images inside the column.
export function withResponsiveImages(html) {
	const style = "<style>img{max-width:100%;height:auto}</style>";
	return beforeLastTagEnd(html, (part) => part.replace(/<head([^>]*)>/i, (head) => `${head}${style}`));
}

// An editor's or a Markdown issue's content as its emails have it, between what's above it and the footer: what the
// content check reads (lib/content-review.js). A theme changes its colors and fonts, never its words or its links.
export function renderEmailBody({ format = "markdown", markdown = "", html = "", theme = DEFAULT_EMAIL_THEME }) {
	return themeInlineStyles(format === "rich" ? richEmailBody(html, theme) : drawButtons(parseMarkdown(markdown), theme), theme);
}

export function renderEmail({
	format = "markdown",
	markdown: source = "",
	html = "",
	subject = "",
	previewText = "",
	newsletter,
	unsubscribeUrl = UNSUBSCRIBE_PLACEHOLDER,
	// The issue's archive page, linked at the top of the email.
	webUrl = null,
	// Public archive pages: same design, no subscriber footer.
	isWebVersion = false,
	// Where the theme's fonts are served from: the app's URL in sent emails, the page's own host in previews.
	fontBaseUrl = "",
	// The byline, { name, imageUrl }, when the issue's author shows in emails (getAuthorByline). Pages show their own.
	author = null,
	// The confirmation email, whose footer doesn't say its reader subscribed.
	isConfirmation = false,
	// { source, campaign } in sent emails: the content's links get them as UTM parameters (lib/utm-links.js).
	utm = null,
}) {
	const readOnlineUrl = isWebVersion ? null : webUrl;
	const byline = isWebVersion || !author?.name ? null : author;
	const linkTags = isWebVersion ? null : utm;
	if (format === "html") {
		const filled = fillFields(html, { subject, previewText });
		const rendered = isWebVersion
			? beforeLastTagEnd(filled, (part) => replaceElements(part, EMAIL_ONLY_ELEMENT))
			: withFooter({ html: withUtm(filled, linkTags), newsletter, unsubscribeUrl, previewText, webUrl: readOnlineUrl, author: byline });
		const text = htmlToText(rendered.replaceAll(UNSUBSCRIBE_PLACEHOLDER, unsubscribeUrl));
		return { html: rendered, text, bytes: byteLength(rendered) };
	}

	const theme = getEmailTheme(resolveTheme(newsletter?.theme), fontBaseUrl);
	const bodyHtml = withUtm(renderEmailBody({ format, markdown: source, html, theme }), linkTags);
	const footer = isWebVersion ? "" : footerHtml({ newsletter, unsubscribeUrl, theme, isConfirmation });
	const rendered = wrapMarkdownBody({ bodyHtml, subject, previewText, footer, webUrl: readOnlineUrl, author: byline, theme, newsletter });
	const texts = getTexts(newsletter?.language);
	const readOnlineText = readOnlineUrl ? `${texts.readOnline}: ${readOnlineUrl}\n\n` : "";
	const bylineText = byline ? `${fillText(texts.byline, { name: byline.name })}\n\n` : "";
	const text = isWebVersion
		? htmlToText(bodyHtml)
		: `${readOnlineText}${bylineText}${htmlToText(bodyHtml)}\n\n${footerText({ newsletter, unsubscribeUrl, isConfirmation })}`;
	return { html: rendered, text, bytes: byteLength(rendered) };
}

function byteLength(value) {
	return new TextEncoder().encode(value).length;
}
