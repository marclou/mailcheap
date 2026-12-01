import assert from "node:assert/strict";
import { test } from "node:test";
import {
	LAST_CHANCE_DAYS,
	NEVER_ENGAGED,
	addToPreview,
	emptyPreview,
	getCleanupAction,
	getCleanupSettings,
	getLastSignOfLife,
	isNeverMailed,
	isReader,
	splitAudience,
	summarizePreview,
	withEngagement,
} from "../lib/cleanup.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2027-06-01T12:00:00Z");
const ON = { enabled: true, issues: 6, days: 180 };

function daysAgo(days) {
	return new Date(NOW - days * DAY_MS);
}

function contact(id, fields = {}) {
	return { _id: id, email: `${id}@example.com`, subscribedAt: daysAgo(400), ...fields };
}

test("a newsletter saved without cleanup has it off, and saved numbers win over the defaults", () => {
	assert.deepEqual(getCleanupSettings({ slug: "weekly" }), { enabled: false, issues: 6, days: 180 });
	assert.deepEqual(getCleanupSettings({ slug: "weekly", cleanup: { enabled: true, issues: 8, days: 60 } }), {
		enabled: true,
		issues: 8,
		days: 60,
	});
	assert.deepEqual(getCleanupSettings({ slug: "weekly", cleanup: { enabled: "yes", issues: 0, days: null } }), {
		enabled: false,
		issues: 6,
		days: 180,
	});
	assert.deepEqual(getCleanupSettings(null), { enabled: false, issues: 6, days: 180 });
});

test("on MailCheap Cloud it's always on, whatever the newsletter saved, with its numbers", () => {
	const always = { isAlwaysOn: true };
	assert.deepEqual(getCleanupSettings({ slug: "weekly", cleanup: { enabled: false, issues: 8 } }, always), { enabled: true, issues: 8, days: 180 });
	assert.deepEqual(getCleanupSettings({ slug: "weekly" }, always), { enabled: true, issues: 6, days: 180 });
	assert.deepEqual(getCleanupSettings(null, always), { enabled: true, issues: 6, days: 180 });
});

test("cold means both: enough ignored issues and an old last sign of life", () => {
	const opened = (fields) => ({ lastOpenAt: daysAgo(300), ...fields });
	assert.equal(getCleanupAction(contact("a", opened({ ignoredIssues: 6 })), ON, NOW), "lastChance");
	assert.equal(getCleanupAction(contact("b", opened({ ignoredIssues: 5 })), ON, NOW), "issue", "one issue short");
	assert.equal(
		getCleanupAction(contact("c", { ignoredIssues: 40, lastOpenAt: daysAgo(179) }), ON, NOW),
		"issue",
		"issues alone never flag anyone"
	);
	assert.equal(
		getCleanupAction(contact("d", { ignoredIssues: 0, subscribedAt: daysAgo(3000) }), ON, NOW),
		"issue",
		"time alone never flags anyone: no sends, no count"
	);
	assert.equal(getCleanupAction(contact("e", { ignoredIssues: 6 }), { ...ON, enabled: false }, NOW), "issue");
	assert.equal(getCleanupAction(contact("f"), ON, NOW), "issue", "no issue counted yet");
});

test("contacts who never opened, clicked or confirmed are cold after 3 issues over 30 days, whatever the settings", () => {
	const lenient = { ...ON, issues: 50, days: 3000 };
	const never = (fields) => contact("never", { subscribedAt: daysAgo(NEVER_ENGAGED.days), ...fields });
	assert.equal(getCleanupAction(never({ ignoredIssues: 3 }), lenient, NOW), "lastChance");
	assert.equal(getCleanupAction(never({ ignoredIssues: 2 }), lenient, NOW), "issue", "one issue short");
	assert.equal(getCleanupAction(never({ ignoredIssues: 3, subscribedAt: daysAgo(29) }), lenient, NOW), "issue", "on the list for less than 30 days");
	assert.equal(getCleanupAction(never({ ignoredIssues: 3, createdAt: daysAgo(31), subscribedAt: undefined }), lenient, NOW), "lastChance");
	for (const field of ["lastOpenAt", "lastClickAt", "lastEngagedAt", "confirmedAt"]) {
		assert.equal(getCleanupAction(never({ ignoredIssues: 5, [field]: daysAgo(200) }), ON, NOW), "issue", `${field}: the settings decide`);
	}
	assert.equal(getCleanupAction(never({ ignoredIssues: 3 }), { ...ON, enabled: false }, NOW), "issue");
});

