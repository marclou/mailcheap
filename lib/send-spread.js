import { BACKOFF, GMAIL_WARMUP, isCloud } from "./config.js";
import { formatCount } from "./format.js";

// A send goes out in batches of this many, one QStash job each.
export const SEND_BATCH_SIZE = 50;

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
// A batch due this soon goes at once.
const SKEW_MS = 60 * 1000;

// A domain's Gmail days start at its day start, minutes after 00:00 UTC (lib/sender-warmup.js): the time of day the send
// that set it started, so each day's Gmail readers get it at the time its owner sent it. Its hours start with them.
function startOf(time, unitMs, dayStart = 0) {
	const offset = dayStart * MINUTE_MS;
	return Math.floor((time - offset) / unitMs) * unitMs + offset;
}

export function getDayStart(time, dayStart = 0) {
	return new Date(startOf(new Date(time).getTime(), DAY_MS, dayStart));
}

export function getHourStart(time, dayStart = 0) {
	return new Date(startOf(new Date(time).getTime(), HOUR_MS, dayStart));
}

// The day start a send starting at this time sets: its minute of the UTC day.
export function getMinuteOfDay(time) {
	return Math.floor((new Date(time).getTime() % DAY_MS) / MINUTE_MS);
}

// When a domain's Gmail day starts again after a back-off ends (resumeAt): then, within the first
// GMAIL_WARMUP.restartHours of its day, else at the next day's start.
export function getBackoffRestart(resumeAt, dayStart = 0) {
	const at = new Date(resumeAt).getTime();
	const day = startOf(at, DAY_MS, dayStart);
	return new Date(at < day + GMAIL_WARMUP.restartHours * HOUR_MS ? at : day + DAY_MS);
}

// A day's Gmail emails after a best day of `best`, never under floor: twice the best up to GMAIL_WARMUP.fastUntil, then
// half again as many, so a better day never lowers the next one.
function grow(best, floor) {
	const fast = Math.min(best, GMAIL_WARMUP.fastUntil) * GMAIL_WARMUP.growth;
	return Math.max(floor, Math.floor(Math.max(fast, best * GMAIL_WARMUP.slowGrowth)));
}

// What a domain's Gmail day starts again from after a day the inbox answered badly: half of what it sent.
export function getRestartCap(sent) {
	return Math.max(BACKOFF.minFirstDay, Math.ceil(sent / 2));
}

// A sending domain's Gmail emails today, from its days since it last started (again), oldest first and today excluded:
// { sent, isBad }. A bad day isn't a best day, and the next starts again from half of what it sent. floor: where it
// started, an admin's start or a back-off's. { cap, best, floor }: today's, and what the days after grow from.
export function getGmailDayCap(days = [], { floor = GMAIL_WARMUP.firstDay } = {}) {
	let from = floor;
	let best = 0;
	for (const { sent, isBad } of days) {
		if (isBad) {
			from = getRestartCap(sent);
			best = 0;
		} else {
			best = Math.max(best, sent);
		}
	}
	return { cap: grow(best, from), best, floor: from };
}

export function getHourCap(dayCap) {
	return Math.max(GMAIL_WARMUP.minHourly, Math.floor(dayCap * GMAIL_WARMUP.hourlyShare));
}

// A sending domain's Gmail pace now (lib/sender-warmup.js getSenderVolumes): its day's cap and what later days grow from,
// what it sent today and this hour, what the account's other sends from it have queued, which goes first, when it may
// send again after a back-off or a bad day (resumeAt), from which day cap is its first, and when its days start
// (dayStart). null on a self-hosted server, which sends at full speed.
export function getSenderPace(
	{
		cap = GMAIL_WARMUP.firstDay,
		best = 0,
		floor = GMAIL_WARMUP.firstDay,
		sentToday = 0,
		sentThisHour = 0,
		inFlight = 0,
		resumeAt = null,
		dayStart = 0,
		domain = null,
	} = {},
	{ now = new Date(), env = process.env } = {}
) {
	if (!isCloud(env)) return null;
	const at = now.getTime();
	const waitMs = resumeAt ? Math.max(0, new Date(resumeAt).getTime() - at) : 0;
	return { cap, best, floor, sentToday, sentThisHour, inFlight, waitMs, at, dayStart, domain };
}

