import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import PickerSendTime from "../components/PickerSendTime.jsx";
import PickerTimeZone from "../components/PickerTimeZone.jsx";
import { formatScheduledTime } from "../lib/format.js";
import { fromZonedParts, isSameTimeZone, readTimeZone } from "../lib/time-zone.js";
import { getTimeZonePlace, listTimeZones, searchTimeZones, toTimeZoneOption } from "../lib/time-zone-list.js";

// A send is scheduled on a time zone's clock, the one its sender picks, which can be another than their browser's: the
// send step shows it with its offset and finds another by its city, its name, its country or its offset.

test("a time on a clock is one moment, past the hour the clocks skip and the first of the hour they go through twice", () => {
	const at = (parts, timeZone) => fromZonedParts(parts, timeZone).toISOString();
	assert.equal(at({ year: 2026, month: 11, day: 20, hour: 9 }, "America/Chicago"), "2026-11-20T15:00:00.000Z");
	assert.equal(at({ year: 2026, month: 7, day: 20, hour: 9 }, "America/Chicago"), "2026-07-20T14:00:00.000Z");
	assert.equal(at({ year: 2027, month: 3, day: 14, hour: 2, minute: 30 }, "America/Chicago"), "2027-03-14T08:30:00.000Z", "3:30 AM");
	assert.equal(at({ year: 2027, month: 11, day: 7, hour: 1, minute: 30 }, "America/Chicago"), "2027-11-07T06:30:00.000Z", "1:30 AM the first time");
	assert.equal(at({ year: 2026, month: 11, day: 20, hour: 9 }, "Asia/Kathmandu"), "2026-11-20T03:15:00.000Z");
	assert.equal(at({ year: 2026, month: 11, day: 20, hour: 9 }, "Pacific/Chatham"), "2026-11-19T19:15:00.000Z");
	assert.equal(at({ year: 2026, month: 11, day: 20, hour: 9 }, "UTC"), "2026-11-20T09:00:00.000Z");
});

test("a time zone is a place's IANA name: an offset, which follows no clock change, or a name no browser knows isn't one", () => {
	assert.equal(readTimeZone("America/Chicago"), "America/Chicago");
	assert.equal(readTimeZone("america/chicago"), "America/Chicago");
	assert.equal(readTimeZone("US/Central"), "America/Chicago");
	assert.ok(isSameTimeZone("Asia/Kolkata", "Asia/Calcutta"), "renamed, the same clock");
	assert.ok(!isSameTimeZone("America/Chicago", "America/Mexico_City"));
	for (const value of ["-06:00", "+05:30", "−0600", "Mars/Olympus", "", " America/Chicago", null, "x".repeat(65)]) {
		assert.equal(readTimeZone(value), null, String(value));
	}
});

test("each time zone shows by its place, renamed ones by today's names, with its offset on the day it goes out", () => {
	assert.equal(getTimeZonePlace("America/Chicago"), "Chicago");
	assert.equal(getTimeZonePlace("America/Indiana/Knox"), "Knox, Indiana");
	assert.equal(getTimeZonePlace("Asia/Calcutta"), "Kolkata");
	assert.equal(getTimeZonePlace("Europe/Kiev"), "Kyiv");
	assert.equal(getTimeZonePlace("UTC"), "UTC");
	assert.equal(getTimeZonePlace("Etc/GMT+6"), null);
	assert.equal(toTimeZoneOption("Etc/GMT+6").title, "GMT-6", "a zone without a place shows its offset");

	const winter = toTimeZoneOption("America/Chicago", new Date("2026-12-01T15:00:00Z"));
	const summer = toTimeZoneOption("America/Chicago", new Date("2027-07-01T15:00:00Z"));
	assert.deepEqual([winter.title, winter.name, winter.offset, summer.offset], ["Chicago", "Central Time", "GMT-6", "GMT-5"]);
	assert.equal(toTimeZoneOption("Asia/Kolkata").offset, "GMT+5:30");
	assert.equal(toTimeZoneOption("Nowhere/Land").id, "UTC");
});

