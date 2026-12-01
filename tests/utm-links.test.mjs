import assert from "node:assert/strict";
import { test } from "node:test";
import { UNSUBSCRIBE_PLACEHOLDER, renderEmail } from "../lib/render-email.js";
import { withUtm } from "../lib/utm-links.js";

const utm = { source: "the-weekly", campaign: "issue-12" };
const TAGS = "utm_source=the-weekly&amp;utm_medium=email&amp;utm_campaign=issue-12";
const TEXT_TAGS = TAGS.replaceAll("&amp;", "&");
const newsletter = { name: "The Weekly", slug: "the-weekly", postalAddress: "1 Main St, Paris" };

test("an email's links get the newsletter's and the issue's UTM parameters", () => {
	assert.equal(withUtm('<a href="https://example.com/shop">Shop</a>', utm), `<a href="https://example.com/shop?${TAGS}">Shop</a>`);
	assert.equal(withUtm("<a class='x' href='http://example.com'>Hi</a>", utm), `<a class='x' href='http://example.com?${TAGS}'>Hi</a>`);
	assert.equal(
		withUtm('<a href="https://example.com/guide#part-2">Guide</a>', utm),
		`<a href="https://example.com/guide?${TAGS}#part-2">Guide</a>`
	);
	assert.equal(
		withUtm('<a href="https://example.com/#/app?tab=1">App</a>', utm),
		`<a href="https://example.com/?${TAGS}#/app?tab=1">App</a>`
	);
});

test("a link with a query string of its own goes out as written", () => {
	for (const href of [
		"https://example.com/?ref=newsletter",
		"https://example.com/?utm_source=mine&amp;utm_medium=social",
		"https://example.com/products/socks?variant=42",
		"https://files.example.com/report.pdf?X-Amz-Expires=600&amp;X-Amz-Signature=abc",
		"https://example.com/?",
		"https://example.com/page?id=7#comments",
	]) {
		const link = `<a href="${href}">Link</a>`;
		assert.equal(withUtm(link, utm), link);
	}
});

test("only web links get UTM parameters, and merge tags in them stay as written", () => {
	const html = [
		'<a href="mailto:jane@example.com">Mail</a>',
		'<a href="tel:+' + '15555550100">Call</a>',
		'<a href="#top">Top</a>',
		`<a href="${UNSUBSCRIBE_PLACEHOLDER}">Unsubscribe</a>`,
		'<a href="https://example.com/hi/{{first_name}}">You</a>',
		'<a href="https://example.com/{{first_name | there}}">Spaced</a>',
	].join(" ");
	assert.equal(withUtm(html, utm), html.replace("{{first_name}}\"", `{{first_name}}?${TAGS}"`));
});

test("UTM values are encoded, and no source means no parameters", () => {
	const link = '<a href="https://example.com">Hi</a>';
	assert.equal(
		withUtm(link, { source: 'x"><b>', campaign: "a&b" }),
		'<a href="https://example.com?utm_source=x%22%3E%3Cb%3E&amp;utm_medium=email&amp;utm_campaign=a%26b">Hi</a>'
	);
	assert.equal(withUtm(link, { source: "the-weekly", campaign: "" }), '<a href="https://example.com?utm_source=the-weekly&amp;utm_medium=email">Hi</a>');
	assert.equal(withUtm(link, { source: "", campaign: "issue-12" }), link);
	assert.equal(withUtm(link, null), link);
});

test("sent emails tag the content's links, not the Read online link or the footer's", () => {
	const { html, text } = renderEmail({
		markdown: "Read [the guide](https://example.com/guide) or [https://example.com/shop](https://example.com/shop).",
		subject: "Issue 12",
		newsletter,
		webUrl: "https://the-weekly.example.com/p/issue-12",
		utm,
	});
	assert.ok(html.includes(`href="https://example.com/guide?${TAGS}"`));
	assert.ok(html.includes(`href="https://example.com/shop?${TAGS}"`));
	assert.ok(html.includes('href="https://the-weekly.example.com/p/issue-12"'));
	assert.ok(html.includes(`href="${UNSUBSCRIBE_PLACEHOLDER}"`));
	assert.ok(text.includes("Read online: https://the-weekly.example.com/p/issue-12\n"));
	assert.ok(text.includes(`the guide (https://example.com/guide?${TEXT_TAGS})`));
	assert.ok(text.includes(` or https://example.com/shop?${TEXT_TAGS}.`));
});

test("whole HTML emails get UTM parameters on their links, and web pages none", () => {
	const document = '<!doctype html><html><body><p><a href="https://example.com/shop">Shop</a></p></body></html>';
	const email = renderEmail({ format: "html", html: document, subject: "Issue 12", newsletter, utm });
	assert.ok(email.html.includes(`href="https://example.com/shop?${TAGS}"`));
	assert.ok(email.text.includes(`Shop (https://example.com/shop?${TEXT_TAGS})`));

	const page = renderEmail({ format: "html", html: document, subject: "Issue 12", newsletter, utm, isWebVersion: true });
	assert.ok(page.html.includes('href="https://example.com/shop"'));
	const markdownPage = renderEmail({ markdown: "[Shop](https://example.com/shop)", subject: "Issue 12", newsletter, utm, isWebVersion: true });
	assert.ok(markdownPage.html.includes('href="https://example.com/shop"'));
	assert.ok(!markdownPage.html.includes("utm_"));
});
