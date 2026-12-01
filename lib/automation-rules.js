import { cleanTag, formatFieldValue, readFieldValue } from "./contact-fields.js";
import { formatCount } from "./format.js";
import { findButtonProblem, hasContent } from "./render-email.js";

// An automation (models/Automation.js) sends a newsletter's emails on its own: its trigger picks who enters, then its
// steps run in order for each of them: an email, a wait before the next step, a condition that sends each person down
// its yes branch or its no branch, each a list of steps of its own, or an action that changes their contact. A condition
// ends the list it's in: what comes after it is in its branches, which never meet again. The steps are stored as one list,
// each with its condition (parentId) and branch, in order. No database code: the canvas reads these too.

export const AUTOMATION_STATUSES = ["off", "on"];
// joined: someone joins the newsletter, once they confirm when it asks them to. tagged: one contact gets a tag. clicked:
// someone clicks a link in an issue, any of them or one starting with its link. added: one contact is added to it, by hand
// or through the API.
export const TRIGGER_TYPES = ["joined", "tagged", "clicked", "added"];
export const STEP_TYPES = ["email", "wait", "condition", "action"];
export const BRANCHES = ["yes", "no"];
// What a condition checks about each person: that they opened or clicked the email before it on their way, have a tag, or
// are in a segment.
export const CHECK_TYPES = ["opened", "clicked", "tagged", "segment"];
// What an action changes on the contact of each person who reaches it: a tag it adds or takes off, or a value it gives
// one of the account's fields (Account.contactFields), an empty one clearing it.
export const ACTION_TYPES = ["add_tag", "remove_tag", "set_field"];
// Conditions nest this deep at most, so every path stays easy to follow.
export const MAX_CONDITION_DEPTH = 6;
export const WAIT_UNITS = ["hours", "days"];
// active: on its way through. finished: reached the end of its path. exited: left before the end, with an exit reason.
export const RUN_STATUSES = ["active", "finished", "exited"];
export const EXIT_REASONS = ["unsubscribed", "bounced", "complained", "dormant", "suppressed", "failed", "deleted", "removed", "not_reading", "automation_deleted"];
// What each email of an automation counts (models/Automation.js), each condition (the people it sent down each branch),
// and each action (the people who went past it).
export const EMAIL_STATS = ["sent", "delivered", "opened", "clicked", "bounced", "complained", "unsubscribed", "failed"];
export const CHECK_STATS = ["yes", "no"];
export const ACTION_STATS = ["done"];

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export const AUTOMATION_LIMITS = {
	name: 80,
	subject: 200,
	previewText: 300,
	content: 100_000,
	// All its emails' bodies together, in bytes: the canvas saves the whole automation in one request, which stops at 1 MB.
	contentTotal: 750_000,
	emails: 100,
	steps: 250,
	maxWait: { hours: 24 * 7, days: 365 },
	automations: 50,
	link: 300,
};
// Inboxes judge a sender by what each reader gets, on every plan: an automation's emails go at least an hour apart on
// every path, the first aside, and each person gets 2 automation emails a day at most, the others waiting for the next day.
export const MIN_GAP_HOURS = 1;
export const EMAILS_PER_PERSON_PER_DAY = 2;
// From the third email on, only readers get the next ones: people who confirmed their address, were added with their
// consent, or opened or clicked since they entered. The others wait, and leave after READER_WAIT_DAYS.
export const READERS_FROM_EMAIL = 3;
export const READER_WAIT_DAYS = 14;
// Live automations per newsletter on Starter, which bigger plans multiply (lib/plans.js getSignupScale).
export const LIVE_AUTOMATIONS_PER_SCALE = 5;

export const TRIGGER_LABELS = { joined: "Joins the newsletter", tagged: "Gets a tag", clicked: "Clicks a link in an issue", added: "Is added to it" };
export const CHECK_LABELS = { opened: "Opened the email before", clicked: "Clicked in the email before", tagged: "Has a tag", segment: "Is in a segment" };
export const ACTION_LABELS = { add_tag: "Add a tag", remove_tag: "Remove a tag", set_field: "Update a field" };

