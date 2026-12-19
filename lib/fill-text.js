// A text with its {placeholders} filled in at once, so a value that holds one stays as it is. Values go in as they are:
// HTML escapes them first. Its own file, so the pages subscribers land on don't load every language's texts.
export function fillText(text, values = {}) {
	return text.replace(/\{(\w+)\}/g, (match, key) => (Object.hasOwn(values, key) ? String(values[key]) : match));
}
