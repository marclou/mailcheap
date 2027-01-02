import { timeZoneLabel } from "./time-zone.js";

const numberFormat = new Intl.NumberFormat("en-US");
const compactFormat = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const usdFormat = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const usdCentsFormat = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 });
const WINDOWS = { "1 s": "a second", "1 m": "a minute", "1 h": "an hour", "1 d": "a day" };

export function formatNumber(value) {
	return numberFormat.format(value || 0);
}

// "$19", "$1,490"
export function formatUsd(value) {
	return usdFormat.format(value);
}

// "$0.95", "$15.83"
export function formatUsdCents(value) {
	return usdCentsFormat.format(value);
}

// "$39.00", "€36.39", "¥5,800" from Stripe's amounts: it counts most currencies in hundredths, these few in units and
// those in thousandths. null for a currency it can't name.
const ZERO_DECIMAL = new Set(["bif", "clp", "djf", "gnf", "jpy", "kmf", "krw", "mga", "pyg", "rwf", "ugx", "vnd", "vuv", "xaf", "xof", "xpf"]);
const THREE_DECIMAL = new Set(["bhd", "jod", "kwd", "omr", "tnd"]);

function getStripeDigits(code) {
	return ZERO_DECIMAL.has(code) ? 0 : THREE_DECIMAL.has(code) ? 3 : 2;
}

// 1900 usd -> 19, 5800 jpy -> 5800.
export function fromStripeAmount(amount, currency) {
	return amount / 10 ** getStripeDigits(String(currency ?? "").toLowerCase());
}

export function formatStripeAmount(amount, currency) {
	const code = String(currency ?? "").toLowerCase();
	if (!/^[a-z]{3}$/.test(code) || !Number.isFinite(amount)) return null;
	const digits = getStripeDigits(code);
	try {
		const format = new Intl.NumberFormat("en-US", {
			style: "currency",
			currency: code.toUpperCase(),
			minimumFractionDigits: digits,
			maximumFractionDigits: digits,
		});
		return format.format(amount / 10 ** digits);
	} catch {
		return null;
	}
}

// 0.0008 -> "0.08%"
export function formatPercent(rate) {
	return `${Number((rate * 100).toFixed(2))}%`;
}

// "1 contact", "2,239 contacts"
export function formatCount(value, noun) {
	return `${formatNumber(value)} ${noun}${value === 1 ? "" : "s"}`;
}

export function formatCompact(value) {
	return compactFormat.format(value || 0);
}

// A rate limit's window, in Upstash's format: "1 h" -> "an hour".
export function formatWindow(value) {
	return WINDOWS[value] ?? value;
}

// The format helpers return null for a missing value; pages show it with TextEmpty.
export function formatRate(part, total, digits = 1) {
	const value = Number(part);
	if (!total || part === undefined || part === null || !Number.isFinite(value)) return null;
	return `${((value / total) * 100).toFixed(digits)}%`;
}

// "One idea a week" -> "One idea a week."; "Who's in?" stays as it is, and so does a question in Greek, which ends in ";".
export function formatSentence(text) {
	const sentence = String(text ?? "").replace(/\s+/g, " ").trim();
	return !sentence || /[.!?…;\u037e]["'”’)]*$/.test(sentence) ? sentence : `${sentence}.`;
}

// "+1,204", "−32", "0"
export function formatSigned(value) {
	const sign = value > 0 ? "+" : value < 0 ? "−" : "";
	return `${sign}${formatNumber(Math.abs(value))}`;
}

// "+8%" for a count; for a rate, the difference between the two rates: 41.8% then 39.1% is "−2.7%".
export function formatChange(value, { digits = 0 } = {}) {
	if (value === null || value === undefined || !Number.isFinite(value)) return null;
	const rounded = Number(value.toFixed(digits));
	const sign = rounded > 0 ? "+" : rounded < 0 ? "−" : "";
	return `${sign}${Math.abs(rounded).toFixed(digits)}%`;
}

// The difference between two rates, in percent like the overview's changes: 0.042 -> "+4.2%", -0.004 -> "−0.4%".
export function formatRateChange(delta, digits = 1) {
	return typeof delta === "number" ? formatChange(delta * 100, { digits }) : null;
}

// "Tue 9 AM", or "Tue 9:30 AM" in a timezone with a half-hour offset.
export function formatWeekdayHour(value, timeZone) {
	const date = new Date(value);
	const weekday = date.toLocaleDateString("en-US", { weekday: "short", timeZone });
	const minutes = Number(new Intl.DateTimeFormat("en-US", { minute: "numeric", timeZone }).format(date));
	const time = date.toLocaleTimeString("en-US", { hour: "numeric", ...(minutes && { minute: "2-digit" }), timeZone });
	return `${weekday} ${time}`;
}

// "2 PM" for 14.
export function formatHour(hour) {
	return new Date(Date.UTC(2000, 0, 1, hour)).toLocaleTimeString("en-US", { hour: "numeric", timeZone: "UTC" });
}

export function currentYear() {
	return new Date().getFullYear();
}

// "Oct 7, 2026", in timeZone when it's given.
export function formatDate(value, timeZone) {
	if (!value) return null;
	return new Date(value).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone });
}

// "Oct 7, 2026, 4:00 PM" in the given timezone, for server-rendered pages.
export function formatDateTime(value, timeZone) {
	if (!value) return null;
	return new Date(value).toLocaleString("en-US", {
		month: "short",
		day: "numeric",
		year: "numeric",
		hour: "numeric",
		minute: "2-digit",
		timeZone,
	});
}

// "Wed, Oct 7, 4:00 PM" in timeZone, else the browser's; on the server it would be UTC.
export function formatSendTime(value, timeZone) {
	return new Date(value).toLocaleString("en-US", {
		weekday: "short",
		month: "short",
		day: "numeric",
		hour: "numeric",
		minute: "2-digit",
		...(timeZone && { timeZone }),
	});
}

// "Wed, Oct 7, 4:00 PM GMT-6": a scheduled send's time with its offset on that day, in timeZone, else the browser's.
export function formatScheduledTime(value, timeZone) {
	return `${formatSendTime(value, timeZone)} ${timeZoneLabel(timeZone || undefined, new Date(value))}`;
}

export function formatRelative(value, now = Date.now()) {
	if (!value) return null;
	const seconds = Math.round((now - new Date(value).getTime()) / 1000);
	if (seconds < 60) return "just now";
	const units = [
		["year", 31536000],
		["month", 2592000],
		["day", 86400],
		["hour", 3600],
		["minute", 60],
	];
	const [unit, size] = units.find(([, size]) => seconds >= size);
	const amount = Math.floor(seconds / size);
	return `${amount} ${unit}${amount === 1 ? "" : "s"} ago`;
}

// For a narrow list: "now", "5m", "3h", "6d", then the date, "Oct 7", with its year once it's another one's.
export function formatRelativeShort(value, now = Date.now()) {
	if (!value) return null;
	const date = new Date(value);
	const minutes = Math.floor((now - date.getTime()) / 60_000);
	if (minutes < 1) return "now";
	if (minutes < 60) return `${minutes}m`;
	if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`;
	if (minutes < 7 * 24 * 60) return `${Math.floor(minutes / (24 * 60))}d`;
	const isThisYear = date.getFullYear() === new Date(now).getFullYear();
	return date.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(!isThisYear && { year: "numeric" }) });
}
