import assert from "node:assert/strict";
import { test } from "node:test";
import { getStartView } from "../components/ShellGetStarted.jsx";

// Whether the get-started panel opens or starts as the pill (components/ShellGetStarted.jsx): minimized on one
// newsletter, it still opens on a new one.
test("the panel opens on each newsletter until it's minimized there", () => {
	const stored = new Map();
	globalThis.localStorage = { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) };
	let isSmall = false;
	globalThis.window = { matchMedia: () => ({ matches: isSmall }) };
	try {
		assert.equal(getStartView("/", "n1"), "open");
		stored.set("mailcheap:get-started-minimized:n1", "1");
		assert.equal(getStartView("/", "n1"), "minimized");
		assert.equal(getStartView("/", "n2"), "open", "a new newsletter's opens");
		assert.equal(getStartView("/campaigns/abc", "n2"), "minimized", "the editor reaches the bottom of the screen");
		isSmall = true;
		assert.equal(getStartView("/", "n2"), "minimized", "a phone has no room for it");
	} finally {
		delete globalThis.localStorage;
		delete globalThis.window;
	}
});
