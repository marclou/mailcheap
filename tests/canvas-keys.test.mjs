import assert from "node:assert/strict";
import { test } from "node:test";
import { getCanvasKeyAction } from "../lib/canvas-keys.js";

// The automation canvas's keys (lib/canvas-keys.js): undo and redo wherever nothing is being typed, and deleting the step
// selected only from the canvas itself.
function element({ tagName = "DIV", isContentEditable = false, inside = [] } = {}) {
	return { tagName, isContentEditable, closest: (selector) => (inside.includes(selector) ? {} : null) };
}

const ON_STEP = element({ inside: [".react-flow"] });
const IN_PANEL = element({ tagName: "BUTTON" });
const SELECTED = { hasSelection: true, canDelete: true };

function press(key, target, modifiers = {}, selection = SELECTED) {
	return getCanvasKeyAction({ key, target, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...modifiers }, selection);
}

test("⌘Z and Ctrl Z undo, ⇧⌘Z, Ctrl Shift Z and Ctrl Y redo, from the canvas, its panel or the page", () => {
	for (const target of [ON_STEP, IN_PANEL, element({ tagName: "BODY" })]) {
		assert.equal(press("z", target, { metaKey: true }), "undo");
		assert.equal(press("z", target, { ctrlKey: true }), "undo");
		assert.equal(press("Z", target, { metaKey: true, shiftKey: true }), "redo");
		assert.equal(press("Z", target, { ctrlKey: true, shiftKey: true }), "redo");
		assert.equal(press("y", target, { ctrlKey: true }), "redo");
	}
	assert.equal(press("y", ON_STEP, { metaKey: true }), null);
	assert.equal(press("z", ON_STEP, { metaKey: true, altKey: true }), null);
	assert.equal(press("z", ON_STEP), null, "z alone is only a letter");
});

test("a field, the email editor or a dialog keeps its keys", () => {
	const typing = [element({ tagName: "INPUT" }), element({ tagName: "TEXTAREA" }), element({ isContentEditable: true })];
	for (const target of [...typing, element({ tagName: "BUTTON", inside: ["[role=dialog]"] })]) {
		assert.equal(press("z", target, { metaKey: true }), null);
		assert.equal(press("Backspace", target), null);
		assert.equal(press("Escape", target), null);
	}
});

test("Delete and Backspace delete the step selected from the canvas only, never from its panel or the header", () => {
	assert.equal(press("Backspace", ON_STEP), "delete");
	assert.equal(press("Delete", element({ tagName: "BODY" })), "delete");
	assert.equal(press("Backspace", IN_PANEL), null, "a key on the panel's buttons and menus is theirs");
	assert.equal(press("Backspace", ON_STEP, {}, { hasSelection: true, canDelete: false }), null, "the trigger stays");
	assert.equal(press("Backspace", ON_STEP, {}, { hasSelection: false, canDelete: false }), null);
	assert.equal(press("Escape", IN_PANEL), "deselect", "Escape closes the panel from anywhere outside a field");
	assert.equal(press("Escape", ON_STEP, {}, { hasSelection: false, canDelete: false }), null);
});
