import { DEFAULT_TIME_ZONE, offsetMinutes, readTimeZone, timeZoneLabel } from "./time-zone.js";

// Places renamed since the names Chrome, Safari and Node still give their time zones.
const RENAMED = {
	"Africa/Asmera": "Asmara",
	"America/Coral_Harbour": "Atikokan",
	"America/Godthab": "Nuuk",
	"Asia/Calcutta": "Kolkata",
	"Asia/Katmandu": "Kathmandu",
	"Asia/Rangoon": "Yangon",
	"Asia/Saigon": "Ho Chi Minh City",
	"Atlantic/Faeroe": "Faroe Islands",
	"Europe/Kiev": "Kyiv",
	"Pacific/Enderbury": "Kanton",
	"Pacific/Ponape": "Pohnpei",
	"Pacific/Truk": "Chuuk",
};
// "GMT-6", "+05:30", "utc+5:30", "-0600": a search for an offset, which matches it exactly, so +1 isn't +10.
const OFFSET_QUERY = /^(?:gmt|utc)?([+-])(\d{1,2})(?::?(\d{2}))?$/;
const UTC_NAME = "Coordinated Universal Time";
const details = new Map();

// What a time zone is called where it shows: "Chicago", "Knox, Indiana", "Kolkata", "UTC". null for one that names no
// place, like Etc/GMT+6, which shows by its offset.
export function getTimeZonePlace(timeZone) {
	if (timeZone === DEFAULT_TIME_ZONE) return "UTC";
	if (RENAMED[timeZone]) return RENAMED[timeZone];
	const parts = timeZone.split("/").map((part) => part.replaceAll("_", " "));
	if (parts.length < 2 || parts[0] === "Etc") return null;
	return parts.length > 2 ? `${parts.at(-1)}, ${parts[1]}` : parts.at(-1);
}

// "Chicago", else the zone's name, like Eastern Time for EST5EDT, else its offset at that moment.
export function getTimeZoneTitle(timeZone, date = new Date()) {
	return getTimeZonePlace(timeZone) ?? getDetails(timeZone).name ?? timeZoneLabel(timeZone, date);
}

// Every time zone the browser knows, and UTC, for the picker: west to east by their offset at that moment, which
// daylight saving time can make another than today's, then by place.
export function listTimeZones(date = new Date(), now = new Date()) {
	const known = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
	return sortTimeZones([...new Set([DEFAULT_TIME_ZONE, ...known])].map((timeZone) => toOption(timeZone, date, now)));
}

export function sortTimeZones(options) {
	return options.sort((a, b) => a.minutes - b.minutes || a.title.localeCompare(b.title));
}

// A time zone as the picker shows it: its title, its name when it says more, like Central Time, and its offset at
// that moment. offsets: at that moment and today, the ones a search for an offset finds it by.
export function toTimeZoneOption(value, date = new Date(), now = new Date()) {
	return toOption(readTimeZone(value) ?? DEFAULT_TIME_ZONE, date, now);
}

// For a name as the browser gives it, which its own list does.
function toOption(timeZone, date, now) {
	const { name, words } = getDetails(timeZone);
	const title = getTimeZoneTitle(timeZone, date);
	const minutes = offsetMinutes(date, timeZone);
	return {
		id: timeZone,
		title,
		name: name && name !== title ? name : null,
		offset: timeZoneLabel(timeZone, date),
		minutes,
		offsets: new Set([minutes, offsetMinutes(now, timeZone)]),
		words: [...new Set([...normalize(title).split(" "), ...words])],
		titleKey: normalize(title),
	};
}

// The options a search finds: each of its words starts one of the option's, of its place, its name, its country, the
// region of its ID or an abbreviation like CST, and an offset matches exactly, at that moment or today. Those it names
// word for word come first, like Kolkata for india before Indianapolis, then those whose title starts with it.
export function searchTimeZones(options, query) {
	const typed = normalize(query);
	const words = typed.split(" ").filter(Boolean);
	if (words.length === 0) return options;
	return options
		.map((option) => ({ option, rank: rankOption(option, words, typed) }))
		.filter(({ rank }) => rank !== null)
		.sort((a, b) => a.rank - b.rank)
		.map(({ option }) => option);
}

function rankOption(option, words, typed) {
	let isExact = true;
	for (const word of words) {
		const offset = readOffset(word);
		if (offset !== null) {
			if (!option.offsets.has(offset)) return null;
		} else if (!option.words.includes(word)) {
			if (!option.words.some((own) => own.startsWith(word))) return null;
			isExact = false;
		}
	}
	return isExact ? 0 : option.titleKey.startsWith(typed) ? 1 : 2;
}

// Minutes ahead of UTC a search for an offset names, or null for another word.
function readOffset(word) {
	const offset = OFFSET_QUERY.exec(word);
	if (!offset) return null;
	const [, sign, hours, minutes = "0"] = offset;
	return (sign === "-" ? -1 : 1) * (Number(hours) * 60 + Number(minutes));
}

// What doesn't change with the day, kept for the page's life: reading it for every time zone takes a moment.
function getDetails(timeZone) {
	if (!details.has(timeZone)) {
		const year = new Date().getUTCFullYear();
		const name = timeZone === DEFAULT_TIME_ZONE ? UTC_NAME : readZoneName(timeZone, "longGeneric");
		const names = [
			name,
			// "France Time" for a country with one time zone, "Mazatlán Time" for a place in one with several, "CT" in the US.
			readZoneName(timeZone, "shortGeneric"),
			// CST and CDT: the abbreviations of winter and summer.
			readZoneName(timeZone, "short", new Date(Date.UTC(year, 0, 15))),
			readZoneName(timeZone, "short", new Date(Date.UTC(year, 6, 15))),
			timeZone.replaceAll("/", " "),
		].filter((text) => text && !text.startsWith("GMT"));
		details.set(timeZone, {
			name: name && !name.startsWith("GMT") ? name : null,
			words: [...new Set(names.flatMap((text) => normalize(text).split(" ")))].filter((word) => word && word !== "time"),
		});
	}
	return details.get(timeZone);
}

function readZoneName(timeZone, timeZoneName, date = new Date()) {
	try {
		const format = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName });
		return format.formatToParts(date).find(({ type }) => type === "timeZoneName")?.value ?? null;
	} catch {
		return null;
	}
}

// Lowercase words without accents, any dash a minus: São Paulo is "sao paulo", GMT−6 "gmt-6".
function normalize(text) {
	return String(text ?? "")
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase()
		.replace(/[\u2212\u2013]/g, "-")
		.replace(/[^a-z0-9+:-]+/g, " ")
		.trim();
}
