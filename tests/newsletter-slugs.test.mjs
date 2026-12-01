import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import mongoose from "mongoose";
import { activate, addSentIssue, as, callApi, catchRedirect, form, signIn, startTestApp, withEnv } from "./helpers/app.mjs";

// A newsletter's slug, as the settings form shows it: checked while it's typed (check_newsletter_slug), unique down to
// the database, and what saving a new one does to the old subdomain.
const APP_URL = "https://mailcheap.ai";
let app;
let m;

async function customer(email, slug) {
	const user = await signIn(email);
	await activate(user);
	const url = await as(user, () =>
		catchRedirect(m.newsletters.saveNewsletter(null, form({ name: slug, slug, postalAddress: "1 Main St, Paris", archiveEnabled: "on" })))
	);
	user.newsletterId = url.split("/").at(-1);
	user.key = (await as(user, () => m.apiKeys.createApiKey(null, form({ name: "Agent", level: "full" })))).key;
	return user;
}

function check(user, slug) {
	return as(user, () => m.newsletters.checkSlug(slug, user.newsletterId));
}

function saveSlug(user, slug) {
	return as(user, () =>
		m.newsletters.saveNewsletter(null, form({ id: user.newsletterId, name: "Notes", slug, postalAddress: "1 Main St, Paris", archiveEnabled: "on" }))
	);
}

function visit(url) {
	return m.proxy(new m.NextRequest(url, { headers: { host: new URL(url).host } }));
}

function outcome(response) {
	const rewrite = response.headers.get("x-middleware-rewrite");
	if (rewrite) return { rewrite: new URL(rewrite).pathname };
	if (response.headers.get("x-middleware-next")) return { next: true };
	return { status: response.status };
}

before(async () => {
	app = await startTestApp({ APP_URL, SHARED_DOMAIN: "mailcheap.ai" });
	m = {
		newsletters: await import("../app/(app)/newsletters/actions.js"),
		apiKeys: await import("../app/(app)/api-keys/actions.js"),
		archive: await import("../lib/archive-data.js"),
		registry: await import("../lib/actions/registry.js"),
		proxy: (await import("../proxy.js")).proxy,
		NextRequest: (await import("next/server")).NextRequest,
		Newsletter: (await import("../models/Newsletter.js")).default,
	};
});

after(() => app?.stop());

