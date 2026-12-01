import { DEFAULT_TIME_ZONE, atWallTime, fromZonedParts, minutesIn, readDateKey, shiftDateKey, toDateKey, weekdayOfKey, zonedParts } from "./time-zone.js";

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const SLOT_MINUTES = 15;
const SLOT_MS = SLOT_MINUTES * MINUTE_MS;
const MIN_LEAD_MS = MINUTE_MS;
const MAX_AHEAD_MS = 365 * DAY_MS;
// The first time the picker offers leaves a moment to press Schedule, more than getScheduleProblem's minute.
const PICKER_LEAD_MS = 5 * MINUTE_MS;
// Suggestions leave time to look the issue over before it goes out.
const SUGGESTION_LEAD_MS = 10 * MINUTE_MS;
// Another issue of the newsletter going out this close takes the slot, so the suggestion moves a week on.
const TAKEN_WINDOW_MS = 12 * 60 * MINUTE_MS;
const MAX_SUGGESTIONS = 3;
// A date and a time without an offset: 2026-10-20T09:00, with seconds or not, or a date alone.
const LOCAL_TIME = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?$/;

export function getScheduleProblem(value, now = Date.now()) {
	const time = new Date(value ?? NaN).getTime();
	if (!Number.isFinite(time)) return "Pick a date and time";
	if (time < now + MIN_LEAD_MS) return "Pick a time in the future";
	if (time > now + MAX_AHEAD_MS) return "Pick a time within a year";
	return null;
}

// scheduledAt as the API takes it: a moment with its offset, like 2026-10-20T09:00:00Z, or a time without one, read on
// timeZone's clock. An invalid date for a time that doesn't exist, like 25:00 or February 30.
export function readScheduleTime(value, timeZone = DEFAULT_TIME_ZONE) {
	const match = LOCAL_TIME.exec(String(value ?? "").trim());
	if (!match) return new Date(value);
	const [year, month, day] = match[1].split("-").map(Number);
	const [hour, minute, second] = match.slice(2, 5).map((part) => Number(part ?? 0));
	if (!readDateKey(match[1]) || hour > 23 || minute > 59 || second > 59) return new Date(NaN);
	return fromZonedParts({ year, month, day, hour, minute, second }, timeZone);
}

// Past sends become upcoming dates: the same weekday and time on the clock of the time zone it's scheduled in, the next
// time it comes around, so an issue that went out at 9 AM is suggested at 9 AM after the clocks change too.
// history is newest first; the first slot is the last issue's.
export function getScheduleSuggestions({ history = [], taken = [], now = Date.now(), timeZone = DEFAULT_TIME_ZONE } = {}) {
	const takenTimes = taken.map(toTime).filter(Number.isFinite);
	const slots = [];
	for (const time of history.map(toTime).filter(Number.isFinite)) {
		const rounded = new Date(Math.round(time / SLOT_MS) * SLOT_MS);
		const weekday = weekdayOfKey(toDateKey(rounded, timeZone));
		const minutes = minutesIn(rounded, timeZone);
		const slot = slots.find((existing) => existing.weekday === weekday && existing.minutes === minutes);
		if (slot) slot.uses += 1;
		else slots.push({ weekday, minutes, uses: 1, lastUsedAt: new Date(time), isLastIssue: slots.length === 0 });
	}

	return slots
		.slice(0, MAX_SUGGESTIONS)
		.map(({ weekday, minutes, ...slot }) => ({ ...slot, at: nextFreeTime({ weekday, minutes }, now, takenTimes, timeZone) }))
		.sort((a, b) => a.at - b.at);
}

// The picker's times for a day on timeZone's clock: every quarter hour still ahead, and the selected time when it's off
// them. The hour the clocks skip as daylight saving time starts has none, and the one they go through twice as it ends
// has its first.
export function getDayTimes({ key, value, timeZone, now = Date.now() }) {
	const earliest = now + PICKER_LEAD_MS;
	const times = [];
	for (let minutes = 0; minutes < 24 * 60; minutes += SLOT_MINUTES) {
		const at = atWallTime(key, minutes, timeZone);
		if (at.getTime() >= earliest && isOnClock(at, key, minutes, timeZone)) times.push({ minutes, at });
	}
	const selected = minutesIn(value, timeZone);
	const isOffSlot = toDateKey(value, timeZone) === key && !times.some(({ minutes }) => minutes === selected);
	if (isOffSlot && value.getTime() >= earliest) times.push({ minutes: selected, at: value });
	return times.sort((a, b) => a.minutes - b.minutes);
}

// The same time on another day, or that day's first time still ahead.
export function atDay(key, value, timeZone, now = Date.now()) {
	return atDayTime(key, minutesIn(value, timeZone), timeZone, now);
}

// The same day and time on another time zone's clock, or that day's first time still ahead there.
export function inTimeZone(value, from, to, now = Date.now()) {
	return atDayTime(toDateKey(value, from), minutesIn(value, from), to, now);
}

export function tomorrowAt(minutes, timeZone, now = Date.now()) {
	return atWallTime(shiftDateKey(toDateKey(new Date(now), timeZone), 1), minutes, timeZone);
}

function atDayTime(key, minutes, timeZone, now) {
	const earliest = now + PICKER_LEAD_MS;
	const sameTime = atWallTime(key, minutes, timeZone);
	if (sameTime.getTime() >= earliest) return sameTime;
	return new Date(Math.ceil(earliest / SLOT_MS) * SLOT_MS);
}

function isOnClock(at, key, minutes, timeZone) {
	const { hour, minute } = zonedParts(at, timeZone);
	return hour * 60 + minute === minutes && toDateKey(at, timeZone) === key;
}

function toTime(value) {
	return value ? new Date(value).getTime() : NaN;
}

function nextFreeTime({ weekday, minutes }, now, takenTimes, timeZone) {
	const earliest = now + SUGGESTION_LEAD_MS;
	const today = toDateKey(new Date(earliest), timeZone);
	let key = shiftDateKey(today, (weekday - weekdayOfKey(today) + 7) % 7);
	let at = atWallTime(key, minutes, timeZone);
	const isTaken = () => takenTimes.some((taken) => Math.abs(taken - at.getTime()) < TAKEN_WINDOW_MS);
	while (at.getTime() < earliest || isTaken()) {
		key = shiftDateKey(key, 7);
		at = atWallTime(key, minutes, timeZone);
	}
	return at;
}
