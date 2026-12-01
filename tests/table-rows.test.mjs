import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import TableCampaigns from "../components/TableCampaigns.jsx";
import TableRowLink from "../components/TableRowLink.jsx";

// Safari doesn't make a positioned <tr> the containing block of a link stretched over it (WebKit bug 291407): the last
// row's link covered the whole table, so a click on any row opened the last campaign. Each row opens its own page.
test("each campaign row opens its own campaign, with no link stretched over the table", () => {
	const campaign = (_id, subject) => ({
		_id,
		subject,
		status: "sent",
		publishTo: "both",
		stats: { recipients: 2, sent: 2, delivered: 2, opened: 1, clicked: 0 },
		sentAt: new Date("2026-11-10T12:00:00Z"),
		updatedAt: new Date("2026-11-10T12:00:00Z"),
	});
	const html = renderToStaticMarkup(createElement(TableCampaigns, { campaigns: [campaign("a1", "First"), campaign("b2", "Second")], newsletter: { name: "Notes" } }));
	assert.doesNotMatch(html, /after:absolute|<tr[^>]*class="[^"]*\brelative\b/);
	assert.equal(html.match(/<tr data-slot="table-row" class="[^"]*\bcursor-pointer\b/g)?.length, 2);
	assert.match(html, /<a [^>]*href="\/campaigns\/a1"[^>]*>First<\/a>/, "its own link stays, for the keyboard and screen readers");
	assert.match(html, /<a [^>]*href="\/campaigns\/b2"[^>]*>Second<\/a>/);
});

test("a row leaves the clicks on its links, buttons and boxes to them, and on a menu it opened elsewhere", () => {
	const row = TableRowLink({ href: "/contacts/c1", children: null });
	const opened = [];
	const originalWindow = globalThis.window;
	globalThis.window = { getSelection: () => null, open: (href) => opened.push(href) };
	try {
		const click = (target, more = {}) =>
			row.props.onClick({ currentTarget: { contains: (node) => node.isInside !== false }, target, metaKey: true, button: 0, ...more });
		click({ closest: (selector) => (selector.includes("button") ? {} : null) });
		click({ closest: () => null, isInside: false });
		assert.deepEqual(opened, [], "a button in the row, or a menu item in a portal");
		click({ closest: () => null });
		assert.deepEqual(opened, ["/contacts/c1"], "anywhere else, with a modifier key, in a new tab");
	} finally {
		globalThis.window = originalWindow;
	}
});
