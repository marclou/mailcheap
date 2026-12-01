import { useCallback, useReducer, useRef } from "react";

const LIMIT = 100;
// Changes this close together that keep the value's shape undo as one, like the letters of a word typed.
const MERGE_MS = 1000;

// A value that remembers what it was, for undo and redo. isSameShape(before, after): whether a change only edits what's
// there, which merges with the changes just before it. revision counts undos and redos, for what reads the value only as
// it mounts: a key with it starts it over on the value brought back.
export function useUndo(initial, isSameShape) {
	const [state, dispatch] = useReducer(reduceUndo, initial, (start) => ({
		past: [],
		value: typeof start === "function" ? start() : start,
		future: [],
		revision: 0,
	}));
	const changedAtRef = useRef(0);

	const setValue = useCallback(
		(change) => {
			const now = Date.now();
			const isQuick = now - changedAtRef.current < MERGE_MS;
			changedAtRef.current = now;
			dispatch({ type: "change", change, isQuick, isSameShape });
		},
		[isSameShape]
	);
	const undo = useCallback(() => {
		changedAtRef.current = 0;
		dispatch({ type: "undo" });
	}, []);
	const redo = useCallback(() => {
		changedAtRef.current = 0;
		dispatch({ type: "redo" });
	}, []);

	return { value: state.value, setValue, undo, redo, canUndo: state.past.length > 0, canRedo: state.future.length > 0, revision: state.revision };
}

// The history after a change (change: the new value, or a function of the current one), an undo or a redo.
export function reduceUndo(state, action) {
	if (action.type === "undo") {
		if (state.past.length === 0) return state;
		return { past: state.past.slice(0, -1), value: state.past.at(-1), future: [state.value, ...state.future], revision: state.revision + 1 };
	}
	if (action.type === "redo") {
		if (state.future.length === 0) return state;
		return { past: [...state.past, state.value], value: state.future[0], future: state.future.slice(1), revision: state.revision + 1 };
	}
	const value = typeof action.change === "function" ? action.change(state.value) : action.change;
	if (Object.is(value, state.value)) return state;
	const isMerged = action.isQuick && state.past.length > 0 && action.isSameShape(state.value, value);
	return { ...state, past: isMerged ? state.past : [...state.past, state.value].slice(-LIMIT), value, future: [] };
}
