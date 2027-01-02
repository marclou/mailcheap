import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import mongoose from "mongoose";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { renderFormPage } from "../lib/signup-form-page.js";
import { toSignupFormSettings } from "../lib/signup-form.js";
import { activate, as, callApi, catchRedirect, form, signIn, startTestApp, withEnv } from "./helpers/app.mjs";
import { sent } from "./stubs/ses.mjs";

// A newsletter's design, saved from the Design page or through update_newsletter's theme, and the emails that follow it.
let app;
let m;

before(async () => {
	app = await startTestApp();
	m = {
		newsletters: await import("../app/(app)/newsletters/actions.js"),
		campaigns: await import("../app/(app)/campaigns/actions.js"),
		apiKeys: await import("../app/(app)/api-keys/actions.js"),
		StyleTheme: (await import("../components/StyleTheme.jsx")).default,
		FooterArchive: (await import("../components/FooterArchive.jsx")).default,
	};
});

after(() => app?.stop());

async function customer(email) {
	const user = await signIn(email);
	await activate(user);
	const slug = email.split("@")[0];
	const url = await as(user, () => catchRedirect(m.newsletters.saveNewsletter(null, form({ name: slug, slug, postalAddress: "1 Main St, Paris" }))));
	user.newsletterId = url.split("/").at(-1);
	return user;
}

async function storedTheme(user) {
	const newsletter = await mongoose.connection.db.collection("newsletters").findOne({ _id: new mongoose.Types.ObjectId(user.newsletterId) });
	return newsletter.theme;
}

async function sendTest(user) {
	const url = await as(user, () => catchRedirect(m.campaigns.createCampaign(user.newsletterId)));
	const id = url.split("/").at(-1);
	await as(user, () => m.campaigns.saveCampaign(id, { subject: "Issue", previewText: "This week", body: "<p>Hello</p>" }));
	assert.deepEqual(await as(user, () => m.campaigns.sendTestCampaign(id)), { ok: true });
	return sent.at(-1);
}

describe("where emails sit", () => {
	test("is saved from the Design page and the API, and the emails sent sit there", async () => {
		const user = await customer("align-notes@example.com");
		const saved = await as(user, () => m.newsletters.saveTheme(user.newsletterId, { preset: "mailcheap", emailAlign: "left" }));
		assert.equal(saved.theme.emailAlign, "left");
		assert.deepEqual(await storedTheme(user), { preset: "mailcheap", emailAlign: "left" });
		assert.match((await sendTest(user)).html, /<tr><td align="left" style="padding:32px 20px;">/);

		const { key } = await as(user, () => m.apiKeys.createApiKey(null, form({ name: "Agent", level: "full" })));
		const patch = (theme) => callApi("PATCH", `/api/v1/newsletters/${user.newsletterId}`, { key, body: { theme } });
		assert.equal((await patch({ emailAlign: "right" })).status, 400);
		const centered = await patch({ emailAlign: "center" });
		assert.equal(centered.status, 200);
		assert.equal(centered.body.theme.emailAlign, "center");
		assert.deepEqual(centered.body.theme.customized, []);
		assert.deepEqual(await storedTheme(user), { preset: "mailcheap" }, "the preset's own is no change");
		assert.match((await sendTest(user)).html, /<tr><td align="center" style="padding:32px 20px;">/);

		const themes = await callApi("GET", "/api/v1/themes", { key });
		assert.deepEqual(themes.body.emailAlign, ["left", "center"]);
		assert.ok(themes.body.presets.every((preset) => preset.emailAlign === "center"));
	});

	test("only its own account changes it", async () => {
		const owner = await customer("align-owner@example.com");
		const stranger = await customer("align-stranger@example.com");
		assert.ok((await as(stranger, () => m.newsletters.saveTheme(owner.newsletterId, { emailAlign: "left" }))).error);
		assert.deepEqual(await storedTheme(owner), { preset: "mailcheap" });
	});
});

