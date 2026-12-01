import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import LinkWebsite from "../components/LinkWebsite.jsx";

const render = (href) => renderToStaticMarkup(createElement(LinkWebsite, { href }));

test("a website opens in a new tab that never learns what opened it, with its favicon and its address without https://", () => {
	const markup = render("https://shop.example.com/spring/");
	assert.match(markup, /^<a href="https:\/\/shop\.example\.com\/spring\/" target="_blank" rel="noopener noreferrer"/);
	assert.ok(markup.includes("favicons?domain=shop.example.com"));
	assert.ok(markup.includes(">shop.example.com/spring</span>"));
});

test("only an http(s) address without a username or password becomes a link", () => {
	for (const href of ["javascript:alert(1)", "data:text/html,hello", "mailto:jane@example.com", "https://jane:secret@shop.example.com/", "https://admin@shop.example.com/", "shop.example.com", "", undefined]) {
		assert.equal(render(href), "", String(href));
	}
	assert.match(render("http://localhost:3000/archive/field-notes"), /^<a href="http:\/\/localhost:3000\/archive\/field-notes"/, "a self-hosted server's own address");
});