// What a new automation can start from: one of the templates, or blank (lib/automation-templates.js writes their steps).
export const AUTOMATION_TEMPLATES = [
	{
		id: "welcome",
		name: "Welcome series",
		description: "Three emails over a week: a welcome, your best issues, and a question they can answer.",
		trigger: "joined",
	},
	{
		id: "lead-magnet",
		name: "Lead magnet",
		description: "Sends what you promised as soon as a contact gets its tag, then a reminder to those who didn't open it.",
		trigger: "tagged",
	},
	{ id: "course", name: "Email course", description: "Five lessons, one a day, for everyone who joins.", trigger: "joined" },
	{ id: "start-here", name: "Start here", description: "The day after they join, new readers get your most-read issues.", trigger: "joined" },
];
export const BLANK_TEMPLATE = { id: "blank", name: "Untitled automation", description: "One email to everyone who joins, ready for your words.", trigger: "joined" };
export const TEMPLATE_IDS = [...AUTOMATION_TEMPLATES, BLANK_TEMPLATE].map(({ id }) => id);
export const EXIT_LABELS = {
	unsubscribed: "Unsubscribed",
	bounced: "Bounced",
	complained: "Complained",
	dormant: "Went dormant",
	suppressed: "Can't be emailed",
	failed: "Couldn't be sent",
	deleted: "Contact deleted",
	removed: "Removed",
	not_reading: "Didn't open",
	automation_deleted: "Automation deleted",
};

export function getStepId(step) {
	return String(step?.id ?? step?._id ?? "");
}

function isStep(step, id) {
	return Boolean(id) && getStepId(step) === String(id);
}

export function getParentId(step) {
	return step?.parentId ? String(step.parentId) : null;
}

export function findStepById(steps = [], id) {
	return steps.find((step) => isStep(step, id)) ?? null;
}

// Where someone stops on their way: an email goes out there, a condition picks their branch, or an action changes their
// contact.
export function isStop(step) {
	return step?.type === "email" || step?.type === "condition" || step?.type === "action";
}

export function getWaitMs({ amount, unit } = {}) {
	const value = Number(amount);
	if (!Number.isFinite(value) || value <= 0) return 0;
	return value * (unit === "hours" ? HOUR_MS : DAY_MS);
}

export function listEmails(steps = []) {
	return steps.filter((step) => step?.type === "email");
}

// What's wrong with an automation's emails for their size together, or null. bodies: each email's HTML.
export function getEmailsSizeProblem(bodies = []) {
	const encoder = new TextEncoder();
	const bytes = bodies.reduce((total, body) => total + encoder.encode(body ?? "").length, 0);
	if (bytes <= AUTOMATION_LIMITS.contentTotal) return null;
	return `Its emails are ${Math.ceil(bytes / 1000)} KB in all. The limit is ${AUTOMATION_LIMITS.contentTotal / 1000} KB.`;
}

// The steps of one list, in order: the automation's own (no parentId), or one branch of a condition.
export function listChildren(steps = [], parentId = null, branch = null) {
	const parent = parentId ? String(parentId) : null;
	return steps.filter((step) => getParentId(step) === parent && (!parent || step.branch === branch));
}

// The list a step is in, and its place in it.
function locate(steps, stepId) {
	const step = findStepById(steps, stepId);
	if (!step) return null;
	const list = listChildren(steps, getParentId(step), step.branch ?? null);
	return { step, list, index: list.findIndex((item) => isStep(item, stepId)) };
}

// How many conditions a list is under: 0 for the automation's own steps.
export function getListDepth(steps = [], parentId = null) {
	let depth = 0;
	for (let id = parentId ? String(parentId) : null; id && depth <= MAX_CONDITION_DEPTH; depth += 1) id = getParentId(findStepById(steps, id));
	return depth;
}

// How many levels of conditions a list holds, its last step's branches included: 0 without one.
export function countConditionLevels(steps = [], parentId = null, branch = null) {
	const last = listChildren(steps, parentId, branch).at(-1);
	if (last?.type !== "condition") return 0;
	const id = getStepId(last);
	return 1 + Math.max(countConditionLevels(steps, id, "yes"), countConditionLevels(steps, id, "no"));
}

