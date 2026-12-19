// List cleanup, checked when an issue is sent: contacts who ignored several issues in a row and showed
// no sign of life for months get one last-chance email instead of the issue, and so do contacts who never
// opened one, sooner. Whoever hasn't answered by a send at least LAST_CHANCE_DAYS later becomes dormant:
// never unsubscribed, never deleted. Once a send went on to its readers only, everyone it reached who isn't a
// reader gets one at once.

const DAY_MS = 24 * 60 * 60 * 1000;
export const LAST_CHANCE_DAYS = 14;

// Six ignored issues and six months without a sign of life. A weekly newsletter can go lower on days.
const DEFAULTS = { issues: 6, days: 180 };

export const CLEANUP_LIMITS = { minIssues: 2, maxIssues: 100, minDays: 30, maxDays: 3650 };

// Contacts who never opened, clicked or confirmed anything (hasEngaged): three issues over a month.
export const NEVER_ENGAGED = { issues: 3, days: 30 };

// A newsletter's sends go on to their readers only once in this long (lib/sending.js narrowSend): a second time, a person
// takes a look.
export const READERS_ONLY_DAYS = 30;

// What the send reads from each contact to decide.
export const CLEANUP_FIELDS = {
	email: 1,
	ignoredIssues: 1,
	lastEngagedAt: 1,
	lastOpenAt: 1,
	lastClickAt: 1,
	confirmedAt: 1,
	subscribedAt: 1,
	createdAt: 1,
	lastChanceAt: 1,
	lastIssueAt: 1,
	lastSentAt: 1,
	formSignupAt: 1,
	imported: 1,
	readersOnlyAt: 1,
};

// Contacts the account never emailed: no issue, no last-chance email, no email at all. When a send goes on to its readers
// only, asking them whether they still want it would be the first email they get, so they're left out instead.
export const NEVER_MAILED_FILTER = { lastIssueAt: null, lastSentAt: null, lastChanceAt: null };

export function isNeverMailed(contact) {
	return !contact.lastIssueAt && !contact.lastSentAt && !contact.lastChanceAt;
}

function positiveInteger(value) {
	const number = Number(value);
	return Number.isInteger(number) && number > 0 ? number : null;
}

function toTime(value) {
	const time = value ? new Date(value).getTime() : Number.NaN;
	return Number.isFinite(time) ? time : 0;
}

export function getCleanupDefaults() {
	return DEFAULTS;
}

// isAlwaysOn: on MailCheap Cloud, whatever the newsletter saved: its owner picks the numbers (lib/config.js isCloud).
export function getCleanupSettings(newsletter, { isAlwaysOn = false } = {}) {
	const { enabled, issues, days } = newsletter?.cleanup ?? {};
	return {
		enabled: isAlwaysOn || enabled === true,
		issues: positiveInteger(issues) ?? DEFAULTS.issues,
		days: positiveInteger(days) ?? DEFAULTS.days,
	};
}

// Opens, clicks, the "keep sending it" click, the confirmation click and signing up (again). Never
// engaged: the day they joined.
export function getLastSignOfLife(contact) {
	return Math.max(
		toTime(contact.lastEngagedAt),
		toTime(contact.lastOpenAt),
		toTime(contact.lastClickAt),
		toTime(contact.confirmedAt),
		toTime(contact.subscribedAt ?? contact.createdAt)
	);
}

// getLastSignOfLife for counting in the database.
export const LAST_SIGN_OF_LIFE_EXPRESSION = {
	$max: ["$lastEngagedAt", "$lastOpenAt", "$lastClickAt", "$confirmedAt", { $ifNull: ["$subscribedAt", "$createdAt"] }],
};

// Opened, clicked or confirmed, answered the last-chance email or signed up again; or, imported with what the
// platform before knew of them, opened or clicked there.
export function hasEngaged(contact) {
	if (contact.lastEngagedAt || contact.lastOpenAt || contact.lastClickAt || contact.confirmedAt) return true;
	return contact.imported?.openRate > 0 || contact.imported?.clickRate > 0;
}

// The contacts hasEngaged says never engaged, as a query; engaged: true for the others.
export function getEngagedFilter(engaged) {
	if (engaged) {
		return {
			$or: [
				{ lastEngagedAt: { $ne: null } },
				{ lastOpenAt: { $ne: null } },
				{ lastClickAt: { $ne: null } },
				{ confirmedAt: { $ne: null } },
				{ "imported.openRate": { $gt: 0 } },
				{ "imported.clickRate": { $gt: 0 } },
			],
		};
	}
	return {
		lastEngagedAt: null,
		lastOpenAt: null,
		lastClickAt: null,
		confirmedAt: null,
		"imported.openRate": { $not: { $gt: 0 } },
		"imported.clickRate": { $not: { $gt: 0 } },
	};
}

// Who keeps getting the issue when the rest of a send goes to its readers only (readersOnlyAt): anyone who engaged,
// and whoever a form signed up in the last NEVER_ENGAGED.days.
export function isReader(contact, now = Date.now()) {
	return hasEngaged(contact) || toTime(now) - toTime(contact.formSignupAt) < NEVER_ENGAGED.days * DAY_MS;
}

// The contacts isReader says aren't readers, as a query.
export function getNonReaderFilter(now = Date.now()) {
	return {
		lastEngagedAt: null,
		lastOpenAt: null,
		lastClickAt: null,
		confirmedAt: null,
		"imported.openRate": { $not: { $gt: 0 } },
		"imported.clickRate": { $not: { $gt: 0 } },
		$or: [{ formSignupAt: null }, { formSignupAt: { $lte: new Date(toTime(now) - NEVER_ENGAGED.days * DAY_MS) } }],
	};
}

