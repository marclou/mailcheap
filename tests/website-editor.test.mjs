import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { resolveTheme } from "../lib/themes.js";
import { activate, addSentIssue, as, catchRedirect, form, pointWebsiteDomain, signIn, startTestApp, withEnv } from "./helpers/app.mjs";

// The Website page (/newsletters/website) publishes the site and holds its domain, analytics and custom code; Edit
// website opens its editor over the whole page (/newsletters/website/editor): the description, social links and signup
// texts beside a preview of its home page drawn from the draft, with Exit back to Website. Each saves its own fields only.
let app;
let m;

before(async () => {
	app = await startTestApp();
	m = {
		newsletters: await import("../app/(app)/newsletters/actions.js"),
		websitePage: (await import("../app/(app)/newsletters/website/page.js")).default,
		editorPage: (await import("../app/(app)/newsletters/website/editor/page.js")).default,
		generalPage: (await import("../app/(app)/newsletters/general/page.js")).default,
		FormWebsiteEditor: (await import("../components/FormWebsiteEditor.jsx")).default,
		PreviewWebsite: (await import("../components/PreviewWebsite.jsx")).default,
		TooltipProvider: (await import("../components/ui/tooltip.jsx")).TooltipProvider,
		Newsletter: (await import("../models/Newsletter.js")).default,
	};
});

after(() => app?.stop());

async function customer(email) {
	const user = await signIn(email);
	await activate(user);
	const slug = email.split("@")[0];
	const fields = { name: "Field notes", slug, postalAddress: "1 Main St, Paris", archiveEnabled: "on" };
	user.newsletterId = (await as(user, () => catchRedirect(m.newsletters.saveNewsletter(null, form(fields))))).split("/").at(-1);
	return user;
}

function stored(user) {
	return m.Newsletter.findOne({ accountId: user.accountId, _id: user.newsletterId }).lean();
}

// As the app's layout gives it, with its tooltips.
function renderPage(page) {
	return renderToStaticMarkup(createElement(m.TooltipProvider, null, page));
}

// A page's header links, each by its words or, for an icon, its label.
async function headerLinks(user, page) {
	const html = renderPage(await as(user, () => page()));
	const header = html.slice(html.indexOf("<header"), html.indexOf("</header>"));
	return [...header.matchAll(/<a\b([^>]*)>(.*?)<\/a>/g)].map(([, attributes, inner]) => ({
		href: attributes.match(/href="([^"]*)"/)?.[1],
		text: attributes.match(/aria-label="([^"]*)"/)?.[1] ?? inner.replace(/<[^>]+>/g, ""),
	}));
}

function findElement(node, type) {
	if (Array.isArray(node)) return node.map((child) => findElement(child, type)).find(Boolean) ?? null;
	if (!node || typeof node !== "object") return null;
	return node.type === type ? node : findElement(node.props?.children, type);
}

function preview(props) {
	const draft = { description: "", socialLinks: [], texts: {}, ...props.draft };
	return renderToStaticMarkup(
		createElement(m.PreviewWebsite, { theme: resolveTheme(undefined), mode: "light", newsletter: { name: "Field notes" }, ...props, draft })
	);
}

