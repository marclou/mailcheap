import { LIMITS } from "./config.js";

// What a send is judged on, in this order at each level: a count out of sent, and its keys in LIMITS. A level without a
// metric's keys never stops a send over it.
const METRICS = [
	{ metric: "bounce", name: "bounce rate", count: "bounced", rate: "bounceRate", min: "minBounces", plural: "bounces" },
	{ metric: "complaint", name: "complaint rate", count: "complained", rate: "complaintRate", min: "minComplaints", plural: "complaints" },
	{ metric: "refusal", name: "refusal rate", count: "refused", rate: "refusalRate", min: "minRefusals", plural: "refusals" },
	{ metric: "unsubscribe", name: "unsubscribe rate", count: "unsubscribed", rate: "unsubscribeRate", min: "minUnsubscribes", plural: "unsubscribes" },
];

function findMetric(metric) {
	return METRICS.find((item) => item.metric === metric);
}

export function formatRate(value) {
	return `${(value * 100).toFixed(2)}%`;
}

// "bounce rate", "refusal rate"
export function getRateName(metric) {
	return findMetric(metric).name;
}

// Of a metric's count, those from contacts who signed up through a form in the last days (LIMITS.signupDays), which a
// script can fill in with any address: complaints from any email, and bounces of welcome and confirmation emails.
const FROM_SIGNUPS = { complaint: "signupComplained", bounce: "signupBounced" };

// The level bounces, complaints, refusals and unsubscribes out of sent reach (LIMITS in lib/config.js), block before hold before pause,
// then in METRICS' order: { level, metric, rate, limit }, or null under all of them. A level needs its rate passed and its
// minimum count reached. block stops the account, hold waits for an admin's look, pause for its owner. Those from form
// signups (FROM_SIGNUPS) only pause: past the block level with them, it's a pause, isFromSignups.
export function judgeRates(counts = {}) {
	const sent = counts.sent ?? 0;
	if (sent === 0) return null;
	const isOver = (level, { rate, min }, value) =>
		LIMITS[level][rate] !== undefined && value >= LIMITS[level][min] && value / sent > LIMITS[level][rate];
	const toLevel = (level, { metric, rate }, value) => ({ level, metric, rate: value / sent, limit: LIMITS[level][rate] });
	let fromSignups = null;
	for (const level of ["block", "hold", "pause"]) {
		if (level === "pause" && fromSignups) return fromSignups;
		for (const item of METRICS) {
			const total = counts[item.count] ?? 0;
			const excused = level === "block" ? Math.min(total, counts[FROM_SIGNUPS[item.metric]] ?? 0) : 0;
			if (isOver(level, item, total - excused)) return toLevel(level, item, total - excused);
			if (excused > 0 && !fromSignups && isOver(level, item, total)) fromSignups = { ...toLevel(level, item, total), level: "pause", isFromSignups: true };
		}
	}
	return null;
}

// "Bounce rate of 3.00% on this campaign (limit 2.50%)"
export function describeRate({ metric, rate, limit }, where) {
	const name = getRateName(metric);
	return `${name[0].toUpperCase()}${name.slice(1)} of ${formatRate(rate)}${where ? ` ${where}` : ""} (limit ${formatRate(limit)})`;
}

// What reaches a level, for the warnings of the pause level: "5.00% with 10 bounces". Null for a metric it never stops.
export function describeLevel(level, metric) {
	const { rate, min, plural } = findMetric(metric);
	return LIMITS[level][rate] === undefined ? null : `${formatRate(LIMITS[level][rate])} with ${LIMITS[level][min]} ${plural}`;
}
