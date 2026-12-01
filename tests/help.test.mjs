import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Fragment, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import sharp from "sharp";
import NoticePace from "../components/NoticePace.jsx";
import { getArticleSections } from "../lib/article-sections.js";
import { HELP_ARTICLES, getHelpArticles } from "../lib/help.js";
import { getSenderPace } from "../lib/send-spread.js";
import { listAppPages } from "./helpers/app-pages.mjs";

// The help center (app/(site)/help): its articles, the dashboard's links into it and its links into the dashboard, and
// the send step's pace notice that links to it. Its pages opening without a session, in the sitemap and with their
// metadata: tests/public-site.test.mjs.
const ROOT = fileURLToPath(new URL("../", import.meta.url));
const HELP_DIR = "app/(site)/help";
// The companies that send the emails.
const PROVIDERS = /Amazon|\bAWS\b|\bSES\b|PostShiba|Resend/;

function readSource(path) {
	return readFile(join(ROOT, path), "utf8");
}

async function listSources(folder) {
	const files = await readdir(join(ROOT, folder), { recursive: true });
	return files.filter((file) => /\.jsx?$/.test(file)).map((file) => `${folder}/${file}`);
}

test("every article in lib/help.js has its page, and every page there is in the list", async () => {
	const folders = (await readdir(join(ROOT, HELP_DIR), { withFileTypes: true })).filter((entry) => entry.isDirectory()).map(({ name }) => name);
	assert.deepEqual(folders.sort(), HELP_ARTICLES.map(({ slug }) => slug).sort());
	for (const { slug } of HELP_ARTICLES) {
		const page = await readSource(`${HELP_DIR}/${slug}/page.js`);
		assert.ok(page.includes(`getHelpPageMetadata("${slug}")`), `${slug} names its own metadata`);
		assert.ok(page.includes(`<ArticleHelp slug="${slug}">`), `${slug} renders as its own article`);
	}
});

test("plans and the warm-up are MailCheap Cloud's only: a self-hosted server leaves them out", () => {
	const cloud = getHelpArticles({ MAILCHEAP_CLOUD: "true" }).map(({ slug }) => slug);
	const selfHosted = getHelpArticles({}).map(({ slug }) => slug);
	assert.deepEqual(cloud, HELP_ARTICLES.map(({ slug }) => slug));
	assert.deepEqual(
		cloud.filter((slug) => !selfHosted.includes(slug)),
		["warm-up", "plans"]
	);
});

test("every link into the help center opens one of its articles, at a section the article has", async () => {
	const files = [...(await listSources("app")), ...(await listSources("components"))];
	const links = [];
	for (const file of files) {
		const source = await readSource(file);
		for (const [, slug, section] of source.matchAll(/<LinkHelp\s+article="([^"]+)"(?:\s+section="([^"]+)")?/g)) links.push({ file, slug, section });
		for (const [, slug, section] of source.matchAll(/getHelpHref\("([^"]+)"(?:, "([^"]+)")?\)/g)) links.push({ file, slug, section });
		// A notice's help, handed to LinkHelp as { article, section }.
		for (const [, slug, section] of source.matchAll(/\{ article: "([^"]+)"(?:, section: "([^"]+)")? \}/g)) links.push({ file, slug, section });
	}
	assert.ok(links.some(({ file }) => file === "components/NoticePace.jsx"), "the pace notice links to its articles");
	assert.ok(links.some(({ file, slug, section }) => file === "components/LinkHelpFields.jsx" && slug === "contacts" && section === "fields"));
	for (const { file, slug, section } of links) {
		assert.ok(
			HELP_ARTICLES.some((article) => article.slug === slug),
			`${file} links to /help/${slug}`
		);
		if (section) assert.ok((await readSource(`${HELP_DIR}/${slug}/page.js`)).includes(`id="${section}"`), `${file} links to /help/${slug}#${section}`);
	}
});