// The steps from the start to this one along its path: the steps before it in each list, through the conditions it's under.
export function getPathTo(steps = [], stepId, depth = 0) {
	const found = locate(steps, stepId);
	if (!found || depth > MAX_CONDITION_DEPTH) return [];
	const parentId = getParentId(found.step);
	return [...(parentId ? getPathTo(steps, parentId, depth + 1) : []), ...found.list.slice(0, found.index), found.step];
}

function findStopIn(list, start = 0) {
	let waitMs = 0;
	for (const step of list.slice(start)) {
		if (isStop(step)) return { step, waitMs };
		waitMs += getWaitMs(step);
	}
	return null;
}

// The next step someone stops at after this one (or the first, without afterId): an email, a condition or an action, with
// the waits before it. null at the end of its list, where their path ends, or when afterId isn't one of the steps.
export function findNextStop(steps = [], afterId = null) {
	if (!afterId) return findStopIn(listChildren(steps));
	const found = locate(steps, afterId);
	return found ? findStopIn(found.list, found.index + 1) : null;
}

// The first stop of a condition's branch, with the waits before it. null for an empty branch, where they finish.
export function findBranchStop(steps = [], conditionId, branch) {
	return findStopIn(listChildren(steps, conditionId, branch));
}

// The email before this step on its path, with the waits since: what an opened or clicked condition checks, and what the
// next email keeps its distance from. null when there's none.
export function findEmailBefore(steps = [], stepId) {
	let waitMs = 0;
	for (const step of getPathTo(steps, stepId).slice(0, -1).reverse()) {
		if (step.type === "email") return { step, waitMs };
		waitMs += step.type === "wait" ? getWaitMs(step) : 0;
	}
	return null;
}

// How long this step waits after the stop before it (an email, the condition its branch starts from, or entering): the
// waits right before it in its list. null when it isn't one of the steps.
export function getWaitBefore(steps = [], stepId) {
	const found = locate(steps, stepId);
	if (!found) return null;
	let waitMs = 0;
	for (const step of found.list.slice(0, found.index).reverse()) {
		if (step.type !== "wait") break;
		waitMs += getWaitMs(step);
	}
	return waitMs;
}

// What a wait counts from: entering, an email, an action, or the condition its branch starts from.
export function getWaitAnchor(steps = [], stepId) {
	const found = locate(steps, stepId);
	if (!found) return "enter";
	const stop = found.list
		.slice(0, found.index)
		.reverse()
		.find((step) => step.type !== "wait");
	if (stop) return stop.type;
	return getParentId(found.step) ? "condition" : "enter";
}

// The stops a save took out, each with where the people waiting at it go: the first stop after it in its list that's still
// there, or null, where their path ends.
export function mapRemovedStops(before = [], after = []) {
	const kept = new Set(after.map(getStepId));
	const moves = new Map();
	for (const step of before) {
		const id = getStepId(step);
		if (!isStop(step) || kept.has(id)) continue;
		const found = locate(before, id);
		const next = found.list.slice(found.index + 1).find((item) => isStop(item) && kept.has(getStepId(item)));
		moves.set(id, next ? getStepId(next) : null);
	}
	return moves;
}

// An email's place among the emails on its path, from 1. null when it isn't one of the emails.
export function getEmailNumber(steps = [], emailId) {
	const path = getPathTo(steps, emailId);
	if (path.at(-1)?.type !== "email") return null;
	return path.filter(({ type }) => type === "email").length;
}

export function getEmailProblem(step) {
	if (!String(step?.subject ?? "").trim()) return "Add a subject";
	const html = step?.content ?? step?.html ?? "";
	if (!hasContent(html)) return "Write the email";
	return findButtonProblem(html);
}

export function getWaitProblem({ amount, unit }) {
	const max = AUTOMATION_LIMITS.maxWait[unit];
	if (!max) return "Pick hours or days";
	const value = Number(amount);
	if (!Number.isInteger(value) || value < 1 || value > max) return `Wait 1 to ${formatCount(max, unit === "hours" ? "hour" : "day")}`;
	return null;
}

