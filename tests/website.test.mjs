import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createConfirmToken } from "../lib/confirmation.js";
import { RSS_ISSUE_LIMIT } from "../lib/archive-issues.js";
import { INDEXED_WEBSITE } from "../lib/archive-seo.js";
import { getNewsletterDraft } from "../lib/newsletter-form.js";
import { READER_TEXT_DEFAULTS, READER_TEXT_LIMITS, fillReaders, getReaderTexts, joinSentences } from "../lib/reader-texts.js";
import { getSignupForm } from "../lib/signup-form.js";
import { renderDonePage, renderFormPage } from "../lib/signup-form-page.js";
import { createUnsubscribeToken } from "../lib/unsubscribe.js";
import { activate, addAuthor, anonymous, as, callApi, catchNotFound, catchRedirect, confirmFromPage, form, signIn, signupForm, startTestApp, withEnv } from "./helpers/app.mjs";
import { revalidatedPaths } from "./stubs/next-cache.mjs";
import { runWithRequest } from "./stubs/next-headers.mjs";
import { flushAfter } from "./stubs/next-server.mjs";

// A newsletter's website, its archive at <slug>.<shared domain>, starts on for new newsletters, however they're created.
// Until the first issue goes out nothing of it is public: its host answers as for a website that's off, while signups
// and the confirm and unsubscribe links keep working there. The first send puts it online. Newsletters saved before
// keep their setting.
const SHARED_DOMAIN = "mailcheapmail.com";
const HIDDEN = { home: false, issue: false, sitemap: 404, robots: 404, rss: 404 };
const LIVE = { home: true, issue: true, sitemap: 200, robots: 200, rss: 200 };
let app;
let m;

async function customer(email) {
	const user = await signIn(email);
	await activate(user);
	user.key = (await as(user, () => m.apiKeys.createApiKey(null, form({ name: "Agent", level: "full" })))).key;
	return user;
}

async function createNewsletter(user, body) {
	// Own address in the body: the open-source tree has no server default (MailCheap Cloud's is private).
	const response = await callApi("POST", "/api/v1/newsletters", {
		key: user.key,
		body: { postalAddress: "1 Main St, Paris", ...body },
	});
	assert.equal(response.status, 201, JSON.stringify(response.body));
	await addAuthor(user, response.body.id);
	return response.body;
}

async function callTool(key, name, args) {
	const request = new Request("http://localhost:3000/mcp", {
		method: "POST",
		headers: {
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
			"mcp-protocol-version": "2025-06-18",
			authorization: `Bearer ${key}`,
		},
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
	});
	const text = await (await anonymous(() => m.mcpRoute.POST(request))).text();
	return JSON.parse(text.split("\n").find((line) => line.startsWith("data: ")).slice(6)).result;
}

// What search engines read of the website: whether its home, an issue's and the author's page ask to be indexed, the
// sitemap, and whether robots.txt points to it.
const OUT_OF_SEARCH = { home: false, issue: false, author: false, sitemap: "", sitemapLine: false };
async function readSearch(slug, post) {
	const params = (more = {}) => ({ params: Promise.resolve({ slug, ...more }) });
	const newsletter = await m.Newsletter.findOne({ slug }).setOptions({ crossAccount: true }).lean();
	const author = await m.loadArchiveAuthor(newsletter);
	const isIndexed = async (page) => (await page).robots.index;
	const sitemap = await (await m.sitemapRoute.GET(new Request(`http://localhost:3000/archive/${slug}/sitemap`), params())).text();
	const robots = await (await m.robotsRoute.GET(new Request(`http://localhost:3000/archive/${slug}/robots`), params())).text();
	return {
		home: await isIndexed(m.archivePageModule.generateMetadata(params())),
		issue: await isIndexed(m.issuePageModule.generateMetadata(params({ post }))),
		author: await isIndexed(m.authorPageModule.generateMetadata(params({ author: author.slug }))),
		sitemap: sitemap.match(/<url>.*<\/url>/g)?.join("\n") ?? "",
		sitemapLine: /^Sitemap: /m.test(robots),
	};
}

// What a visitor gets from the website: whether its home and an issue's page render, and what its files answer.
async function visitWebsite(slug, post) {
	const params = (more = {}) => ({ params: Promise.resolve({ slug, ...more }) });
	const get = (route, path) => route.GET(new Request(`http://localhost:3000/archive/${slug}/${path}`), params());
	return {
		home: !(await catchNotFound(m.archivePage(params()))),
		issue: !(await catchNotFound(m.issuePage(params({ post })))),
		sitemap: (await get(m.sitemapRoute, "sitemap")).status,
		robots: (await get(m.robotsRoute, "robots")).status,
		rss: (await get(m.rssRoute, "rss")).status,
	};
}

function visitHost(slug, path) {
	const url = `https://${slug}.${SHARED_DOMAIN}${path}`;
	return m.proxy(new m.NextRequest(url, { headers: { host: new URL(url).host } }));
}

async function renderSettings(user, page = m.settingsPage) {
	const element = await as(user, () => page.default());
	return renderToStaticMarkup(createElement(m.TooltipProvider, null, element));
}

async function renderEditor(user) {
	return renderSettings(user, m.editorPage);
}

// The confirm page's link to the website, shown once the reader is in. The page also holds the newsletter's theme.
async function confirmPageArchiveUrl(token) {
	const page = await anonymous(() => m.confirmPage({ searchParams: Promise.resolve({ token }) }));
	const form = [page.props.children].flat().find((child) => child?.props && "archiveUrl" in child.props);
	return form.props.archiveUrl;
}

async function sendFirstIssue(user, newsletter) {
	const rows = [{ email: `reader@${newsletter.slug}.example.org`, status: "active" }];
	await as(user, () => m.contacts.importContacts({ newsletterId: newsletter.id, consent: true, rows }));
	const id = (await as(user, () => catchRedirect(m.campaigns.createCampaign(newsletter.id)))).split("/").at(-1);
	await as(user, () => m.campaigns.saveCampaign(id, { subject: "First issue", previewText: "Hello", body: "<p>Hello readers</p>" }));
	assert.deepEqual(await as(user, () => m.campaigns.sendCampaign(id, {})), { ok: true });
}

// A component in the layout every page of the website shares, with its props, or null.
async function findInLayout(slug, type) {
	const find = (node) => {
		if (Array.isArray(node)) return node.map(find).find(Boolean) ?? null;
		if (!node || typeof node !== "object") return null;
		return node.type === type ? node : find(node.props?.children);
	};
	const layout = await anonymous(() => m.archiveLayout({ children: null, params: Promise.resolve({ slug }) }));
	return find(layout)?.props ?? null;
}

