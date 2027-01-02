import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { cleanLink, convertBeehiivHtml } from "../lib/beehiiv-html.js";
import { extendPlan, toExportRow } from "../lib/beehiiv-rows.js";
import { mapColumns, normalizeImportRow, readColumnPlan } from "../lib/csv-import.js";

// The markup of beehiiv's RSS content, with made-up words and addresses.
const TRACKED = "utm_source=letters.example.com&utm_medium=newsletter&utm_campaign=hello";
const wrap = (body) =>
	`<div class='beehiiv'><style>.bh__table { border: 1px solid }</style><div class='beehiiv__body'>${body}</div><div class='beehiiv__footer'><hr class='beehiiv__footer__line'><a class="beehiiv__footer_link" href="https://www.beehiiv.com/powered-by">Powered by beehiiv</a></div></div>`;
const convert = (body, options) => convertBeehiivHtml(wrap(body), options);

describe("a beehiiv post's content", () => {
	test("keeps paragraphs, headings, lists and inline styles, without beehiiv's own styles and footer", async () => {
		const html = await convert(
			`<h2 class="heading" style="text-align:left;" id="a">First &amp; last</h2><p class="paragraph" style="text-align:left;">Some <b>bold</b>, <i>soft</i> and <span style="color:#fff">plain</span> words.</p><ul><li><p class="paragraph">One</p></li><li><p class="paragraph">Two</p><ul><li><p>Nested</p></li></ul></li></ul><hr>`
		);
		assert.equal(
			html,
			"<h2>First &amp; last</h2><p>Some <strong>bold</strong>, <em>soft</em> and plain words.</p><ul><li><p>One</p></li><li><p>Two</p><ul><li><p>Nested</p></li></ul></li></ul><hr>"
		);
	});

	test("turns buttons, quotes, boxes and posts from X into MailCheap's blocks", async () => {
		assert.equal(
			await convert(`<div class="button" style="text-align:center;"><a class="button__link" href="https://example.com/go?${TRACKED}"><span class="button__text"> Get it </span></a></div>`, {
				site: { host: "letters.example.com" },
			}),
			'<div data-button=""><a href="https://example.com/go">Get it</a></div>'
		);
		assert.equal(
			await convert(`<div class="blockquote"><blockquote class="blockquote__quote"><p class="paragraph">Read more.</p><figcaption class="blockquote__byline">Sam</figcaption></blockquote></div>`),
			"<blockquote><p>Read more.</p><p>- Sam</p></blockquote>"
		);
		assert.equal(
			await convert(`<div class="section" style="background-color:#F6F2FF;border-radius:8px;"><p class="paragraph">P.S. Hello</p></div>`),
			'<div data-callout=""><p>P.S. Hello</p></div>'
		);
		assert.equal(await convert(`<div class="section" style="background-color:#ffffff;"><p>Plain</p></div>`), "<p>Plain</p>");
		assert.equal(
			await convert(`<blockquote align="center" class="twitter-tweet"><a href="https://twitter.com/someone/status/1"><p> Twitter tweet </p></a></blockquote>`),
			'<p><a href="https://twitter.com/someone/status/1">See the post on X</a></p>'
		);
	});

	test("copies pictures, each once, with their link and caption, and keeps the address of one it can't copy", async () => {
		const asked = [];
		const html = await convert(
			`<div class="image"><a class="image__link" href="https://example.com/shop"><img alt="A cup" class="image__image" src="https://media.beehiiv.com/a.png?t=1"/></a><div class="image__source"><span class="image__source_text"><p>My cup</p></span></div></div><img src="https://media.beehiiv.com/a.png?t=1"><img src="https://media.beehiiv.com/b.png">`,
			{
				storeImage: async (url) => {
					asked.push(url);
					return url.includes("/a.png") ? { url: "https://cdn.example.com/a.png", width: 600, height: 300 } : null;
				},
			}
		);
		assert.deepEqual(asked, ["https://media.beehiiv.com/a.png?t=1", "https://media.beehiiv.com/b.png"]);
		assert.equal(
			html,
			'<a href="https://example.com/shop"><img src="https://cdn.example.com/a.png" alt="A cup" width="600" height="300"></a><p><em>My cup</em></p><img src="https://cdn.example.com/a.png" alt="" width="600" height="300"><img src="https://media.beehiiv.com/b.png" alt="">'
		);
	});

	test("makes a video block of YouTube and Vimeo embeds, and a link of the others", async () => {
		const makeVideo = async ({ url }) => `<div data-video=""><a href="${url}"><img src="https://cdn.example.com/v.jpg" alt=""></a></div>`;
		const body = `<iframe class="youtube_embed" src="https://youtube.com/embed/FCM2Vj8z0ls"></iframe><iframe src="https://www.podcasts.example.com/embed/1"></iframe>`;
		assert.equal(
			await convert(body, { makeVideo }),
			'<div data-video=""><a href="https://www.youtube.com/watch?v=FCM2Vj8z0ls"><img src="https://cdn.example.com/v.jpg" alt=""></a></div><p><a href="https://www.podcasts.example.com/embed/1">Open on podcasts.example.com</a></p>'
		);
		assert.match(await convert(body), /<p><a href="https:\/\/www\.youtube\.com\/watch\?v=FCM2Vj8z0ls">Watch the video<\/a><\/p>/);
	});

	test("reads columns one after the other and keeps tables and custom HTML in HTML blocks, cleaned", async () => {
		assert.equal(
			await convert(`<table class="bh__column_wrapper"><tr><td class="bh__column"><p>Left</p></td><td class="bh__column"><p>Right</p></td></tr></table>`),
			"<p>Left</p><p>Right</p>"
		);
		const html = await convert(`<div class="custom_html"><table><tbody><tr><td onclick="steal()" style="color:#060418;">Cell</td></tr></tbody></table><script>steal()</script></div>`);
		assert.match(html, /^<div data-html-block="">&lt;table&gt;/);
		assert.match(html, /Cell/);
		assert.doesNotMatch(html, /steal|script|onclick/i);
	});

	test("lets nothing through that could run or hide", async () => {
		const html = await convert(
			`<p onclick="steal()">Hi <a href="javascript:steal()">there</a></p><script>steal()</script><svg onload="steal()"></svg><img src="javascript:steal()"><section data-show="abc"><p>Shown</p></section><p>&lt;script&gt;steal()&lt;/script&gt;</p>`
		);
		assert.equal(html, "<p>Hi there</p><p>Shown</p><p>&lt;script&gt;steal()&lt;/script&gt;</p>");
		const nested = await convertBeehiivHtml(`${"<div>".repeat(3000)}deep${"</div>".repeat(3000)}`);
		assert.match(nested, /^(?:<p>deep<\/p>)?$/);
	});

	test("a post too long to read, or full of blanks or pictures, takes no time", async () => {
		const started = Date.now();
		assert.equal(await convert(`<p>${"word ".repeat(250_000)}</p>`), "", "half a post would look like a whole one");
		assert.equal(await convert(`<p>start${"\u00a0".repeat(150_000)}end</p>`).then((html) => html.startsWith("<p>start")), true);
		await convert(`${"<div>".repeat(490)}${"<b>x</b>".repeat(80_000)}`);
		let copies = 0;
		await convert(Array.from({ length: 500 }, (_, index) => `<img src="https://example.com/${index}.png">`).join(""), { storeImage: async () => void copies++ });
		assert.equal(copies, 100);
		assert.ok(Date.now() - started < 10_000);
	});

	test("links to the publication's other posts go to their new page", () => {
		const site = { host: "letters.example.com", slugs: new Set(["hello"]), getPostUrl: (slug) => `https://new.example.com/p/${slug}` };
		assert.equal(cleanLink(`https://letters.example.com/p/hello?${TRACKED}`, site), "https://new.example.com/p/hello");
		assert.equal(cleanLink("https://letters.example.com/p/other", site), "https://letters.example.com/p/other");
		assert.equal(cleanLink(`https://example.com/?a=1&${TRACKED}`, site), "https://example.com/?a=1");
		assert.equal(cleanLink("https://example.com/?utm_source=mine&utm_medium=x", site), "https://example.com/?utm_source=mine&utm_medium=x");
		assert.equal(cleanLink("mailto:me@example.com", site), "mailto:me@example.com");
		assert.equal(cleanLink("javascript:alert(1)", site), null);
	});
});

