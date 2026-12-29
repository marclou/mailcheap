import { formatNumber } from "./format.js";

// What readers read as they sign up, on the newsletter's website and its signup forms, in its owner's words and
// language: each one left empty is MailCheap's, in English. {readers} is the number of people the newsletter has.
export const READER_TEXT_DEFAULTS = {
	subscribe: "Subscribe",
	firstName: "First name",
	join: "Join {readers} readers",
	free: "Free, unsubscribe anytime.",
	subscribed: "You're in",
	subscribedText: "The next issue lands in your inbox.",
	pending: "Check your inbox",
	pendingText: "Click the link we just sent you. Until you do, you won't get a single issue.",
};
export const READER_TEXT_KEYS = Object.keys(READER_TEXT_DEFAULTS);
export const READER_TEXT_LIMITS = { subscribe: 30, firstName: 40, join: 80, free: 120, subscribed: 80, subscribedText: 200, pending: 80, pendingText: 200 };
const READER_TEXT_NAMES = {
	subscribe: "the subscribe button",
	firstName: "the first name field",
	join: "the reader count",
	free: "the line under the form",
	subscribed: "the title after signing up",
	subscribedText: "the text after signing up",
	pending: "the title before they confirm",
	pendingText: "the text before they confirm",
};
export const READERS_TAG = "{readers}";
// A handful of readers makes weak social proof, so the count only shows from this many.
export const MIN_READERS_SHOWN = 100;

// The owner's own texts as they're stored: each trimmed, or null for MailCheap's.
export function toOwnReaderTexts(texts) {
	return Object.fromEntries(READER_TEXT_KEYS.map((key) => [key, String(texts?.[key] ?? "").trim() || null]));
}

// What readers read: the owner's texts, MailCheap's where there's none.
export function getReaderTexts(texts) {
	const own = toOwnReaderTexts(texts);
	return Object.fromEntries(READER_TEXT_KEYS.map((key) => [key, own[key] ?? READER_TEXT_DEFAULTS[key]]));
}

// The English line on where the confirmation email may be goes with MailCheap's text only: the owner's own replaces it.
export function hasPendingHint(texts) {
	return !toOwnReaderTexts(texts).pendingText;
}

export function getReaderTextsProblem(texts) {
	const own = toOwnReaderTexts(texts);
	const key = READER_TEXT_KEYS.find((name) => own[name] && own[name].length > READER_TEXT_LIMITS[name]);
	return key ? `Keep ${READER_TEXT_NAMES[key]} under ${READER_TEXT_LIMITS[key]} characters` : null;
}

// "Join 1,234 readers", with the newsletter's count where the text has {readers}.
export function fillReaders(text, readers) {
	return text.replaceAll(READERS_TAG, formatNumber(readers));
}

// Two texts as one line: "You're in. The next issue lands in your inbox.", without a period after one that ends a
// sentence already, like "C'est fait !".
export function joinSentences(first, second) {
	return /[.!?…:;]$/.test(first) ? `${first} ${second}` : `${first}. ${second}`;
}

export function getTextUnderForm(texts, readers) {
	return readers >= MIN_READERS_SHOWN ? joinSentences(fillReaders(texts.join, readers), texts.free) : texts.free;
}
