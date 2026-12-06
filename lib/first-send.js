import { FIRST_SEND } from "./config.js";
import { formatRate, getRateName, judgeRates } from "./rate-levels.js";

// The emails that reach contacts the account never emailed (firstSend): an issue's, the last-chance email one became when
// its send went on to its readers only, and an automation's (lib/automations.js). They count in the same steps across
// the account.
export const NEW_CONTACT_KINDS = ["campaign", "last-chance", "automation"];
export const RESULT_FIELDS = ["sent", "pending", "bounced", "complained", "signupComplained", "refused", "unsubscribed"];

// A step's emails as $group fields: those counted (isCounted), the ones of them still without a result (pending: a refusal
// is one, though it stays sent), when the last went out, and their bounces, complaints, refusals and unsubscribes.
export function countResults(isCounted) {
	const counted = (field) => ({ $sum: { $cond: [{ $and: [isCounted, { $ifNull: [`$${field}`, false] }] }, 1, 0] } });
	return {
		sent: { $sum: { $cond: [isCounted, 1, 0] } },
		pending: { $sum: { $cond: [{ $and: [isCounted, { $eq: ["$status", "sent"] }, { $not: [{ $ifNull: ["$refusedAt", false] }] }] }, 1, 0] } },
		lastSentAt: { $max: "$sentAt" },
		bounced: counted("bouncedAt"),
		complained: counted("complainedAt"),
		signupComplained: { $sum: { $cond: [{ $and: [isCounted, { $ifNull: ["$complainedAt", false] }, { $eq: ["$recentSignup", true] }] }, 1, 0] } },
		refused: counted("refusedAt"),
		unsubscribed: counted("unsubscribedAt"),
	};
}

// The first of these groups of a step's emails ({ sent, pending }) whose results aren't in yet: nearly all of them, or past
// FIRST_SEND.resultsWaitMinutes after the last went out (isPastWait), FIRST_SEND.minResultsShare. null once they all are.
export function findUnsettled(groups, isPastWait) {
	const share = isPastWait ? FIRST_SEND.minResultsShare : FIRST_SEND.resultsShare;
	return groups.find((group) => group.sent - group.pending < group.sent * share) ?? null;
}

// How many never-mailed contacts each step sends, the rest last: [1000, 2801, 5534] for 9,335 of them. A step is its share
// of them within its bounds, and only when more than it remain. null when they all go at once.
export function getFirstSendSteps(neverMailed) {
	const sizes = [];
	let left = neverMailed;
	for (const { share, min, max } of FIRST_SEND.steps) {
		const size = Math.min(max, Math.max(min, Math.round(neverMailed * share)));
		if (left <= size) break;
		sizes.push(size);
		left -= size;
	}
	return sizes.length > 0 ? [...sizes, left] : null;
}

// The account's steps for a send's new contacts and the `earlier` ones its other sends emailed, less those already out.
// A first step of 0: the check reads the earlier ones before any of this send's go.
function getStepsAcross(neverMailed, earlier) {
	const steps = getFirstSendSteps(neverMailed + earlier);
	if (!steps) return null;
	let skip = earlier;
	const own = [];
	for (const size of steps) {
		const taken = Math.min(skip, size);
		skip -= taken;
		if (size > taken) own.push(size - taken);
	}
	return own.length === 1 ? [0, own[0]] : own.length > 1 ? own : null;
}

function addUp(steps) {
	let out = 0;
	return steps.map((size) => (out += size));
}

// A send's steps when the account's other sends emailed `earlier` new contacts in the last FIRST_SEND.accountDays: at each
// step, whichever lets fewer of its own go, its own steps or the account's. A list sent in pieces, by segment, a little
// more at a time or from several newsletters still goes in steps, and a sender's later sends don't go faster for its
// earlier steps passing. A first step of 0: the check reads the earlier ones before any of this send's go. null when they
// all go at once.
export function getAccountSteps(neverMailed, earlier = 0) {
	if (neverMailed === 0) return null;
	const own = getFirstSendSteps(neverMailed);
	const across = earlier > 0 ? getStepsAcross(neverMailed, earlier) : null;
	if (!across) return own;
	const isLookFirst = across[0] === 0;
	const acrossOut = addUp(isLookFirst ? across.slice(1) : across);
	const ownOut = addUp(own ?? [neverMailed]);
	const steps = [];
	for (let index = 0, out = 0; out < neverMailed; index++) {
		const next = Math.min(acrossOut[index] ?? neverMailed, ownOut[index] ?? neverMailed);
		steps.push(next - out);
		out = next;
	}
	return isLookFirst ? [0, ...steps] : steps;
}

// After its owner resumed a first send past a step over the pause level, what it still holds goes in steps the second
// one's size: its share of the new contacts, within its bounds, however many are left.
export function getResumeStepSize(neverMailed) {
	const { share, min, max } = FIRST_SEND.steps[1] ?? FIRST_SEND.steps[0];
	return Math.min(max, Math.max(min, Math.round(neverMailed * share)));
}

// The new contacts' rates over their sent emails, at a campaign's levels (lib/rate-levels.js): { level, metric, reason }
// or null. block: the account is blocked with reason. pause: the rest of the campaign waits for its owner. isAfterResume:
// they're the ones sent since its owner resumed it after a step over the pause level.
export function getFirstSendProblem(
	{ sent = 0, bounced = 0, complained = 0, signupComplained = 0, refused = 0, unsubscribed = 0 },
	{ isAfterResume = false } = {}
) {
	const judged = judgeRates({ sent, bounced, complained, signupComplained, refused, unsubscribed });
	if (!judged) return null;
	const name = getRateName(judged.metric);
	const rate = `${/^[aeiou]/.test(name) ? "an" : "a"} ${name} of ${formatRate(judged.rate)} (limit ${formatRate(judged.limit)})`;
	return { level: judged.level, metric: judged.metric, reason: `The ${isAfterResume ? "next" : "first"} ${sent} new contacts had ${rate}` };
}