describe("the Website editor", () => {
	test("saves what readers read and leaves the website on; the Website page saves the rest and leaves those", async () => {
		const user = await customer("website-editor@example.com");
		const editor = form({
			id: user.newsletterId,
			section: "website",
			description: "Notes on building small things.",
			socialLinks: "https://x.com/example",
			"texts.subscribe": "Suscribirme",
			"texts.subscribedText": "Ya estás dentro.",
		});
		assert.equal((await as(user, () => m.newsletters.saveNewsletter(null, editor))).ok, true);
		let newsletter = await stored(user);
		assert.deepEqual(
			[newsletter.description, newsletter.socialLinks, newsletter.texts.subscribe, newsletter.texts.subscribedText, newsletter.archiveEnabled],
			["Notes on building small things.", ["https://x.com/example"], "Suscribirme", "Ya estás dentro.", true],
			"no publish switch on the editor, so the website stays on"
		);

		const plumbing = form({ id: user.newsletterId, section: "website-settings", googleAnalytics: "G-PSW1MY7HB4", customCode: "" });
		assert.equal((await as(user, () => m.newsletters.saveNewsletter(null, plumbing))).ok, true);
		newsletter = await stored(user);
		assert.equal(newsletter.archiveEnabled, false, "the switch off on its own page turns the website off");
		assert.equal(newsletter.analytics.googleAnalytics, "G-PSW1MY7HB4");
		assert.deepEqual(
			[newsletter.description, newsletter.socialLinks, newsletter.texts.subscribe],
			["Notes on building small things.", ["https://x.com/example"], "Suscribirme"],
			"what the editor saved stays"
		);
	});

	test("the description is on General too: each page saves the same one, and one open since before leaves it", async () => {
		const user = await customer("website-description@example.com");
		const save = (fields) => as(user, () => m.newsletters.saveNewsletter(null, form({ id: user.newsletterId, ...fields })));
		const general = { section: "general", name: "Field notes", slug: "website-description" };
		assert.equal((await save({ ...general, description: "One idea a week." })).ok, true);
		assert.equal((await stored(user)).description, "One idea a week.");
		const html = renderPage(await as(user, () => m.generalPage()));
		assert.match(html, /<textarea[^>]*name="description"[^>]*>One idea a week\.<\/textarea>/);
		assert.match(renderPage(await as(user, () => m.editorPage())), /<textarea[^>]*name="description"[^>]*>One idea a week\.<\/textarea>/);

		assert.equal((await save(general)).ok, true);
		assert.equal((await stored(user)).description, "One idea a week.", "a page without the field doesn't blank it");
		assert.equal((await save({ ...general, description: "" })).ok, true);
		assert.equal((await stored(user)).description, "");
		assert.match((await save({ ...general, description: "x".repeat(201) })).error, /description/);
	});

	test("the Website page publishes the site and holds its domain and analytics, and Edit website opens the editor", async () => {
		const user = await customer("website-page@example.com");
		const html = renderPage(await as(user, () => m.websitePage()));
		assert.match(html, /name="section" value="website-settings"/);
		for (const name of ["archiveEnabled", "googleAnalytics", "customCode"]) assert.match(html, new RegExp(`name="${name}"`), name);
		for (const name of ["description", "socialLinks", "texts.subscribe"]) assert.doesNotMatch(html, new RegExp(`name="${name.replace(".", "\\.")}"`), name);
		assert.match(html, /aria-label="Subdomain for your website"/, "the own domain card");
		assert.deepEqual(await headerLinks(user, m.websitePage), [
			{ href: "/newsletters", text: "Back" },
			{ href: "/newsletters", text: "Settings" },
			{ href: "/newsletters/website/editor", text: "Edit website" },
		]);

		await withEnv({ ARCHIVE_CNAME_TARGET: "" }, async () => {
			assert.doesNotMatch(renderPage(await as(user, () => m.websitePage())), /Subdomain for your website/, "nowhere to host it");
		});
	});

	test("the editor sends its fields only, with Exit back to Website", async () => {
		const user = await customer("website-editor-page@example.com");
		const page = await as(user, () => m.editorPage());
		const html = renderPage(page);
		assert.match(html, /<form[^>]*data-website-editor/, "over the whole page");
		assert.match(html, /name="section" value="website"/);
		for (const name of ["description", "socialLinks", "texts.subscribe", "texts.join", "texts.free", "texts.pendingText"]) {
			assert.match(html, new RegExp(`name="${name.replace(".", "\\.")}"`), name);
		}
		for (const name of ["archiveEnabled", "googleAnalytics", "customCode"]) assert.doesNotMatch(html, new RegExp(`name="${name}"`), name);
		assert.match(html, /href="\/newsletters\/sender"[^>]*>.*Add an author/, "no author yet: the way to add one");
		assert.match(html, /href="\/newsletters\/design"/);
		assert.deepEqual(await headerLinks(user, m.editorPage), [{ href: "/newsletters/website", text: "Exit" }], "no address before it's live");

		const editor = findElement(page, m.FormWebsiteEditor);
		assert.deepEqual([editor.props.readers, editor.props.issues], [0, []], "no readers or issues yet: the preview shows samples");
	});

	test("the editor's bar has the site's address once it's live", async () => {
		const user = await customer("website-editor-live@example.com");
		await as(user, () => m.newsletters.setWebsiteDomain(user.newsletterId, "news.example.com"));
		await pointWebsiteDomain(user, "news.example.com");
		await as(user, () => m.newsletters.checkWebsiteDomain(user.newsletterId));
		await addSentIssue(user);
		assert.deepEqual(await headerLinks(user, m.editorPage), [
			{ href: "/newsletters/website", text: "Exit" },
			{ href: "https://news.example.com", text: "news.example.com" },
		]);
	});
});

