import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import TableContacts from "../components/TableContacts.jsx";
import { TooltipProvider } from "../components/ui/tooltip.jsx";

// The list's Opens and Clicks: MailCheap's counts on every row, 0 once it sent someone an email, nothing before; an
// import's rates from the previous platform stay on the contact's page.
function renderEngagement(contact) {
	const html = renderToStaticMarkup(
		createElement(TooltipProvider, null, createElement(TableContacts, { contacts: [{ _id: "c1", status: "active", ...contact }], fields: [] }))
	);
	return [...html.matchAll(/<td[^>]*lg:table-cell[^>]*>(.*?)<\/td>/g)].map(([, inner]) => inner.replace(/<[^>]+>/g, "").trim());
}

test("opens and clicks are counts on every row, never an imported rate", () => {
	assert.deepEqual(renderEngagement({ email: "fan@example.org", stats: { sent: 70, opens: 1204, clicks: 6 } }), ["1,204", "6"]);
	assert.deepEqual(renderEngagement({ email: "quiet@example.org", stats: { sent: 3, opens: 0, clicks: 0 }, imported: { openRate: 0, clickRate: 0 } }), [
		"0",
		"0",
	]);
	assert.deepEqual(renderEngagement({ email: "opened@example.org", stats: { sent: 1, opens: 1, clicks: 0 }, imported: { clickRate: 0 } }), ["1", "0"]);
	assert.deepEqual(renderEngagement({ email: "imported@example.org", stats: { opens: 31, clicks: 0 }, imported: { openRate: 0.62, clickRate: 0.08 } }), [
		"31",
		"None",
	]);
	assert.deepEqual(renderEngagement({ email: "new@example.org", imported: { openRate: 0.4, clickRate: 0.1 } }), ["None", "None"]);
	assert.deepEqual(renderEngagement({ email: "added@example.org" }), ["None", "None"]);
});
