import assert from "node:assert/strict";
import { test } from "node:test";
import { reduceUndo } from "../lib/use-undo.js";

// The automation canvas's undo and redo (lib/use-undo.js): each change can be taken back, then brought back, and a burst of
// typing goes back as one.
const START = { past: [], value: { text: "" }, future: [], revision: 0 };

function change(state, value, { isQuick = false, isSameShape = () => true } = {}) {
	return reduceUndo(state, { type: "change", change: value, isQuick, isSameShape });
}

test("undo takes changes back one at a time, redo brings them back, and a new change drops what was undone", () => {
	let state = change(change(START, { text: "a" }), (current) => ({ text: `${current.text}b` }));
	assert.deepEqual(state.value, { text: "ab" });

	state = reduceUndo(state, { type: "undo" });
	assert.deepEqual([state.value, state.revision], [{ text: "a" }, 1]);
	state = reduceUndo(state, { type: "redo" });
	assert.deepEqual([state.value, state.revision], [{ text: "ab" }, 2]);

	state = reduceUndo(reduceUndo(state, { type: "undo" }), { type: "undo" });
	assert.deepEqual(state.value, { text: "" });
	assert.equal(reduceUndo(state, { type: "undo" }), state, "nothing before the first value");
	assert.equal(state.future.length, 2);
	state = change(state, { text: "c" });
	assert.deepEqual([state.future.length, state.past.length], [0, 1], "a new change drops what was undone");
	assert.equal(reduceUndo(state, { type: "redo" }), state);
});

test("quick changes that keep the value's shape go back as one, and a change of shape on its own", () => {
	let state = change(START, { text: "a" });
	state = change(state, { text: "ab" }, { isQuick: true });
	state = change(state, { text: "abc" }, { isQuick: true });
	assert.equal(state.past.length, 1, "typing a word is one change");
	assert.deepEqual(reduceUndo(state, { type: "undo" }).value, { text: "" });

	state = change(state, { text: "abc", steps: 1 }, { isQuick: true, isSameShape: () => false });
	assert.equal(state.past.length, 2, "a step added is a change of its own, however quick");
	state = change(state, { text: "abcd", steps: 1 });
	assert.equal(state.past.length, 3, "after a pause, typing again is another change");
	assert.equal(change(state, state.value), state, "the same value changes nothing");
});

test("it remembers the last 100 changes", () => {
	let state = START;
	for (let index = 1; index <= 120; index += 1) state = change(state, { text: String(index) });
	assert.equal(state.past.length, 100);
	assert.deepEqual(state.past[0], { text: "20" });
});
