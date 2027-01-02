import assert from "node:assert/strict";
import { test } from "node:test";
import { renderIssueBody } from "../lib/archive-content.js";
import { cleanRichHtml } from "../lib/clean-html.js";
import { getContrast, mixColors } from "../lib/colors.js";
import { markdownToHtml } from "../lib/markdown.js";
import { renderEmail } from "../lib/render-email.js";
import { sanitizeIssueHtml } from "../lib/safe-html.js";
import { THEME_PRESETS, getEmailTheme, resolveTheme } from "../lib/themes.js";

test("editor boxes keep only their marker, other divs become plain layout", () => {
	const html = cleanRichHtml(`<div data-callout="" style="background:#fff8e6"><p>Update</p></div>
<div style="background-color:#fcf5ff;padding:0"><p>Tint</p></div>`);
	assert.ok(html.includes('<div data-callout=""><p>Update</p></div>'));
	assert.ok(html.includes("<div><p>Tint</p></div>"));
	assert.ok(!html.includes("#fff8e6"));
});

test("highlights lose their inline colors", () => {
	const html = cleanRichHtml('<p><mark style="background-color:#fff4d1">Margin.</mark></p>');
	assert.ok(html.includes("<mark>Margin.</mark>"));
});

const markdown = "Intro\n\n:::box\n**Project update**\n\n- Shipped the editor\n:::\n\n:::box\nSponsor\n:::\n\nOutro";

test("Markdown boxes become archive boxes", () => {
	const { html } = renderIssueBody({ format: "markdown", markdown });
	assert.ok(
		html.includes('<div data-callout=""><p><strong>Project update</strong></p>\n<ul>\n<li>Shipped the editor</li>\n</ul>\n</div>')
	);
	assert.ok(html.includes('<div data-callout=""><p>Sponsor</p>'));
	assert.ok(html.includes("<p>Outro</p>"));
});

test("Markdown boxes are gray inline-styled boxes in emails", () => {
	const { html, text } = renderEmail({ format: "markdown", markdown, newsletter: { name: "Field notes" } });
	assert.equal(html.split("border-radius:12px;background:#f4f4f5;").length - 1, 2);
	assert.ok(!html.includes(":::"));
	assert.match(text, /Shipped the editor/);
});

test("a box keeps its color by name, and only one of the box colors", () => {
	const html = cleanRichHtml(
		'<div data-callout="" data-color="yellow"><p>Tip</p></div><div data-callout="" data-color="gray"><p>Gray</p></div><div data-callout="" data-color="red;background:url(x)"><p>Odd</p></div>'
	);
	assert.ok(html.includes('<div data-callout="" data-color="yellow"><p>Tip</p></div>'));
	assert.ok(html.includes('<div data-callout=""><p>Gray</p></div>'));
	assert.ok(html.includes('<div data-callout=""><p>Odd</p></div>'));
	assert.equal(sanitizeIssueHtml('<div data-callout="" data-color="theme">A</div>'), '<div data-callout="" data-color="theme">A</div>');
	assert.ok(!sanitizeIssueHtml('<div data-callout="" data-color="red">A</div>').includes("red"));
});

test("Markdown names a box's color after :::box", () => {
	assert.equal(markdownToHtml(":::box green\nDone\n:::"), '<div data-callout="" data-color="green"><p>Done</p>\n</div>\n');
	assert.equal(markdownToHtml(":::box purple\nDone\n:::"), '<div data-callout=""><p>Done</p>\n</div>\n');
});

test("emails paint a box in the theme's color like its buttons, and tints with their dark versions", () => {
	const theme = { preset: "sunset" };
	const { html } = renderEmail({
		format: "rich",
		html: '<div data-callout="" data-color="theme"><h2>Deal</h2><p>60% off</p></div><div data-callout="" data-color="yellow"><p>Tip</p></div><p>After</p>',
		newsletter: { name: "Field notes", theme },
	});
	const { light, dark } = resolveTheme(theme).modes;
	assert.match(html, new RegExp(`class="email-box-theme" style="[^"]*background:${light.colors.accent};color:${light.palette.onAccent};`));
	assert.match(html, /class="email-box-yellow" style="[^"]*background:#[0-9a-f]{6};"/);
	assert.ok(html.includes(".body .email-box-theme h1, .body .email-box-theme h2"));
	assert.ok(html.includes(`.email-box-theme { background: ${dark.colors.accent} !important;`));
	assert.match(html, /\.email-box-yellow \{ background: #[0-9a-f]{6} !important; \}/);
	assert.ok(!html.includes("data-box-color"));
});

test("a soft box is a light tint of the theme's color, its text and links easy to read on it in every theme", () => {
	assert.equal(markdownToHtml(":::box soft\nDone\n:::"), '<div data-callout="" data-color="soft"><p>Done</p>\n</div>\n');
	assert.equal(sanitizeIssueHtml('<div data-callout="" data-color="soft">A</div>'), '<div data-callout="" data-color="soft">A</div>');
	for (const { id } of THEME_PRESETS) {
		const { html } = renderEmail({
			format: "rich",
			html: '<div data-callout="" data-color="soft"><p>A <a href="https://example.com">link</a></p></div>',
			newsletter: { name: "Field notes", theme: { preset: id } },
		});
		const [, light] = /class="email-box-soft" style="[^"]*background:(#[0-9a-f]{6});"/.exec(html);
		const [, dark] = /^\.email-box-soft \{ background: (#[0-9a-f]{6}) !important; \}$/m.exec(html);
		const email = getEmailTheme(resolveTheme({ preset: id }));
		assert.equal(light, mixColors(email.background, email.button, 0.18), id);
		assert.ok(getContrast(email.text, light) >= 4.5, `${id} light`);
		assert.ok(getContrast(email.dark.text, dark) >= 4.5, `${id} dark`);
		assert.match(html, /^\.body \.email-box-soft a \{ color: inherit; \}$/m);
	}
});