test("the list has every time zone and UTC, west to east, and a search finds them by city, name, country, abbreviation or offset", () => {
	const winter = new Date("2026-12-01T15:00:00Z");
	const list = listTimeZones(winter, winter);
	assert.ok(list.length > 300);
	assert.equal(new Set(list.map(({ id }) => id)).size, list.length, "each once");
	assert.ok(list.some(({ id }) => id === "UTC"));
	assert.ok(list.every((option, index) => index === 0 || list[index - 1].minutes <= option.minutes));
	const find = (query) => searchTimeZones(list, query).map(({ title }) => title);

	assert.equal(find("chicago")[0], "Chicago");
	assert.equal(find("new york")[0], "New York");
	assert.equal(find("SÃO PAULO")[0], "Sao Paulo", "without accents or case");
	assert.equal(find("kolkata")[0], "Kolkata");
	assert.equal(find("calcutta")[0], "Kolkata", "by its former name");
	assert.ok(find("india").indexOf("Kolkata") < find("india").indexOf("Indianapolis"), "India Standard Time first");
	assert.ok(find("france").includes("Paris"));
	assert.ok(find("central").includes("Chicago"));
	assert.ok(find("cst").includes("Chicago"), "its winter abbreviation");
	assert.ok(find("cdt").includes("Chicago"), "and its summer one");
	assert.ok(find("gmt-6").includes("Chicago"));
	assert.ok(find("-06:00").includes("Mexico City"));
	assert.ok(find("utc+5:30").includes("Kolkata"));
	assert.ok(!find("+1").includes("Auckland"), "an offset matches exactly: +1 isn't +13");
	assert.equal(find("utc")[0], "UTC");
	assert.deepEqual(find("atlantis"), []);
	assert.equal(searchTimeZones(list, "  ").length, list.length);

	// In March, Chicago's clock is an hour ahead of December's: an offset finds it by either.
	const march = listTimeZones(new Date("2027-03-20T15:00:00Z"), winter);
	const chicago = march.find(({ id }) => id === "America/Chicago");
	assert.equal(chicago.offset, "GMT-5");
	assert.ok(searchTimeZones(march, "gmt-6").includes(chicago) && searchTimeZones(march, "gmt-5").includes(chicago));
});

test("the time zone button names the place and its offset on the day it goes out", () => {
	const render = (value, at) => renderToStaticMarkup(createElement(PickerTimeZone, { value, at: new Date(at), browserZone: "Europe/Paris", onChange() {} }));
	assert.match(render("America/Chicago", "2027-07-01T15:00:00Z"), /<span class="sr-only">Time zone: <\/span>Chicago<\/span><span[^>]*>GMT-5<\/span>/);
	assert.match(render("America/Chicago", "2026-12-01T15:00:00Z"), />GMT-6</);
	assert.doesNotMatch(render("UTC", "2026-12-01T15:00:00Z"), />UTC<\/span><span[^>]*>UTC</, "UTC once");
});

test("the day's times are on the time zone's clock, whatever the browser's, without the hour it skips", () => {
	const render = (value, timeZone) => renderToStaticMarkup(createElement(PickerSendTime, { value: new Date(value), timeZone, onChange() {} }));
	const selected = (html) => /aria-checked="true"[^>]*>([^<]+)</.exec(html)?.[1];
	assert.equal(selected(render("2027-07-01T15:00:00Z", "America/Chicago")), "10:00 AM");
	assert.equal(selected(render("2027-07-01T15:00:00Z", "Asia/Tokyo")), "12:00 AM");
	const springForward = render("2027-03-14T15:00:00Z", "America/Chicago");
	assert.match(springForward, />1:45 AM</);
	assert.doesNotMatch(springForward, />2:(00|15|30|45) AM</);
	assert.match(springForward, />3:00 AM</);
});

test("a scheduled time shows on its time zone's clock with its offset that day", () => {
	assert.equal(formatScheduledTime("2026-11-20T15:00:00Z", "America/Chicago"), "Fri, Nov 20, 9:00 AM GMT-6");
	assert.equal(formatScheduledTime("2027-07-02T14:00:00Z", "America/Chicago"), "Fri, Jul 2, 9:00 AM GMT-5");
	assert.equal(formatScheduledTime("2026-11-20T03:30:00Z", "Asia/Kolkata"), "Fri, Nov 20, 9:00 AM GMT+5:30");
	assert.equal(formatScheduledTime("2026-11-20T09:00:00Z", "UTC"), "Fri, Nov 20, 9:00 AM UTC");
});
