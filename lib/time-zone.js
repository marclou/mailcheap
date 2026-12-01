// Days and hours on the dashboard follow the browser's timezone, saved in a cookie by CookieTimezone.
export const TIME_ZONE_COOKIE = "tz";
export const DEFAULT_TIME_ZONE = "UTC";

const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
const LONG_DAY = { month: "short", day: "numeric", year: "numeric" };
// Recent engines take an offset like -06:00 as a time zone, but an offset follows no clock change.
const OFFSET_ZONE = /^[+\-\u2212]/;
const keyFormats = new Map();
const labelFormats = new Map();

// The time zone as this browser or server names it, like Asia/Calcutta for Asia/Kolkata in Chrome and Node, or null for
// one it doesn't know.
export function readTimeZone(value) {
	if (typeof value !== "string" || !value || value.length > 64 || OFFSET_ZONE.test(value)) return null;
	try {
		return new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions().timeZone;
	} catch {
		return null;
	}
}

export function resolveTimeZone(value) {
	return readTimeZone(value) ?? DEFAULT_TIME_ZONE;
}

// The browser's own time zone, UTC when it gives none it knows. On the server, the server's.
export function getBrowserTimeZone() {
	return resolveTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
}

export function isSameTimeZone(a, b) {
	const zone = readTimeZone(a);
	return Boolean(zone) && zone === readTimeZone(b);
}

// The clock a scheduled issue's time shows on: the time zone it was scheduled in, else the one its newsletter's next
// issue would be, else the browser's (undefined).
export function getScheduleTimeZone(campaign, newsletter) {
	return readTimeZone(campaign?.timeZone) ?? readTimeZone(newsletter?.timeZone) ?? undefined;
}

function keyFormat(timeZone) {
	if (!keyFormats.has(timeZone)) {
		keyFormats.set(
			timeZone,
			new Intl.DateTimeFormat("en-US", {
				timeZone,
				hourCycle: "h23",
				year: "numeric",
				month: "2-digit",
				day: "2-digit",
				hour: "2-digit",
				minute: "2-digit",
				second: "2-digit",
			})
		);
	}
	return keyFormats.get(timeZone);
}

// The clock of an instant in a timezone: its year, month, day, hour, minute and second there.
export function zonedParts(date, timeZone) {
	const parts = Object.fromEntries(
		keyFormat(timeZone)
			.formatToParts(date)
			.map(({ type, value }) => [type, Number(value)])
	);
	return { ...parts, hour: parts.hour % 24 };
}

// The instant a time on a timezone's clock names, zonedParts the other way. A time the clocks skip as daylight saving
// time starts is read past the change, 2:30 AM as 3:30 AM, and one they go through twice as it ends is the first.
export function fromZonedParts({ year, month, day, hour = 0, minute = 0, second = 0 }, timeZone) {
	const wall = Date.UTC(year, month - 1, day, hour, minute, second);
	const offsets = [wall - DAY_MS, wall + DAY_MS].map((time) => offsetMs(new Date(time), timeZone));
	const [before, after] = offsets.map((offset) => wall - offset);
	if (before === after) return new Date(before);
	const exact = [before, after].filter((time) => time + offsetMs(new Date(time), timeZone) === wall);
	return new Date(exact.length > 0 ? Math.min(...exact) : before);
}

// Minutes since midnight on an instant's clock in a timezone.
export function minutesIn(date, timeZone) {
	const { hour, minute } = zonedParts(date, timeZone);
	return hour * 60 + minute;
}

// The instant of a time on a day's clock in a timezone, minutes after midnight on the clock: on a day the clocks change,
// that time still, however long after the day's start.
export function atWallTime(key, minutes, timeZone) {
	const [year, month, day] = key.split("-").map(Number);
	return fromZonedParts({ year, month, day, hour: Math.floor(minutes / 60), minute: minutes % 60 }, timeZone);
}

// Minutes ahead of UTC: -360 in Chicago's winter, 330 in India.
export function offsetMinutes(date, timeZone) {
	return Math.round(offsetMs(date, timeZone) / 60_000);
}

