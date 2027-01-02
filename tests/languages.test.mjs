import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import mongoose from "mongoose";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { getConfirmationContent, isDefaultConfirmation } from "../lib/confirmation-content.js";
import { getLastChanceContent } from "../lib/last-chance-content.js";
import { DEFAULT_LANGUAGE, LANGUAGES, TEXT_KEYS, getTexts, guessLanguage, readLanguage, searchLanguages } from "../lib/languages.js";
import { UNSUBSCRIBE_PLACEHOLDER, renderEmail } from "../lib/render-email.js";
import { activate, as, callApi, catchRedirect, form, signIn, startTestApp } from "./helpers/app.mjs";
import { sent } from "./stubs/ses.mjs";

// A newsletter's language: MailCheap's own words in its emails and the pages their links open (lib/languages.js).
const newsletter = { name: "Field notes", postalAddress: "1 Main St, Springfield" };
const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/g)].map(([, key]) => key).sort();

test("every language has every text, with the same placeholders as English's", () => {
	const english = getTexts(DEFAULT_LANGUAGE);
	for (const { code, texts } of LANGUAGES) {
		assert.deepEqual(Object.keys(texts).sort(), [...TEXT_KEYS].sort(), code);
		for (const key of TEXT_KEYS) assert.deepEqual(placeholders(texts[key]), placeholders(english[key]), `${code}.${key}`);
	}
	assert.equal(new Set(LANGUAGES.map(({ code }) => code)).size, LANGUAGES.length);
	for (const code of ["he", "ar", "fa", "fr", "es", "de", "pt", "it"]) assert.equal(readLanguage(code), code);
	assert.equal(readLanguage("xx"), "en");
	assert.equal(readLanguage({ $ne: "en" }), "en");
});

test("a new newsletter starts in the browser's first language MailCheap has", () => {
	assert.equal(guessLanguage("he-IL,he;q=0.9,en-US;q=0.8,en;q=0.7"), "he");
	assert.equal(guessLanguage("en-US,en;q=0.9,fr;q=0.8"), "en");
	assert.equal(guessLanguage("sw;q=0.9,fr-CA;q=0.8"), "fr", "one MailCheap lacks is skipped");
	assert.equal(guessLanguage("de;q=0.2,es;q=0.9"), "es", "by weight");
	assert.equal(guessLanguage("fa;q=0,it"), "it", "weight 0 is a no");
	assert.equal(guessLanguage("iw"), "he");
	assert.equal(guessLanguage("el-GR,el;q=0.9,en;q=0.8"), "el");
	assert.equal(guessLanguage("zh-TW,ja;q=0.5"), "ja", "traditional Chinese isn't simplified Chinese");
	assert.equal(guessLanguage("zh-Hans-CN"), "zh");
	assert.equal(guessLanguage(["pt-BR", "en"]), "pt");
	assert.equal(guessLanguage(""), "en");
	assert.equal(guessLanguage(null), "en");
	assert.equal(guessLanguage("*"), "en");
});

test("the picker finds a language by its name in English or its own", () => {
	assert.deepEqual(searchLanguages("hebr").map(({ code }) => code), ["he"]);
	assert.deepEqual(searchLanguages("עבר").map(({ code }) => code), ["he"]);
	assert.deepEqual(searchLanguages("farsi").map(({ code }) => code), ["fa"]);
	assert.deepEqual(searchLanguages("ελλην").map(({ code }) => code), ["el"]);
	assert.deepEqual(searchLanguages("français").map(({ code }) => code), ["fr"]);
	assert.equal(searchLanguages("  ").length, LANGUAGES.length);
	assert.deepEqual(searchLanguages("klingon"), []);
});