describe("the preview", () => {
	test("shows the first name field once the website asks for one", () => {
		assert.doesNotMatch(preview({}), /First name/);
		assert.doesNotMatch(preview({ draft: { websiteFirstName: "off", texts: { firstName: "Prénom" } } }), /Prénom/);
		assert.match(preview({ draft: { websiteFirstName: "optional" } }), /First name<\/span>.*you@example\.com/);
		assert.match(preview({ draft: { websiteFirstName: "required", texts: { firstName: "Prénom" } } }), /Prénom/);
	});

	test("shows the draft as the website would: its description, social links and signup texts", () => {
		const html = preview({
			draft: {
				description: "Notes <b>weekly</b>",
				socialLinks: ["https://x.com/example"],
				texts: { subscribe: "Suscribirme", join: "Únete a {readers} lectores" },
			},
			readers: 1240,
		});
		assert.match(html, /Notes &lt;b&gt;weekly&lt;\/b&gt;/, "text, never markup");
		assert.equal(html.match(/Suscribirme/g).length, 2, "the header's button and the form's");
		assert.match(html, /Únete a 1,240 lectores\. Free, unsubscribe anytime\./, "an empty text is MailCheap's");
		assert.match(html, /href="https:\/\/x\.com\/example"/);
		assert.match(html, /Notes from the road/, "samples without issues");
	});

	test("shows the line under the form at any list size and adds the count from 100 readers", () => {
		const draft = { texts: { join: "Únete a {readers} lectores", free: "Cada domingo." } };
		assert.match(preview({ readers: 0, draft: { texts: { free: "  " } } }), />Free, unsubscribe anytime\.<\/p>/);
		assert.match(preview({ readers: 87, draft }), />Cada domingo\.<\/p>/);
		assert.doesNotMatch(preview({ readers: 99, draft }), /lectores/);
		assert.match(preview({ readers: 100, draft }), />Únete a 100 lectores\. Cada domingo\.<\/p>/);
	});

	test("shows the form once someone signs up, and while they still have to confirm", () => {
		assert.match(preview({ view: "subscribed", draft: { texts: { subscribed: "¡Listo!" } } }), /¡Listo! The next issue lands in your inbox\./);
		const pending = preview({ view: "pending" });
		assert.match(pending, /Check your inbox/);
		assert.match(pending, /Not in your inbox\? Check Promotions or Spam\./, "the English hint goes with MailCheap's own text");
		assert.doesNotMatch(preview({ view: "pending", draft: { texts: { pendingText: "Revisa tu correo." } } }), /Not in your inbox/);
		assert.doesNotMatch(pending, /you@example\.com<\/span>.*Subscribe<\/span><\/div>/, "the form gives way");
	});

	test("shows the latest issues with their picture in the mode it's in", () => {
		const issues = [
			{ id: "1", subject: "Lo que aprendí", previewText: "Tres decisiones.", date: "2026-11-29T09:00:00.000Z", images: { light: "https://cdn.example.com/light.png", dark: "https://cdn.example.com/dark.png" } },
			{ id: "2", subject: "Cinco herramientas", previewText: "", date: null, images: {} },
		];
		const html = preview({ issues, mode: "dark" });
		assert.match(html, /Latest issue.*Lo que aprendí.*All issues.*Cinco herramientas/);
		assert.match(html, /src="https:\/\/cdn\.example\.com\/dark\.png"/);
		assert.doesNotMatch(html, /light\.png|Notes from the road/);
	});
});