test("an import that says they never opened the platform's emails counts those, so they can be cold at their first issue", () => {
	const imported = (stats, fields = {}) => contact("imported", { subscribedAt: daysAgo(2), ignoredIssues: 0, imported: stats, ...fields });
	assert.equal(getCleanupAction(imported({ emailsReceived: 3, openRate: 0 }), ON, NOW), "lastChance");
	assert.equal(getCleanupAction(imported({ emailsReceived: 40, openRate: 0, clickRate: 0 }), ON, NOW), "lastChance");
	assert.equal(getCleanupAction(imported({ emailsReceived: 2, openRate: 0 }), ON, NOW), "issue", "two aren't enough on their own");
	assert.equal(
		getCleanupAction(imported({ emailsReceived: 2, openRate: 0 }, { ignoredIssues: 1, subscribedAt: daysAgo(31) }), ON, NOW),
		"lastChance",
		"with one ignored here, after 30 days"
	);
	assert.equal(getCleanupAction(imported({ emailsReceived: 40, openRate: 0.05 }), ON, NOW), "issue", "opened there");
	assert.equal(getCleanupAction(imported({ emailsReceived: 40, openRate: 0, clickRate: 0.01 }), ON, NOW), "issue", "clicked there");
	assert.equal(getCleanupAction(imported({ emailsReceived: 40 }), ON, NOW), "issue", "no open rate: nothing known");
	assert.equal(
		getCleanupAction(imported({ emailsReceived: 40, openRate: 0.3 }, { ignoredIssues: 3, subscribedAt: daysAgo(60) }), ON, NOW),
		"issue",
		"a reader there isn't never engaged"
	);
});

test("a send's next steps after it went on to its readers only: everyone who joined before and isn't a reader gets the last-chance email", () => {
	const narrowed = { ...ON, readersOnlyAt: daysAgo(1) };
	const joined = (days, fields = {}) =>
		contact("joined", { subscribedAt: daysAgo(days), ignoredIssues: 1, lastIssueAt: daysAgo(3), lastSentAt: daysAgo(3), ...fields });
	assert.equal(getCleanupAction(joined(10), narrowed, NOW), "lastChance");
	assert.equal(getCleanupAction(joined(10, { ignoredIssues: 0 }), narrowed, NOW), "lastChance", "even before their first issue");
	assert.equal(getCleanupAction(joined(0.5), narrowed, NOW), "issue", "joined since");
	assert.equal(getCleanupAction(joined(10, { lastOpenAt: daysAgo(300) }), narrowed, NOW), "issue", "a reader");
	assert.equal(getCleanupAction(joined(10, { imported: { openRate: 0.4 } }), narrowed, NOW), "issue", "a reader on the platform before");
	assert.equal(getCleanupAction(joined(10, { formSignupAt: daysAgo(10) }), narrowed, NOW), "issue", "a form signed them up lately");
	assert.equal(getCleanupAction(joined(40, { formSignupAt: daysAgo(40) }), narrowed, NOW), "lastChance");
	assert.equal(getCleanupAction(joined(10, { lastChanceAt: daysAgo(0.5) }), narrowed, NOW), "waiting", "asked already");
	assert.equal(getCleanupAction(joined(10), { ...narrowed, enabled: false }, NOW), "issue");

	assert.equal(isReader({ confirmedAt: daysAgo(500) }, NOW), true);
	assert.equal(isReader({ formSignupAt: daysAgo(NEVER_ENGAGED.days - 1) }, NOW), true);
	assert.equal(isReader({ formSignupAt: daysAgo(NEVER_ENGAGED.days) }, NOW), false);
	assert.equal(isReader({ imported: { openRate: 0, clickRate: 0 } }, NOW), false);
	assert.equal(isReader({}, NOW), false);
});

test("after a send went on to its readers only, the people it reached get the last-chance email at their next issue, and the rest of the list keeps the usual counts", () => {
	const mailedOnce = (fields = {}) =>
		contact("mailed", { subscribedAt: daysAgo(20), ignoredIssues: 1, lastIssueAt: daysAgo(5), lastSentAt: daysAgo(5), ...fields });
	const reached = { readersOnlyAt: daysAgo(4) };
	assert.equal(getCleanupAction(mailedOnce(reached), ON, NOW), "lastChance");
	assert.equal(getCleanupAction(mailedOnce(), ON, NOW), "issue", "another segment, one issue in");
	assert.equal(getCleanupAction(mailedOnce({ ignoredIssues: 3, subscribedAt: daysAgo(30) }), ON, NOW), "lastChance", "the usual counts");
	assert.equal(getCleanupAction(mailedOnce({ ...reached, lastOpenAt: daysAgo(2) }), ON, NOW), "issue", "a reader since");
	assert.equal(getCleanupAction(mailedOnce({ ...reached, formSignupAt: daysAgo(10) }), ON, NOW), "issue", "a form signed them up lately");
	assert.equal(getCleanupAction(mailedOnce({ ...reached, lastChanceAt: daysAgo(1) }), ON, NOW), "waiting", "asked already");
	assert.equal(getCleanupAction(contact("never", { ...reached, subscribedAt: daysAgo(20) }), ON, NOW), "issue", "never emailed");
	assert.equal(getCleanupAction(mailedOnce(reached), { ...ON, enabled: false }, NOW), "issue");
});

