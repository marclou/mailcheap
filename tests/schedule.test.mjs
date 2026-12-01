import assert from "node:assert/strict";
import { test } from "node:test";
import { atDay, getDayTimes, getScheduleProblem, getScheduleSuggestions, inTimeZone, readScheduleTime, tomorrowAt } from "../lib/schedule.js";
import { atWallTime } from "../lib/time-zone.js";

// A time as a clock in a time zone shows it, with Intl alone: "2027-03-14 09:00".
function onClock(date, timeZone) {
	const parts = Object.fromEntries(
		new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
			.formatToParts(date)
			.map(({ type, value }) => [type, value])
	);
	return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

// Tuesday, Oct 6, 2026, 11:30 UTC.
const NOW = Date.parse("2026-10-06T11:30:00Z");
const WEEKLY = [
	"2026-09-30T13:00:00Z", // Wed
	"2026-09-23T13:00:00Z", // Wed
	"2026-08-31T13:00:00Z", // Mon
	"2026-08-25T13:00:00Z", // Tue
	"2026-08-18T13:00:00Z", // Tue
];

function times(suggestions) {
	return suggestions.map(({ at }) => at.toISOString());
}

test("past send times come back as the next time that weekday and hour come around", () => {
	const suggestions = getScheduleSuggestions({ history: WEEKLY, now: NOW });
	assert.deepEqual(times(suggestions), [
		"2026-10-06T13:00:00.000Z",
		"2026-10-07T13:00:00.000Z",
		"2026-10-12T13:00:00.000Z",
	]);
	const lastIssue = suggestions.find(({ isLastIssue }) => isLastIssue);
	assert.equal(lastIssue.at.toISOString(), "2026-10-07T13:00:00.000Z");
	assert.equal(lastIssue.uses, 2);
	assert.equal(lastIssue.lastUsedAt.toISOString(), "2026-09-30T13:00:00.000Z");
});

test("send-now times round to the quarter hour", () => {
	const suggestions = getScheduleSuggestions({ history: ["2026-09-08T08:40:12Z", "2026-09-01T13:14:00Z"], now: NOW });
	assert.deepEqual(times(suggestions), ["2026-10-06T13:15:00.000Z", "2026-10-13T08:45:00.000Z"]);
});

test("a slot about to pass, or taken by another scheduled issue, moves a week on", () => {
	const soon = getScheduleSuggestions({ history: ["2026-09-29T11:35:00Z"], now: NOW });
	assert.deepEqual(times(soon), ["2026-10-13T11:30:00.000Z"]);

	const taken = getScheduleSuggestions({
		history: ["2026-09-30T13:00:00Z"],
		taken: ["2026-10-07T13:00:00Z"],
		now: NOW,
	});
	assert.deepEqual(times(taken), ["2026-10-14T13:00:00.000Z"]);
});

test("no history means no suggestions", () => {
	assert.deepEqual(getScheduleSuggestions({ history: [], now: NOW }), []);
	assert.deepEqual(getScheduleSuggestions({ history: [null, "not a date"], now: NOW }), []);
});

test("the last issue's time is suggested on its time zone's clock, after the clocks change too", () => {
	// Chicago leaves daylight saving time on Nov 1, 2026: 9 AM was 14:00 UTC before, and is 15:00 UTC after.
	const chicago = getScheduleSuggestions({ history: ["2026-10-27T14:00:00Z"], now: Date.parse("2026-11-02T12:00:00Z"), timeZone: "America/Chicago" });
	assert.deepEqual(times(chicago), ["2026-11-03T15:00:00.000Z"]);
	assert.equal(onClock(chicago[0].at, "America/Chicago"), "2026-11-03 09:00");
	// Sydney starts it on Oct 4, 2026: Wednesday 8 AM goes from 22:00 UTC the day before to 21:00.
	const sydney = getScheduleSuggestions({ history: ["2026-09-29T22:00:00Z"], now: Date.parse("2026-10-05T00:00:00Z"), timeZone: "Australia/Sydney" });
	assert.deepEqual([onClock(sydney[0].at, "Australia/Sydney"), sydney[0].at.toISOString()], ["2026-10-07 08:00", "2026-10-06T21:00:00.000Z"]);
	// The weekday is the time zone's too: Tuesday 11 PM in Los Angeles is Wednesday in UTC.
	const lateEvening = getScheduleSuggestions({ history: ["2026-10-28T06:00:00Z"], now: Date.parse("2026-11-02T12:00:00Z"), timeZone: "America/Los_Angeles" });
	assert.equal(onClock(lateEvening[0].at, "America/Los_Angeles"), "2026-11-03 23:00");
	// Kathmandu is 5:45 ahead: its quarter hours are UTC's.
	const kathmandu = getScheduleSuggestions({ history: ["2026-10-13T03:22:00Z"], now: Date.parse("2026-10-16T12:00:00Z"), timeZone: "Asia/Kathmandu" });
	assert.equal(onClock(kathmandu[0].at, "Asia/Kathmandu"), "2026-10-20 09:00");
});

test("the picker's times are every quarter hour on the time zone's clock, without the hour it skips", () => {
	const now = Date.parse("2026-11-10T12:00:00Z");
	const day = (key, timeZone) => getDayTimes({ key, value: atWallTime(key, 9 * 60, timeZone), timeZone, now });
	const hours = (times) => times.map(({ minutes }) => minutes / 60);

	assert.equal(day("2026-12-01", "America/Chicago").length, 96);
	// Mar 14, 2027: Chicago's clocks go from 1:59 AM to 3:00 AM.
	const spring = day("2027-03-14", "America/Chicago");
	assert.deepEqual([spring.length, hours(spring).slice(6, 9)], [92, [1.5, 1.75, 3]]);
	assert.equal(onClock(spring.find(({ minutes }) => minutes === 180).at, "America/Chicago"), "2027-03-14 03:00");
	// Nov 7, 2027: they go through 1 AM twice, and the picker has the first.
	const fall = day("2027-11-07", "America/Chicago");
	assert.equal(fall.length, 96);
	assert.equal(fall.find(({ minutes }) => minutes === 90).at.toISOString(), "2027-11-07T06:30:00.000Z");
	// Santiago skips midnight on Sep 5, 2027: the day starts at 1 AM.
	assert.equal(day("2027-09-05", "America/Santiago")[0].minutes, 60);
	// Lord Howe moves its clocks half an hour.
	assert.equal(day("2027-10-03", "Australia/Lord_Howe").length, 94);

	// Today: what's still ahead, five minutes from now at least. It's 6 AM in Chicago, 9 PM in Tokyo.
	assert.equal(day("2026-11-10", "America/Chicago")[0].minutes, 6 * 60 + 15);
	assert.equal(day("2026-11-10", "Asia/Tokyo")[0].minutes, 21 * 60 + 15);
	// A time off the quarter hours, as the API can schedule, shows among them.
	const offSlot = new Date("2026-12-01T15:07:00Z");
	assert.ok(getDayTimes({ key: "2026-12-01", value: offSlot, timeZone: "America/Chicago", now }).some(({ at }) => at === offSlot));
});

test("another day or another time zone keeps the time on the clock, or takes the first one still ahead", () => {
	const now = Date.parse("2026-11-10T12:00:00Z");
	const nineInDenver = atWallTime("2026-11-20", 9 * 60, "America/Denver");
	assert.equal(onClock(inTimeZone(nineInDenver, "America/Denver", "America/Chicago", now), "America/Chicago"), "2026-11-20 09:00");
	assert.equal(onClock(inTimeZone(nineInDenver, "America/Denver", "Asia/Kolkata", now), "Asia/Kolkata"), "2026-11-20 09:00");
	// Across Chicago's clock change, 9 AM stays 9 AM.
	assert.equal(onClock(atDay("2027-03-15", atWallTime("2027-03-12", 9 * 60, "America/Chicago"), "America/Chicago", now), "America/Chicago"), "2027-03-15 09:00");
	// 9 AM today is past in Paris at 1 PM, so the first quarter hour still ahead.
	const nineToday = atWallTime("2026-11-10", 9 * 60, "America/Chicago");
	assert.equal(onClock(inTimeZone(nineToday, "America/Chicago", "Europe/Paris", now), "Europe/Paris"), "2026-11-10 13:15");
	// 2:30 AM doesn't exist on the day Chicago's clocks skip it: 3:30 AM.
	const lateNight = atWallTime("2027-03-13", 150, "America/Chicago");
	assert.equal(onClock(atDay("2027-03-14", lateNight, "America/Chicago", now), "America/Chicago"), "2027-03-14 03:30");
	// Tomorrow is Tokyo's, a day ahead of UTC's in the evening.
	assert.equal(onClock(tomorrowAt(9 * 60, "Asia/Tokyo", Date.parse("2026-11-10T20:00:00Z")), "Asia/Tokyo"), "2026-11-12 09:00");
});

test("the API reads a time without an offset on its time zone's clock, and one with an offset as that moment", () => {
	assert.equal(readScheduleTime("2026-11-20T09:00", "America/Chicago").toISOString(), "2026-11-20T15:00:00.000Z");
	assert.equal(readScheduleTime("2026-11-20 09:00:30", "America/Chicago").toISOString(), "2026-11-20T15:00:30.000Z");
	assert.equal(readScheduleTime("2026-11-20T09:00").toISOString(), "2026-11-20T09:00:00.000Z", "UTC without a time zone, whatever the server's");
	assert.equal(readScheduleTime("2026-11-20", "Asia/Tokyo").toISOString(), "2026-11-19T15:00:00.000Z", "a date alone is its midnight");
	assert.equal(readScheduleTime("2026-11-20T09:00:00Z", "America/Chicago").toISOString(), "2026-11-20T09:00:00.000Z");
	assert.equal(readScheduleTime("2026-11-20T09:00:00-06:00", "Europe/Paris").toISOString(), "2026-11-20T15:00:00.000Z");
	assert.equal(onClock(readScheduleTime("2027-03-14T02:30", "America/Chicago"), "America/Chicago"), "2027-03-14 03:30", "past the hour the clocks skip");
	for (const value of ["2026-02-30T09:00", "2026-11-20T24:00", "2026-11-20T09:60", "tomorrow", ""]) {
		assert.equal(getScheduleProblem(readScheduleTime(value, "America/Chicago")), "Pick a date and time", value);
	}
});

test("a schedule must be in the future and within a year", () => {
	assert.equal(getScheduleProblem("2026-10-06T13:00:00Z", NOW), null);
	assert.equal(getScheduleProblem(new Date(NOW + 2 * 60 * 1000), NOW), null);
	assert.equal(getScheduleProblem(new Date(NOW + 30 * 1000), NOW), "Pick a time in the future");
	assert.equal(getScheduleProblem("2026-10-05T13:00:00Z", NOW), "Pick a time in the future");
	assert.equal(getScheduleProblem("2027-11-01T13:00:00Z", NOW), "Pick a time within a year");
	assert.equal(getScheduleProblem("tomorrow", NOW), "Pick a date and time");
	assert.equal(getScheduleProblem(undefined, NOW), "Pick a date and time");
});
