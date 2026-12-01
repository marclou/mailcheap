import assert from "node:assert/strict";
import { test } from "node:test";

// When a domain was registered (lib/domain-age.js), asked of rdap.org.
test("a registration lookup says who asks: rdap.org refuses one without a User-Agent of its own", async (t) => {
	const { lookUpRegistration } = await import("../lib/domain-age.js");
	const requests = [];
	t.mock.method(globalThis, "fetch", async (url, init = {}) => {
		requests.push({ url: String(url), headers: new Headers(init.headers) });
		return Response.json({ events: [{ eventAction: "registration", eventDate: "2020-01-02T00:00:00.000Z" }] });
	});
	assert.deepEqual(await lookUpRegistration("acme.example"), new Date("2020-01-02T00:00:00.000Z"));
	assert.deepEqual(
		requests.map(({ url }) => url),
		["https://rdap.org/domain/acme.example"]
	);
	assert.match(requests[0].headers.get("user-agent") ?? "", /^MailCheap \(\+https?:\/\/[^)]+\)$/);
});
