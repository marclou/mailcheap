import { cleanTag } from "@/lib/contact-fields";

// Finding a tag by part of its name, the same on the server (lib/contacts.js) and in the picker (components/PickerTag.jsx),
// which searches the server once an account has more tags than a page loads.
export const MAX_LISTED_TAGS = 200;
export const MAX_SEARCHED_TAGS = 50;

export function escapeRegex(value) {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function cleanSearch(value) {
	return String(value ?? "")
		.replace(/\s+/g, " ")
		.trim()
		.toLowerCase();
}

// tags: [{ name, contacts }]. Without a search, all of them in the order given; with one, those whose name has it, by name.
export function filterTags(tags, search, limit = MAX_SEARCHED_TAGS) {
	const query = cleanSearch(search);
	if (!query) return tags;
	return tags
		.filter(({ name }) => name.toLowerCase().includes(query))
		.sort((a, b) => a.name.localeCompare(b.name))
		.slice(0, limit);
}

export function moveActive(index, key, count) {
	if (count === 0) return -1;
	if (key === "ArrowDown") return Math.min(count - 1, index + 1);
	if (key === "ArrowUp") return Math.max(0, index - 1);
	return index;
}

// What the picker lists for a search: the tags found, then the tag typed when none of them is it, since a trigger can
// wait for a tag no contact has yet.
export function listTagOptions(found, search) {
	const typed = cleanTag(search);
	const options = found.map(({ name, contacts }) => ({ name, contacts, isNew: false }));
	return typed && !found.some(({ name }) => name === typed) ? [...options, { name: typed, contacts: 0, isNew: true }] : options;
}
