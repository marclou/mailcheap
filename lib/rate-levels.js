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

// The level bounces, complaints, refusals and unsubscribes out of sent reach (LIMITS in lib/config.js), block before hold before pause,
// then in METRICS' order: { level, metric, rate, limit }, or null under all of them. A level needs its rate passed and its
// minimum count reached. block stops the account, hold waits for an admin's look, pause for its owner. signupComplained: of
// the complaints, those from contacts who signed up through a form in the last days (LIMITS.signupDays), which only
// pause: past the block level with them, it's a pause, isFromSignups.
export function judgeRates(counts = {}) {
	const sent = counts.sent ?? 0;
	if (sent === 0) return null;
	const isOver = (level, { rate, min }, value) =>
		LIMITS[level][rate] !== undefined && value >= LIMITS[level][min] && value / sent > LIMITS[level][rate];
	const toLevel = (level, { metric, rate }, value) => ({ level, metric, rate: value / sent, limit: LIMITS[level][rate] });
	const complaints = findMetric("complaint");
	const signupComplaints = counts.signupComplained ?? 0;
	let fromSignups = null;
	for (const level of ["block", "hold", "pause"]) {
		if (level === "pause" && fromSignups) return fromSignups;
		for (const item of METRICS) {
			const excused = level === "block" && item === complaints ? signupComplaints : 0;
			const value = Math.max(0, (counts[item.count] ?? 0) - excused);
			if (isOver(level, item, value)) return toLevel(level, item, value);
		}
		if (level === "block" && signupComplaints > 0 && isOver(level, complaints, counts.complained ?? 0)) {
			fromSignups = { ...toLevel(level, complaints, counts.complained), level: "pause", isFromSignups: true };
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