describe("the headings' color", () => {
	test("is saved from the Design page and the API, and emails, the website and signup forms follow it", async () => {
		const user = await customer("heading-notes@example.com");
		const values = { preset: "garden", lightColors: { text: "#102030", heading: "#B8321F" }, darkColors: { heading: null } };
		const saved = await as(user, () => m.newsletters.saveTheme(user.newsletterId, values));
		assert.equal(saved.theme.lightColors.heading, "#b8321f");
		assert.deepEqual(await storedTheme(user), { preset: "garden", lightColors: { text: "#102030", heading: "#b8321f" } });
		assert.match((await sendTest(user)).html, /^\.body h1, \.body h2, \.body h3 \{[^}]*color: #b8321f;/m);
		assert.match(renderWebsite(await storedTheme(user)).style, /--theme-heading:#b8321f/);
		const look = { newsletter: { name: "Notes", theme: await storedTheme(user) }, settings: toSignupFormSettings({ layout: "card", headline: "Join" }), endpoint: "/f" };
		assert.match(renderFormPage(look), /\.mc-title\{margin:0;color:#b8321f;/);

		const { key } = await as(user, () => m.apiKeys.createApiKey(null, form({ name: "Agent", level: "full" })));
		const patch = (theme) => callApi("PATCH", `/api/v1/newsletters/${user.newsletterId}`, { key, body: { theme } });
		assert.equal((await patch({ lightColors: { heading: "red;}" } })).status, 400);
		const followed = await patch({ lightColors: { heading: null } });
		assert.equal(followed.status, 200);
		assert.equal(followed.body.theme.lightColors.heading, null, "the text's again");
		assert.deepEqual(await storedTheme(user), { preset: "garden", lightColors: { text: "#102030" } });

		const themes = await callApi("GET", "/api/v1/themes", { key });
		assert.ok(themes.body.presets.every((preset) => !("heading" in preset.lightColors)));
	});

	test("only its own account changes it", async () => {
		const owner = await customer("heading-owner@example.com");
		const stranger = await customer("heading-stranger@example.com");
		assert.ok((await as(stranger, () => m.newsletters.saveTheme(owner.newsletterId, { lightColors: { heading: "#b8321f" } }))).error);
		assert.deepEqual(await storedTheme(owner), { preset: "mailcheap" });
	});
});

describe("text direction", () => {
	test("is saved from the Design page and the API, and emails and the website follow it", async () => {
		const user = await customer("rtl-notes@example.com");
		const saved = await as(user, () => m.newsletters.saveTheme(user.newsletterId, { preset: "mailcheap", textDirection: "rtl" }));
		assert.equal(saved.theme.textDirection, "rtl");
		assert.deepEqual(await storedTheme(user), { preset: "mailcheap", textDirection: "rtl" });
		const email = (await sendTest(user)).html;
		assert.match(email, /<html lang="en" dir="rtl">/);
		assert.match(email, /class="body" dir="rtl" style="text-align:right;"/);
		assert.match(email, /padding-right: 16px; border-right: 3px solid/);
		assert.match(email, /Unsubscribe/);

		const website = renderWebsite(await storedTheme(user));
		assert.match(website.style, /direction:rtl/);
		assert.match(website.style, /setAttribute\("dir","rtl"\)/);

		const { key } = await as(user, () => m.apiKeys.createApiKey(null, form({ name: "Agent", level: "full" })));
		const patch = (theme) => callApi("PATCH", `/api/v1/newsletters/${user.newsletterId}`, { key, body: { theme } });
		assert.equal((await patch({ textDirection: "sideways" })).status, 400);
		const ltr = await patch({ textDirection: "ltr" });
		assert.equal(ltr.status, 200);
		assert.equal(ltr.body.theme.textDirection, "ltr");
		assert.deepEqual(ltr.body.theme.customized, []);
		assert.deepEqual(await storedTheme(user), { preset: "mailcheap" }, "the preset's own is no change");
		const restored = (await sendTest(user)).html;
		assert.match(restored, /<html lang="en">/);
		assert.doesNotMatch(restored, /\sdir=/);

		const themes = await callApi("GET", "/api/v1/themes", { key });
		assert.deepEqual(themes.body.textDirection, ["ltr", "rtl"]);
		assert.ok(themes.body.presets.every((preset) => preset.textDirection === "ltr"));
	});

	test("only its own account changes it", async () => {
		const owner = await customer("rtl-owner@example.com");
		const stranger = await customer("rtl-stranger@example.com");
		assert.ok((await as(stranger, () => m.newsletters.saveTheme(owner.newsletterId, { textDirection: "rtl" }))).error);
		assert.deepEqual(await storedTheme(owner), { preset: "mailcheap" });
	});
});

// The website's page and its footer, as a reader gets them.
function renderWebsite(theme) {
	const style = renderToStaticMarkup(createElement(m.StyleTheme, { theme }));
	const footer = renderToStaticMarkup(createElement(m.FooterArchive, { newsletter: { name: "Notes", theme }, indexHref: "/" }));
	return { style, footer };
}

describe("who gets which colors", () => {
	test("is saved from the Design page and the API, stays when another theme is applied, and the website and emails follow it", async () => {
		const user = await customer("appearance-notes@example.com");
		const saved = await as(user, () => m.newsletters.saveTheme(user.newsletterId, { preset: "garden", appearance: "dark" }));
		assert.equal(saved.theme.appearance, "dark");
		assert.deepEqual(saved.theme.customized, []);
		assert.deepEqual(await storedTheme(user), { preset: "garden", appearance: "dark" });
		const email = (await sendTest(user)).html;
		assert.match(email, /<meta name="color-scheme" content="dark only">/);
		assert.match(email, /<body class="email-page" style="margin:0;padding:0;background:#101914;">/);
		assert.doesNotMatch(email, /prefers-color-scheme/);

		await as(user, () => m.newsletters.saveTheme(user.newsletterId, { preset: "swiss" }));
		assert.deepEqual(await storedTheme(user), { preset: "swiss", appearance: "dark" }, "applying another theme keeps it");
		const dark = renderWebsite(await storedTheme(user));
		assert.match(dark.style, /body\{--background:#0e0e0e;/);
		assert.doesNotMatch(dark.style, /\.dark body/);
		assert.match(dark.style, /root\.classList\.add\("dark"\)/, "the whole page, whatever the reader's device");
		assert.doesNotMatch(dark.footer, /aria-label="Appearance"/, "readers get no switch");

		const { key } = await as(user, () => m.apiKeys.createApiKey(null, form({ name: "Agent", level: "full" })));
		const patch = (theme) => callApi("PATCH", `/api/v1/newsletters/${user.newsletterId}`, { key, body: { theme } });
		assert.equal((await patch({ appearance: "sepia" })).status, 400);
		const auto = await patch({ appearance: "auto" });
		assert.equal(auto.status, 200);
		assert.equal(auto.body.theme.appearance, "auto");
		assert.deepEqual(await storedTheme(user), { preset: "swiss" });
		const site = renderWebsite(await storedTheme(user));
		assert.match(site.style, /\.dark body\{--background:#0e0e0e;/);
		assert.doesNotMatch(site.style, /<script/);
		assert.match(site.footer, /aria-label="Appearance"/, "on auto, readers pick theirs");
		assert.match((await sendTest(user)).html, /<meta name="color-scheme" content="light dark">/);

		assert.equal((await patch({ appearance: "light" })).body.theme.appearance, "light");
		assert.match((await sendTest(user)).html, /<meta name="color-scheme" content="light only">/);
		const themes = await callApi("GET", "/api/v1/themes", { key });
		assert.deepEqual(themes.body.appearance, ["auto", "light", "dark"]);
	});

	test("only its own account changes it", async () => {
		const owner = await customer("appearance-owner@example.com");
		const stranger = await customer("appearance-stranger@example.com");
		assert.ok((await as(stranger, () => m.newsletters.saveTheme(owner.newsletterId, { appearance: "dark" }))).error);
		assert.deepEqual(await storedTheme(owner), { preset: "mailcheap" });
	});
});

describe("made with MailCheap", () => {
	const renderFooter = () =>
		renderToStaticMarkup(createElement(m.FooterArchive, { newsletter: { name: "Notes", slug: "notes", theme: { preset: "mailcheap" } }, indexHref: "/" }));

	test("every page of a newsletter's website on MailCheap Cloud links to it, its visits counted as the newsletter's", async () => {
		const footer = await withEnv({ MAILCHEAP_CLOUD: "true", APP_URL: "https://mailcheap.example.com" }, renderFooter);
		assert.match(
			footer,
			/<a href="https:\/\/mailcheap\.example\.com\/\?utm_source=notes&amp;utm_medium=website&amp;utm_campaign=made-with" target="_blank" rel="noopener"/
		);
		assert.match(footer, /<span>Made with <span[^>]*>MailCheap<\/span><\/span>/);
	});

	test("a self-hosted server's websites don't have it", async () => {
		const footer = await withEnv({ MAILCHEAP_CLOUD: "" }, renderFooter);
		assert.doesNotMatch(footer, /Made with|utm_campaign/);
		assert.match(footer, /© \d{4} Notes/);
	});
});