describe("a subscriber from beehiiv's API", () => {
	const subscriber = {
		email: "reader.one@example.com",
		status: "active",
		created: 1_700_000_000,
		utm_source: "Twitter",
		utm_campaign: "spring",
		utm_channel: "website",
		referring_site: "https://writer.example.org/",
		tags: ["Early readers", "vip"],
		stats: { total_sent: 50, total_received: 48, total_unique_opened: 30, total_clicked: 9, total_unique_clicked: 4, open_rate: 62.5, click_rate: 0.5 },
		custom_fields: [
			{ name: "First Name", kind: "string", value: "Reader" },
			{ name: "Points", kind: "integer", value: 12 },
			{ name: "email", kind: "string", value: "someone.else@example.com" },
		],
	};

	test("reads like its row in the CSV export", () => {
		const row = toExportRow(subscriber);
		const plan = extendPlan([], [row], { kinds: { Points: "integer" }, isList: true });
		const targets = Object.fromEntries(plan.map(({ column, target }) => [column, target]));
		assert.equal(targets.email, "email");
		assert.equal(targets["First Name"], "first_name");
		assert.equal(targets.Points, "new:number");
		assert.equal(targets.acquisition_source, "new:text");
		assert.equal(targets.tags, "tags");
		const { columns, profile } = readColumnPlan(plan, []);
		const contact = normalizeImportRow(row, columns, { profile });
		assert.equal(contact.email, "reader.one@example.com", "a custom field called email isn't the address");
		assert.equal(contact.subscribedAt, new Date(1_700_000_000_000).toISOString());
		assert.equal(contact.emailsReceived, 48);
		assert.equal(contact.openRate, 0.625);
		assert.equal(contact.clickRate, 0.005, "half a percent, not half");
		assert.deepEqual([contact.opens, contact.clicks], [30, 4]);
		assert.deepEqual(contact.tags, ["early readers", "vip"]);
		assert.equal(contact.firstName, "Reader");
		assert.equal(contact.fields.points, 12);
	});

	test("keeps its opens and clicks under the names in beehiiv's docs too", () => {
		const row = toExportRow({ ...subscriber, stats: { emails_received: 48, open_rate: 62.5, click_through_rate: 12.5 } });
		const { columns, profile } = readColumnPlan(extendPlan([], [row], { isList: true }), []);
		const contact = normalizeImportRow(row, columns, { profile });
		assert.deepEqual([contact.emailsReceived, contact.opens, contact.clicks, contact.clickRate], [48, 30, 6, 0.125]);
	});

	test("a custom field never stands for the status, the address or an unsubscribe", () => {
		const row = toExportRow({
			email: "reader.one@example.com",
			status: "inactive",
			created: 1_700_000_000,
			custom_fields: [
				{ name: "Status", value: "" },
				{ name: "Subscription Status", value: "premium" },
				{ name: "Email Address", value: "someone.else@example.com" },
				{ name: "status", value: "active" },
				{ name: "Canceled at", value: "2024-01-01" },
				{ name: "__proto__", value: "x" },
			],
		});
		const plan = extendPlan([], [row], { isList: true });
		const { columns, profile } = readColumnPlan(plan, []);
		const contact = normalizeImportRow(row, columns, { profile });
		assert.equal(contact.email, "reader.one@example.com");
		assert.equal(contact.status, "unsubscribed");
		const active = { ...row, status: "active" };
		assert.equal(normalizeImportRow(active, columns, { profile }).status, "active", "the writer's own date doesn't unsubscribe anyone");
		assert.equal(plan.find(({ column }) => column === "Canceled at").target, "new:date");
		const file = extendPlan([], [{ email: "a@example.com", status: "active", "Canceled at": "2024-01-01" }], { kinds: { "Canceled at": "string" } });
		assert.equal(file.at(-1).target, "new:text", "in the export too");
	});

	test("each of beehiiv's statuses comes in as the file's would", () => {
		const statuses = { active: "active", inactive: "unsubscribed", invalid: "bounced", pending: "dormant", validating: "dormant", needs_attention: "dormant", paused: "dormant" };
		for (const [status, expected] of Object.entries(statuses)) {
			const row = toExportRow({ email: "a@example.com", status });
			assert.equal(normalizeImportRow(row, mapColumns(Object.keys(row))).status, expected, status);
		}
	});

	test("a column joins the plan once it has a value", () => {
		const first = extendPlan([], [{ email: "a@example.com", City: "" }]);
		assert.deepEqual(first, [{ column: "email", target: "email" }]);
		const second = extendPlan(first, [{ email: "b@example.com", City: "Lyon" }]);
		assert.deepEqual(second.at(-1), { column: "City", target: "new:text" });
		assert.equal(second.length, 2);
	});
});
