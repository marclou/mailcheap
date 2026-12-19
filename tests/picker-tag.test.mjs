import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import PickerTag from "../components/PickerTag.jsx";
import { MAX_LISTED_TAGS, MAX_SEARCHED_TAGS, filterTags, listTagOptions, moveActive } from "../lib/tag-search.js";
import { activate, as, catchRedirect, form, signIn, startTestApp } from "./helpers/app.mjs";

const manyTags = (count) => Array.from({ length: count }, (_, index) => ({ name: `tag-${String(index).padStart(5, "0")}`, contacts: count - index }));

// The automation builder's tag picker (components/PickerTag.jsx) and the search behind it (lib/tag-search.js).
describe("the tag picker", () => {
	test("a search keeps the tags whose name has it, whatever its case, by name", () => {
		const tags = [
			{ name: "customer", contacts: 1200 },
			{ name: "vip", contacts: 4 },
			{ name: "beta-customer", contacts: 1 },
		];
		const names = (search) => filterTags(tags, search).map(({ name }) => name);
		assert.deepEqual(names(""), ["customer", "vip", "beta-customer"], "all of them, the most used first, without one");
		assert.deepEqual(names("custom"), ["beta-customer", "customer"]);
		assert.deepEqual(names("  CuSToM "), ["beta-customer", "customer"]);
		assert.deepEqual(names("nope"), []);
		assert.deepEqual(names(".*"), [], "what's typed is text, not a pattern");
	});

	test("ten thousand tags are searched quickly and only a page of them is listed", () => {
		const tags = manyTags(10_000);
		const started = performance.now();
		const found = filterTags(tags, "TAG-09");
		assert.ok(performance.now() - started < 100);
		assert.equal(found.length, MAX_SEARCHED_TAGS);
		assert.equal(found[0].name, "tag-09000");
		assert.deepEqual(filterTags(tags, "tag-09999"), [{ name: "tag-09999", contacts: 1 }], "the least used one too");
	});

	test("a tag no contact has can still be picked, after the ones found", () => {
		const found = [{ name: "customer", contacts: 3 }];
		assert.deepEqual(listTagOptions(found, "Lead Magnet"), [
			{ name: "customer", contacts: 3, isNew: false },
			{ name: "lead magnet", contacts: 0, isNew: true },
		]);
		assert.deepEqual(listTagOptions(found, "Customer"), [{ name: "customer", contacts: 3, isNew: false }], "not the one found again");
		assert.deepEqual(listTagOptions([], ""), []);
	});

	test("the arrow keys move along the list and stop at its ends", () => {
		assert.equal(moveActive(0, "ArrowDown", 3), 1);
		assert.equal(moveActive(2, "ArrowDown", 3), 2);
		assert.equal(moveActive(0, "ArrowUp", 3), 0);
		assert.equal(moveActive(2, "ArrowUp", 3), 1);
		assert.equal(moveActive(0, "ArrowDown", 0), -1);
	});

	test("the picked tag shows on the button, even when it isn't among the tags loaded", () => {
		const tags = manyTags(MAX_LISTED_TAGS);
		const html = renderToStaticMarkup(createElement(PickerTag, { value: "tag-09999", onChange() {}, tags, onSearch: async () => ({ tags: [] }) }));
		assert.match(html, /aria-label="Tag: tag-09999"/);
		assert.match(html, />tag-09999</);
		assert.doesNotMatch(html, /tag-00000/, "the list waits for the picker to open");

		const empty = renderToStaticMarkup(createElement(PickerTag, { value: "", onChange() {}, tags }));
		assert.match(empty, />Pick a tag</);
	});
});

describe("searching a newsletter's tags", () => {
	let app;
	let m;
	let user;

	before(async () => {
		app = await startTestApp();
		m = {
			newsletters: await import("../app/(app)/newsletters/actions.js"),
			automations: await import("../app/(app)/automations/actions.js"),
			Contact: (await import("../models/Contact.js")).default,
		};
		user = await customer("tag-search@example.com");
		// Ten thousand tags, one contact each, and "vip" on the most, so it's the first of the page loaded.
		await m.Contact.insertMany(
			manyTags(10_000).map(({ name }, index) => ({
				accountId: user.accountId,
				newsletterId: user.newsletterId,
				email: `reader-${index}@example.org`,
				status: "active",
				tags: index < 5 ? [name, "vip"] : [name],
			}))
		);
	});

	after(() => app?.stop());

	async function customer(email) {
		const signedIn = await signIn(email);
		await activate(signedIn);
		const slug = email.split("@")[0];
		const url = await as(signedIn, () => catchRedirect(m.newsletters.saveNewsletter(null, form({ name: `${slug} news`, slug, postalAddress: "1 Main St, Paris" }))));
		signedIn.newsletterId = url.split("/").at(-1);
		return signedIn;
	}

	test("without a search, the most used tags, as many as a page lists", async () => {
		const { tags } = await as(user, () => m.automations.searchTags(user.newsletterId, ""));
		assert.equal(tags.length, MAX_LISTED_TAGS);
		assert.deepEqual(tags[0], { name: "vip", contacts: 5 });
		assert.ok(!tags.some(({ name }) => name === "tag-09999"), "past the first page");
	});

	test("a search finds a tag past the first page, whatever its case, by name and a page at most", async () => {
		const exact = await as(user, () => m.automations.searchTags(user.newsletterId, "TAG-09999"));
		assert.deepEqual(exact.tags, [{ name: "tag-09999", contacts: 1 }]);

		const started = performance.now();
		const some = await as(user, () => m.automations.searchTags(user.newsletterId, "tag-09"));
		assert.ok(performance.now() - started < 2000);
		assert.equal(some.tags.length, MAX_SEARCHED_TAGS);
		assert.deepEqual(
			some.tags.map(({ name }) => name),
			some.tags.map(({ name }) => name).toSorted(),
			"by name"
		);
		assert.equal(some.tags[0].name, "tag-09000");

		const none = await as(user, () => m.automations.searchTags(user.newsletterId, "tag-.*"));
		assert.deepEqual(none.tags, [], "a pattern is read as text");
	});

	test("a search never reaches another account's tags", async () => {
		const stranger = await customer("tag-search-stranger@example.com");
		const own = await as(stranger, () => m.automations.searchTags(stranger.newsletterId, "tag-"));
		assert.deepEqual(own.tags, []);
		const theirs = await as(stranger, () => m.automations.searchTags(user.newsletterId, "tag-"));
		assert.ok(theirs.error, "not a newsletter of theirs");
	});
});