// The issues the platform before sent them unopened, when it says they never opened or clicked one.
function countImportedIgnored({ imported }) {
	return imported?.openRate === 0 && !imported.clickRate ? (positiveInteger(imported.emailsReceived) ?? 0) : 0;
}

// Not a reader, and reached by a send that went on to its readers only (lib/sending.js narrowSend): it marked them
// (contact.readersOnlyAt), or it's that send's next step and they were on the list then (settings.readersOnlyAt). Its
// verdict is about who it reached: the rest of the list, like another segment, keeps the usual counts. Contacts it never
// emailed are new to its sends, whose first email takes them in steps like any.
function isPastReadersOnly(contact, { readersOnlyAt }, time) {
	const isReached =
		Boolean(contact.readersOnlyAt) ||
		(Boolean(readersOnlyAt) && toTime(contact.subscribedAt ?? contact.createdAt) < toTime(readersOnlyAt));
	return isReached && !isNeverMailed(contact) && !isReader(contact, time);
}

// Never engaged: cold after NEVER_ENGAGED.issues ignored issues, here and on the platform before, once they joined
// NEVER_ENGAGED.days ago, at once when the platform before sent them that many, or when a send went on to its readers only.
function isNeverEngagedCold(contact, settings, time) {
	if (hasEngaged(contact)) return false;
	const imported = countImportedIgnored(contact);
	if (imported >= NEVER_ENGAGED.issues) return true;
	if (isPastReadersOnly(contact, settings, time)) return true;
	const joinedAt = toTime(contact.subscribedAt ?? contact.createdAt);
	return (contact.ignoredIssues ?? 0) + imported >= NEVER_ENGAGED.issues && time - joinedAt >= NEVER_ENGAGED.days * DAY_MS;
}

// issue: gets it. lastChance: cold, gets the last-chance email instead. waiting: got that email and
// hasn't answered yet. dormant: didn't answer by a send LAST_CHANCE_DAYS or more after it.
export function getCleanupAction(contact, settings, now = Date.now()) {
	if (!settings?.enabled) return "issue";
	const time = toTime(now);
	const lastSignOfLife = getLastSignOfLife(contact);
	const lastChanceAt = toTime(contact.lastChanceAt);
	if (lastChanceAt && lastChanceAt >= lastSignOfLife) {
		return time - lastChanceAt >= LAST_CHANCE_DAYS * DAY_MS ? "dormant" : "waiting";
	}
	const isCold =
		((contact.ignoredIssues ?? 0) >= settings.issues && time - lastSignOfLife >= settings.days * DAY_MS) ||
		isNeverEngagedCold(contact, settings, time);
	return isCold ? "lastChance" : "issue";
}

// previous: the kind of message this campaign already sent each contact (an earlier step of a send
// in steps, or an attempt that stopped halfway). Those contacts aren't judged again.
function classify(contact, { settings, previous, now }) {
	const kind = previous?.get(String(contact._id));
	if (kind === "campaign") return "received";
	if (kind) return null;
	return getCleanupAction(contact, settings, now);
}

// One stretch of the audience, most engaged first. The issue stops at the limit, which counts contacts
// who already got it, and so does the walk: cold contacts past it are left for a later step.
export function splitAudience(contacts, { settings, limit, previous, now = Date.now() }) {
	const split = { issue: [], received: 0, lastChance: [], waiting: [], dormant: [] };
	const reach = limit ?? Infinity;
	for (const contact of contacts) {
		if (split.issue.length + split.received >= reach) break;
		const action = classify(contact, { settings, previous, now });
		if (action === "received") split.received += 1;
		else if (action) split[action].push(contact);
	}
	return split;
}

export function emptyPreview() {
	return { issue: 0, lastChance: [], waiting: [], dormant: [] };
}

// For the send dialogs: each skipped contact is stored as the number of issue recipients before it, so
// a send capped at any limit can be counted without walking the list again.
export function addToPreview(preview, contacts, { settings, previous, now = Date.now() }) {
	for (const contact of contacts) {
		const action = classify(contact, { settings, previous, now });
		if (action === "issue" || action === "received") preview.issue += 1;
		else if (action) preview[action].push(preview.issue);
	}
	return preview;
}

export function summarizePreview(preview, limit) {
	const reach = positiveInteger(limit) ?? Infinity;
	const within = (ranks) => ranks.filter((rank) => rank < reach).length;
	return {
		issue: Math.min(preview.issue, reach),
		lastChance: within(preview.lastChance),
		waiting: within(preview.waiting),
		dormant: within(preview.dormant),
	};
}

// Any sign of life starts the count over.
export function withEngagement(update = {}, at = new Date()) {
	return {
		...update,
		$set: { ...update.$set, ignoredIssues: 0 },
		$max: { ...update.$max, lastEngagedAt: at },
	};
}

// Settings totals, over contacts who ever got the last-chance email.
export function cleanupTotalsPipeline({ accountId, newsletterId }) {
	const isActive = { $eq: ["$status", "active"] };
	const hasAnswered = { $lt: ["$lastChanceAt", LAST_SIGN_OF_LIFE_EXPRESSION] };
	return [
		{ $match: { accountId, newsletterId, lastChanceAt: { $exists: true } } },
		{
			$group: {
				_id: null,
				waiting: { $sum: { $cond: [{ $and: [isActive, { $not: [hasAnswered] }] }, 1, 0] } },
				kept: { $sum: { $cond: [{ $and: [isActive, hasAnswered] }, 1, 0] } },
				dormant: { $sum: { $cond: [{ $eq: ["$status", "dormant"] }, 1, 0] } },
			},
		},
	];
}