test("an English newsletter's email is as it was, with or without a language saved", () => {
	const before = renderEmail({ format: "rich", html: "<p>Hi</p>", newsletter, webUrl: "https://example.com/1", author: { name: "Dana" } });
	const english = renderEmail({ format: "rich", html: "<p>Hi</p>", newsletter: { ...newsletter, language: "en" }, webUrl: "https://example.com/1", author: { name: "Dana" } });
	assert.equal(english.html, before.html);
	assert.equal(english.text, before.text);
	assert.match(before.html, /<html lang="en">/);
	assert.doesNotMatch(before.html, /dir="rtl"/);
	assert.ok(before.html.includes("You're receiving this because you subscribed to Field notes. <a "));
	assert.match(before.html, />Read online<\/a>/);
	assert.match(before.html, />By Dana<\/span>/);
});

test("a Greek newsletter's email has its footer in Greek", () => {
	assert.ok(getConfirmationContent({ name: "Field notes", language: "el", description: "Τι νέα;" }).html.includes("Τι νέα;</p>"), "a question keeps its mark alone");
	const email = renderEmail({ markdown: "Γεια", newsletter: { ...newsletter, language: "el" }, webUrl: "https://example.com/1", author: { name: "Dana" } });
	assert.match(email.html, /<html lang="el">/);
	assert.ok(email.html.includes("Λαμβάνετε αυτό το email επειδή έχετε εγγραφεί στο Field notes. <a "));
	assert.match(email.html, />Απεγγραφή<\/a>/);
	assert.match(email.html, />Διαβάστε το online<\/a>/);
});

test("a Hebrew newsletter's email has its footer in Hebrew, right to left, with the same unsubscribe link and address", () => {
	const hebrew = { ...newsletter, name: "Tom & Jerry", language: "he", theme: { preset: "mailcheap", textDirection: "rtl" } };
	const email = renderEmail({ markdown: "שלום\n\n> ציטוט", newsletter: hebrew, webUrl: "https://example.com/1", author: { name: "Dana" } });
	assert.match(email.html, /<html lang="he" dir="rtl">/);
	const footer = email.html.match(/<tr><td class="email-muted email-rule"[^>]*>[\s\S]*?<\/td><\/tr>/)[0];
	assert.match(footer, /dir="rtl"/);
	assert.ok(footer.includes(`קיבלת את המייל הזה כי נרשמת ל־Tom &amp; Jerry. <a class="email-muted" href="${UNSUBSCRIBE_PLACEHOLDER}"`));
	assert.ok(footer.includes(">הסרה מרשימת התפוצה</a><br>1 Main St, Springfield"));
	assert.match(email.html, />לקריאה באתר<\/a>/);
	assert.match(email.html, /border-right: 3px solid/, "a blockquote's rule starts on the right");
	assert.deepEqual(email.text.split("\n").slice(-4), [
		"—",
		"קיבלת את המייל הזה כי נרשמת ל־Tom & Jerry.",
		`הסרה מרשימת התפוצה: ${UNSUBSCRIBE_PLACEHOLDER}`,
		"1 Main St, Springfield",
	]);

	// An issue built elsewhere keeps its own design and gets the footer in Hebrew.
	const built = renderEmail({ format: "html", html: "<html><body><p>Hi</p></body></html>", newsletter: hebrew });
	assert.ok(built.html.includes(`נרשמת ל־Tom &amp; Jerry. <a class="email-muted" href="${UNSUBSCRIBE_PLACEHOLDER}"`));
	assert.match(built.html, /<td class="email-muted email-rule" dir="rtl"/);

	const confirmation = renderEmail({ format: "rich", html: "<p>Hi</p>", newsletter: hebrew, isConfirmation: true });
	assert.ok(confirmation.html.includes("כדי לאשר שברצונך לקבל מיילים מ־Tom &amp; Jerry."));

	// Its owner can write left to right on Design: the issue runs that way, the Hebrew footer still right to left.
	const leftToRight = renderEmail({ format: "rich", html: "<p>Hi</p>", newsletter: { ...hebrew, theme: null } });
	assert.match(leftToRight.html, /<html lang="he">/);
	assert.match(leftToRight.html, /<td class="email-muted email-rule" dir="rtl"/);
});

