import { decodeEntities } from "./clean-html.js";
import { MAX_AROUND, MAX_PRINTED_TEXT, addsLink, holdsLink } from "./plain-values.js";
import { escapeHtml } from "./render-email.js";

// {{first_name}} prints the reader's first name, {{first_name|there}} prints "there" for a reader without one, and each
// of the account's own fields (Account.contactFields, lib/contact-fields.js) prints the same way by its key: {{plan}},
// {{birthday|soon}}. {{email}} prints the reader's email address. They work in the subject, the preview text and the
// content of issues, welcome, confirmation and last-chance emails, filled in per recipient as the email goes out
// (lib/sending-rules.js). Anywhere public, like the archive, they print the fallback, and so does a reader whose value
// isn't a few plain words (lib/plain-values.js). Any other {{...}} goes out as written: another platform's tag, a typo,
// or text about templates.
const TAG_PATTERN = /\{\{\s*([a-z][a-z0-9_]{0,39})\s*(?:\|([^{}]{0,100}?))?\s*\}\}/gi;
// Where what follows a tag stops counting as joined to it (lib/plain-values.js), or another tag starts.
const AFTER_END = /[ \u00a0"'<>]|\{\{/;
// Tags right against one another are read together, which takes longer: past this many in one text, they print fallbacks.
const MAX_JOINED_TAGS = 100;
// Each value is read with what's around its tag, for every reader: no email needs this many, and past it they print
// fallbacks, so an issue made of tags doesn't slow its send down.
const MAX_OWN_VALUES = 1000;
export const FIRST_NAME_KEY = "first_name";
export const EMAIL_KEY = "email";
export const DEFAULT_FALLBACK = "there";
// Who the dashboard's previews and test emails greet when the test address isn't a contact with a name.
export const SAMPLE_FIRST_NAME = "Jane";
export const SAMPLE_EMAIL = "jane@example.com";
// A field's value as emails print it: the same in the browser's preview and on the server, whatever their time zone.
const NUMBER_FORMAT = new Intl.NumberFormat("en-US", { maximumFractionDigits: 6 });
const DATE_FORMAT = new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

export function firstNameTag(fallback = DEFAULT_FALLBACK) {
	return fallback ? `{{first_name|${fallback}}}` : "{{first_name}}";
}

export function fieldTag(key) {
	return `{{${key}}}`;
}

// The type each tag prints as, by key: the first name, the email address, then the account's fields.
function getTagTypes(contactFields = []) {
	return new Map([[FIRST_NAME_KEY, "text"], [EMAIL_KEY, "email"], ...(contactFields ?? []).map(({ key, type }) => [key, type])]);
}

// Each tag in the text that prints something, where it is, with its fallback ("" for none): what the editor draws as a
// placeholder.
export function findMergeTags(text, contactFields = []) {
	const types = getTagTypes(contactFields);
	return [...String(text ?? "").matchAll(new RegExp(TAG_PATTERN.source, "gi"))]
		.filter(([, key]) => types.has(key.toLowerCase()))
		.map((match) => ({
			index: match.index,
			length: match[0].length,
			key: match[1].toLowerCase(),
			fallback: (match[2] ?? "").trim(),
		}));
}

const ANY_TAG_PATTERN = /\{\{[^{}]{0,200}\}\}/g;
const WHOLE_TAG_PATTERN = new RegExp(`^${TAG_PATTERN.source}$`, "i");

// {{...}} that isn't the first name or one of the account's fields: another platform's tag, a typo, or a tag split by
// formatting. It would go out as written, so the review step points it out.
export function findBrokenMergeTags(values, contactFields = []) {
	const types = getTagTypes(contactFields);
	const broken = new Set();
	for (const value of values) {
		for (const [token] of String(value ?? "").matchAll(ANY_TAG_PATTERN)) {
			const match = WHOLE_TAG_PATTERN.exec(token);
			if (!match || !types.has(match[1].toLowerCase())) broken.add(token);
		}
	}
	return [...broken];
}

// The first name's and the account's fields' tags without a |: readers without a value get nothing in their place, a gap
// the review step points out. A | with nothing after it, as in {{plan|}}, leaves the gap on purpose. Each tag once, as
// written, with what it prints as a sentence names it: { tag, name }.
export function findTagsWithoutFallback(values, contactFields = []) {
	const names = new Map([[FIRST_NAME_KEY, "first name"], ...(contactFields ?? []).map(({ key, label }) => [key, inSentence(label)])]);
	const found = new Map();
	for (const value of values) {
		for (const [tag, key, fallback] of String(value ?? "").matchAll(new RegExp(TAG_PATTERN.source, "gi"))) {
			const name = names.get(key.toLowerCase());
			if (name && fallback === undefined && !found.has(tag)) found.set(tag, name);
		}
	}
	return [...found].map(([tag, name]) => ({ tag, name }));
}

// A field's label in a sentence: "Company" reads "company", "VIP tier" or "URL" as they are.
export function inSentence(label) {
	return /^\p{Lu}\p{Ll}/u.test(label) ? label[0].toLowerCase() + label.slice(1) : label;
}

// What a field's value prints: text as it is, a number with its thousands separated (1,250), a date as people write it
// (April 12, 1991), as stored or as the API gives it (1991-04-12). "" without one.
export function formatMergeValue(type, value) {
	if (value === null || value === undefined || value === "") return "";
	if (type === "number") {
		const number = Number(value);
		return Number.isFinite(number) ? NUMBER_FORMAT.format(number) : "";
	}
	if (type === "date") {
		const date = value instanceof Date ? value : new Date(value);
		return Number.isNaN(date.getTime()) ? "" : DATE_FORMAT.format(date);
	}
	return String(value).trim();
}

// Every {{key}} and {{key|fallback}} in the text, whether or not it's one of the account's: where each starts and ends.
export function findTagSpans(text) {
	return [...String(text ?? "").matchAll(new RegExp(TAG_PATTERN.source, "gi"))].map((match) => ({ start: match.index, end: match.index + match[0].length }));
}

// firstName, email and values (the reader's field values, by key) fill the tags; contactFields says which keys are tags.
// isHtml: the value is HTML, where what's filled in prints as text. The fallback is read as HTML text first, so
// "Tom &amp; Jerry", as the editor writes it, stays as it was, and markup typed into it shows as written, never as markup.
// A value prints when it's plain (lib/plain-values.js): the fallback takes the place of text longer than
// MAX_PRINTED_TEXT or holding a link, and of any value that would make one with what's around its tag. The email
// address prints as it is: it's the reader's own, in an email only they get.
export function fillMergeTags(value, { firstName = "", email = "", values = {}, contactFields = [], isHtml = false } = {}) {
	const text = String(value ?? "");
	if (!text.includes("{{")) return text;
	const types = getTagTypes(contactFields);
	const print = (words) => (isHtml ? escapeHtml(words) : words);
	let filled = "";
	let end = 0;
	let joined = 0;
	let checked = 0;
	for (const match of text.matchAll(new RegExp(TAG_PATTERN.source, "gi"))) {
		const [tag, rawKey, rawFallback = ""] = match;
		const key = rawKey.toLowerCase();
		filled += text.slice(end, match.index);
		end = match.index + tag.length;
		if (!types.has(key)) {
			filled += tag;
			continue;
		}
		const type = types.get(key);
		const fallback = isHtml ? decodeEntities(rawFallback.trim()) : rawFallback.trim();
		const own =
			key === FIRST_NAME_KEY
				? String(firstName ?? "").trim()
				: key === EMAIL_KEY
					? String(email ?? "").trim()
					: formatMergeValue(type, values && Object.hasOwn(values, key) ? values[key] : null);
		const isPlain = () => {
			if (++checked > MAX_OWN_VALUES) return false;
			if (type === "text" && (own.length > MAX_PRINTED_TEXT || holdsLink(own))) return false;
			const after = text.slice(end, end + MAX_AROUND);
			const stop = after.search(AFTER_END);
			const isJoined = stop === -1 || after[stop] === "{";
			if (isJoined && ++joined > MAX_JOINED_TAGS) return false;
			return !addsLink({
				before: filled,
				// The tags that follow print their fallbacks here: each is looked at in its turn, with this one filled in.
				after: isJoined ? fillMergeTags(after, { contactFields, isHtml }) : after.slice(0, stop + 1),
				isCut: text.length > end + MAX_AROUND,
				value: own,
				fallback,
				isHtml,
			});
		};
		filled += print(own && (key === EMAIL_KEY || isPlain()) ? own : fallback);
	}
	return filled + text.slice(end);
}

// What a reader without a first name or field values sees: the archive, its share images and anything else public.
export function withMergeFallbacks(value, { isHtml = false, contactFields = [] } = {}) {
	return fillMergeTags(value, { isHtml, contactFields });
}

// A page's address from a subject: every tag gives way to its fallback, whether or not it's one of the account's, so
// no address holds braces, and the address is the same wherever it's worked out.
export function withoutMergeTags(value) {
	return String(value ?? "").replace(TAG_PATTERN, (_, __, fallback = "") => fallback.trim());
}

// The dashboard's previews: what a reader called Jane, with no field values, sees.
export function fillSampleName(value, { isHtml = false, contactFields = [] } = {}) {
	return fillMergeTags(value, { firstName: SAMPLE_FIRST_NAME, email: SAMPLE_EMAIL, contactFields, isHtml });
}

// A subject is a header: whatever the values hold, it stays on one line.
export function fillSubject(subject, options) {
	return fillMergeTags(subject, options)
		.replace(/[\r\n]+/g, " ")
		.trim();
}

// Who the previews show an email to until a contact is picked: a first name and an address, and no field values, so each
// field prints its fallback, as for a reader without one.
export const SAMPLE_READER = Object.freeze({ firstName: SAMPLE_FIRST_NAME, email: SAMPLE_EMAIL });

// One reader's copy of an email, from a contact (its first name, its address and its fields' values) or SAMPLE_READER,
// with the account's fields. Each recipient's email and the dashboard's previews are filled in here, so a preview shows
// what that reader gets.
export function fillForReader({ subject, previewText, html, text }, reader, contactFields = []) {
	const options = { firstName: reader?.firstName ?? "", email: reader?.email ?? "", values: reader?.fields ?? {}, contactFields };
	return {
		subject: fillSubject(subject, options),
		previewText: fillMergeTags(previewText, options),
		html: fillMergeTags(html, { ...options, isHtml: true }),
		text: fillMergeTags(text, options),
	};
}