describe("checking a slug", () => {
	test("available, or taken by another newsletter, reserved or invalid, with the messages saving gives", async () => {
		const jane = await customer("slug-jane@example.com", "jane-notes");
		await customer("slug-john@example.com", "john-notes");
		const free = (slug) => ({ slug, available: true, reason: null, message: null });
		assert.deepEqual(await check(jane, "fresh-notes"), free("fresh-notes"));
		assert.deepEqual(await check(jane, "jane-notes"), free("jane-notes"), "its own slug");
		assert.deepEqual(await check(jane, "john-notes"), { slug: "john-notes", available: false, reason: "taken", message: "This slug is already used" });
		assert.deepEqual(await check(jane, "WWW"), {
			slug: "www",
			available: false,
			reason: "reserved",
			message: "www is reserved for MailCheap, pick another slug",
		});
		assert.deepEqual(await check(jane, "notes!"), {
			slug: "notes!",
			available: false,
			reason: "invalid",
			message: "Slug can only use lowercase letters, numbers and dashes",
		});

		assert.deepEqual(await saveSlug(jane, "john-notes"), { error: "This slug is already used" });
		assert.deepEqual(await saveSlug(jane, "www"), { error: "www is reserved for MailCheap, pick another slug" });
	});

	test("on MailCheap Cloud, an insult or a slug that passes for a brand's support isn't available; a self-hosted server takes them", async () => {
		const user = await customer("slug-rules@example.com", "rules-notes");
		assert.deepEqual(await check(user, "paypal-support"), {
			slug: "paypal-support",
			available: false,
			reason: "reserved",
			message: "paypal-support isn't available, pick another slug",
		});
		assert.equal((await check(user, "google-ads-tips")).available, true);
		assert.deepEqual(await saveSlug(user, "mocha-govno"), { error: "mocha-govno isn't available, pick another slug" });

		const saveName = (name) =>
			as(user, () =>
				m.newsletters.saveNewsletter(null, form({ id: user.newsletterId, name, slug: "rules-notes", postalAddress: "1 Main St, Paris", archiveEnabled: "on" }))
			);
		assert.deepEqual(await saveName("Хуйло news"), { error: "This name isn't available, pick another one" });
		assert.equal((await saveName("Noticias del Huila")).ok, true, "a region of Colombia");

		const selfHosted = { MAILCHEAP_CLOUD: "", ALLOWED_EMAILS: "slug-rules@example.com" };
		assert.equal((await withEnv(selfHosted, () => check(user, "paypal-support"))).available, true);
	});

	test("a name or slug saved before the rules stays, and the newsletter's other settings still save", async () => {
		const user = await customer("slug-before@example.com", "before-notes");
		await m.Newsletter.updateOne({ accountId: user.accountId, _id: user.newsletterId }, { $set: { name: "Fuck cancer", slug: "fuck-cancer" } });
		const fields = { id: user.newsletterId, name: "Fuck cancer", slug: "fuck-cancer", description: "Walks for research", postalAddress: "1 Main St, Paris" };
		assert.equal((await as(user, () => m.newsletters.saveNewsletter(null, form({ ...fields, archiveEnabled: "on" })))).ok, true);
	});

	test("from the API too; checking counts toward its own limit, never toward the slug changes", async () => {
		const user = await customer("slug-api@example.com", "api-notes");
		const response = await callApi("GET", `/api/v1/newsletters/slugs/jane-notes?id=${user.newsletterId}`, { key: user.key });
		assert.equal(response.status, 200);
		assert.deepEqual(response.body, { slug: "jane-notes", available: false, reason: "taken", message: "This slug is already used" });

		const { rateLimit, limitDashboard, readOnly } = m.registry.getAction("check_newsletter_slug");
		assert.deepEqual([rateLimit, limitDashboard, readOnly], [{ limit: 300, window: "1 h" }, true, true]);
		for (let index = 0; index < 5; index += 1) assert.equal((await check(user, `api-notes-${index}`)).available, true);
		for (const slug of ["api-notes-1", "api-notes-2", "api-notes-3"]) assert.equal((await saveSlug(user, slug)).ok, true, slug);
	});
});