test("after a send went on to its readers only, contacts it never emailed stay new to its sends: they get the issue, not dormant", () => {
	const narrowed = { ...ON, readersOnlyAt: daysAgo(1) };
	const never = (fields = {}) => contact("never", { subscribedAt: daysAgo(10), ...fields });
	assert.equal(getCleanupAction(never(), narrowed, NOW), "issue");
	assert.equal(getCleanupAction(never({ imported: { emailsReceived: 40, openRate: 0 } }), narrowed, NOW), "lastChance", "cold on the platform before");
	assert.equal(getCleanupAction(never({ lastSentAt: daysAgo(5) }), narrowed, NOW), "lastChance", "a welcome email went out");
	assert.equal(getCleanupAction(never({ lastIssueAt: daysAgo(5), lastSentAt: daysAgo(5) }), narrowed, NOW), "lastChance");
	assert.equal(getCleanupAction(never({ subscribedAt: daysAgo(0.5) }), narrowed, NOW), "issue", "joined since");
	assert.equal(getCleanupAction(never({ formSignupAt: daysAgo(10) }), narrowed, NOW), "issue", "a reader");
	assert.equal(getCleanupAction(never({ imported: { openRate: 0.3 } }), narrowed, NOW), "issue", "a reader on the platform before");
	assert.equal(getCleanupAction(never(), ON, NOW), "issue", "no send went on to its readers only");
	assert.equal(getCleanupAction(never(), { ...narrowed, enabled: false }, NOW), "issue");

	assert.equal(isNeverMailed({}), true);
	assert.equal(isNeverMailed({ lastSentAt: daysAgo(1) }), false);
	assert.equal(isNeverMailed({ lastIssueAt: daysAgo(1) }), false);
	assert.equal(isNeverMailed({ lastChanceAt: daysAgo(1) }), false);
});

test("any sign of life counts, and the join date stands in for people who never engaged", () => {
	const cold = { ignoredIssues: 9, subscribedAt: daysAgo(500) };
	for (const field of ["lastOpenAt", "lastClickAt", "lastEngagedAt", "confirmedAt"]) {
		assert.equal(getCleanupAction(contact(field, { ...cold, [field]: daysAgo(30) }), ON, NOW), "issue", field);
		assert.equal(getCleanupAction(contact(field, { ...cold, [field]: daysAgo(200) }), ON, NOW), "lastChance", field);
	}
	assert.equal(getLastSignOfLife({ createdAt: daysAgo(10) }), daysAgo(10).getTime(), "no subscribedAt: createdAt");
	assert.equal(getLastSignOfLife({}), 0);
});

test("after the last-chance email: skip while waiting, dormant at a send 14 or more days later", () => {
	const warned = (days, fields = {}) =>
		contact("w", { ignoredIssues: 6, lastOpenAt: daysAgo(300), lastChanceAt: daysAgo(days), ...fields });
	assert.equal(getCleanupAction(warned(0), ON, NOW), "waiting");
	assert.equal(getCleanupAction(warned(LAST_CHANCE_DAYS - 0.01), ON, NOW), "waiting");
	assert.equal(getCleanupAction(warned(LAST_CHANCE_DAYS), ON, NOW), "dormant");
	assert.equal(getCleanupAction(warned(90), ON, NOW), "dormant");

	// "Yes, keep sending it", a click, an open: the count starts over and they get issues again.
	assert.equal(getCleanupAction(warned(20, { ignoredIssues: 0, lastEngagedAt: daysAgo(19) }), ON, NOW), "issue");
	assert.equal(getCleanupAction(warned(20, { ignoredIssues: 0, lastOpenAt: daysAgo(2) }), ON, NOW), "issue");
	// Months later they can go cold again, and get a new last-chance email.
	assert.equal(
		getCleanupAction(warned(400, { ignoredIssues: 6, lastEngagedAt: daysAgo(390) }), ON, NOW),
		"lastChance"
	);
});

