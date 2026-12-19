import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import FormKeep from "../components/FormKeep.jsx";
import { createConfirmToken } from "../lib/confirmation.js";
import { createKeepToken } from "../lib/last-chance.js";
import { describeOrigin, isFromPage, postLinkToken } from "../lib/link-pages.js";
import { activate, addAuthor, addLiveWebsiteDomain, as, catchRedirect, confirmFromPage, form, keepFromPage, signIn, startTestApp } from "./helpers/app.mjs";
import { getTexts } from "../lib/languages.js";

// The confirmation's and the last chance's pages post their link's token from their script to their route
// (lib/link-pages.js), on every host a newsletter's links use: the app's, its address on the shared domain and its
// website's own domain. Mail security scanners that open the links in a sandbox post with Origin: null: Next.js answered
// that with an error while the confirm page used a server action, and these routes refuse it themselves.
const SHARED_DOMAIN = "mailcheapmail.com";
const APP_HOST = "localhost:3000";
let app;
let m;

describe("a post from the page", () => {
	test("comes from the host it was sent to, as the browser's Origin says, whichever header names it", () => {
		const fromPage = (headers) => isFromPage(new Headers(headers));
		assert.equal(fromPage({ origin: "https://weekly.mailcheapmail.com", host: "weekly.mailcheapmail.com" }), true);
		assert.equal(fromPage({ origin: "https://news.example.org", host: "internal.example.net", "x-forwarded-host": "news.example.org" }), true, "Vercel's");
		assert.equal(fromPage({ origin: "https://News.Example.org:443", host: "news.example.org" }), true);
		assert.equal(fromPage({ origin: "http://localhost:3000", host: "localhost:3000" }), true);

		assert.equal(fromPage({ origin: "null", host: "weekly.mailcheapmail.com" }), false, "a page in a sandbox, as scanners open links");
		assert.equal(fromPage({ host: "weekly.mailcheapmail.com" }), false, "a script");
		assert.equal(fromPage({ origin: "https://mailcheapmail.com", host: "weekly.mailcheapmail.com" }), false, "another host's page");
		assert.equal(fromPage({ origin: "https://weekly.mailcheapmail.com.example.org", host: "weekly.mailcheapmail.com" }), false);
		assert.equal(fromPage({ origin: "weekly.mailcheapmail.com", host: "weekly.mailcheapmail.com" }), false);
		assert.equal(fromPage({ origin: "https://weekly.mailcheapmail.com" }), false);

		assert.equal(describeOrigin(new Headers()), "no Origin");
		assert.equal(describeOrigin(new Headers({ origin: "null" })), "Origin null");
		assert.equal(describeOrigin(new Headers({ origin: `https://${"a".repeat(200)}.example.org` })).length, "Origin ".length + 100);
	});

	test("is the page's script posting the token to its route on the page's own host, and anything else reads as failed", async () => {
		const fetch = globalThis.fetch;
		const posts = [];
		try {
			globalThis.fetch = async (url, init) => {
				posts.push({ url, method: init.method, type: init.headers["Content-Type"], body: JSON.parse(init.body) });
				return Response.json({ ok: true });
			};
			assert.deepEqual(await postLinkToken("/api/confirm", "abc"), { ok: true });
			assert.deepEqual(posts, [{ url: "/api/confirm", method: "POST", type: "application/json", body: { token: "abc" } }]);

			globalThis.fetch = async () => new Response("<html>Server error</html>", { status: 500 });
			assert.deepEqual(await postLinkToken("/api/keep", "abc"), { error: "failed" });
			globalThis.fetch = async () => {
				throw new TypeError("Failed to fetch");
			};
			assert.deepEqual(await postLinkToken("/api/keep", "abc"), { error: "failed" });
		} finally {
			globalThis.fetch = fetch;
		}
	});

	test("the keep page has no form to post before its script runs, only the button", () => {
		const html = renderToStaticMarkup(createElement(FormKeep, { token: "abc", newsletterName: "Field notes", texts: getTexts("en") }));
		assert.doesNotMatch(html, /<form/);
		assert.match(html, /<button[^>]*>Yes, keep sending it<\/button>/);
	});
});

