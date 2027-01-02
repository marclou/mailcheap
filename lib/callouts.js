import { mixColors } from "./colors.js";

// Boxes set a part of an issue apart, like an update or a sponsor: a container in the page's own colors, gray unless
// it's given one of BOX_COLORS. An issue keeps one as <div data-callout="">, with data-color="…" unless it's gray, and
// keeps its color's name rather than the color, so a box follows the newsletter's theme and its dark mode: theme is
// the theme's accent, the others a tint of the page, soft with that accent. Emails (lib/render-email.js) and the website (app/globals.css)
// paint it.
export const BOX_COLORS = ["gray", "theme", "soft", "yellow", "green", "blue", "pink"];
export const BOX_COLOR_LABELS = { gray: "Gray", theme: "Theme", soft: "Soft", yellow: "Yellow", green: "Green", blue: "Blue", pink: "Pink" };
export const CALLOUT_ATTRIBUTES = ' data-callout=""';

// What each tint mixes into the page, as much as BOX_TINT of it (app/globals.css mixes the same).
const BOX_HUES = { yellow: "#eab308", green: "#22c55e", blue: "#3b82f6", pink: "#ec4899" };
const BOX_TINT = 0.18;

const CALLOUT_PATTERN = /^:::box(?:[ \t]+([a-z]+))?[ \t]*\n([\s\S]*?)\n:::[ \t]*(?:\n+|$)/;
const CALLOUT_OPEN_PATTERN = /^:::box(?:[ \t]+[a-z]+)?[ \t]*\n/;
const CALLOUT_START_PATTERN = /^:::box/m;
// A box with no ":::" line after it is read to the end of the document, again for each line after it.
const MAX_UNCLOSED = 10;
const CALLOUT_TAG_PATTERN = /<div\b[^>]*\bdata-callout\b[^>]*>/g;
const COLOR_ATTRIBUTE_PATTERN = /\sdata-color\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
// Email clients only apply inline styles; the bottom padding is shorter because the last paragraph
// keeps its 16px margin.
export const EMAIL_BOX_TAG = '<div style="margin:24px 0;padding:24px 24px 8px;border-radius:12px;background:#f4f4f5;">';
// A box as emails write it before the theme paints it: EMAIL_BOX_TAG, with its color unless it's gray.
export const EMAIL_BOX_PATTERN = new RegExp(
	`<div (?:data-box-color="(${BOX_COLORS.join("|")})" )?${EMAIL_BOX_TAG.slice("<div ".length).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`,
	"g"
);

export function readBoxColor(value) {
	return BOX_COLORS.includes(value) ? value : "gray";
}

// A box's <div> attributes as the cleaner keeps them: the marker, and its color unless it's gray.
export function getCalloutAttributes(color) {
	const name = readBoxColor(color);
	return name === "gray" ? CALLOUT_ATTRIBUTES : `${CALLOUT_ATTRIBUTES} data-color="${name}"`;
}

function getEmailBoxTag(color) {
	const name = readBoxColor(color);
	return name === "gray" ? EMAIL_BOX_TAG : EMAIL_BOX_TAG.replace("<div ", `<div data-box-color="${name}" `);
}

// A box's colors in an email whose colors are { background, surface, button, buttonText }: its background, and its
// text when it has its own. The theme's is its buttons'.
export function getEmailBoxColors(colors, color) {
	const name = readBoxColor(color);
	if (name === "theme") return { background: colors.button, text: colors.buttonText };
	const hue = name === "soft" ? colors.button : BOX_HUES[name];
	if (hue) return { background: mixColors(colors.background, hue, BOX_TINT), text: null };
	return { background: colors.surface, text: null };
}

export function inlineCalloutStyles(html) {
	return html.replace(CALLOUT_TAG_PATTERN, (tag) => {
		const match = COLOR_ATTRIBUTE_PATTERN.exec(tag);
		return getEmailBoxTag(match?.[1] ?? match?.[2] ?? match?.[3]);
	});
}

// Markdown: a box starts with a ":::box" line, or ":::box yellow" for one of BOX_COLORS, and ends with a ":::" line.
export function calloutExtension({ isEmail = false } = {}) {
	let progress = { unclosed: 0, read: 0, readLimit: 0 };
	return {
		hooks: {
			preprocess(markdown) {
				progress = { unclosed: 0, read: 0, readLimit: 10 * markdown.length + 10_000 };
				return markdown;
			},
		},
		extensions: [
			{
				name: "callout",
				level: "block",
				// Lets a box end the paragraph above it without a blank line. marked asks before every
				// paragraph, and reads what follows a cut again up to the next blank line, so this looks
				// that far and gives up past a few reads of the document, or once boxes stop closing.
				start(src) {
					if (progress.read > progress.readLimit || progress.unclosed >= MAX_UNCLOSED) return undefined;
					const end = src.search(/\n[ \t]*\n/);
					const paragraph = end === -1 ? src : src.slice(0, end);
					progress.read += paragraph.length;
					return CALLOUT_START_PATTERN.exec(paragraph)?.index;
				},
				tokenizer(src) {
					if (progress.unclosed >= MAX_UNCLOSED || !CALLOUT_OPEN_PATTERN.test(src)) return undefined;
					const match = CALLOUT_PATTERN.exec(src);
					if (!match) {
						progress.unclosed += 1;
						return undefined;
					}
					const token = { type: "callout", raw: match[0], color: readBoxColor(match[1]), tokens: [] };
					this.lexer.blockTokens(match[2], token.tokens);
					return token;
				},
				renderer(token) {
					const open = isEmail ? getEmailBoxTag(token.color) : `<div${getCalloutAttributes(token.color)}>`;
					return `${open}${this.parser.parse(token.tokens)}</div>\n`;
				},
			},
		],
	};
}
