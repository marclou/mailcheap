// What a key pressed on the automation canvas does: "undo", "redo", "deselect" the step selected, "delete" it, or null.
// A field or the email editor being typed in undoes its own typing, and a dialog over the canvas keeps its keys. Deleting
// takes the canvas's own focus, a step or the path's buttons: a key pressed in the step's panel or the header never does.
export function getCanvasKeyAction(event, { hasSelection, canDelete }) {
	const { target } = event;
	const isTyping = Boolean(target?.isContentEditable) || ["INPUT", "TEXTAREA", "SELECT"].includes(target?.tagName);
	if (isTyping || target?.closest?.("[role=dialog]")) return null;
	const key = event.key.toLowerCase();
	if ((event.metaKey || event.ctrlKey) && !event.altKey && (key === "z" || (key === "y" && event.ctrlKey))) {
		return key === "y" || event.shiftKey ? "redo" : "undo";
	}
	if (event.key === "Escape" && hasSelection) return "deselect";
	const isOnCanvas = target?.tagName === "BODY" || Boolean(target?.closest?.(".react-flow"));
	if ((event.key === "Delete" || event.key === "Backspace") && canDelete && isOnCanvas) return "delete";
	return null;
}
