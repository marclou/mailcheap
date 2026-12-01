import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { getSubdomainService } from "../lib/free-subdomains.js";
import { hasInsult, isSenderNameRefused, isSlugRefused, passesForBrand } from "../lib/name-rules.js";

// What MailCheap Cloud refuses before anything reaches the email provider: insults in a newsletter's name or slug, a
// slug that passes for a brand's support team, and a domain from a free subdomain service.
describe("names MailCheap Cloud refuses", () => {
	test("insults, whatever the case, accents or script, inside joined words too", () => {
		for (const text of ["Huilo news", "mocha-govno", "mochagovno", "Enculé", "Хуйло", "Говно дня", "FUCK this", "pizdec"]) {
			assert.equal(hasInsult(text), true, text);
		}
	});

	test("names that only look close stay free: places, first names and ordinary words", () => {
		const names = ["Huila", "Noticias del Huila", "Huy Nguyen", "En retard", "Scunthorpe Weekly", "Salopette mode", "Pineapple", "Shiitake", "Страховой вестник", "Chase Daily"];
		for (const text of names) assert.equal(hasInsult(text), false, text);
	});

	test("a slug passes for a brand alone or with an account word, joined or not; one about it doesn't", () => {
		for (const slug of ["paypal", "paypal-security", "paypalsecurity", "apple-support", "mailcheap-support", "google", "icloud-verify"]) {
			assert.equal(passesForBrand(slug), true, slug);
		}
		for (const slug of ["google-ads-tips", "amazon-seller-updates", "amazon-rainforest", "pineapple", "youtube-growth", "chase-daily"]) {
			assert.equal(passesForBrand(slug), false, slug);
		}
		assert.equal(isSlugRefused("fuck-news"), true);
		assert.equal(isSlugRefused("field-notes"), false);
	});

	test("the name before the @ of a shared address reads as the brand's with the brand anywhere in it", () => {
		for (const name of ["paypal", "google-ads", "amazon.seller", "paypalsecurity", "shit"]) assert.equal(isSenderNameRefused(name), true, name);
		for (const name of ["jane", "pineapple", "googleads-tips", "chase"]) assert.equal(isSenderNameRefused(name), false, name);
	});
});

describe("free subdomain services", () => {
	test("the public suffix list's private section and the services it misses; a domain of its own isn't one", () => {
		const cases = {
			"mochagovno.publicvm.com": "publicvm.com",
			"news.mooo.com": "mooo.com",
			"x.duckdns.org": "duckdns.org",
			"x.eu.org": "eu.org",
			"x.github.io": "github.io",
			"example.com": null,
			"news.example.com": null,
			"mail.example.co.uk": null,
			"publicvm.com": null,
		};
		for (const [domain, service] of Object.entries(cases)) assert.equal(getSubdomainService(domain), service, domain);
	});
});
