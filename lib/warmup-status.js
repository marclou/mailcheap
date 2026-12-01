import { BACKOFF, FIRST_SEND } from "./config.js";
import { formatCount, formatNumber } from "./format.js";
import { formatPaceTime, getGmailDays } from "./send-spread.js";

const HOUR_MS = 60 * 60 * 1000;

// Why each section of the pace notice (components/NoticeWarmup.jsx) is there, and when it stops. Its link says more.
export const STEPS_WHY =
	"A part of your new contacts gets it first, to check the addresses work and the readers want it: it protects your sender reputation. It's only the first time: your next issues go to them at once.";
export const GMAIL_WHY = "Gmail trusts a domain more as its volume grows steadily, so MailCheap paces its Gmail readers: each good day lets the next send twice as many.";
export const BACKOFF_WHY = `Waiting protects your reputation with Gmail. Resuming earlier still waits for those ${BACKOFF.hours} hours.`;

// Steps are capped (FIRST_SEND), so on a large list the first one is a fraction of a percent.
function formatShare(part, total) {
	const percent = (part / total) * 100;
	if (percent >= 1) return `${Math.round(percent)}%`;
	return percent < 0.1 ? "under 0.1%" : `${Number(percent.toFixed(1))}%`;
}

// A first send's steps (lib/first-send.js) as the notice lists them: how many each sends, its share of the new
// contacts, and when. step: how many went out; nextAt: when the next one's check runs. A first step of 0: the new
// contacts the account's other sends reached this week are its first, and a check reads them before this one's go.
export function getStepItems(steps, { step = 0, nextAt = null, now = Date.now() } = {}) {
	const total = steps.reduce((sum, size) => sum + size, 0);
	const wait = formatCount(FIRST_SEND.waitMinutes, "minute");
	return steps.map((size, index) => {
		const count = formatNumber(size);
		const when =
			index === step && nextAt
				? `in about ${formatPaceTime(Math.max(0, new Date(nextAt).getTime() - now) / HOUR_MS)}`
				: `${wait} ${index === 1 ? "later" : "after that"}`;
		const text =
			index === 0
				? size === 0
					? "A look at the new contacts your other sends reached this week"
					: `${count} first (${formatShare(size, total)})`
				: index === steps.length - 1
					? `${index === 1 && steps[0] === 0 ? "All" : "The other"} ${count}, ${when}`
					: `${count} ${index === 1 && steps[0] === 0 ? "first" : "more"} (${formatShare(size, total)}), ${when}`;
		return { text, state: index < step ? "done" : index === step ? "current" : "next" };
	});
}

function formatIn(hours) {
	return hours >= 48 ? `in ${formatPaceTime(hours)}` : `in about ${formatPaceTime(hours)}`;
}

// A send's Gmail readers its domain's pace sends later, once it's going out (lib/sending.js markSendAfter): how many,
// and when the first of them goes.
export function getGmailLaterTrack({ domain = null, later, laterAt, now = Date.now() }) {
	const hours = Math.max(0, new Date(laterAt).getTime() - now) / HOUR_MS;
	return {
		label: domain ?? "This newsletter's domain",
		domain,
		day: 1,
		days: 2,
		isStepped: true,
		now: `The other ${formatNumber(later)} Gmail readers get it ${formatIn(hours)}.`,
		next: null,
	};
}

// How a send's Gmail readers share out over the days of its domain's pace (lib/send-spread.js), as a track of the notice:
// how many get it today and how many later. null when they all get it today.
export function getGmailTrack(sender, gmailEmails) {
	const counts = getGmailDays(sender, gmailEmails)?.days;
	if (!counts) return null;
	const [first, ...later] = counts;
	const rest = later.reduce((sum, count) => sum + count, 0);
	const track = {
		label: sender.domain ?? "This newsletter's domain",
		domain: sender.domain,
		day: first > 0 ? 1 : 0,
		days: counts.length,
		isStepped: true,
	};
	const then = later.length > 1 ? `over the next ${formatCount(later.length, "day")}` : "tomorrow";
	if (sender.waitMs > 0) {
		const hours = formatCount(Math.ceil(sender.waitMs / HOUR_MS), "hour");
		const days = counts.filter((count) => count > 0).length;
		return { ...track, now: `Gmail gets it again in ${hours}.`, next: days > 1 ? `your ${formatNumber(gmailEmails)} Gmail readers over ${formatCount(days, "day")}.` : null };
	}
	if (first === 0) return { ...track, now: `Your ${formatNumber(rest)} Gmail readers get it ${then}.`, next: null };
	return { ...track, now: `${formatNumber(first)} of your ${formatNumber(gmailEmails)} Gmail readers today.`, next: `the other ${formatNumber(rest)} ${then}.` };
}