test("a name with a placeholder in it stays as it is", () => {
	const { html } = renderEmail({ format: "rich", html: "<p>Hi</p>", newsletter: { ...newsletter, name: "{sender} {name}", language: "fr" } });
	assert.ok(html.includes("Vous recevez cet e-mail car vous êtes abonné à {sender} {name}."));
});

test("the built-in confirmation and last-chance emails are in the newsletter's language", () => {
	const french = { name: "Carnet", language: "fr" };
	const confirmation = getConfirmationContent(french);
	assert.equal(confirmation.subject, "Confirmez votre abonnement à Carnet");
	assert.ok(confirmation.html.includes(">Confirmer mon abonnement</a>"));
	assert.ok(isDefaultConfirmation(confirmation, french));
	assert.ok(!isDefaultConfirmation(confirmation, { name: "Carnet" }), "English's isn't French's");
	assert.equal(getLastChanceContent({ name: "Notas", language: "es" }).subject, "¿Todavía quieres recibir Notas?");
	assert.equal(getConfirmationContent({ name: "Field notes" }).subject, "Confirm your subscription to Field notes");
});

describe("a newsletter's language", () => {
	let app;
	let m;

	before(async () => {
		app = await startTestApp();
		m = {
			newsletters: await import("../app/(app)/newsletters/actions.js"),
			campaigns: await import("../app/(app)/campaigns/actions.js"),
			apiKeys: await import("../app/(app)/api-keys/actions.js"),
			unsubscribePage: (await import("../app/unsubscribe/page.js")).default,
			confirmPage: (await import("../app/confirm/page.js")).default,
			keepPage: (await import("../app/keep/page.js")).default,
			unsubscribe: await import("../lib/unsubscribe.js"),
			confirmation: await import("../lib/confirmation.js"),
			lastChance: await import("../lib/last-chance.js"),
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

	async function stored(id) {
		return mongoose.connection.db.collection("newsletters").findOne({ _id: new mongoose.Types.ObjectId(id) });
	}

	test("is saved from General and the API, and test emails and the pages readers land on follow it", async () => {
		const user = await customer("lang-hebrew@example.com");
		assert.equal((await stored(user.newsletterId)).language, "en");

		// Saving another section leaves it as it is, and General saves it.
		await as(user, () => m.newsletters.saveNewsletter(null, form({ id: user.newsletterId, section: "general", name: "lang-hebrew", slug: "lang-hebrew", language: "he" })));
		assert.equal((await stored(user.newsletterId)).language, "he");
		const { fromEmail } = await stored(user.newsletterId);
		await as(user, () => m.newsletters.saveNewsletter(null, form({ id: user.newsletterId, section: "sender", fromName: "Dana", fromEmail, postalAddress: "2 Main St, Paris" })));
		assert.equal((await stored(user.newsletterId)).language, "he");
		const refused = await as(user, () => m.newsletters.saveNewsletter(null, form({ id: user.newsletterId, section: "general", name: "lang-hebrew", slug: "lang-hebrew", language: "xx" })));
		assert.ok(refused.error);
		assert.equal((await stored(user.newsletterId)).language, "he");

		const url = await as(user, () => catchRedirect(m.campaigns.createCampaign(user.newsletterId)));
		const id = url.split("/").at(-1);
		await as(user, () => m.campaigns.saveCampaign(id, { subject: "גיליון", previewText: "השבוע", body: "<p>שלום</p>" }));
		assert.deepEqual(await as(user, () => m.campaigns.sendTestCampaign(id)), { ok: true });
		const email = sent.at(-1);
		assert.match(email.html, /<html lang="he" dir="rtl">/);
		assert.ok(email.html.includes("קיבלת את המייל הזה כי נרשמת ל־lang-hebrew."));
		assert.match(email.html, /<a class="email-muted" href="https:\/\/[^"]+\/unsubscribe\?token=[^"]+"[^>]*>הסרה מרשימת התפוצה<\/a><br>2 Main St, Paris/);

		const { key } = await as(user, () => m.apiKeys.createApiKey(null, form({ name: "Agent", level: "full" })));
		const patch = (body) => callApi("PATCH", `/api/v1/newsletters/${user.newsletterId}`, { key, body });
		assert.equal((await patch({ language: "klingon" })).status, 400);
		const french = await patch({ language: "fr" });
		assert.equal(french.status, 200);
		const { body } = french;
		assert.equal(body.language, "fr");
		assert.equal(body.confirmation.subject, "Confirmez votre abonnement à lang-hebrew");

		// A change of language sets the text direction to the language's, and the owner's choice on Design stays.
		const direction = async () => (await stored(user.newsletterId)).theme?.textDirection ?? "ltr";
		await patch({ language: "he" });
		assert.equal(await direction(), "rtl");
		await patch({ theme: { textDirection: "ltr" } });
		assert.equal(await direction(), "ltr");
		await patch({ name: "lang-hebrew" });
		assert.equal(await direction(), "ltr", "saving something else keeps it");
		await patch({ language: "fa", theme: { textDirection: "ltr" } });
		assert.equal(await direction(), "ltr", "a direction sent with the language wins");
		await patch({ language: "es" });
		assert.equal(await direction(), "ltr");
		await patch({ language: "ar" });
		assert.equal(await direction(), "rtl");
		await patch({ language: "fr" });
		assert.equal(await direction(), "ltr");

		const newsletterId = user.newsletterId;
		const contactId = new mongoose.Types.ObjectId();
		await patch({ language: "ar" });
		const unsubscribe = renderToStaticMarkup(
			await m.unsubscribePage({ searchParams: Promise.resolve({ token: m.unsubscribe.createUnsubscribeToken({ contactId, newsletterId }) }) })
		);
		assert.match(unsubscribe, /<main lang="ar" dir="rtl"/);
		assert.ok(unsubscribe.includes("إلغاء الاشتراك في lang-hebrew؟"));
		assert.match(unsubscribe, /<form class="mt-6" action="\/api\/unsubscribe\?token=[^"]+" method="post">/, "the form posts the token as before");
		assert.match(unsubscribe, />إلغاء الاشتراك<\/button>/);

		const keep = renderToStaticMarkup(await m.keepPage({ searchParams: Promise.resolve({ token: m.lastChance.createKeepToken({ contactId, newsletterId }) }) }));
		assert.match(keep, /<main lang="ar" dir="rtl"/);
		assert.ok(keep.includes("هل تريد الاستمرار في تلقي lang-hebrew؟"));

		const broken = renderToStaticMarkup(await m.unsubscribePage({ searchParams: Promise.resolve({ token: "nope" }) }));
		assert.match(broken, /<main lang="en" dir="ltr"/);
		assert.ok(broken.includes("This link doesn&#x27;t work"));
	});

	test("a newsletter added from the dashboard starts in the language its dialog sends, the browser's", async () => {
		const user = await customer("lang-browser@example.com");
		const create = (fields) => as(user, () => catchRedirect(m.newsletters.createNewsletter(null, form(fields))));
		const refused = await as(user, () => m.newsletters.createNewsletter(null, form({ name: "Bad notes", language: "xx" })));
		assert.match(refused.error, /language/i, "a language MailCheap doesn't have is refused");
		await create({ name: "Persian notes", language: guessLanguage(["fa-IR", "en"]) });
		await create({ name: "Swahili notes", language: guessLanguage(["sw-KE"]) });
		const newsletters = await mongoose.connection.db.collection("newsletters").find({ accountId: user.accountId }).toArray();
		const byName = Object.fromEntries(newsletters.map(({ name, language }) => [name, language]));
		assert.equal(byName["Persian notes"], "fa");
		assert.equal(byName["Swahili notes"], "en", "English when MailCheap doesn't have it");
	});
});