// "2026-10-08" is a Thursday: 4.
export function weekdayOfKey(key) {
	return new Date(`${key}T00:00:00Z`).getUTCDay();
}

// "2026-10-08": the calendar day of an instant in a timezone, the format $dateToString produces.
export function toDateKey(date, timeZone) {
	const { year, month, day } = zonedParts(date, timeZone);
	return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function hourIn(date, timeZone) {
	return zonedParts(date, timeZone).hour;
}

// "2026-10-08 14": the hour of an instant in a timezone, as $dateToString writes it with "%Y-%m-%d %H".
export function toHourKey(date, timeZone) {
	return `${toDateKey(date, timeZone)} ${String(hourIn(date, timeZone)).padStart(2, "0")}`;
}

// The instant the hour an instant is in starts, in a timezone: on the half hour in India, say.
export function startOfHour(date, timeZone) {
	const { minute, second } = zonedParts(date, timeZone);
	return new Date(Math.floor(date.getTime() / 1000) * 1000 - (minute * 60 + second) * 1000);
}

export function shiftDateKey(key, days) {
	const [year, month, day] = key.split("-").map(Number);
	return new Date(Date.UTC(year, month - 1, day) + days * DAY_MS).toISOString().slice(0, 10);
}

function offsetMs(date, timeZone) {
	const { year, month, day, hour, minute, second } = zonedParts(date, timeZone);
	return Date.UTC(year, month - 1, day, hour, minute, second) - Math.floor(date.getTime() / 1000) * 1000;
}

// The instant a calendar day starts in a timezone, DST included.
export function startOfDateKey(key, timeZone) {
	const [year, month, day] = key.split("-").map(Number);
	const midnight = Date.UTC(year, month - 1, day);
	const guess = midnight - offsetMs(new Date(midnight), timeZone);
	return new Date(midnight - offsetMs(new Date(guess), timeZone));
}

// "GMT+3", or "UTC". ICU writes a zero offset "GMT" before version 78 and "GMT+0" since. Without a timezone, the
// browser's, which isn't kept: it can change while the page is open.
export function timeZoneLabel(timeZone, date = new Date()) {
	const format = timeZone ? labelFormat(timeZone) : new Intl.DateTimeFormat("en-US", { timeZoneName: "shortOffset" });
	const name = format.formatToParts(date).find(({ type }) => type === "timeZoneName")?.value;
	return !name || /^GMT([+-]0)?$/.test(name) ? "UTC" : name;
}

function labelFormat(timeZone) {
	if (!labelFormats.has(timeZone)) labelFormats.set(timeZone, new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "shortOffset" }));
	return labelFormats.get(timeZone);
}

// "Oct 8" for a date key, whatever the server's timezone.
export function formatDateKey(key, options = { month: "short", day: "numeric" }) {
	return new Date(`${key}T12:00:00Z`).toLocaleDateString("en-US", { ...options, timeZone: "UTC" });
}

// "Oct 1 – Oct 15, 2026", "Dec 20, 2025 – Jan 5, 2026", or "Oct 1, 2026" for one day.
export function formatDateKeyRange(fromKey, toKey) {
	if (fromKey === toKey) return formatDateKey(fromKey, LONG_DAY);
	const isSameYear = fromKey.slice(0, 4) === toKey.slice(0, 4);
	return `${formatDateKey(fromKey, isSameYear ? undefined : LONG_DAY)} – ${formatDateKey(toKey, LONG_DAY)}`;
}

// The key itself when it names a day that exists, else null, like for 2026-02-30.
export function readDateKey(value) {
	return typeof value === "string" && DATE_KEY.test(value) && shiftDateKey(value, 0) === value ? value : null;
}

// Days from one key to the other, both included.
export function countDateKeys(fromKey, toKey) {
	return Math.round((Date.parse(toKey) - Date.parse(fromKey)) / DAY_MS) + 1;
}