// What the website's pages load (components/ScriptWebsiteAnalytics.jsx).
async function websiteAnalytics(slug) {
	return (await findInLayout(slug, m.ScriptWebsiteAnalytics))?.analytics ?? null;
}

function unsubscribe({ slug, id }, contact, body) {
	const token = createUnsubscribeToken({ contactId: contact._id, newsletterId: id });
	return m.unsubscribeRoute.POST(new Request(`https://${slug}.${SHARED_DOMAIN}/api/unsubscribe?token=${token}`, { method: "POST", body }));
}

before(async () => {
	app = await startTestApp();
	m = {
		welcome: await import("../app/welcome/actions.js"),
		newsletters: await import("../app/(app)/newsletters/actions.js"),
		editorPage: await import("../app/(app)/newsletters/website/editor/page.js"),
		settingsPage: await import("../app/(app)/newsletters/website/page.js"),
		settingsOverview: await import("../app/(app)/newsletters/page.js"),
		campaigns: await import("../app/(app)/campaigns/actions.js"),
		contacts: await import("../app/(app)/contacts/actions.js"),
		apiKeys: await import("../app/(app)/api-keys/actions.js"),
		archive: await import("../app/archive/actions.js"),
		archiveLayout: (await import("../app/archive/[slug]/layout.js")).default,
		ScriptWebsiteAnalytics: (await import("../components/ScriptWebsiteAnalytics.jsx")).default,
		ProviderSubscribe: (await import("../components/ProviderSubscribe.jsx")).default,
		PitchSubscribe: (await import("../components/PitchSubscribe.jsx")).default,
		ScriptWebsiteCode: (await import("../components/ScriptWebsiteCode.jsx")).default,
		websiteCodeRoute: await import("../app/api/website-code/route.js"),
		archivePageModule: await import("../app/archive/[slug]/page.js"),
		archivePage: (await import("../app/archive/[slug]/page.js")).default,
		issuePageModule: await import("../app/archive/[slug]/p/[post]/page.js"),
		authorPageModule: await import("../app/archive/[slug]/authors/[author]/page.js"),
		loadArchiveAuthor: (await import("../lib/archive-author.js")).loadArchiveAuthor,
		Account: (await import("../models/Account.js")).default,
		archiveData: await import("../lib/archive-data.js"),
		issuePage: (await import("../app/archive/[slug]/p/[post]/page.js")).default,
		sitemapRoute: await import("../app/archive/[slug]/sitemap/route.js"),
		rssRoute: await import("../app/archive/[slug]/rss/route.js"),
		FooterArchive: (await import("../components/FooterArchive.jsx")).default,
		robotsRoute: await import("../app/archive/[slug]/robots/route.js"),
		confirmPage: (await import("../app/confirm/page.js")).default,
		unsubscribeRoute: await import("../app/api/unsubscribe/route.js"),
		mcpRoute: await import("../app/mcp/route.js"),
		proxy: (await import("../proxy.js")).proxy,
		NextRequest: (await import("next/server")).NextRequest,
		TooltipProvider: (await import("../components/ui/tooltip.jsx")).TooltipProvider,
		Campaign: (await import("../models/Campaign.js")).default,
		Contact: (await import("../models/Contact.js")).default,
		Newsletter: (await import("../models/Newsletter.js")).default,
	};
});

after(() => app?.stop());

describe("new newsletters", () => {
	test("start with their website on, from onboarding, the dashboard, the REST API and MCP, unless they say false", async () => {
		const user = await signIn("website-new@example.com");
		assert.equal(await as(user, () => catchRedirect(m.welcome.completeOnboarding(null, form({ name: "Onboarded notes" })))), "/");
		assert.equal(await as(user, () => catchRedirect(m.newsletters.createNewsletter(null, form({ name: "Added notes" })))), "/newsletters");
		const stored = await m.Newsletter.find({ accountId: user.accountId }).sort({ createdAt: 1 }).lean();
		assert.deepEqual(stored.map(({ slug, archiveEnabled }) => [slug, archiveEnabled]), [["onboarded-notes", true], ["added-notes", true]]);
		const draft = getNewsletterDraft({ newsletter: null, domains: [], sharedDomain: SHARED_DOMAIN });
		assert.equal(draft.isArchiveEnabled, true, "the settings form starts a new one with its switch on");

		const agent = await customer("website-agent@example.com");
		const created = await createNewsletter(agent, { name: "API notes" });
		assert.deepEqual([created.archiveEnabled, created.archiveUrl], [true, `https://api-notes.${SHARED_DOMAIN}/`]);
		assert.equal((await callTool(agent.key, "create_newsletter", { name: "MCP notes" })).structuredContent.archiveEnabled, true);
		assert.equal((await createNewsletter(agent, { name: "Quiet notes", archiveEnabled: false })).archiveEnabled, false);
	});
});

describe("before the first issue", () => {
	test("nothing is public, as when the website is off, while signups, confirm and unsubscribe links keep working", async () => {
		const user = await customer("website-waiting@example.com");
		const waiting = await createNewsletter(user, { name: "Waiting notes" });
		const off = await createNewsletter(user, { name: "Off notes", archiveEnabled: false });
		assert.equal(waiting.archiveEnabled, true);
		assert.deepEqual(await visitWebsite(waiting.slug, "first-issue"), HIDDEN);
		assert.deepEqual(await visitWebsite(off.slug, "first-issue"), HIDDEN, "the same as a website that's off");
		for (const path of ["/unsubscribe?token=token", "/api/unsubscribe?token=token", "/confirm?token=token", "/api/confirm"]) {
			assert.equal((await visitHost(waiting.slug, path)).headers.get("x-middleware-next"), "1", path);
		}

		const signup = await anonymous(() => m.archive.subscribe(null, signupForm({ newsletter: waiting.slug, email: "early@example.org" })));
		assert.deepEqual([signup.ok, signup.pending], [true, true], "the signup form's action takes signups, as it did");
		await flushAfter();
		const reader = await m.Contact.findOne({ accountId: user.accountId, email: "early@example.org" }).lean();
		const token = createConfirmToken({ contactId: reader._id, newsletterId: waiting.id });
		assert.equal(await confirmPageArchiveUrl(token), null, "the confirm page doesn't link to a website that isn't up");
		assert.deepEqual((await confirmFromPage(token, { host: `${waiting.slug}.${SHARED_DOMAIN}` })).body, { ok: true });
		await flushAfter();

		const other = await m.Contact.create({ accountId: user.accountId, newsletterId: waiting.id, email: "footer@example.org", status: "active" });
		assert.equal((await unsubscribe(waiting, reader, new URLSearchParams({ "List-Unsubscribe": "One-Click" }))).status, 200);
		const page = await unsubscribe(waiting, other, form({ source: "page" }));
		assert.equal(new URL(page.headers.get("location")).searchParams.get("status"), "done", "the footer link's page");
		for (const { _id } of [reader, other]) {
			assert.equal((await m.Contact.findOne({ accountId: user.accountId, _id }).lean()).status, "unsubscribed");
		}
	});
});