describe("on every host", () => {
	before(async () => {
		app = await startTestApp();
		m = {
			newsletters: await import("../app/(app)/newsletters/actions.js"),
			proxy: (await import("../proxy.js")).proxy,
			NextRequest: (await import("next/server")).NextRequest,
			Contact: (await import("../models/Contact.js")).default,
			Newsletter: (await import("../models/Newsletter.js")).default,
		};
	});

	after(() => app?.stop());

	// A newsletter whose links use the app's host, its address on the shared domain, and its own domain once it's live.
	async function newsletterOnEveryHost(email) {
		const user = await signIn(email);
		await activate(user);
		const slug = email.split("@")[0];
		const url = await as(user, () =>
			catchRedirect(m.newsletters.saveNewsletter(null, form({ name: `${slug} news`, slug, postalAddress: "1 Main St, Paris", archiveEnabled: "on" })))
		);
		user.newsletterId = url.split("/").at(-1);
		await addAuthor(user);
		const ownDomain = `news.${slug}.example.org`;
		await addLiveWebsiteDomain(user, ownDomain);
		assert.equal((await m.Newsletter.findOne({ accountId: user.accountId, _id: user.newsletterId }).lean()).archiveHost, ownDomain);
		user.hosts = { app: APP_HOST, shared: `${slug}.${SHARED_DOMAIN}`, own: ownDomain };
		return user;
	}

	async function addContact(user, status) {
		const contact = await m.Contact.create({ accountId: user.accountId, newsletterId: user.newsletterId, email: `${status}-${Math.random()}@example.org`, status });
		return { contact, reference: { contactId: contact._id, newsletterId: user.newsletterId } };
	}

	const statusOf = async (user, { _id }) => (await m.Contact.findOne({ accountId: user.accountId, _id }).lean()).status;

	async function proxies(host, path) {
		const response = await m.proxy(new m.NextRequest(`https://${host}${path}`, { method: "POST", headers: { host } }));
		return response.headers.get("x-middleware-next") === "1";
	}

	test("a reader confirms from the confirm page on each, and what didn't come from that page changes nothing", async () => {
		const user = await newsletterOnEveryHost("confirm-hosts@example.com");
		for (const [name, host] of Object.entries(user.hosts)) {
			assert.equal(await proxies(host, "/api/confirm"), true, `${name}: the proxy lets it through, without a session`);
			const { contact, reference } = await addContact(user, "pending");
			const token = createConfirmToken(reference);

			for (const origin of ["null", null, "https://elsewhere.example.org", `https://${name === "app" ? user.hosts.shared : APP_HOST}`]) {
				const refused = await confirmFromPage(token, { host, origin });
				assert.deepEqual([refused.status, refused.body], [403, { error: "refused" }], `${name}, Origin ${origin}`);
			}
			assert.equal(await statusOf(user, contact), "pending", `${name}: a scanner never confirms for the reader`);

			const confirmed = await confirmFromPage(token, { host });
			assert.deepEqual([confirmed.status, confirmed.body], [200, { ok: true }], name);
			assert.equal(await statusOf(user, contact), "active", name);
		}
	});

	test("a reader keeps getting it from the keep page on each, and what didn't come from that page changes nothing", async () => {
		const user = await newsletterOnEveryHost("keep-hosts@example.com");
		for (const [name, host] of Object.entries(user.hosts)) {
			assert.equal(await proxies(host, "/api/keep"), true, `${name}: the proxy lets it through, without a session`);
			const { contact, reference } = await addContact(user, "dormant");
			const token = createKeepToken(reference);

			const refused = await keepFromPage(token, { host, origin: "null" });
			assert.deepEqual([refused.status, refused.body], [403, { error: "refused" }], name);
			assert.equal(await statusOf(user, contact), "dormant", name);

			const kept = await keepFromPage(token, { host });
			assert.deepEqual([kept.status, kept.body], [200, { ok: true }], name);
			assert.equal(await statusOf(user, contact), "active", name);
		}
	});

	test("a link that doesn't work says so, and a network that posts too often waits", async () => {
		const user = await newsletterOnEveryHost("link-limits@example.com");
		const { reference } = await addContact(user, "pending");
		for (const [name, post, otherLink, ip] of [
			["confirm", confirmFromPage, createKeepToken(reference), "198.18.9.1"],
			["keep", keepFromPage, createConfirmToken(reference), "198.18.9.2"],
		]) {
			assert.deepEqual((await post(otherLink, { host: user.hosts.shared })).body, { error: "invalid" }, `${name}: one link can't stand in for the other`);
			assert.deepEqual((await post("not-a-token", { host: user.hosts.shared })).body, { error: "invalid" }, name);
			for (let index = 0; index < 20; index++) assert.equal((await post("not-a-token", { host: user.hosts.shared, ip })).status, 400, name);
			const limited = await post(otherLink, { host: user.hosts.own, ip });
			assert.deepEqual([limited.status, limited.body], [429, { error: "busy" }], `${name}: on every host`);
		}
	});
});