// When each next Gmail email of the domain may go, in ms from pace.at: each hour at most its share of the day, spread
// evenly over it, until the day's cap, then the next days from their start, each twice the best before it, as if each
// went out well.
function* emailTimes(pace) {
	const from = pace.at + pace.waitMs;
	const offset = pace.dayStart ?? 0;
	let dayStart = startOf(from, DAY_MS, offset);
	let hourStart = startOf(from, HOUR_MS, offset);
	let sentDay = dayStart === startOf(pace.at, DAY_MS, offset) ? pace.sentToday : 0;
	let sentHour = hourStart === startOf(pace.at, HOUR_MS, offset) ? pace.sentThisHour : 0;
	let { cap, best } = pace;
	const { floor } = pace;
	let cursor = from;
	for (;;) {
		const hourCap = getHourCap(cap);
		const spacing = HOUR_MS / hourCap;
		const time = Math.max(cursor, hourStart + sentHour * spacing);
		if (sentHour < hourCap && sentDay < cap && time < hourStart + HOUR_MS) {
			yield time - pace.at;
			cursor = time + spacing;
			sentHour++;
			sentDay++;
			continue;
		}
		hourStart += HOUR_MS;
		sentHour = 0;
		if (sentDay >= cap || hourStart >= dayStart + DAY_MS) {
			best = Math.max(best, sentDay);
			cap = grow(best, floor);
			dayStart += DAY_MS;
			sentDay = 0;
			hourStart = Math.max(hourStart, dayStart);
		}
		cursor = Math.max(cursor, hourStart);
	}
}

// When the Gmail email after a send's first `emails` Gmail ones may go, in ms from now: after the account's other sends
// from the domain.
export function getSenderMs(pace, emails) {
	if (!pace) return 0;
	const target = pace.inFlight + emails;
	let index = 0;
	for (const ms of emailTimes(pace)) {
		if (index++ === target) return Math.max(0, ms);
	}
	return 0;
}

// When each batch of a send's Gmail readers may start, in Unix seconds: null for right away.
export function getGmailBatchStarts(count, pace) {
	if (!pace) return Array.from({ length: count }, () => null);
	const times = emailTimes(pace);
	for (let index = 0; index < pace.inFlight; index++) times.next();
	return Array.from({ length: count }, () => {
		const first = times.next().value;
		for (let index = 1; index < SEND_BATCH_SIZE; index++) times.next();
		return first > SKEW_MS ? Math.floor((pace.at + first) / 1000) : null;
	});
}

// Where a Gmail email waiting to go out stands in its domain's line: the contacts who read the newsletter first
// (isReader, lib/cleanup.js), then the others the account emailed, then new contacts, whose first email it is, and
// last-chance emails last.
function getLineTier({ kind, firstSend, isReader }) {
	if (kind === "last-chance") return 3;
	if (firstSend) return 2;
	return isReader ? 0 : 1;
}

// The Gmail emails the account's sends going out from a domain have waiting, in the order they go (lib/sending.js
// publishGmailLine): by tier, and within one, first come first served: those already in line in their order, at the
// time they had (at, in ms, 0 for at once), then the ones joining it (at null), each send's in its own order (index),
// the send that started first (sendIndex) first.
export function sortGmailLine(emails) {
	const joinedAt = ({ at }) => at ?? Infinity;
	return emails.toSorted(
		(a, b) => getLineTier(a) - getLineTier(b) || joinedAt(a) - joinedAt(b) || a.sendIndex - b.sendIndex || a.index - b.index
	);
}

// How a send's Gmail readers share out over the days, for the dashboard: [today, tomorrow, …], after the account's other
// sends from the domain, and when the last of them goes, in ms. null days when they all go today without a wait.
export function getGmailDays(pace, gmailEmails) {
	if (!pace || !(gmailEmails > 0)) return null;
	const offset = pace.dayStart ?? 0;
	const today = startOf(pace.at, DAY_MS, offset);
	const counts = [];
	let index = 0;
	let lastMs = 0;
	for (const ms of emailTimes(pace)) {
		if (index++ < pace.inFlight) continue;
		const day = Math.floor((startOf(pace.at + ms, DAY_MS, offset) - today) / DAY_MS);
		while (counts.length <= day) counts.push(0);
		counts[day]++;
		lastMs = ms;
		if (index >= pace.inFlight + gmailEmails) break;
	}
	return { days: counts.length > 1 || counts[0] === 0 || pace.waitMs > 0 ? counts : null, lastMs };
}

// What the dashboard needs to tell how a send goes out: the pace of the domain its newsletter sends from. null on a
// self-hosted server, which sends at full speed. sender: from getSenderVolumes (lib/sender-warmup.js).
export function getPace({ sender = null, now = new Date(), env = process.env } = {}) {
	if (!isCloud(env)) return null;
	return { sender: sender && getSenderPace(sender, { now, env }) };
}

// A wait as the dashboard says it: minutes under an hour, hours under two days, then days.
export function formatPaceTime(hours) {
	if (hours < 1) return formatCount(Math.max(1, Math.round(hours * 60)), "minute");
	return hours >= 48 ? `about ${formatCount(Math.round(hours / 24), "day")}` : formatCount(Math.round(hours), "hour");
}