describe("the first issue", () => {
	test("puts the website online as it goes out: the send refreshes its cached pages, and the settings link to it", async () => {
		const user = await customer("website-live@example.com");
		const newsletter = await createNewsletter(user, { name: "Live notes", postalAddress: "1 Main St, Paris" });
		const address = `https://live-notes.${SHARED_DOMAIN}`;
		const settings = await renderSettings(user);
		assert.match(settings, /Goes live after your first issue\./);
		assert.doesNotMatch(settings, new RegExp(`href="${address}"`), "the address isn't a link yet");
		assert.match(await renderSettings(user, m.settingsOverview), /Goes live after your first issue</, "the overview says so too");

		const rows = [{ email: "first-reader@example.org", status: "active" }];
		await as(user, () => m.contacts.importContacts({ newsletterId: newsletter.id, consent: true, rows }));
		const id = (await as(user, () => catchRedirect(m.campaigns.createCampaign(newsletter.id)))).split("/").at(-1);
		await as(user, () => m.campaigns.saveCampaign(id, { subject: "First issue", previewText: "Hello", body: "<p>Hello readers</p>" }));
		assert.deepEqual(await visitWebsite(newsletter.slug, "first-issue"), HIDDEN, "a draft isn't an issue");

		const revalidatedBefore = revalidatedPaths.length;
		assert.deepEqual(await as(user, () => m.campaigns.sendCampaign(id, {})), { ok: true });
		assert.ok(
			revalidatedPaths.slice(revalidatedBefore).some(([path, type]) => path === "/archive/[slug]" && type === "layout"),
			"the archive's cached pages regenerate on their next visit"
		);
		const { status, archiveSlug } = await m.Campaign.findOne({ accountId: user.accountId, _id: id }).lean();
		assert.equal(status, "sending");
		assert.deepEqual(await visitWebsite(newsletter.slug, archiveSlug), LIVE);
		assert.deepEqual(await readSearch(newsletter.slug, archiveSlug), OUT_OF_SEARCH, "online, but not in search engines yet");

		const live = await renderSettings(user);
		assert.doesNotMatch(live, /Goes live after your first issue/);
		assert.match(live, new RegExp(`href="${address}"`));
		assert.match(await renderSettings(user, m.settingsOverview), new RegExp(`Live · live-notes\\.${SHARED_DOMAIN.replaceAll(".", "\\.")}<`));
		const pending = await m.Contact.create({ accountId: user.accountId, newsletterId: newsletter.id, email: "later@example.org", status: "pending" });
		assert.equal(await confirmPageArchiveUrl(createConfirmToken({ contactId: pending._id, newsletterId: newsletter.id })), `${address}/`);
	});
});