test("every screenshot is a 1600×1000 WebP in its article's folder of public/help, with its alt and caption, and none is left over", async () => {
	const figures = [];
	for (const { slug } of HELP_ARTICLES) {
		const page = await readSource(`${HELP_DIR}/${slug}/page.js`);
		for (const [tag] of page.matchAll(/<FigureHelp\b[^>]*\/>/g)) {
			figures.push({ slug, ...Object.fromEntries([...tag.matchAll(/(\w+)="([^"]*)"/g)].map(([, name, value]) => [name, value])) });
		}
	}
	assert.ok(figures.length > 0);
	for (const { slug, src, alt, caption } of figures) {
		assert.match(src, new RegExp(`^/help/${slug}/[a-z-]+\\.webp$`), `${slug}: ${src}`);
		assert.ok(alt?.endsWith("."), `${src}: its alt is a sentence`);
		assert.ok(caption, `${src}: it has a caption`);
		const { format, width, height } = await sharp(join(ROOT, "public", src)).metadata();
		assert.deepEqual({ format, width, height }, { format: "webp", width: 1600, height: 1000 }, src);
	}
	const files = (await readdir(join(ROOT, "public/help"), { recursive: true })).filter((file) => /\.\w+$/.test(file));
	assert.deepEqual(files.map((file) => `/help/${file}`).sort(), figures.map(({ src }) => src).sort(), "each image in public/help shows once");
});

test("every list of the contact fields, and the dialog that makes them, links to how to add them", async () => {
	const lists = ["components/FormCampaign.jsx", "components/PickerReader.jsx", "components/DialogContactFields.jsx"];
	for (const file of lists) assert.match(await readSource(file), /<LinkHelpFields\b/, file);
	assert.match(await readSource("components/MenuSlash.jsx"), /<ChipAddField\b/, "the slash menu's end on Add a field");
	assert.match(await readSource("components/EditorRich.jsx"), /<DialogContactFields\b/, "which opens the dialog");
	const dialog = await readSource("components/DialogContactFields.jsx");
	assert.match(dialog, /between\s+double\s+braces/, "the dialog says how an email prints a field");
	assert.match(dialog, /<ButtonMergeTag tag=\{fieldTag\(field\.key\)\}/, "and shows each field's own, to copy");
});

test("every link from the help center and the docs into the dashboard opens a page the app has", async () => {
	const pages = await listAppPages();
	const files = [...(await listSources(HELP_DIR)), ...(await listSources("app/(site)/docs"))];
	const links = [];
	for (const file of files) {
		for (const [, href] of (await readSource(file)).matchAll(/<LinkApp\s+href=(?:"([^"]*)"|\{)/g)) links.push({ file, href });
	}
	assert.ok(links.length >= 30, "articles link to the dashboard pages they mention");
	assert.ok(links.some(({ href }) => href === "/domains") && links.some(({ href }) => href === "/newsletters/welcome"));
	for (const { file, href } of links) {
		assert.ok(href, `${file} gives LinkApp a literal path`);
		assert.ok(pages.has(href.replace(/[?#].*$/, "")), `${file} links to ${href}, which isn't a page of the app`);
	}
});

test("the help center never names an email provider", async () => {
	const files = [...(await listSources(HELP_DIR)), "components/ArticleHelp.jsx", "components/NavHelp.jsx", "lib/help.js"];
	for (const file of files) assert.doesNotMatch(await readSource(file), PROVIDERS, file);
});

test("the pace notice shows only when a send won't go out at once: its steps, with their numbers, and why", () => {
	const render = (props) => renderToStaticMarkup(createElement(NoticePace, props));
	const learnMore = (html) => html.match(/>Learn more</g)?.length ?? 0;

	assert.equal(render({ pace: { sender: null }, emails: 9335, newContacts: 0 }), "", "everyone emailed before, from a domain Gmail knows");
	assert.equal(render({ pace: { sender: null }, emails: 1000, newContacts: 200 }), "", "no more new contacts than the first step's minimum");

	const steps = render({ pace: { sender: null }, emails: 9335, newContacts: 9335 });
	assert.match(steps, /9,335 new contacts get it in 3 steps/);
	assert.match(steps, /1,000 first \(11%\)/);
	assert.match(steps, /2,801 more \(30%\), 30 minutes later/);
	assert.match(steps, /The other 5,534, 30 minutes after that/);
	assert.match(steps, /it protects your sender reputation/, "and why");
	assert.match(steps, /It&#x27;s only the first time: your next issues go to them at once\./, "and when it stops");
	assert.equal(learnMore(steps), 1);
	assert.match(steps, /href="\/help\/sending#first-send"/);
	assert.doesNotMatch(steps, /Gmail/, "nothing about Gmail when it holds nothing back");

	const selfHosted = render({ pace: null, emails: 5000, newContacts: 5000 });
	assert.match(selfHosted, /5,000 new contacts get it in 3 steps/, "a self-hosted server sends in steps too");
	assert.doesNotMatch(selfHosted, /Gmail/);

	const afterOthers = render({ pace: { sender: null }, emails: 800, newContacts: 800, earlierNewContacts: 600 });
	assert.match(afterOthers, /800 new contacts get it in 2 steps/, "the week's new contacts count across the account");
	assert.match(afterOthers, /400 first \(50%\)/);
	assert.match(afterOthers, /The other 400, 30 minutes later/);
	const lookFirst = render({ pace: { sender: null }, emails: 500, newContacts: 500, earlierNewContacts: 1000 });
	assert.match(lookFirst, /A look at the new contacts your other sends reached this week/);
	assert.match(lookFirst, /All 500, 30 minutes later/);
	const later = render({ pace: { sender: null }, emails: 5000, newContacts: 5000, earlierNewContacts: 20_000 });
	assert.match(later, /5,000 new contacts get it in 4 steps/, "a later send still starts with a step of its own");
	assert.match(later, /1,000 first \(20%\), 30 minutes later/);
	assert.match(later, /The other 2,500, 30 minutes after that/);
});

test("the notice says how many Gmail readers get a send today and on the next days, and nudges toward a domain of their own", () => {
	const render = (props) => renderToStaticMarkup(createElement(NoticePace, props));
	const now = new Date("2026-10-13T12:00:00Z");
	const cloud = { now, env: { MAILCHEAP_CLOUD: "true" } };
	const fresh = getSenderPace({ domain: "made-simple.example.org" }, cloud);

	const shared = render({ pace: { sender: fresh }, emails: 9335, newContacts: 9335, gmailShare: 6103 / 9335, isSharedSender: true });
	assert.match(shared, /9,335 new contacts get it in 3 steps/);
	assert.match(shared, /Gmail readers get it over 3 days/, "Gmail in a part of its own");
	assert.equal(shared.match(/>Learn more</g)?.length, 2, "each part says why");
	assert.match(shared, /made-simple\.example\.org/);
	assert.match(shared, /s2\/favicons\?domain=made-simple\.example\.org/, "the domain has its favicon");
	assert.match(shared, /2,000 of your 6,103 Gmail readers today\./);
	assert.match(shared, /Next: the other 4,103 over the next 2 days\./);
	assert.match(shared, /Gmail trusts a domain more as its volume grows steadily/);
	assert.match(shared, /A domain of your own builds its own reputation: <a [^>]*href="\/domains"[^>]*>Add a domain<\/a>/);
	assert.match(
		shared,
		/twice as many\. <a [^>]*href="\/help\/warm-up#gmail-pace"[^>]*>Learn more<\/a><\/span><span>A domain of your own/,
		"why with its link, then the nudge apart from it"
	);
	assert.doesNotMatch(shared, /new account|you&#x27;re new/i, "about the domain, never the customer");
	assert.doesNotMatch(shared, /spam|estimate/i);

	const own = render({ pace: { sender: fresh }, emails: 6000, newContacts: 0, gmailShare: 0.5 });
	assert.match(own, /Some Gmail readers get it tomorrow/);
	assert.match(own, /2,000 of your 3,000 Gmail readers today\./);
	assert.match(own, /Next: the other 1,000 tomorrow\./);
	assert.doesNotMatch(own, /Add a domain/, "it's already a domain of their own");
	const moving = render({ pace: { sender: fresh }, emails: 6000, newContacts: 0, gmailShare: 0.5, chatPath: "/?chat=open" });
	assert.match(
		moving,
		/Learn more<\/a><\/span><span>Moving a domain that already sends newsletters elsewhere\? <a href="\/\?chat=open"[^>]*>Chat with us<\/a> and it starts at its usual pace\.<\/span>/
	);

	assert.equal(render({ pace: { sender: fresh }, emails: 3000, newContacts: 0, gmailShare: 0.5 }), "", "1,500 Gmail readers fit its day");

	const restart = getSenderPace({ cap: 300, floor: 300, resumeAt: new Date(now.getTime() + 4 * 3_600_000), domain: "made-simple.example.org" }, cloud);
	const backingOff = render({ pace: { sender: restart }, emails: 1000, gmailShare: 1 });
	assert.match(backingOff, /Gmail gets it more slowly for now/);
	assert.match(backingOff, /Gmail gets it again in 4 hours\./);
	assert.match(backingOff, /your 1,000 Gmail readers over 3 days\./);
	assert.match(backingOff, /href="\/help\/warm-up#gmail-pace"/);
});

test("an article's sections are its h2s with an id, in order, through fragments and plain elements", () => {
	const Card = () => createElement("h2", { id: "in-a-component" }, "Unknown before it renders");
	const children = [
		createElement("h2", { id: "website" }, "Your newsletter", "\u2019", "s website"),
		createElement("p", null, "Each newsletter has a website."),
		createElement("h2", null, "No id, no link"),
		false,
		createElement(Fragment, null, createElement("h2", { id: "sign-in" }, "Signing in with ", createElement("code", null, "a code"))),
		createElement("div", null, createElement("h2", { id: "restore" }, "Restoring it")),
		createElement(Card),
	];
	assert.deepEqual(getArticleSections(children), [
		{ id: "website", title: "Your newsletter\u2019s website" },
		{ id: "sign-in", title: "Signing in with a code" },
		{ id: "restore", title: "Restoring it" },
	]);
});

test("on wide screens, an article of 4 sections or more lists them beside it, each linking to its heading", async () => {
	let listed = 0;
	for (const { slug } of getHelpArticles()) {
		const { default: Page } = await import(`../${HELP_DIR}/${slug}/page.js`);
		const html = renderToStaticMarkup(await Page());
		const headings = [...html.matchAll(/<h2 id="([^"]+)"/g)].map(([, id]) => id);
		const contents = html.match(/<nav aria-label="On this page".*?<\/nav>/s)?.[0];
		if (headings.length < 4) {
			assert.equal(contents, undefined, `${slug}: ${headings.length} sections need no list`);
			continue;
		}
		listed += 1;
		assert.deepEqual([...contents.matchAll(/href="#([^"]+)"/g)].map(([, id]) => id), headings, slug);
		assert.equal(contents.match(/aria-current="location"/g)?.length, 1, `${slug}: one section is marked`);
	}
	assert.ok(listed >= 10, `most articles list their sections (${listed})`);
});

// What people read never says their emails may land in spam, nor calls their numbers estimates.
test("the help center, the docs, the API and the dashboard's own words never say emails may land in spam, nor call stats estimates", async () => {
	const banned = /estimat|lands? in spam|land email in spam|send email to spam|spam folder|junk folder|instead of spam|toward spam|look in spam|spam filters?/i;
	const listFiles = async (dir) =>
		(await readdir(join(ROOT, dir), { recursive: true })).filter((name) => /\.(m?js|jsx)$/.test(name)).map((name) => join(dir, name));
	const files = [
		...(await listFiles("app/(site)/help")),
		...(await listFiles("app/(site)/docs")),
		...(await listFiles("lib/actions")),
		"lib/help.js",
		"lib/inbox-check.js",
		"lib/warmup-status.js",
		"lib/content-warnings.js",
		"components/SectionRecipients.jsx",
		"components/CardInboxCheck.jsx",
		"components/PanelSend.jsx",
	];
	const found = [];
	for (const file of files) {
		const lines = (await readFile(join(ROOT, file), "utf8")).split("\n");
		lines.forEach((line, index) => banned.test(line) && found.push(`${file}:${index + 1}`));
	}
	assert.deepEqual(found, []);
});

// How soon a person at MailCheap replies is one number (lib/review-reply.js): no page, email or API description has its own.
test("every reply time a person at MailCheap promises comes from REVIEW_REPLY_HOURS", async () => {
	const { REVIEW_REPLY, REVIEW_REPLY_HOURS } = await import("../lib/review-reply.js");
	const listFiles = async (dir) =>
		(await readdir(join(ROOT, dir), { recursive: true })).filter((name) => /\.(m?js|jsx)$/.test(name)).map((name) => join(dir, name));
	const found = [];
	for (const file of [...(await listFiles("app")), ...(await listFiles("components")), ...(await listFiles("lib"))]) {
		const lines = (await readFile(join(ROOT, file), "utf8")).split("\n");
		lines.forEach((line, index) => /usually (within|takes) a few hours/i.test(line) && found.push(`${file}:${index + 1}`));
	}
	assert.deepEqual(found, []);
	assert.equal(REVIEW_REPLY, `We typically reply within ${REVIEW_REPLY_HOURS} hours`);
	const { SENDER_PAUSE_REASONS } = await import("../lib/sender-review-codes.js");
	const { REVIEW_PAUSE_REASON } = await import("../lib/content-review-codes.js");
	for (const reason of [SENDER_PAUSE_REASONS.review, SENDER_PAUSE_REASONS.answered, REVIEW_PAUSE_REASON]) assert.ok(reason.endsWith(REVIEW_REPLY), reason);
});