describe("the name before the @ on the shared address", () => {
	function saveFrom(user, fromEmail, slug = "name-notes") {
		return as(user, () =>
			m.newsletters.saveNewsletter(null, form({ id: user.newsletterId, name: "Notes", slug, fromEmail, postalAddress: "1 Main St, Paris", archiveEnabled: "on" }))
		);
	}
	const stored = async (user) => (await m.Newsletter.findOne({ accountId: user.accountId, _id: user.newsletterId }).lean()).fromEmail;

	test("is its owner's to pick, follows a new slug, and shows in the API", async () => {
		const user = await customer("name-pick@example.com", "name-notes");
		assert.equal(await stored(user), "hello@name-notes.mailcheap.ai");
		assert.equal((await saveFrom(user, "Jane.Doe@name-notes.mailcheap.ai")).ok, true);
		assert.equal(await stored(user), "jane.doe@name-notes.mailcheap.ai");

		const general = form({ id: user.newsletterId, section: "general", name: "Notes", slug: "renamed-notes" });
		assert.equal((await as(user, () => m.newsletters.saveNewsletter(null, general))).ok, true);
		assert.equal(await stored(user), "jane.doe@renamed-notes.mailcheap.ai");
		const renamed = await callApi("PATCH", `/api/v1/newsletters/${user.newsletterId}`, { key: user.key, body: { slug: "named-notes" } });
		assert.equal(renamed.body.fromEmail, "jane.doe@named-notes.mailcheap.ai");
		const newsletter = (await callApi("GET", `/api/v1/newsletters/${user.newsletterId}`, { key: user.key })).body;
		assert.deepEqual([newsletter.fromEmail, newsletter.sharedAddress], ["jane.doe@named-notes.mailcheap.ai", "jane.doe@named-notes.mailcheap.ai"]);
		const { sharedAddresses } = (await callApi("GET", "/api/v1/domains", { key: user.key })).body;
		assert.equal(sharedAddresses[0].fromEmail, "jane.doe@named-notes.mailcheap.ai");

		const patched = await callApi("PATCH", `/api/v1/newsletters/${user.newsletterId}`, { key: user.key, body: { fromEmail: "notes@named-notes.mailcheap.ai" } });
		assert.equal(patched.status, 200);
		assert.equal(patched.body.fromEmail, "notes@named-notes.mailcheap.ai");
	});

	test("never passes for a mailbox of the domain or an account, billing or support team, nor on MailCheap Cloud for a brand", async () => {
		const user = await customer("name-refused@example.com", "refused-notes");
		for (const name of ["billing", "support", "postmaster", "acme-billing"]) {
			assert.deepEqual(await saveFrom(user, `${name}@refused-notes.mailcheap.ai`, "refused-notes"), { error: `${name}@ isn't available, pick another name` }, name);
		}
		assert.deepEqual(await saveFrom(user, "ja..ne@refused-notes.mailcheap.ai", "refused-notes"), {
			error: "The name before the @ can use lowercase letters, numbers, dots, dashes and underscores",
		});
		for (const name of ["paypal", "google-ads"]) {
			assert.deepEqual(await saveFrom(user, `${name}@refused-notes.mailcheap.ai`, "refused-notes"), { error: `${name}@ isn't available, pick another name` }, name);
		}
		const api = await callApi("PATCH", `/api/v1/newsletters/${user.newsletterId}`, { key: user.key, body: { fromEmail: "security@refused-notes.mailcheap.ai" } });
		assert.equal(api.status, 400);
		assert.deepEqual([api.body.error.code, api.body.error.message], ["validation_failed", "security@ isn't available, pick another name"]);
		assert.equal(await stored(user), "hello@refused-notes.mailcheap.ai");

		const selfHosted = { MAILCHEAP_CLOUD: "", ALLOWED_EMAILS: "name-refused@example.com" };
		assert.equal((await withEnv(selfHosted, () => saveFrom(user, "paypal@refused-notes.mailcheap.ai", "refused-notes"))).ok, true);
		assert.deepEqual(await withEnv(selfHosted, () => saveFrom(user, "billing@refused-notes.mailcheap.ai", "refused-notes")), {
			error: "billing@ isn't available, pick another name",
		});
	});
});

describe("slugs in the database", () => {
	test("a unique index refuses a second newsletter with a slug, whatever checks it skipped", async () => {
		await m.Newsletter.init();
		const indexes = await m.Newsletter.collection.indexes();
		assert.ok(indexes.some(({ key, unique }) => unique && Object.keys(key).join() === "slug"));
		const twin = () => ({ accountId: new mongoose.Types.ObjectId(), name: "Twin", slug: "twin-notes", fromEmail: "hello@twin-notes.mailcheap.ai" });
		await m.Newsletter.collection.insertOne(twin());
		await assert.rejects(m.Newsletter.collection.insertOne(twin()), { code: 11000 });
	});
});

describe("a new slug", () => {
	test("leaves the old subdomain answering for the links in sent emails, and showing no page", async () => {
		const user = await customer("slug-move@example.com", "old-notes");
		await addSentIssue(user);
		assert.equal((await m.archive.getArchiveNewsletter("old-notes"))?.slug, "old-notes");
		assert.equal((await saveSlug(user, "new-notes")).ok, true);

		for (const path of ["/c/token", "/o/token", "/unsubscribe?token=token", "/confirm?token=token", "/keep?token=token", "/api/confirm", "/api/keep"]) {
			assert.deepEqual(outcome(await visit(`https://old-notes.mailcheap.ai${path}`)), { next: true }, path);
		}
		assert.deepEqual(outcome(await visit("https://old-notes.mailcheap.ai/p/first-issue")), { rewrite: "/archive/old-notes/p/first-issue" });
		assert.equal(await m.archive.getArchiveNewsletter("old-notes"), null, "no newsletter has the old slug");
		assert.equal((await m.archive.getArchiveNewsletter("new-notes"))?.slug, "new-notes");
	});
});