describe("RSS", () => {
	function feed(slug, ip = "192.0.2.1") {
		const request = new Request("https://example.com/feed.xml", { headers: { "x-forwarded-for": ip } });
		return m.rssRoute.GET(request, { params: Promise.resolve({ slug }) });
	}

	test("both paths lead to one feed on either host, with the public page's words and a stable ID", async () => {
		const { accountId } = await customer("rss-owner@example.com");
		const slug = "rss-notes";
		const site = await m.Newsletter.create({ accountId, slug, name: "News & notes", fromEmail: "notes@example.com", archiveEnabled: true });
		const startedAt = new Date("2026-03-01T10:00:00Z");
		const issue = await m.Campaign.create({
			accountId, newsletterId: site._id, archiveSlug: "rss-first", status: "sending", startedAt,
			internalName: "Private label", subject: "Inbox title", previewText: "Inbox preview", html: "<p>Body</p>",
			web: { title: "Hi {{first_name|there}} & <friends>\u0001 🌱", description: "<img src=x> A & B ]]>", editedAt: new Date() },
		});
		const response = await feed(slug);
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("content-type"), "application/rss+xml; charset=utf-8");
		assert.match(response.headers.get("cache-control"), /s-maxage=300/);
		assert.equal(response.headers.get("x-robots-tag"), "noindex");
		const xml = await response.text();
		assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"'));
		assert.ok(xml.includes("<description>News &amp; notes</description>"));
		assert.ok(xml.includes(`<atom:link href="https://${slug}.${SHARED_DOMAIN}/rss.xml" rel="self"`));
		assert.ok(xml.includes("<title>Hi there &amp; &lt;friends&gt; 🌱</title>"));
		assert.ok(xml.includes("<description>&amp;lt;img src=x&amp;gt; A &amp;amp; B ]]&amp;gt;</description>"));
		assert.ok(xml.includes(`<pubDate>${startedAt.toUTCString()}</pubDate>`));
		assert.doesNotMatch(xml, /Private label|Inbox|Body|<img|notes@example|\{\{/);
		const guid = `<guid isPermaLink="false">mailcheap:${issue._id}</guid>`;
		assert.ok(xml.includes(guid));

		const own = "news.rss.example.com";
		await m.Newsletter.updateOne({ accountId, _id: site._id }, { $set: { archiveHost: own } });
		await m.Campaign.updateOne({ accountId, _id: issue._id }, { $set: { archiveSlug: "rss-renamed" } });
		for (const host of [own, `${slug}.${SHARED_DOMAIN}`]) {
			for (const path of ["/rss.xml", "/feed.xml"]) {
				const result = await m.proxy(new m.NextRequest(`https://${host}${path}`, { headers: { host } }));
				assert.equal(new URL(result.headers.get("x-middleware-rewrite")).pathname, `/archive/${slug}/rss`);
			}
		}
		const moved = await (await feed(slug)).text();
		assert.ok(moved.includes(guid));
		assert.ok(moved.includes(`<link>https://${own}/p/rss-renamed</link>`));
		assert.ok(moved.includes(`href="https://${own}/rss.xml"`));
		const footer = renderToStaticMarkup(createElement(m.FooterArchive, await findInLayout(slug, m.FooterArchive)));
		assert.ok(footer.includes(`href="https://${own}/rss.xml"`));
		await m.Account.updateOne({ _id: accountId }, { $set: { subscriptionStatus: "canceled" } });
		assert.equal((await feed(slug)).status, 404);
	});

	test("only the latest listed issues appear, in order, even on a self-hosted site without a domain", async () => {
		const { accountId } = await customer("rss-listed@example.com");
		const slug = "rss-listed";
		const site = await m.Newsletter.create({ accountId, slug, name: "Listed", fromEmail: "listed@example.com", archiveEnabled: true });
		const scope = { accountId, newsletterId: site._id };
		const hidden = [
			{ status: "draft" }, { status: "scheduled" }, { publishTo: "email" },
			{ status: "paused", pauseCode: "content_review" }, { status: "paused", pauseCode: "content_rejected" },
			{ status: "paused", pauseCode: "sender_review" }, { archiveListed: false },
		];
		await m.Campaign.insertMany(hidden.map((fields, i) => ({
			...scope, status: "sent", archiveSlug: `rss-hidden-${i}`, subject: "Hidden", ...fields,
		})));
		const empty = await feed(slug);
		assert.equal(empty.status, 200, "an unlisted issue puts the website online");
		assert.doesNotMatch(await empty.text(), /<item>/);
		const issues = Array.from({ length: RSS_ISSUE_LIMIT + 1 }, (_, i) => ({
			...scope, status: "sent", publishTo: "web", archiveSlug: `rss-listed-${i}`, subject: `Issue ${i}`,
			archivePinned: i === 0, sentAt: new Date(Date.UTC(2026, 0, i + 1)),
		}));
		await m.Campaign.insertMany(issues);
		await withEnv({ MAILCHEAP_CLOUD: "false", SHARED_DOMAIN: "" }, async () => {
			const xml = await (await feed(slug)).text();
			assert.ok(xml.includes(`<link>http://localhost:3000/archive/${slug}</link>`));
			assert.ok(xml.includes(`href="http://localhost:3000/archive/${slug}/rss"`));
			const links = Array.from(xml.matchAll(/<item>\s*<title>[^<]+<\/title>\s*<link>([^<]+)<\/link>/g), (match) => match[1]);
			assert.deepEqual(links, issues.slice(1).reverse().map(({ archiveSlug }) => `http://localhost:3000/archive/${slug}/p/${archiveSlug}`));
		});
		await m.Newsletter.updateOne({ accountId, _id: site._id }, { $set: { archiveEnabled: false } });
		assert.equal((await feed(slug)).status, 404);
	});

	test("repeated requests from one address get an uncached retry response", async () => {
		const request = () => feed("invalid_slug", "192.0.2.2");
		for (let i = 0; i < 120; i++) assert.equal((await request()).status, 404);
		const limited = await request();
		assert.equal(limited.status, 429);
		assert.equal(limited.headers.get("cache-control"), "no-store");
		assert.equal(limited.headers.get("retry-after"), "60");
	});
});

describe("the issues on it", () => {
	test("the newest leads from the moment it starts going out, before its last email has gone", async () => {
		const user = await customer("website-order@example.com");
		const created = await createNewsletter(user, { name: "Order notes" });
		await sendFirstIssue(user, created);
		const HOUR_MS = 3_600_000;
		const first = await m.Campaign.findOne({ accountId: user.accountId, newsletterId: created.id }).lean();
		const startedAt = new Date(Date.now() - 2 * HOUR_MS);
		await m.Campaign.updateOne({ accountId: user.accountId, _id: first._id }, { $set: { status: "sent", startedAt, sentAt: new Date(Date.now() - HOUR_MS) } });

		const id = (await as(user, () => catchRedirect(m.campaigns.createCampaign(created.id)))).split("/").at(-1);
		await as(user, () => m.campaigns.saveCampaign(id, { subject: "Second issue", previewText: "Again", body: "<p>Hello again</p>" }));
		assert.deepEqual(await as(user, () => m.campaigns.sendCampaign(id, {})), { ok: true });
		await m.Campaign.updateOne({ accountId: user.accountId, _id: id }, { $set: { status: "sending", startedAt: new Date() }, $unset: { sentAt: 1 } });

		const newsletter = await m.Newsletter.findOne({ accountId: user.accountId, _id: created.id }).lean();
		const subjects = (issues) => issues.map(({ subject }) => subject);
		assert.deepEqual(subjects(await m.archiveData.listArchiveIssues(newsletter)), ["Second issue", "First issue"], "the website's latest issue");
		assert.deepEqual(subjects(await m.archiveData.listPublishedIssues(newsletter)), ["Second issue", "First issue"], "the API's");
	});
});

describe("search engines", () => {
	async function sendIssue(user, newsletter, subject, sent) {
		const id = (await as(user, () => catchRedirect(m.campaigns.createCampaign(newsletter.id)))).split("/").at(-1);
		await as(user, () => m.campaigns.saveCampaign(id, { subject, previewText: subject, body: `<p>${subject}</p>` }));
		assert.deepEqual(await as(user, () => m.campaigns.sendCampaign(id, {})), { ok: true });
		await m.Campaign.updateOne({ accountId: user.accountId, _id: id }, { $set: { status: "sent", "stats.sent": sent } });
		return (await m.Campaign.findOne({ accountId: user.accountId, _id: id }).lean()).archiveSlug;
	}

	test("index the website on MailCheap's domain once a paying account has sent enough issues to enough people", async () => {
		const { issues, readers } = INDEXED_WEBSITE;
		const user = await customer("website-search@example.com");
		const newsletter = await createNewsletter(user, { name: "Search notes" });
		const address = `https://search-notes.${SHARED_DOMAIN}`;
		const rows = [{ email: "reader@search-notes.example.org", status: "active" }];
		await as(user, () => m.contacts.importContacts({ newsletterId: newsletter.id, consent: true, rows }));
		const first = await sendIssue(user, newsletter, "Test send", 1);
		assert.deepEqual(await readSearch(newsletter.slug, first), OUT_OF_SEARCH, "an issue to one person");
		const slugs = [first];
		for (let index = 1; index < issues; index++) slugs.push(await sendIssue(user, newsletter, `Issue ${index + 1}`, readers));
		assert.deepEqual(await readSearch(newsletter.slug, first), OUT_OF_SEARCH, `${issues - 1} issue${issues > 2 ? "s" : ""} to ${readers} people`);

		await m.Campaign.updateOne({ accountId: user.accountId, archiveSlug: first }, { $set: { "stats.sent": readers } });
		const search = await readSearch(newsletter.slug, first);
		assert.deepEqual([search.home, search.issue, search.author, search.sitemapLine], [true, true, true, true]);
		for (const slug of slugs) assert.ok(search.sitemap.includes(`<loc>${address}/p/${slug}</loc>`), slug);
		assert.ok(search.sitemap.includes(`<loc>${address}/</loc>`), "its home page");

		const newsletterOf = { accountId: user.accountId, _id: newsletter.id };
		await m.Newsletter.updateOne(newsletterOf, { $set: { senderReview: { status: "rejected" } } });
		assert.deepEqual(await readSearch(newsletter.slug, first), OUT_OF_SEARCH, "a newsletter MailCheap rejected");
		await m.Newsletter.updateOne(newsletterOf, { $set: { senderReview: { status: "approved" } } });
		assert.equal((await readSearch(newsletter.slug, first)).home, true, "approved");
		const last = { accountId: user.accountId, archiveSlug: slugs.at(-1) };
		await m.Campaign.updateOne(last, { $set: { status: "paused", pauseCode: "content_rejected" } });
		assert.deepEqual(await readSearch(newsletter.slug, first), OUT_OF_SEARCH, "an issue the content check stopped doesn't count");
		await m.Campaign.updateOne(last, { $set: { status: "sent" }, $unset: { pauseCode: 1 } });

		await m.Account.updateOne({ _id: user.accountId }, { $set: { status: "paused" } });
		assert.deepEqual(await readSearch(newsletter.slug, first), OUT_OF_SEARCH, "a blocked account's");
		await m.Account.updateOne(
			{ _id: user.accountId },
			{ $unset: { status: 1, subscriptionStatus: 1 }, $set: { comp: { plan: "starter", grantedAt: new Date() } } }
		);
		assert.deepEqual(await visitWebsite(newsletter.slug, first), LIVE, "an admin's free plan keeps it online");
		assert.deepEqual(await readSearch(newsletter.slug, first), OUT_OF_SEARCH, "but out of search engines");
	});
});

describe("newsletters saved before", () => {
	test("keep their setting: saving them never turns their website on", async () => {
		const user = await customer("website-saved@example.com");
		const saved = (slug, fields) => ({ accountId: user.accountId, name: slug, slug, fromEmail: `hello@${slug}.${SHARED_DOMAIN}`, ...fields });
		const off = await m.Newsletter.create(saved("saved-off", { archiveEnabled: false }));
		const on = await m.Newsletter.create(saved("saved-on", { archiveEnabled: true }));
		const { insertedId: unset } = await m.Newsletter.collection.insertOne(saved("saved-unset"));

		const load = (_id) => m.Newsletter.findOne({ accountId: user.accountId, _id });
		assert.equal((await load(unset)).archiveEnabled, false, "one that never stored it reads as off");
		for (const [_id, isOn] of [[off._id, false], [on._id, true], [unset, false]]) {
			const updated = await callApi("PATCH", `/api/v1/newsletters/${_id}`, { key: user.key, body: { description: "Still here." } });
			assert.deepEqual([updated.status, updated.body.archiveEnabled], [200, isOn], String(_id));
			const stored = await load(_id).lean();
			assert.equal(Boolean(stored.archiveEnabled), isOn);
			assert.equal(getNewsletterDraft({ newsletter: stored, domains: [], sharedDomain: SHARED_DOMAIN }).isArchiveEnabled, isOn);
		}
	});
});

// Google Analytics, Tag Manager and the Meta pixel on the website (lib/website-analytics.js), each saved as its ID.
describe("analytics", () => {
	const IDS = { googleAnalytics: "G-PSW1MY7HB4", googleTagManager: "GTM-ABCDEFGH", metaPixel: "123456789012345" };
	const GOOGLE_ANALYTICS_CODE =
		'<script async src="https://www.googletagmanager.com/gtag/js?id=G-PSW1MY7HB4"></script>\n<script>gtag("config", "G-PSW1MY7HB4");</script>';

	test("the Website page, the REST API and MCP take each tool's ID or its code, and keep the ID", async () => {
		const user = await customer("website-analytics@example.com");
		const created = await createNewsletter(user, { name: "Counted notes", analytics: { googleAnalytics: GOOGLE_ANALYTICS_CODE } });
		assert.deepEqual(created.analytics, { googleAnalytics: "G-PSW1MY7HB4", googleTagManager: "", metaPixel: "" });

		const patch = (analytics) => callApi("PATCH", `/api/v1/newsletters/${created.id}`, { key: user.key, body: { analytics } });
		const patched = await patch({ metaPixel: "<script>fbq('init', '123456789012345');</script>" });
		assert.equal(patched.status, 200, JSON.stringify(patched.body));
		assert.deepEqual(patched.body.analytics, { ...IDS, googleTagManager: "" }, "the tools a change leaves out stay");
		const refused = await patch({ googleTagManager: "G-PSW1MY7HB4" });
		assert.deepEqual(
			[refused.status, refused.body.error],
			[
				400,
				{
					code: "validation_failed",
					message: "That's a Google Analytics measurement ID: paste it under Google Analytics",
					reason: "invalid_request",
				},
			]
		);
		const viaMcp = await callTool(user.key, "update_newsletter", { id: created.id, analytics: { googleTagManager: "gtm-abcdefgh" } });
		assert.deepEqual(viaMcp.structuredContent.analytics, IDS);

		const revalidatedBefore = revalidatedPaths.length;
		const fields = { id: created.id, section: "website-settings", archiveEnabled: "on", ...IDS, googleAnalytics: "" };
		assert.equal((await as(user, () => m.newsletters.saveNewsletter(null, form(fields)))).ok, true);
		const stored = await m.Newsletter.findOne({ accountId: user.accountId, _id: created.id }).lean();
		assert.deepEqual(stored.analytics, { googleTagManager: "GTM-ABCDEFGH", metaPixel: "123456789012345" }, "a field cleared there removes its tool");
		assert.ok(
			revalidatedPaths.slice(revalidatedBefore).some(([path, type]) => path === "/archive/[slug]" && type === "layout"),
			"the website's cached pages load the change on their next visit"
		);

		const settings = await renderSettings(user);
		assert.match(settings, /value="GTM-ABCDEFGH"/);
		assert.match(settings, /value="123456789012345"/);
		assert.match(settings, /On counted-notes\.mailcheapmail\.com, it runs Google&#x27;s own tags; on your own domain, all of them\./);
		for (const color of ["#f9ab00", "#246fdb", "#0082fb"]) assert.match(settings, new RegExp(`fill="${color}"`), `each tool has its logo: ${color}`);
		assert.doesNotMatch(settings, /s2\/favicons\?domain=(analytics|tagmanager)\.google\.com/, "not Google's G for both");
		assert.match(settings, /href="\/help\/website-analytics"/);
		assert.match(settings, /Runs once your website is on your own domain, never on counted-notes\.mailcheapmail\.com, which other newsletters share\./);
		assert.match(settings, /name="customCode"/);
		assert.match(settings, /href="\/help\/website-analytics#custom-code"/);
	});

	test("every page of the website loads them: Tag Manager limited to Google's tags on the shared domain, all of them on the newsletter's own", async () => {
		const user = await customer("website-analytics-live@example.com");
		const newsletter = await createNewsletter(user, { name: "Tracked notes", postalAddress: "1 Main St, Paris", analytics: IDS });
		await sendFirstIssue(user, newsletter);
		assert.deepEqual(await websiteAnalytics(newsletter.slug), { ...IDS, ownDomain: null }, "its pages limit them wherever they're served");

		const scope = { accountId: user.accountId, _id: newsletter.id };
		await m.Newsletter.updateOne(scope, { $set: { archiveHost: "news.tracked.example.com" } });
		assert.deepEqual(await websiteAnalytics(newsletter.slug), { ...IDS, ownDomain: "news.tracked.example.com" }, "and run them as they come there");
		await m.Newsletter.updateOne(scope, { $unset: { analytics: 1 } });
		assert.equal(await websiteAnalytics(newsletter.slug), null, "nothing loads without a tool");
	});
});

// The newsletter's own code for its website (lib/website-code.js): any HTML, run on its own domain only.
describe("custom code", () => {
	const CODE = '<script async src="https://static.getclicky.com/101234567.js"></script>';

	// What app/api/website-code answers to a page on host: the code, or the status without it.
	async function websiteCode(host) {
		const response = await m.websiteCodeRoute.GET(new Request(`https://${host}/api/website-code`, { headers: { host } }));
		if (response.status !== 200) return response.status;
		assert.equal(response.headers.get("cache-control"), "private, max-age=60", "no shared cache hands it to another host");
		return (await response.json()).code;
	}

	test("is saved from the Website page and the API, and only ever reaches the newsletter's own domain", async () => {
		const user = await customer("website-code@example.com");
		const newsletter = await createNewsletter(user, { name: "Coded notes", postalAddress: "1 Main St, Paris", customCode: CODE });
		assert.equal(newsletter.customCode, CODE);
		await sendFirstIssue(user, newsletter);
		const shared = `coded-notes.${SHARED_DOMAIN}`;
		const own = "news.coded.example.com";
		assert.equal(await websiteCode(shared), 204, "never on the shared domain");
		assert.equal(await findInLayout(newsletter.slug, m.ScriptWebsiteCode), null, "its pages don't ask for it without an own domain");

		const scope = { accountId: user.accountId, _id: newsletter.id };
		await m.Newsletter.updateOne(scope, { $set: { archiveHost: own } });
		assert.equal(await websiteCode(own), CODE, "on its own domain");
		assert.deepEqual(await findInLayout(newsletter.slug, m.ScriptWebsiteCode), { ownDomain: own }, "where its pages ask for it");
		assert.equal(await websiteCode(shared), 204, "its address on the shared domain still never gets it");
		assert.equal(await websiteCode("localhost:3000"), 204, "nor the app");

		await m.Newsletter.updateOne(scope, { $set: { archiveEnabled: false } });
		assert.equal(await websiteCode(own), 204, "nor a website that's off");
		await m.Newsletter.updateOne(scope, { $set: { archiveEnabled: true } });

		const fields = { id: newsletter.id, section: "website-settings", archiveEnabled: "on", googleAnalytics: "", googleTagManager: "", metaPixel: "", customCode: "" };
		assert.equal((await as(user, () => m.newsletters.saveNewsletter(null, form(fields)))).ok, true);
		assert.equal(await websiteCode(own), 204, "cleared on the Website page, it's gone");
		assert.equal(await findInLayout(newsletter.slug, m.ScriptWebsiteCode), null);
		const settings = await renderSettings(user);
		assert.match(settings, /Goes in the head of every page of your website, like the code another tool gives you\./);
	});

	test("code that wouldn't work is refused with the line to fix, while code saved before the checks holds nothing up", async () => {
		const user = await customer("website-code-checks@example.com");
		const newsletter = await createNewsletter(user, { name: "Checked notes", customCode: CODE });
		const scope = { accountId: user.accountId, _id: newsletter.id };
		const patch = (body) => callApi("PATCH", `/api/v1/newsletters/${newsletter.id}`, { key: user.key, body });

		const unclosed = await patch({ customCode: `${CODE}\n<script>\nwindow.ready = true;` });
		assert.deepEqual(
			[unclosed.status, unclosed.body.error],
			[
				400,
				{
					code: "validation_failed",
					message: "Custom code, line 2: the <script> tag isn't closed. Add </script> at its end.",
					reason: "invalid_request",
				},
			]
		);
		const broken = await patch({ customCode: "<script>\nstart(;\n</script>" });
		assert.equal(broken.body.error.message, "Custom code, line 2: this script has a JavaScript error: Unexpected token ';'.");
		const viaMcp = await callTool(user.key, "update_newsletter", {
			id: newsletter.id,
			customCode: '<script async src="https://www.googletagmanager.com/gtag/js?id=G-PSW1MY7HB4"></script>',
		});
		assert.equal(viaMcp.isError, true);
		assert.match(viaMcp.content[0].text, /Custom code, line 1: that's Google Analytics code\. Paste it under Google Analytics instead/);
		const fields = { id: newsletter.id, section: "website-settings", archiveEnabled: "on", googleAnalytics: "", googleTagManager: "", metaPixel: "" };
		const save = (customCode) => as(user, () => m.newsletters.saveNewsletter(null, form({ ...fields, customCode })));
		assert.deepEqual(await save("<div></div>"), {
			error: "Custom code, line 1: custom code takes <script>, <style>, <link> and <noscript> tags, not <div>.",
		});
		assert.equal((await m.Newsletter.findOne(scope).lean()).customCode, CODE, "nothing of it is saved");

		const before = '<meta name="example-site-verification" content="abc123">';
		await m.Newsletter.updateOne(scope, { $set: { customCode: before } });
		assert.equal((await patch({ description: "Checked every week." })).status, 200);
		assert.equal((await save(before)).ok, true);
		const settings = await renderSettings(user);
		assert.match(settings, /Line 1: meta tags are read before custom code runs, so this one would do nothing\./, "the Website page says what to fix");
		assert.match(settings, /aria-invalid="true"/);
	});

	test("until the website is on its own domain, the Website page says the code isn't running yet and links to the domain", async () => {
		const user = await customer("website-code-waiting@example.com");
		const newsletter = await createNewsletter(user, { name: "Waiting notes", customCode: CODE });
		const scope = { accountId: user.accountId, _id: newsletter.id };
		let settings = await renderSettings(user);
		assert.ok(
			settings.includes(`Not running yet: your code runs on your own domain, never on ${newsletter.slug}.${SHARED_DOMAIN}, which other newsletters share.`)
		);
		assert.match(settings, /<a href="#own-domain"[^>]*>Add your domain<\/a>/);
		assert.match(settings, /<section id="own-domain"/, "where the card to add it is");

		await m.Newsletter.updateOne(scope, { $set: { websiteDomain: { host: "news.waiting.example.com" } } });
		settings = await renderSettings(user);
		assert.match(settings, /Not running yet: your code runs once news\.waiting\.example\.com is live\./);
		assert.match(settings, /<a href="#own-domain"[^>]*>Finish setting it up<\/a>/);

		await m.Newsletter.updateOne(scope, { $set: { archiveHost: "news.waiting.example.com" } });
		settings = await renderSettings(user);
		assert.doesNotMatch(settings, /Not running yet/);
		assert.match(settings, /Goes in the head of every page of your website/);

		await m.Newsletter.updateOne(scope, { $unset: { archiveHost: 1, websiteDomain: 1, customCode: 1 } });
		assert.doesNotMatch(await renderSettings(user), /Not running yet/, "nothing to say without code");
	});

	test("a newsletter's website takes its own signups only, so its code can't sign people up to another", async () => {
		const user = await customer("website-signups-host@example.com");
		const own = await createNewsletter(user, { name: "Host notes" });
		const other = await createNewsletter(user, { name: "Other notes" });
		const subscribeOn = (host, slug, email) =>
			runWithRequest({ headers: { host, "x-forwarded-for": "198.51.100.210" } }, () => m.archive.subscribe(null, signupForm({ newsletter: slug, email })));

		assert.deepEqual(await subscribeOn(`${own.slug}.${SHARED_DOMAIN}`, other.slug, "stranger@example.org"), {
			error: "This newsletter is not taking signups",
		});
		assert.equal((await subscribeOn(`${own.slug}.${SHARED_DOMAIN}`, own.slug, "reader@example.org")).ok, true);
		assert.equal((await subscribeOn("localhost:3000", other.slug, "app-reader@example.org")).ok, true, "the app's own pages take any");
		const stranger = await m.Contact.findOne({ accountId: user.accountId, newsletterId: other.id, email: "stranger@example.org" }).lean();
		assert.equal(stranger, null);
	});
});

// What readers read as they sign up, in the owner's words and language (lib/reader-texts.js): on the website and on
// every signup form, MailCheap's where the owner wrote none.
describe("first names on the website's forms", () => {
	let ip = 0;
	const signUp = (slug, fields) =>
		runWithRequest({ headers: { "x-forwarded-for": `203.0.113.${++ip}` } }, () => m.archive.subscribe(null, signupForm({ newsletter: slug, ...fields })));

	test("are off until its owner asks for them, from the editor, the REST API or MCP", async () => {
		const user = await customer("website-names-settings@example.com");
		const created = await createNewsletter(user, { name: "Plain notes" });
		assert.equal(created.websiteFirstName, "off");
		await m.Newsletter.updateOne({ accountId: user.accountId, _id: created.id }, { $unset: { websiteFirstName: 1 } });
		const read = async () => (await callApi("GET", `/api/v1/newsletters/${created.id}`, { key: user.key })).body;
		assert.equal((await read()).websiteFirstName, "off", "newsletters from before the setting");

		const patched = await callApi("PATCH", `/api/v1/newsletters/${created.id}`, { key: user.key, body: { websiteFirstName: "optional" } });
		assert.equal(patched.body.websiteFirstName, "optional", JSON.stringify(patched.body));
		const refused = await callApi("PATCH", `/api/v1/newsletters/${created.id}`, { key: user.key, body: { websiteFirstName: "always" } });
		assert.equal(refused.status, 400);
		const viaMcp = await callTool(user.key, "update_newsletter", { id: created.id, websiteFirstName: "required" });
		assert.equal(viaMcp.structuredContent.websiteFirstName, "required");

		const save = (fields) => as(user, () => m.newsletters.saveNewsletter(null, form({ id: created.id, section: "website", ...fields })));
		assert.equal((await save({ description: "An editor opened before the setting" })).ok, true);
		assert.equal((await read()).websiteFirstName, "required", "leaves it as it was");
		assert.equal((await save({ websiteFirstName: "off", "texts.subscribe": "", "texts.firstName": "Prénom" })).ok, true);
		const off = await read();
		assert.deepEqual([off.websiteFirstName, off.texts.firstName], ["off", "Prénom"], "off keeps the field's words for later");
		const editor = await renderEditor(user);
		assert.match(editor, /type="hidden" name="texts\.firstName" value="Prénom"/);
	});

	test("save the name readers type, above the email, and never rename someone", async () => {
		const user = await customer("website-names@example.com");
		const newsletter = await createNewsletter(user, { name: "Named notes" });
		await sendFirstIssue(user, newsletter);
		const { slug } = newsletter;
		const ask = (websiteFirstName) => m.Newsletter.updateOne({ accountId: user.accountId, _id: newsletter.id }, { $set: { websiteFirstName } });
		const nameOf = async (email) => (await m.Contact.findOne({ accountId: user.accountId, email }).lean())?.firstName;
		const fieldOf = async () => {
			const pitch = (await findInLayout(slug, m.ProviderSubscribe)).newsletter;
			return renderToStaticMarkup(createElement(m.PitchSubscribe, { newsletter: pitch, readers: 0 })).match(/<input[^>]*name="firstName"[^>]*>/)?.[0];
		};

		assert.equal(await fieldOf(), undefined, "no field by default");
		assert.equal((await signUp(slug, { email: "off@example.org", firstName: "Ann" })).ok, true);
		assert.equal(await nameOf("off@example.org"), undefined, "a name nobody asked for isn't kept");

		await ask("optional");
		assert.match(await fieldOf(), /placeholder="First name"/);
		assert.doesNotMatch(await fieldOf(), /required/);
		assert.equal((await signUp(slug, { email: "ann@example.org", firstName: "  Ann\n " })).ok, true);
		assert.equal(await nameOf("ann@example.org"), "Ann");
		assert.equal((await signUp(slug, { email: "empty@example.org", firstName: "" })).ok, true);
		assert.equal(await nameOf("empty@example.org"), undefined);
		await signUp(slug, { email: "ann@example.org", firstName: "Mallory" });
		assert.equal(await nameOf("ann@example.org"), "Ann");

		await ask("required");
		assert.match(await fieldOf(), /required/);
		assert.deepEqual(await signUp(slug, { email: "blank@example.org", firstName: "  " }), { error: "Enter your first name" });
		assert.equal(await m.Contact.countDocuments({ accountId: user.accountId, email: "blank@example.org" }), 0);
		assert.equal((await signUp(slug, { email: "stale@example.org" })).ok, true, "a page opened before the field was there");
	});
});

describe("signup texts", () => {
	const SPANISH = {
		subscribe: "Suscribirme",
		firstName: "Nombre",
		join: "Únete a {readers} lectores",
		free: "Gratis, date de baja cuando quieras.",
		subscribed: "¡Ya estás dentro!",
		subscribedText: "El próximo número llega a tu bandeja.",
		pending: "Revisa tu correo",
		pendingText: "Haz clic en el enlace que te enviamos.",
	};
	const NONE = Object.fromEntries(Object.keys(SPANISH).map((key) => [key, null]));

	test("read as one line and with the newsletter's count", () => {
		assert.equal(joinSentences("You're in", "The next issue lands in your inbox."), "You're in. The next issue lands in your inbox.");
		assert.equal(joinSentences("¡Ya estás dentro!", "Hasta pronto."), "¡Ya estás dentro! Hasta pronto.", "no period after one");
		assert.equal(fillReaders("Únete a {readers} lectores", 1234), "Únete a 1,234 lectores");
		assert.equal(fillReaders("Sé parte del club", 1234), "Sé parte del club", "the count is optional");
		assert.deepEqual(getReaderTexts({ subscribe: "  ", join: " Únete " }), { ...READER_TEXT_DEFAULTS, join: "Únete" });
	});

	test("the Website page, the REST API and MCP save them, each left out kept and each cleared back to MailCheap's", async () => {
		const user = await customer("website-texts@example.com");
		const created = await createNewsletter(user, { name: "Notas de campo", texts: { subscribe: "Suscribirme" } });
		assert.deepEqual(created.texts, { ...NONE, subscribe: "Suscribirme" });

		const patch = (texts) => callApi("PATCH", `/api/v1/newsletters/${created.id}`, { key: user.key, body: { texts } });
		const patched = await patch({ join: SPANISH.join, free: SPANISH.free });
		assert.equal(patched.status, 200, JSON.stringify(patched.body));
		assert.deepEqual(patched.body.texts, { ...NONE, subscribe: "Suscribirme", join: SPANISH.join, free: SPANISH.free }, "the texts a change leaves out stay");
		assert.deepEqual((await patch({ free: null, join: "" })).body.texts, { ...NONE, subscribe: "Suscribirme" }, "null and empty go back to MailCheap's");
		const tooLong = await patch({ subscribe: "x".repeat(READER_TEXT_LIMITS.subscribe + 1) });
		assert.equal(tooLong.status, 400);
		assert.equal(tooLong.body.error.code, "validation_failed");

		const viaMcp = await callTool(user.key, "update_newsletter", { id: created.id, texts: { subscribed: SPANISH.subscribed } });
		assert.equal(viaMcp.structuredContent.texts.subscribed, SPANISH.subscribed);

		const fields = Object.fromEntries(Object.entries(SPANISH).map(([key, value]) => [`texts.${key}`, value]));
		const saved = await as(user, () => m.newsletters.saveNewsletter(null, form({ id: created.id, section: "website", ...fields })));
		assert.equal(saved.ok, true, JSON.stringify(saved));
		const stored = await m.Newsletter.findOne({ accountId: user.accountId, _id: created.id }).lean();
		assert.deepEqual(stored.texts, SPANISH);
		assert.deepEqual(getNewsletterDraft({ newsletter: stored, domains: [] }).texts, SPANISH, "the page opens with them");

		const editor = await renderEditor(user);
		assert.match(editor, /Before they confirm/);
		assert.match(editor, /name="texts\.subscribe"[^>]*value="Suscribirme"|value="Suscribirme"[^>]*name="texts\.subscribe"/);
		assert.match(editor, /placeholder="Join \{readers\} readers"/, "MailCheap's text is the placeholder");

		const other = await as(user, () => m.newsletters.saveNewsletter(null, form({ id: created.id, section: "general", name: "Notas", slug: created.slug })));
		assert.equal(other.ok, true, JSON.stringify(other));
		const kept = await m.Newsletter.findOne({ accountId: user.accountId, _id: created.id }).lean();
		assert.deepEqual(kept.texts, SPANISH, "another section's page leaves them");
	});

	test("the website and every signup form show them, as text", async () => {
		const user = await customer("website-texts-live@example.com");
		const newsletter = await createNewsletter(user, { name: "Notas vivas", texts: SPANISH, requireConfirmation: true });
		await sendFirstIssue(user, newsletter);

		const home = renderToStaticMarkup(await anonymous(() => m.archivePage({ params: Promise.resolve({ slug: newsletter.slug }) })));
		assert.ok(home.includes(`>${SPANISH.free}</p>`), "a small list shows the line under the form on its own");
		assert.doesNotMatch(home, /lectores/);

		const pitch = (await findInLayout(newsletter.slug, m.ProviderSubscribe)).newsletter;
		assert.deepEqual(pitch.texts, SPANISH, "every page's subscribe button and popup");
		assert.equal(pitch.hasPendingHint, false, "MailCheap's English line goes with its own text only");
		const html = renderToStaticMarkup(createElement(m.PitchSubscribe, { newsletter: pitch, readers: 1234 }));
		for (const text of ["Únete a 1,234 lectores", "Suscribirme", SPANISH.free]) assert.ok(html.includes(text), text);
		const small = renderToStaticMarkup(createElement(m.PitchSubscribe, { newsletter: pitch, readers: 12 }));
		assert.ok(!small.includes("lectores") && small.includes("Notas vivas"), "a small list gets the name instead of its count");

		const stored = await m.Newsletter.findOne({ accountId: user.accountId, _id: newsletter.id }).lean();
		const frame = renderFormPage({ newsletter: stored, settings: getSignupForm(stored, newsletter.id), endpoint: "#" });
		for (const text of ["¡Ya estás dentro!", "El próximo número llega a tu bandeja.", "Revisa tu correo", "Haz clic en el enlace que te enviamos."]) {
			assert.ok(frame.includes(text), text);
		}
		assert.ok(!frame.includes("Promotions"));
		assert.match(renderDonePage({ newsletter: stored, done: { result: "pending" } }), /<h1>Revisa tu correo<\/h1>/);
		assert.match(renderDonePage({ newsletter: stored, done: { result: "subscribed" } }), /<h1>¡Ya estás dentro!<\/h1>/);

		const escaped = renderFormPage({ newsletter: { ...stored, texts: { subscribedText: "<img src=x onerror=alert(1)>" } }, settings: getSignupForm(stored, newsletter.id), endpoint: "#" });
		assert.ok(escaped.includes("&lt;img src=x onerror=alert(1)&gt;") && !escaped.includes("<img src=x"), "an owner's text is never HTML");
		const english = renderFormPage({ newsletter: { ...stored, texts: {} }, settings: getSignupForm(stored, newsletter.id), endpoint: "#" });
		for (const text of ["You&#39;re in", "Check your inbox", "Promotions"]) assert.ok(english.includes(text), text);
	});
});