test("signs of life reset the count and move the date forward only", () => {
	const at = new Date("2027-01-01T00:00:00Z");
	assert.deepEqual(withEngagement(undefined, at), { $set: { ignoredIssues: 0 }, $max: { lastEngagedAt: at } });
	assert.deepEqual(withEngagement({ $set: { status: "active" }, $max: { lastOpenAt: at }, $inc: { "stats.opens": 1 } }, at), {
		$set: { status: "active", ignoredIssues: 0 },
		$max: { lastOpenAt: at, lastEngagedAt: at },
		$inc: { "stats.opens": 1 },
	});
});

// Most engaged first, as the send walks them.
const AUDIENCE = [
	contact("engaged1", { ignoredIssues: 0, lastOpenAt: daysAgo(3) }),
	contact("cold1", { ignoredIssues: 7 }),
	contact("engaged2", { ignoredIssues: 1, lastClickAt: daysAgo(40) }),
	contact("waiting1", { ignoredIssues: 6, lastChanceAt: daysAgo(7) }),
	contact("new1", { ignoredIssues: 0, subscribedAt: daysAgo(2) }),
	contact("expired1", { ignoredIssues: 6, lastChanceAt: daysAgo(15) }),
	contact("cold2", { ignoredIssues: 12 }),
	contact("engaged3", { ignoredIssues: 6, lastOpenAt: daysAgo(100) }),
];

function ids(contacts) {
	return contacts.map(({ _id }) => _id);
}

test("the send-time split: the issue, the last-chance email, waiting and dormant", () => {
	const split = splitAudience(AUDIENCE, { settings: ON, now: NOW });
	assert.deepEqual(ids(split.issue), ["engaged1", "engaged2", "new1", "engaged3"]);
	assert.deepEqual(ids(split.lastChance), ["cold1", "cold2"]);
	assert.deepEqual(ids(split.waiting), ["waiting1"]);
	assert.deepEqual(ids(split.dormant), ["expired1"]);
	assert.equal(split.received, 0);

	const off = splitAudience(AUDIENCE, { settings: { ...ON, enabled: false }, now: NOW });
	assert.deepEqual(ids(off.issue), ids(AUDIENCE), "switched off: everyone gets the issue");
});

test("a limit counts issue recipients only and stops the walk there", () => {
	const split = splitAudience(AUDIENCE, { settings: ON, limit: 2, now: NOW });
	assert.deepEqual(ids(split.issue), ["engaged1", "engaged2"]);
	assert.deepEqual(ids(split.lastChance), ["cold1"], "cold2 sits past the limit, left for a later step");
	assert.deepEqual(ids(split.dormant), []);

	assert.deepEqual(ids(splitAudience(AUDIENCE, { settings: ON, limit: 0, now: NOW }).issue), []);
});

test("a later step skips who already got the issue or the last-chance email, and counts the issue toward the limit", () => {
	const previous = new Map([
		["engaged1", "campaign"],
		["engaged2", "campaign"],
		["cold1", "last-chance"],
	]);
	const split = splitAudience(AUDIENCE, { settings: ON, limit: 3, previous, now: NOW });
	assert.equal(split.received, 2);
	assert.deepEqual(ids(split.issue), ["new1"]);
	assert.deepEqual(ids(split.lastChance), [], "cold1 got it in the first step");
	assert.deepEqual(ids(split.waiting), ["waiting1"]);
});

test("the send dialog's counts match what the send does, at any limit", () => {
	const previous = new Map([["engaged1", "campaign"]]);
	const preview = addToPreview(emptyPreview(), AUDIENCE, { settings: ON, previous, now: NOW });
	for (const limit of [undefined, 1, 2, 3, 4, 5, 50]) {
		const split = splitAudience(AUDIENCE, { settings: ON, limit, previous, now: NOW });
		assert.deepEqual(
			summarizePreview(preview, limit),
			{
				issue: split.issue.length + split.received,
				lastChance: split.lastChance.length,
				waiting: split.waiting.length,
				dormant: split.dormant.length,
			},
			`limit ${limit}`
		);
	}

	// Chunked walks add up to the same preview.
	const chunked = emptyPreview();
	for (let index = 0; index < AUDIENCE.length; index += 3) {
		addToPreview(chunked, AUDIENCE.slice(index, index + 3), { settings: ON, previous, now: NOW });
	}
	assert.deepEqual(chunked, preview);
});

test("signing up again is a sign of life", () => {
	const at = new Date(NOW);
	assert.deepEqual(withEngagement(undefined, at), {
		$set: { ignoredIssues: 0 },
		$max: { lastEngagedAt: at },
	});
	assert.deepEqual(withEngagement({ $set: { status: "active", subscribedAt: at }, $unset: { unsubscribedAt: 1 } }, at), {
		$set: { status: "active", subscribedAt: at, ignoredIssues: 0 },
		$unset: { unsubscribedAt: 1 },
		$max: { lastEngagedAt: at },
	});
});