// A condition's check: the API and the database give a segment as segmentId, the canvas as segment.
export function getCheckProblem(steps, step) {
	const check = step?.check ?? {};
	if (!CHECK_TYPES.includes(check.type)) return "Pick what it checks";
	if (check.type === "tagged" && !cleanTag(check.tag ?? "")) return "Pick the tag it checks";
	if (check.type === "segment" && !(check.segmentId ?? check.segment)) return "Pick the segment it checks";
	if (check.type === "opened" || check.type === "clicked") {
		const before = findEmailBefore(steps, getStepId(step));
		if (!before) return "Put an email before it: it checks that one";
		if (before.waitMs < MIN_GAP_HOURS * HOUR_MS) return "Wait before it, to give people time to read the email";
	}
	return null;
}

// An action's: fields, the account's (Account.contactFields), which the field it updates has to be one of, its value of
// that field's type.
export function getActionProblem(step, fields = []) {
	const action = step?.action ?? {};
	if (!ACTION_TYPES.includes(action.type)) return "Pick what it does";
	if (action.type === "add_tag") return cleanTag(action.tag ?? "") ? null : "Pick the tag it adds";
	if (action.type === "remove_tag") return cleanTag(action.tag ?? "") ? null : "Pick the tag it removes";
	const field = fields.find(({ key }) => key === action.field);
	if (!field) return "Pick the field it updates";
	const read = readFieldValue(field.type, action.value);
	return read.problem ? `${field.label} needs ${read.problem}` : null;
}

// What keeps it from going on, each with the step it's about (stepId null: the automation or its trigger), as its canvas
// shows them and turning it on answers. fields: the account's, which its actions update.
export function findAutomationProblems({ trigger, steps = [], fields = [] }) {
	const problems = [];
	if (trigger?.type === "tagged" && !cleanTag(trigger.tag ?? "")) problems.push({ stepId: null, message: "Pick the tag that starts it" });
	if (!steps.some((step) => step.type === "email" || step.type === "action")) problems.push({ stepId: null, message: "Add an email" });
	for (const step of steps) {
		const stepId = getStepId(step);
		const problem =
			step.type === "wait"
				? getWaitProblem(step)
				: step.type === "condition"
					? getCheckProblem(steps, step)
					: step.type === "action"
						? getActionProblem(step, fields)
						: getEmailProblem(step);
		if (problem) {
			problems.push({ stepId, message: problem });
			continue;
		}
		const before = step.type === "email" ? findEmailBefore(steps, stepId) : null;
		if (before && before.waitMs < MIN_GAP_HOURS * HOUR_MS) problems.push({ stepId, message: "Wait at least an hour after the email before" });
	}
	return problems;
}

// "2 days", "5 hours": whole days when it's a number of them.
export function formatDuration(ms) {
	if (ms % DAY_MS === 0) return formatCount(ms / DAY_MS, "day");
	return formatCount(Math.max(1, Math.round(ms / HOUR_MS)), "hour");
}

export function describeWait(step) {
	const ms = getWaitMs(step);
	return ms > 0 ? `Wait ${formatDuration(ms)}` : "Wait";
}

// A link as a clicked trigger keeps it and matches it: no scheme or www, lowercase.
export function cleanLink(value) {
	return String(value ?? "")
		.trim()
		.toLowerCase()
		.replace(/^[a-z][a-z0-9+.-]*:\/\//, "")
		.replace(/^www\./, "")
		.slice(0, AUTOMATION_LIMITS.link);
}

// A clicked link starts a clicked trigger with a link when it leads there, or further down the same path.
export function matchesLink(url, link) {
	const wanted = cleanLink(link);
	return !wanted || cleanLink(url).startsWith(wanted);
}

// "Someone joins the newsletter", "A contact gets the tag “vip”", and who of them, when a segment narrows it.
export function describeTrigger(trigger, segmentName = null) {
	const tag = trigger?.type === "tagged" ? cleanTag(trigger.tag ?? "") : null;
	const link = trigger?.type === "clicked" ? cleanLink(trigger.link) : "";
	const who = {
		tagged: tag ? `A contact gets the tag “${tag}”` : "A contact gets a tag",
		clicked: link ? `Someone clicks a link to ${link} in an issue` : "Someone clicks a link in an issue",
		added: "A contact is added to it by hand or through the API",
	}[trigger?.type] ?? "Someone joins the newsletter";
	return segmentName ? `${who}, in “${segmentName}”` : who;
}

// "Opened the email before", "Has the tag “vip”", "Is in “Engaged”".
export function describeCheck(check, segmentName = null) {
	if (check?.type === "tagged") return check.tag ? `Has the tag “${cleanTag(check.tag)}”` : CHECK_LABELS.tagged;
	if (check?.type === "segment") return segmentName ? `Is in “${segmentName}”` : CHECK_LABELS.segment;
	return CHECK_LABELS[check?.type] ?? "Pick what it checks";
}

// "Add the tag “onboarded”", "Set Plan to “pro”", "Clear Plan". field: the one it updates, among the account's.
export function describeAction(action, field = null) {
	const tag = action?.tag ? cleanTag(action.tag) : null;
	if (action?.type === "add_tag") return tag ? `Add the tag “${tag}”` : ACTION_LABELS.add_tag;
	if (action?.type === "remove_tag") return tag ? `Remove the tag “${tag}”` : ACTION_LABELS.remove_tag;
	if (action?.type !== "set_field") return "Pick what it does";
	if (!field) return ACTION_LABELS.set_field;
	const read = readFieldValue(field.type, action.value);
	if (read.problem) return `Set ${field.label}`;
	const value = formatFieldValue(field.type, read.value);
	return value === null ? `Clear ${field.label}` : `Set ${field.label} to “${value}”`;
}

// When the first email goes, in words: right away, or after its waits. null when a condition comes first.
export function describeFirstEmail(steps = []) {
	const first = findNextStop(steps);
	if (first?.step.type !== "email") return null;
	return first.waitMs === 0 ? "right away" : `after ${formatDuration(first.waitMs)}`;
}

// How long the longest path takes to its last email, waits included.
export function getAutomationLength(steps = []) {
	const lengths = listEmails(steps).map((email) =>
		getPathTo(steps, getStepId(email)).reduce((total, step) => total + (step.type === "wait" ? getWaitMs(step) : 0), 0)
	);
	return Math.max(0, ...lengths);
}

export function describeLength(steps = []) {
	const ms = getAutomationLength(steps);
	return ms === 0 ? null : formatDuration(ms);
}

// The stored list as a tree, each condition with its yes and no lists, as the API gives it. toItem: what each step shows.
export function toStepTree(steps = [], toItem = (step) => step, parentId = null, branch = null) {
	return listChildren(steps, parentId, branch).map((step) => {
		const item = toItem(step);
		if (step.type !== "condition") return item;
		const id = getStepId(step);
		return { ...item, yes: toStepTree(steps, toItem, id, "yes"), no: toStepTree(steps, toItem, id, "no") };
	});
}

// A tree with an ID on every step back to one list, each step with its condition and branch, in order.
export function fromStepTree(tree = [], parentId = null, branch = null) {
	return tree.flatMap(({ yes, no, ...step }) => [
		{ ...step, parentId, branch: parentId ? branch : null },
		...(step.type === "condition" ? [...fromStepTree(yes ?? [], getStepId(step), "yes"), ...fromStepTree(no ?? [], getStepId(step), "no")] : []),
	]);
}

// How many live automations a newsletter can have on a plan of this scale.
export function getLiveAutomationsLimit(scale) {
	return LIVE_AUTOMATIONS_PER_SCALE * Math.max(1, scale ?? 1);
}

// Readers: people who show they want the emails (READERS_FROM_EMAIL). enteredAt: when they entered the automation.
export function isReader(contact, enteredAt) {
	if (contact?.confirmedAt || contact?.consent?.at) return true;
	const since = new Date(enteredAt ?? 0).getTime();
	return [contact?.lastOpenAt, contact?.lastClickAt].some((date) => date && new Date(date).getTime() >= since);
}
