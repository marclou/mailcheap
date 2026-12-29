import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import mongoose from "mongoose";
import { activate, anonymous, as, callApi, catchRedirect, form, signIn, startTestApp } from "./helpers/app.mjs";
import { AUTOMATION_LIMITS, MAX_CONDITION_DEPTH } from "../lib/automation-rules.js";
import { createUnsubscribeToken } from "../lib/unsubscribe.js";
import { flushAfter } from "./stubs/next-server.mjs";
import { published } from "./stubs/qstash.mjs";
import { sent as sesEmails, state as sesState } from "./stubs/ses.mjs";

// An automation sends its emails to each person its trigger picks, at their times, through the send everything else
// goes through: people who signed up enter once, the job sends what's due within the plan and every check, and the
// people move on as each email goes out, or leave when they can't be emailed.
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
let app;
let m;
let nextId = 0;

before(async () => {
	app = await startTestApp();
	m = {
		apiKeys: await import("../app/(app)/api-keys/actions.js"),
		newsletters: await import("../app/(app)/newsletters/actions.js"),
		mcpRoute: await import("../app/mcp/route.js"),
		automations: await import("../lib/automations.js"),
		state: await import("../lib/automation-state.js"),
		checks: await import("../lib/sending-checks.js"),
		unsubscribeRoute: await import("../app/api/unsubscribe/route.js"),
		review: await import("../lib/automation-review.js"),
		contentReview: await import("../lib/content-review.js"),
		decisions: await import("../lib/content-review-decisions.js"),
		reference: await import("../lib/docs/reference.js"),
		registry: await import("../lib/actions/registry.js"),
		siteExtensions: (await import("@/lib/site-extensions")).siteExtensions,
		Automation: (await import("../models/Automation.js")).default,
		AutomationRun: (await import("../models/AutomationRun.js")).default,
		Account: (await import("../models/Account.js")).default,
		Alert: (await import("../models/Alert.js")).default,
		Contact: (await import("../models/Contact.js")).default,
		Message: (await import("../models/Message.js")).default,
		Newsletter: (await import("../models/Newsletter.js")).default,
	};
});

after(() => app?.stop());

// A paying account with a newsletter on the shared address whose new subscribers join at once and get its welcome email.
async function customer(email, set = {}) {
	const user = await signIn(email);
	await activate(user, set);
	user.slug = email.split("@")[0].replace(/[^a-z0-9]/g, "-");
	const url = await as(user, () =>
		catchRedirect(
			m.newsletters.saveNewsletter(
				null,
				form({
					name: `${user.slug} news`,
					slug: user.slug,
					fromEmail: `hello@${user.slug}.mailcheapmail.com`,
					postalAddress: "1 Main St, Paris",
					welcomeEnabled: "on",
					welcomeSubject: "Welcome aboard",
					welcomeContent: "Thanks for joining.",
				})
			)
		)
	);
	user.newsletterId = url.split("/").at(-1);
	user.key = (await as(user, () => m.apiKeys.createApiKey(null, form({ name: "Agent", level: "full" })))).key;
	return user;
}

async function callTool(key, name, args = {}) {
	const request = new Request("http://localhost:3000/mcp", {
		method: "POST",
		headers: {
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
			"mcp-protocol-version": "2025-06-18",
			authorization: `Bearer ${key}`,
		},
		body: JSON.stringify({ jsonrpc: "2.0", id: ++nextId, method: "tools/call", params: { name, arguments: args } }),
	});
	const text = await (await anonymous(() => m.mcpRoute.POST(request))).text();
	const { result } = JSON.parse(text.split("\n").find((line) => line.startsWith("data: ")).slice(6));
	return result.isError ? JSON.parse(result.content[0].text) : result.structuredContent;
}

const SERIES = [
	{ type: "email", subject: "First", content: "<p>One</p>" },
	{ type: "wait", amount: 2, unit: "days" },
	{ type: "email", subject: "Second", content: "<p>Two</p>" },
	{ type: "wait", amount: 3, unit: "days" },
	{ type: "email", subject: "Third", content: "<p>Three</p>" },
];

async function createAutomation(user, body) {
	const created = await callApi("POST", "/api/v1/automations", { key: user.key, body: { newsletter: user.slug, ...body } });
	assert.equal(created.status, 201, JSON.stringify(created.body));
	return created.body;
}

async function turnOn(user, id) {
	const turned = await callApi("POST", `/api/v1/automations/${id}/on`, { key: user.key });
	assert.equal(turned.status, 200, JSON.stringify(turned.body));
	return turned.body;
}

async function signUp(user, email, body = {}) {
	const added = await callApi("POST", "/api/v1/contacts", { key: user.key, body: { newsletter: user.slug, email, ...body } });
	assert.ok([200, 201].includes(added.status), JSON.stringify(added.body));
	await flushAfter();
	return added.body;
}

function emailsTo(address) {
	return sesEmails.filter(({ to }) => String(to).includes(address)).map(({ subject }) => subject);
}

function run(user, automationId, at = new Date()) {
	return m.automations.runAutomation({ accountId: user.accountId, automationId, now: at });
}

function findRun(user, automationId, contactId) {
	return m.AutomationRun.findOne({ accountId: user.accountId, automationId, contactId }).lean();
}

describe("a person on their way", () => {
	test("gets each email at its time, the third only once they read, and finishes", async () => {
		const user = await customer("series@example.com");
		const automation = await createAutomation(user, { name: "Series", steps: SERIES });
		assert.equal(automation.status, "off");
		assert.deepEqual(automation.problems, []);

		const turned = await turnOn(user, automation.id);
		assert.equal(turned.status, "on");
		assert.equal(turned.welcomeTurnedOff, true, "its first email goes as people join, so it replaces the welcome email");
		const newsletter = await m.Newsletter.findOne({ accountId: user.accountId, _id: user.newsletterId }).lean();
		assert.equal(newsletter.welcome.enabled, false);

		const jobs = published.length;
		const contact = await signUp(user, "reader@example.com");
		const entered = await findRun(user, automation.id, contact.id);
		assert.equal(entered.status, "active");
		assert.ok(published.slice(jobs).some(({ url }) => url.endsWith("/api/jobs/run-automation")), "a job is set for its first email");
		assert.deepEqual(emailsTo("reader@example.com"), [], "no welcome email: the automation's first email replaces it");

		assert.equal((await run(user, automation.id)).sent, 1);
		assert.deepEqual(emailsTo("reader@example.com"), ["First"]);
		const afterFirst = await findRun(user, automation.id, contact.id);
		assert.equal(String(afterFirst.stepId), automation.steps[2].id);
		assert.ok(afterFirst.dueAt.getTime() - Date.now() > 2 * DAY_MS - MINUTE_MS, "the second email waits two days");

		assert.equal((await run(user, automation.id)).sent, 0, "nothing is due yet");
		const day2 = new Date(Date.now() + 2 * DAY_MS + MINUTE_MS);
		assert.equal((await run(user, automation.id, day2)).sent, 1);
		assert.deepEqual(emailsTo("reader@example.com"), ["First", "Second"]);

		const day5 = new Date(Date.now() + 5 * DAY_MS + 2 * MINUTE_MS);
		assert.equal((await run(user, automation.id, day5)).sent, 0, "the third email waits for a sign that they read");
		const waiting = await findRun(user, automation.id, contact.id);
		assert.ok(waiting.readerWaitSince, "it waits as a reader to be");

		await m.Contact.updateOne({ accountId: user.accountId, _id: contact.id }, { $set: { lastOpenAt: new Date() } });
		const day6 = new Date(Date.now() + 6 * DAY_MS + 3 * MINUTE_MS);
		assert.equal((await run(user, automation.id, day6)).sent, 1);
		assert.deepEqual(emailsTo("reader@example.com"), ["First", "Second", "Third"]);
		const finished = await findRun(user, automation.id, contact.id);
		assert.equal(finished.status, "finished");

		const stored = await m.Automation.findOne({ accountId: user.accountId, _id: automation.id }).lean();
		assert.deepEqual([stored.stats.entered, stored.stats.finished], [1, 1]);
		assert.deepEqual(stored.steps.filter(({ type }) => type === "email").map(({ stats }) => stats.sent), [1, 1, 1]);
	});

	test("gets an email written as a whole HTML document as it is, its preview text first and the footer added", async () => {
		const user = await customer("designed@example.com");
		const page = '<!doctype html>\n<html lang="it"><head><title>Ciao</title><style>p{color:#111}</style></head><body><p>Ciao {{first_name|amica}}</p></body></html>';
		const automation = await createAutomation(user, { steps: [{ type: "email", subject: "Designed", previewText: "Dentro Sereno", content: page }] });
		await turnOn(user, automation.id);
		await signUp(user, "designed-reader@example.com");
		assert.equal((await run(user, automation.id)).sent, 1);

		const { html, text } = sesEmails.findLast(({ to }) => String(to).includes("designed-reader@example.com"));
		assert.ok(html.startsWith('<!doctype html>\n<html lang="it"><head><title>Ciao</title><style>p{color:#111}</style></head><body>'), html.slice(0, 160));
		assert.match(html, /<body>(?:<img [^>]*>)?<div style="display:none;[^"]*" data-preheader>Dentro Sereno/);
		assert.ok(html.includes("<p>Ciao amica</p>"));
		assert.ok(html.includes("You're receiving this because you subscribed to designed news."));
		assert.doesNotMatch(html, /&lt;!doctype/i, "its doctype never shows as text");
		assert.doesNotMatch(text, /doctype|&zwnj;/i);
		const stored = await m.Automation.findOne({ accountId: user.accountId, _id: automation.id }).lean();
		assert.equal(m.review.toAutomationEmail(stored.steps[0]).format, "html");
	});

	test("leaves at their next email once they unsubscribe, and never enters the same automation twice", async () => {
		const user = await customer("leaver@example.com");
		const automation = await createAutomation(user, { steps: SERIES });
		await turnOn(user, automation.id);
		const contact = await signUp(user, "gone@example.com");
		await run(user, automation.id);
		await m.Contact.updateOne({ accountId: user.accountId, _id: contact.id }, { $set: { status: "unsubscribed" } });
		assert.equal((await run(user, automation.id, new Date(Date.now() + 3 * DAY_MS))).sent, 0);
		const left = await findRun(user, automation.id, contact.id);
		assert.deepEqual([left.status, left.exitReason], ["exited", "unsubscribed"]);

		await m.Contact.updateOne({ accountId: user.accountId, _id: contact.id }, { $set: { status: "active" } });
		const entered = await m.automations.enterAutomations({ newsletter: { accountId: user.accountId, _id: user.newsletterId }, contact: { _id: contact.id, status: "active" }, trigger: "joined" });
		assert.deepEqual(entered, [], "once per contact, ever");
	});

	test("leaves at once through an email's unsubscribe link, which counts for the email they got last", async () => {
		const user = await customer("link-leaver@example.com");
		const automation = await createAutomation(user, { steps: SERIES });
		await turnOn(user, automation.id);
		const contact = await signUp(user, "link-gone@example.com");
		await run(user, automation.id);
		const token = createUnsubscribeToken({ contactId: contact.id, newsletterId: user.newsletterId });
		const response = await m.unsubscribeRoute.POST(new Request(`http://localhost:3000/api/unsubscribe?token=${token}`, { method: "POST" }));
		assert.equal(response.status, 200);

		const left = await findRun(user, automation.id, contact.id);
		assert.deepEqual([left.status, left.exitReason], ["exited", "unsubscribed"], "without waiting for their next email");
		const stored = await m.Automation.findOne({ accountId: user.accountId, _id: automation.id }).lean();
		assert.equal(stored.stats.exited, 1);
		assert.equal(stored.steps[0].stats.unsubscribed, 1, "the first email, the one they got last, counts it");
	});

	test("leaves when the email provider refuses their email, and gets none of the next ones", async () => {
		const user = await customer("refused@example.com");
		const automation = await createAutomation(user, { steps: SERIES });
		await turnOn(user, automation.id);
		const contact = await signUp(user, "refused-reader@example.com");
		sesState.failNext = { name: "sendSesEmail", error: Object.assign(new Error("Bad content"), { name: "MessageRejected" }) };
		assert.equal((await run(user, automation.id)).sent, 0);
		const left = await findRun(user, automation.id, contact.id);
		assert.deepEqual([left.status, left.exitReason], ["exited", "failed"]);
		assert.equal((await run(user, automation.id, new Date(Date.now() + 3 * DAY_MS))).sent, 0);
		assert.deepEqual(emailsTo("refused-reader@example.com"), []);
	});

	test("an email's counts only take the names it has", async () => {
		const user = await customer("counts@example.com");
		const automation = await createAutomation(user, { steps: SERIES });
		const email = { accountId: user.accountId, automationId: automation.id, stepId: automation.steps[0].id };
		await m.state.addEmailStats(email, { sent: 1, "sent.x": 1, $where: 1, constructor: 1, nope: 1 });
		const stored = await m.Automation.findOne({ accountId: user.accountId, _id: automation.id }).lean();
		assert.equal(stored.steps[0].stats.sent, 1);
		assert.deepEqual(Object.keys(stored.steps[0].stats).sort(), ["bounced", "clicked", "complained", "delivered", "done", "failed", "no", "opened", "sent", "unsubscribed", "yes"]);
		assert.equal(m.state.addEmailStats({ ...email, stepId: "steps.$" }, { sent: 1 }), null, "nor a step that isn't an ID");
	});

	test("nobody who joined before it was on enters, and it waits while it's off", async () => {
		const user = await customer("before-on@example.com");
		const automation = await createAutomation(user, { steps: SERIES });
		const early = await signUp(user, "early@example.com");
		await turnOn(user, automation.id);
		assert.equal(await findRun(user, automation.id, early.id), null);

		const late = await signUp(user, "late@example.com");
		await callApi("POST", `/api/v1/automations/${automation.id}/off`, { key: user.key });
		assert.deepEqual(await run(user, automation.id), { skipped: "automation is off" });
		assert.deepEqual(emailsTo("late@example.com"), []);
		await turnOn(user, automation.id);
		assert.equal((await run(user, automation.id)).sent, 1, "turned on again, the person who waited goes on");
		assert.ok(await findRun(user, automation.id, late.id));
	});
});

describe("tags", () => {
	test("one contact getting the tag starts it, joining with it too; tagging several at once never does", async () => {
		const user = await customer("tags@example.com");
		const automation = await createAutomation(user, {
			name: "Guide",
			trigger: { type: "tagged", tag: "ebook" },
			steps: [{ type: "email", subject: "Your guide", content: "<p>Here it is</p>" }],
		});
		await turnOn(user, automation.id);

		const joined = await signUp(user, "joined-tagged@example.com", { tags: ["ebook"] });
		assert.ok(await findRun(user, automation.id, joined.id), "joining with the tag");

		const existing = await signUp(user, "existing@example.com");
		assert.equal(await findRun(user, automation.id, existing.id), null);
		await signUp(user, "existing@example.com", { tags: ["ebook"] });
		assert.ok(await findRun(user, automation.id, existing.id), "an existing contact getting the tag through add_contact");

		const first = await signUp(user, "bulk-one@example.com");
		const second = await signUp(user, "bulk-two@example.com");
		const bulk = await callApi("POST", "/api/v1/contacts/tag", { key: user.key, body: { newsletter: user.slug, contacts: [first.id, second.id], tags: ["ebook"] } });
		assert.equal(bulk.body.changed, 2);
		await flushAfter();
		assert.equal(await findRun(user, automation.id, first.id), null, "tagging several contacts at once starts nothing");

		await callApi("POST", "/api/v1/contacts/untag", { key: user.key, body: { newsletter: user.slug, contacts: [first.id], tags: ["ebook"] } });
		await callApi("POST", "/api/v1/contacts/tag", { key: user.key, body: { newsletter: user.slug, contacts: [first.id], tags: ["ebook"] } });
		await flushAfter();
		assert.ok(await findRun(user, automation.id, first.id), "one contact at a time does");

		assert.equal((await run(user, automation.id)).sent, 3);
		assert.deepEqual(emailsTo("joined-tagged@example.com"), ["Welcome aboard", "Your guide"], "the newsletter keeps its welcome email beside a tag's automation");
	});
});

describe("limits", () => {
	test("two automation emails a day at most per person: a third waits for the next day", async () => {
		const user = await customer("per-day@example.com");
		const ids = [];
		for (const name of ["A", "B", "C"]) {
			const automation = await createAutomation(user, { name, steps: [{ type: "email", subject: name, content: "<p>Hi</p>" }] });
			await turnOn(user, automation.id);
			ids.push(automation.id);
		}
		const contact = await signUp(user, "busy@example.com");
		const sent = [];
		for (const id of ids) sent.push((await run(user, id)).sent);
		assert.deepEqual(sent, [1, 1, 0]);
		const waiting = await findRun(user, ids[2], contact.id);
		assert.ok(waiting.dueAt.getTime() > Date.now() + DAY_MS - 5 * MINUTE_MS, "the third waits until the first is a day old");
	});

	test("with the month's emails used up, its emails wait and its owner hears once; then they go", async () => {
		const user = await customer("month@example.com", { limitOverrides: { emailsPerMonth: 100 } });
		const automation = await createAutomation(user, { steps: SERIES });
		await turnOn(user, automation.id);
		await m.Account.updateOne({ _id: user.accountId }, { $set: { "usage.emailsSent": 100 } });
		const contact = await signUp(user, "patient@example.com");
		const waiting = await run(user, automation.id);
		assert.equal(waiting.waiting, "emails used up");
		assert.deepEqual(emailsTo("patient@example.com"), []);
		assert.ok(await m.Alert.exists({ accountId: user.accountId, key: "automations-waiting" }));

		await m.Account.updateOne({ _id: user.accountId }, { $set: { "usage.emailsSent": 0 } });
		assert.equal((await run(user, automation.id)).sent, 1);
		assert.equal((await findRun(user, automation.id, contact.id)).sentStepIds.length, 1);
	});

	test("turning on needs every email written and an hour between two emails", async () => {
		const user = await customer("problems@example.com");
		const automation = await createAutomation(user, {
			steps: [
				{ type: "email", subject: "", content: "<p>Hi</p>" },
				{ type: "email", subject: "Next", content: "<p>Too soon</p>" },
			],
		});
		assert.deepEqual(
			automation.problems.map(({ message }) => message),
			["Add a subject", "Wait at least an hour after the email before"]
		);
		const refused = await callApi("POST", `/api/v1/automations/${automation.id}/on`, { key: user.key });
		assert.equal(refused.status, 400);
		assert.equal(refused.body.error.message, "Add a subject");
	});
});

describe("edits", () => {
	test("an email taken out moves the people waiting for it to the next one, timed from the email before", async () => {
		const user = await customer("edits@example.com");
		const automation = await createAutomation(user, { steps: SERIES });
		await turnOn(user, automation.id);
		const contact = await signUp(user, "editor@example.com");
		await run(user, automation.id);
		const [first, , second, , third] = automation.steps;
		assert.equal(String((await findRun(user, automation.id, contact.id)).stepId), second.id);

		const kept = [first, { id: automation.steps[1].id, type: "wait", amount: 1, unit: "days" }, third].map((step) => ({
			id: step.id,
			type: step.type,
			...(step.type === "wait" ? { amount: step.amount, unit: step.unit } : { subject: step.subject, content: step.content }),
		}));
		const updated = await callApi("PATCH", `/api/v1/automations/${automation.id}`, { key: user.key, body: { steps: kept } });
		assert.equal(updated.status, 200, JSON.stringify(updated.body));
		assert.equal(updated.body.steps[0].stats.sent, 1, "an email kept by its id keeps its stats");
		const moved = await findRun(user, automation.id, contact.id);
		assert.equal(String(moved.stepId), third.id);
		const waitMs = moved.dueAt.getTime() - moved.lastSentAt.getTime();
		assert.equal(waitMs, DAY_MS, "timed from the email before, with the wait it has now");
	});

	test("a step taken out and put back under its id, as the canvas's undo does, gets its stats back", async () => {
		const user = await customer("undo@example.com");
		const automation = await createAutomation(user, { steps: SERIES });
		await turnOn(user, automation.id);
		await signUp(user, "undone@example.com");
		await run(user, automation.id);
		const steps = automation.steps.map((step) => ({
			id: step.id,
			type: step.type,
			...(step.type === "wait" ? { amount: step.amount, unit: step.unit } : { subject: step.subject, content: step.content }),
		}));
		const patch = (body) => callApi("PATCH", `/api/v1/automations/${automation.id}`, { key: user.key, body });

		const taken = await patch({ steps: steps.slice(2) });
		assert.equal(taken.status, 200, JSON.stringify(taken.body));
		assert.equal(taken.body.steps.length, 3);
		const back = await patch({ steps });
		assert.equal(back.body.steps[0].id, automation.steps[0].id);
		assert.equal(back.body.steps[0].stats.sent, 1, "the first email's sends come back with it");
		assert.equal("removedSteps" in back.body, false, "what it keeps for undo isn't part of the automation");
		assert.equal("removedSteps" in (await callApi("GET", `/api/v1/automations/${automation.id}`, { key: user.key })).body, false);
		assert.equal("removedSteps" in (await callTool(user.key, "get_automation", { id: automation.id })), false);

		await patch({ steps: steps.slice(2) });
		const other = await patch({ steps: [{ id: steps[0].id, type: "wait", amount: 1, unit: "days" }, ...steps.slice(2)] });
		assert.notEqual(other.body.steps[0].id, steps[0].id, "another type under its id is a new step");
	});
});

// A welcome, two days, then a condition: its yes and no branches each send their own email.
function splitAfterWelcome(check, { yes = "Yes", no = "No" } = {}) {
	return [
		{ type: "email", subject: "Welcome", content: "<p>Hello</p>" },
		{ type: "wait", amount: 2, unit: "days" },
		{
			type: "condition",
			check,
			yes: yes ? [{ type: "email", subject: yes, content: "<p>Yes</p>" }] : [],
			no: no ? [{ type: "email", subject: no, content: "<p>No</p>" }] : [],
		},
	];
}

describe("branches", () => {
	test("a condition sends people who opened the email before down yes, and the others down no", async () => {
		const user = await customer("opened-branch@example.com");
		const automation = await createAutomation(user, { steps: splitAfterWelcome({ type: "opened" }, { yes: "Thanks for reading", no: "In case you missed it" }) });
		assert.deepEqual(automation.problems, []);
		const condition = automation.steps[2];
		assert.equal(condition.type, "condition");
		assert.deepEqual([condition.yes.length, condition.no.length], [1, 1], "the API gives each branch's steps under its condition");
		await turnOn(user, automation.id);
		const reader = await signUp(user, "reader-branch@example.com");
		const skimmer = await signUp(user, "skimmer-branch@example.com");
		assert.equal((await run(user, automation.id)).sent, 2);

		await m.Message.updateOne({ accountId: user.accountId, kind: "automation", contactId: reader.id }, { $set: { openedAt: new Date() } });
		const day2 = new Date(Date.now() + 2 * DAY_MS + MINUTE_MS);
		assert.equal((await run(user, automation.id, day2)).sent, 2, "the condition picks each branch and its email goes in the same job");
		assert.deepEqual(emailsTo("reader-branch@example.com"), ["Welcome", "Thanks for reading"]);
		assert.deepEqual(emailsTo("skimmer-branch@example.com"), ["Welcome", "In case you missed it"]);

		for (const contact of [reader, skimmer]) assert.equal((await findRun(user, automation.id, contact.id)).status, "finished", "their branch's last email ends their path");
		const stored = await callApi("GET", `/api/v1/automations/${automation.id}`, { key: user.key });
		assert.deepEqual(stored.body.steps[2].branches, { yes: 1, no: 1 });
		assert.equal(stored.body.length, "2 days");
	});

	test("a tag or a segment picks the branch, and an empty branch ends the path", async () => {
		const user = await customer("tag-branch@example.com");
		const tagged = await createAutomation(user, { steps: splitAfterWelcome({ type: "tagged", tag: "vip" }, { yes: "For our VIPs", no: null }) });
		await turnOn(user, tagged.id);
		const vip = await signUp(user, "vip-branch@example.com", { tags: ["vip"] });
		const regular = await signUp(user, "regular-branch@example.com");
		const later = new Date(Date.now() + 2 * DAY_MS + MINUTE_MS);
		await run(user, tagged.id);
		await run(user, tagged.id, later);
		assert.deepEqual(emailsTo("vip-branch@example.com").filter((subject) => subject !== "Welcome aboard"), ["Welcome", "For our VIPs"]);
		assert.deepEqual(emailsTo("regular-branch@example.com").filter((subject) => subject !== "Welcome aboard"), ["Welcome"]);
		assert.equal((await findRun(user, tagged.id, regular.id)).status, "finished", "no steps down no: their path ends there");
		assert.equal((await findRun(user, tagged.id, vip.id)).sentStepIds.length, 2);

		const segment = await callApi("POST", "/api/v1/segments", { key: user.key, body: { newsletter: user.slug, name: "Fans", conditions: [{ field: "tag", op: "has", value: "fan" }] } });
		assert.equal(segment.status, 201, JSON.stringify(segment.body));
		const bySegment = await createAutomation(user, { steps: splitAfterWelcome({ type: "segment", segment: segment.body.id }, { yes: "Fan mail", no: "Hello again" }) });
		assert.equal(bySegment.steps[2].check.segment.name, "Fans");
		await turnOn(user, bySegment.id);
		await signUp(user, "fan-branch@example.com", { tags: ["fan"] });
		await signUp(user, "nonfan-branch@example.com");
		await run(user, bySegment.id);
		await run(user, bySegment.id, later);
		assert.ok(emailsTo("fan-branch@example.com").includes("Fan mail"));
		assert.ok(emailsTo("nonfan-branch@example.com").includes("Hello again"));

		const other = await customer("other-segment@example.com");
		const foreign = await callApi("POST", "/api/v1/automations", { key: other.key, body: { newsletter: other.slug, steps: splitAfterWelcome({ type: "segment", segment: segment.body.id }) } });
		assert.equal(foreign.status, 404, "another account's segment is never found");
	});

	test(`a condition ends its list, nests ${MAX_CONDITION_DEPTH} deep at most, and an opened check needs an email and a wait before it`, async () => {
		const user = await customer("branch-rules@example.com");
		const after = await callApi("POST", "/api/v1/automations", {
			key: user.key,
			body: { newsletter: user.slug, steps: [{ type: "condition", check: { type: "tagged", tag: "a" } }, { type: "email", subject: "After", content: "<p>x</p>" }] },
		});
		assert.equal(after.status, 400);
		assert.match(after.body.error.message, /condition ends the list/);

		// Conditions nested `levels` deep, each in the yes branch of the one before, the email in the innermost's.
		const nest = (levels, email = { type: "email", subject: "Deep", content: "<p>x</p>" }) => {
			let steps = [email];
			for (let level = levels; level > 0; level -= 1) steps = [{ type: "condition", check: { type: "tagged", tag: `level-${level}` }, yes: steps }];
			return steps;
		};
		const deepest = await callApi("POST", "/api/v1/automations", { key: user.key, body: { newsletter: user.slug, steps: nest(MAX_CONDITION_DEPTH) } });
		assert.equal(deepest.status, 201);
		let branch = deepest.body.steps;
		for (let level = 0; level < MAX_CONDITION_DEPTH; level += 1) branch = branch[0].yes;
		assert.equal(branch[0].subject, "Deep", "the API gives the steps back at every level");

		const tooDeep = await callApi("POST", "/api/v1/automations", { key: user.key, body: { newsletter: user.slug, steps: nest(MAX_CONDITION_DEPTH + 1) } });
		assert.equal(tooDeep.status, 400);
		assert.match(tooDeep.body.error.message, new RegExp(`conditions go ${MAX_CONDITION_DEPTH} deep at most`));

		const longSubject = await callApi("POST", "/api/v1/automations", {
			key: user.key,
			body: { newsletter: user.slug, steps: nest(4, { type: "email", subject: "x".repeat(AUTOMATION_LIMITS.subject + 1), content: "<p>x</p>" }) },
		});
		assert.equal(longSubject.status, 400, "steps deeper than the schema describes are checked all the same");
		assert.match(longSubject.body.error.message, /^steps\.0\.yes\.0\.yes\.0\.yes\.0\.yes\.0\.subject: /);

		const first = await createAutomation(user, { steps: [{ type: "condition", check: { type: "opened" }, yes: [{ type: "email", subject: "Hi", content: "<p>x</p>" }] }] });
		assert.deepEqual(first.problems.map(({ message }) => message), ["Put an email before it: it checks that one"]);
		const soon = await createAutomation(user, {
			steps: [
				{ type: "email", subject: "Hi", content: "<p>x</p>" },
				{ type: "condition", check: { type: "clicked" }, no: [{ type: "email", subject: "Again", content: "<p>x</p>" }] },
			],
		});
		assert.match(soon.problems[0].message, /Wait before it/);
		assert.equal((await callApi("POST", `/api/v1/automations/${soon.id}/on`, { key: user.key })).status, 400);
	});

	test("taking out a condition ends the paths of the people waiting in its branches", async () => {
		const user = await customer("branch-edit@example.com");
		const automation = await createAutomation(user, {
			steps: [
				{ type: "email", subject: "First", content: "<p>x</p>" },
				{ type: "wait", amount: 1, unit: "days" },
				{
					type: "condition",
					check: { type: "tagged", tag: "x" },
					no: [{ type: "wait", amount: 2, unit: "days" }, { type: "email", subject: "Later", content: "<p>x</p>" }],
				},
			],
		});
		await turnOn(user, automation.id);
		const contact = await signUp(user, "branch-edited@example.com");
		await run(user, automation.id);
		await run(user, automation.id, new Date(Date.now() + DAY_MS + MINUTE_MS));
		const waiting = await findRun(user, automation.id, contact.id);
		assert.equal(String(waiting.stepId), automation.steps[2].no[1].id, "down no, waiting for its email");

		const edited = await callApi("PATCH", `/api/v1/automations/${automation.id}`, {
			key: user.key,
			body: { steps: [{ id: automation.steps[0].id, type: "email", subject: "First", content: "<p>x</p>" }] },
		});
		assert.equal(edited.status, 200, JSON.stringify(edited.body));
		assert.equal((await findRun(user, automation.id, contact.id)).status, "finished");
	});
});

describe("actions", () => {
	test("change each person's contact as they reach them: a tag it adds starts that tag's automation, and the conditions after it see it", async () => {
		const user = await customer("actions@example.com");
		for (const field of [{ label: "Plan", type: "text" }, { label: "Level", type: "number" }]) {
			const created = await callApi("POST", "/api/v1/contacts/fields", { key: user.key, body: field });
			assert.equal(created.status, 201, JSON.stringify(created.body));
		}
		const club = await createAutomation(user, { trigger: { type: "tagged", tag: "onboarded" }, steps: [{ type: "email", subject: "Welcome to the club", content: "<p>x</p>" }] });
		await turnOn(user, club.id);
		const automation = await createAutomation(user, {
			steps: [
				{ type: "email", subject: "Lesson 1", content: "<p>x</p>" },
				{ type: "wait", amount: 1, unit: "days" },
				{ type: "action", action: { type: "remove_tag", tag: "not-onboarded" } },
				{ type: "action", action: { type: "add_tag", tag: "Onboarded" } },
				{ type: "action", action: { type: "set_field", field: "plan", value: "member" } },
				{ type: "action", action: { type: "set_field", field: "level", value: "2" } },
				{ type: "condition", check: { type: "tagged", tag: "onboarded" }, yes: [{ type: "email", subject: "You're in", content: "<p>x</p>" }] },
			],
		});
		assert.deepEqual(
			automation.steps.slice(2, 6).map(({ action }) => action.description),
			["Remove the tag “not-onboarded”", "Add the tag “onboarded”", "Set Plan to “member”", "Set Level to “2”"]
		);
		assert.deepEqual(automation.problems, []);
		await turnOn(user, automation.id);

		const contact = await signUp(user, "learner@example.com", { tags: ["not-onboarded"] });
		await run(user, automation.id);
		const people = await callApi("GET", `/api/v1/automations/${automation.id}/people`, { key: user.key });
		assert.equal(people.body.people[0].atAction, automation.steps[2].id, "after the email, they wait at the first action");

		const later = new Date(Date.now() + DAY_MS + MINUTE_MS);
		await run(user, automation.id, later);
		const changed = await m.Contact.findOne({ accountId: user.accountId, _id: contact.id }).lean();
		assert.deepEqual(changed.tags, ["onboarded"]);
		assert.deepEqual(changed.fields, { plan: "member", level: 2 });
		assert.deepEqual(emailsTo("learner@example.com").filter((subject) => subject !== "Welcome aboard"), ["Lesson 1", "You're in"], "the condition saw the tag added in the same job");
		assert.equal((await findRun(user, automation.id, contact.id)).status, "finished");
		const stored = await callApi("GET", `/api/v1/automations/${automation.id}`, { key: user.key });
		assert.deepEqual(stored.body.steps.slice(2, 6).map(({ done }) => done), [1, 1, 1, 1]);

		assert.ok(await findRun(user, club.id, contact.id), "the tag it added started the club's automation");
		await run(user, club.id, later);
		assert.ok(emailsTo("learner@example.com").includes("Welcome to the club"));
	});

	test("need what they change to turn on, refuse a field that isn't there or a value of the wrong type, and keep their field from being deleted", async () => {
		const user = await customer("action-rules@example.com");
		await callApi("POST", "/api/v1/contacts/fields", { key: user.key, body: { label: "Level", type: "number" } });

		const unfinished = await createAutomation(user, {
			steps: [{ type: "action", action: { type: "add_tag" } }, { type: "action", action: { type: "set_field" } }, { type: "action" }],
		});
		assert.deepEqual(
			unfinished.problems.map(({ message }) => message),
			["Pick the tag it adds", "Pick the field it updates", "Pick what it does"],
			"an automation that only changes contacts needs no email"
		);
		assert.equal((await callApi("POST", `/api/v1/automations/${unfinished.id}/on`, { key: user.key })).status, 400);

		const missing = await callApi("POST", "/api/v1/automations", {
			key: user.key,
			body: { newsletter: user.slug, steps: [{ type: "action", action: { type: "set_field", field: "plan", value: "x" } }] },
		});
		assert.equal(missing.status, 400);
		assert.match(missing.body.error.message, /action\.field: no such field \(the account has level\)/);
		const wrongType = await callApi("POST", "/api/v1/automations", {
			key: user.key,
			body: { newsletter: user.slug, steps: [{ type: "action", action: { type: "set_field", field: "level", value: "high" } }] },
		});
		assert.equal(wrongType.status, 400);
		assert.match(wrongType.body.error.message, /action\.value: level needs a number/);
		const badTag = await callApi("POST", "/api/v1/automations", {
			key: user.key,
			body: { newsletter: user.slug, steps: [{ type: "action", action: { type: "add_tag", tag: ",," } }] },
		});
		assert.equal(badTag.status, 400);
		assert.match(badTag.body.error.message, /^action\.tag: /);

		const clearing = await createAutomation(user, { name: "Reset", steps: [{ type: "action", action: { type: "set_field", field: "level", value: "" } }] });
		assert.equal(clearing.steps[0].action.description, "Clear Level");
		assert.deepEqual(clearing.problems, []);
		const deleted = await callApi("DELETE", "/api/v1/contacts/fields/level", { key: user.key });
		assert.equal(deleted.status, 409);
		assert.match(deleted.body.error.message, /"Reset" automation updates this field/);
	});
});

describe("other triggers", () => {
	test(`${AUTOMATION_LIMITS.emails} emails at most, ${AUTOMATION_LIMITS.contentTotal / 1000} KB of them in all`, async () => {
		const user = await customer("big-automation@example.com");
		const emails = (count, content = "<p>x</p>") => Array.from({ length: count }, (_, index) => ({ type: "email", subject: `Email ${index + 1}`, content }));
		const create = (steps) => callApi("POST", "/api/v1/automations", { key: user.key, body: { newsletter: user.slug, steps } });
		assert.equal((await create(emails(AUTOMATION_LIMITS.emails))).status, 201);
		const more = await create(emails(AUTOMATION_LIMITS.emails + 1));
		assert.equal(more.status, 400);
		assert.match(more.body.error.message, new RegExp(`${AUTOMATION_LIMITS.emails} emails at most`));

		const large = `<p>${"x".repeat(AUTOMATION_LIMITS.content - 7)}</p>`;
		const unknownSegment = { type: "condition", check: { type: "segment", segment: "0123456789abcdef01234567" } };
		const heavy = await create([...emails(Math.floor(AUTOMATION_LIMITS.contentTotal / large.length) + 1, large), unknownSegment]);
		assert.equal(heavy.status, 400, "the canvas saves them all in one request, and the limits come before any segment is looked up");
		assert.match(heavy.body.error.message, new RegExp(`in all\\. The limit is ${AUTOMATION_LIMITS.contentTotal / 1000} KB\\.$`));
	});

	test("its tools' schemas stay small however deep its conditions go: AI agents load them on every request", () => {
		for (const name of ["create_automation", "update_automation", "get_automation"]) {
			const action = m.registry.getAction(name);
			const size = JSON.stringify([m.reference.toJsonSchema(action.input), m.reference.toJsonSchema(action.output, "output")]).length;
			assert.ok(size < 30_000, `${name}: ${size} characters`);
		}
	});

	test("a click on an issue's link starts the automations whose link it leads to", async () => {
		const user = await customer("clicks@example.com");
		const guide = await createAutomation(user, { trigger: { type: "clicked", link: "https://www.Example.com/guide" }, steps: SERIES });
		assert.equal(guide.trigger.link, "example.com/guide");
		const any = await createAutomation(user, { trigger: { type: "clicked" }, steps: SERIES });
		await turnOn(user, guide.id);
		await turnOn(user, any.id);
		const contact = await signUp(user, "clicker@example.com");
		const message = { kind: "campaign", accountId: user.accountId, newsletterId: user.newsletterId, contactId: contact.id };

		assert.deepEqual(await m.automations.enterClicker({ message, url: "https://example.com/pricing" }), [any.id]);
		assert.deepEqual(await m.automations.enterClicker({ message, url: "https://example.com/guide/part-2?ref=issue" }), [guide.id]);
		assert.deepEqual(await m.automations.enterClicker({ message, url: "https://example.com/guide" }), [], "once each, ever");
		assert.deepEqual(await m.automations.enterClicker({ message: { ...message, kind: "automation" }, url: "https://example.com/guide" }), [], "only issues");
	});

	test("the account's other newsletter: its contacts and its segments start nothing here", async () => {
		const user = await customer("two-lists@example.com");
		const second = await callApi("POST", "/api/v1/newsletters", { key: user.key, body: { name: "Second list", slug: "two-lists-second" } });
		assert.equal(second.status, 201, JSON.stringify(second.body));
		const clicked = await createAutomation(user, { trigger: { type: "clicked" }, steps: SERIES });
		await turnOn(user, clicked.id);
		const elsewhere = await callApi("POST", "/api/v1/contacts", { key: user.key, body: { newsletter: "two-lists-second", email: "elsewhere@example.com" } });
		assert.ok([200, 201].includes(elsewhere.status), JSON.stringify(elsewhere.body));
		const message = { kind: "campaign", accountId: user.accountId, newsletterId: user.newsletterId, contactId: elsewhere.body.id };
		assert.deepEqual(await m.automations.enterClicker({ message, url: "https://example.com" }), [], "a message naming another newsletter's contact");

		const fans = await callApi("POST", "/api/v1/segments", { key: user.key, body: { newsletter: "two-lists-second", name: "Fans", conditions: [{ field: "tag", op: "has", value: "fan" }] } });
		assert.equal(fans.status, 201, JSON.stringify(fans.body));
		const narrowed = await createAutomation(user, { steps: SERIES });
		await m.Automation.updateOne({ accountId: user.accountId, _id: narrowed.id }, { $set: { "trigger.segmentId": fans.body.id } });
		await turnOn(user, narrowed.id);
		const fan = await signUp(user, "fan-two-lists@example.com", { tags: ["fan"] });
		assert.equal(await findRun(user, narrowed.id, fan.id), null, "only its own newsletter's segments pick people");
	});

	test("added: one contact at a time, by hand or through the API, into a live automation that takes them", async () => {
		const user = await customer("adder@example.com");
		const manual = await createAutomation(user, { trigger: { type: "added" }, steps: SERIES });
		const contact = await signUp(user, "picked@example.com");
		const off = await callApi("POST", `/api/v1/automations/${manual.id}/people`, { key: user.key, body: { contact: "picked@example.com" } });
		assert.equal(off.status, 409, "on first");
		await turnOn(user, manual.id);

		const added = await callTool(user.key, "add_to_automation", { id: manual.id, contact: "picked@example.com" });
		assert.deepEqual(added, { added: true });
		assert.equal((await findRun(user, manual.id, contact.id)).trigger, "added");
		assert.deepEqual(await callTool(user.key, "add_to_automation", { id: manual.id, contact: contact.id }), { added: false }, "once per contact");

		const joined = await createAutomation(user, { steps: SERIES });
		await turnOn(user, joined.id);
		const refused = await callApi("POST", `/api/v1/automations/${joined.id}/people`, { key: user.key, body: { contact: "picked@example.com" } });
		assert.equal(refused.status, 409, "only automations that start when someone is added take people by hand");
	});
});

describe("checks", () => {
	test("an email the content check holds keeps the people who reach it waiting until an admin approves it", async () => {
		const user = await customer("held@example.com");
		const automation = await createAutomation(user, { steps: [{ type: "email", subject: "Held", content: "<p>Hi</p>" }] });
		await turnOn(user, automation.id);
		const stored = await m.Automation.findOne({ accountId: user.accountId, _id: automation.id }).lean();
		const newsletter = await m.Newsletter.findOne({ accountId: user.accountId, _id: user.newsletterId }).lean();
		const input = m.contentReview.getReviewInput({ campaign: m.review.toAutomationEmail(stored.steps[0]), newsletter });
		const hash = m.contentReview.hashReviewInput(input);
		await m.Automation.updateOne(
			{ accountId: user.accountId, _id: automation.id },
			{ $set: { [`reviews.${automation.steps[0].id}`]: { hash, outcome: "block", categories: ["scam"], reasons: ["Test"], checkedAt: new Date() } } }
		);
		const contact = await signUp(user, "waits-for-review@example.com");
		assert.equal((await run(user, automation.id)).sent, 0);
		const waiting = await findRun(user, automation.id, contact.id);
		assert.equal(waiting.status, "active");

		const got = await callApi("GET", `/api/v1/automations/${automation.id}`, { key: user.key });
		assert.deepEqual(got.body.steps[0].review, { status: "in_review", note: null }, "its owner sees In review, never why");

		const approved = await m.decisions.approveAutomationEmailReview({ automationId: automation.id, stepId: automation.steps[0].id, admin: { email: "admin@example.com" } });
		assert.deepEqual(approved, { ok: true });
		assert.equal((await run(user, automation.id, new Date(Date.now() + 2 * 60 * MINUTE_MS))).sent, 1);
		assert.deepEqual(emailsTo("waits-for-review@example.com"), ["Held"]);
	});

	test("complaints over the pause level turn it off and tell its owner; the people in it wait", async () => {
		const user = await customer("complaints@example.com");
		const automation = await createAutomation(user, { steps: SERIES });
		await turnOn(user, automation.id);
		await m.Automation.updateOne(
			{ accountId: user.accountId, _id: automation.id, "steps._id": automation.steps[0].id },
			{ $set: { "steps.$.stats.sent": 1000, "steps.$.stats.complained": 2 } }
		);
		assert.equal(await m.automations.recheckAutomation({ accountId: user.accountId, automationId: automation.id }), "pause");
		const paused = await m.Automation.findOne({ accountId: user.accountId, _id: automation.id }).lean();
		assert.deepEqual([paused.status, paused.pauseCode], ["off", "high_rates"]);
		assert.ok(await m.Alert.exists({ accountId: user.accountId, key: `automation-paused-${automation.id}` }));
	});
});

// Its emails to contacts the account never emailed go in steps across the account, like a campaign's first send: past the
// first step's room, the next ones wait for what came back from the ones before, and over a level it stops.
describe("new contacts in steps", () => {
	const loadAutomation = (user, id) => m.Automation.findOne({ accountId: user.accountId, _id: id }).lean();

	// One email to people added to it, on.
	async function liveAutomation(user) {
		const automation = await createAutomation(user, { trigger: { type: "added" }, steps: [{ type: "email", subject: "Hello", content: "<p>Hi</p>" }] });
		await turnOn(user, automation.id);
		return automation;
	}

	// Contacts imported, who never got an email unless set says otherwise, each due at its email now.
	async function addPeople(user, automation, count, prefix, set = {}) {
		const stored = await loadAutomation(user, automation.id);
		const contacts = await m.Contact.insertMany(
			Array.from({ length: count }, (_, index) => ({
				accountId: user.accountId,
				newsletterId: user.newsletterId,
				email: `${prefix}${index}@example.org`,
				status: "active",
				source: "import",
				...set,
			}))
		);
		const at = new Date(Date.now() - MINUTE_MS);
		await m.AutomationRun.insertMany(
			contacts.map(({ _id }) => ({
				accountId: user.accountId,
				newsletterId: user.newsletterId,
				automationId: stored._id,
				contactId: _id,
				trigger: "added",
				stepId: stored.steps[0]._id,
				dueAt: at,
				passedAt: at,
				enteredAt: at,
			}))
		);
		return contacts;
	}

	// The account's emails to new contacts from `at`, as they were written then: an automation's first step, or another send's
	// (kind campaign). bounced of them bounced, the others delivered.
	async function newContactEmails(user, { count, bounced = 0, at = new Date(Date.now() - 40 * MINUTE_MS), automation = null, kind = "automation" }) {
		const stored = automation && (await loadAutomation(user, automation.id));
		await m.Message.collection.insertMany(
			Array.from({ length: count }, (_, index) => ({
				accountId: new mongoose.Types.ObjectId(user.accountId),
				newsletterId: new mongoose.Types.ObjectId(user.newsletterId),
				...(stored ? { automationId: stored._id, stepId: stored.steps[0]._id } : { campaignId: new mongoose.Types.ObjectId() }),
				contactId: new mongoose.Types.ObjectId(),
				kind,
				email: `earlier${index}@example.net`,
				provider: "other",
				firstSend: true,
				status: index < bounced ? "bounced" : "delivered",
				sentAt: at,
				...(index < bounced ? { bouncedAt: at } : { deliveredAt: at }),
				createdAt: at,
				updatedAt: at,
			}))
		);
		if (stored) {
			await m.Automation.updateOne({ accountId: user.accountId, _id: stored._id }, { $set: { firstSend: { since: new Date(at.getTime() - MINUTE_MS), allowed: count, step: 0 } } });
		}
	}

	test("past its first step, the next new contacts wait for what came back from it, then go in the next step", async () => {
		const user = await customer("steps@example.com");
		const automation = await liveAutomation(user);
		await newContactEmails(user, { count: 1000, automation });
		const next = await addPeople(user, automation, 5, "step-two");

		assert.equal((await run(user, automation.id)).sent, 0, "its first step's room is used up");
		const checking = await loadAutomation(user, automation.id);
		assert.ok(checking.firstSend.checkAt > new Date(), "a check reads the first step's results");
		assert.equal((await findRun(user, automation.id, next[0]._id)).dueAt.getTime(), checking.firstSend.checkAt.getTime(), "they're due at the check");

		const checkAt = new Date(checking.firstSend.checkAt.getTime() + MINUTE_MS);
		assert.equal((await run(user, automation.id, checkAt)).sent, 5, "good results let the next step go");
		const stepped = await loadAutomation(user, automation.id);
		assert.deepEqual([stepped.firstSend.step, stepped.firstSend.allowed], [1, 2000]);
		const messages = await m.Message.find({ accountId: user.accountId, automationId: automation.id, contactId: { $in: next.map(({ _id }) => _id) } }).lean();
		assert.deepEqual(
			messages.map(({ firstSend }) => firstSend),
			[true, true, true, true, true],
			"they count in its steps"
		);
	});

	test("over the pause level it turns itself off and its owner hears why; turned back on, the next step goes", async () => {
		const user = await customer("steps-pause@example.com");
		const automation = await liveAutomation(user);
		await newContactEmails(user, { count: 1000, bounced: 30, automation });
		const next = await addPeople(user, automation, 3, "after-pause");
		await run(user, automation.id);
		const { firstSend } = await loadAutomation(user, automation.id);

		const stopped = await run(user, automation.id, new Date(firstSend.checkAt.getTime() + MINUTE_MS));
		assert.deepEqual([stopped.sent ?? 0, stopped.stopped], [0, "new contacts"]);
		const paused = await loadAutomation(user, automation.id);
		assert.deepEqual([paused.status, paused.pauseCode], ["off", "first_send"]);
		assert.match(paused.pauseReason, /^The first 1000 new contacts had a bounce rate of 3\.00% \(limit 2\.50%\)\. Take out the contacts you can't vouch for/);
		assert.ok(await m.Alert.exists({ accountId: user.accountId, key: `automation-paused-${automation.id}` }), "its owner hears of it");
		assert.equal((await m.Account.findById(user.accountId).lean()).status, "active", "not blocked");

		await turnOn(user, automation.id);
		const resumed = await loadAutomation(user, automation.id);
		assert.deepEqual([resumed.firstSend.step, resumed.firstSend.allowed, Boolean(resumed.firstSend.resumedAt)], [1, 1000, true], "the next step, the second's size");
		assert.equal((await run(user, automation.id, new Date(Date.now() + 2 * 60 * MINUTE_MS))).sent, 3);
		assert.equal((await findRun(user, automation.id, next[0]._id)).status, "finished");
	});

	test("over the block level the account is blocked and it turns off", async () => {
		const user = await customer("steps-block@example.com");
		const automation = await liveAutomation(user);
		await newContactEmails(user, { count: 1000, bounced: 60, automation });
		await addPeople(user, automation, 2, "after-block");
		await run(user, automation.id);
		const { firstSend } = await loadAutomation(user, automation.id);

		await run(user, automation.id, new Date(firstSend.checkAt.getTime() + MINUTE_MS));
		const account = await m.Account.findById(user.accountId).lean();
		assert.deepEqual([account.status, account.pausedBy], ["paused", "slice"]);
		const off = await loadAutomation(user, automation.id);
		assert.deepEqual([off.status, off.pauseCode, off.pauseReason], ["off", "first_send", "Its account was blocked"]);
	});

	test("form signups of the last days and contacts who got an issue go at once, while new contacts wait", async () => {
		const user = await customer("steps-known@example.com");
		const automation = await liveAutomation(user);
		await newContactEmails(user, { count: 1000, automation });
		const [signup] = await addPeople(user, automation, 1, "form-signup", { formSignupAt: new Date() });
		const [reader] = await addPeople(user, automation, 1, "issue-reader", { lastIssueAt: new Date(Date.now() - 30 * 86_400_000), lastSentAt: new Date() });
		const [stranger] = await addPeople(user, automation, 1, "stranger");

		assert.equal((await run(user, automation.id)).sent, 2);
		assert.equal((await findRun(user, automation.id, signup._id)).status, "finished");
		assert.equal((await findRun(user, automation.id, reader._id)).status, "finished");
		assert.equal((await findRun(user, automation.id, stranger._id)).status, "active", "a new contact waits for the check");
		const sentTo = await m.Message.find({ accountId: user.accountId, automationId: automation.id, contactId: { $in: [signup._id, reader._id] } }).lean();
		assert.ok(sentTo.every(({ firstSend }) => !firstSend), "they're not new contacts");
	});

	test("the account's other new contacts of the week count: a campaign's leave less room for its first step", async () => {
		const user = await customer("steps-account@example.com");
		await newContactEmails(user, { count: 960, kind: "campaign", at: new Date(Date.now() - 86_400_000) });
		const automation = await liveAutomation(user);
		await addPeople(user, automation, 50, "account-wide");

		assert.equal((await run(user, automation.id)).sent, 40, "1,000 less the 960 its campaign reached");
		const started = await loadAutomation(user, automation.id);
		assert.equal(started.firstSend.allowed, 40);
		assert.ok(started.firstSend.accountSince, "the check reads the account's other new contacts with its own");
	});

	test("a hold its check places says whether the emails that led to it are its own", async () => {
		const original = m.siteExtensions.sendCheck;
		try {
			for (const [email, isOwn, expected] of [
				["steps-own-hold@example.com", true, /^Few read them, from the automation “[^”]+”$/],
				["steps-other-hold@example.com", false, /^Few read them, read at a check of the automation “[^”]+”$/],
			]) {
				const user = await customer(email);
				const automation = await liveAutomation(user);
				await newContactEmails(user, { count: 1000, automation });
				await addPeople(user, automation, 1, "waits");
				await run(user, automation.id);
				const { firstSend } = await loadAutomation(user, automation.id);
				m.siteExtensions.sendCheck = { judgeAutomation: async () => ({ hold: "account", reason: "Few read them", isOwn, checkAt: null }) };
				const stopped = await run(user, automation.id, new Date(firstSend.checkAt.getTime() + MINUTE_MS));
				assert.equal(stopped.sent ?? 0, 0);
				assert.match((await m.Account.findById(user.accountId).lean()).sendingHold.reason, expected);
				m.siteExtensions.sendCheck = original;
			}
		} finally {
			m.siteExtensions.sendCheck = original;
		}
	});

	test("an account whose sending waits for a person holds its automations, but for people who just signed up; released, they go on", async () => {
		const user = await customer("steps-hold@example.com");
		const automation = await liveAutomation(user);
		const [signup] = await addPeople(user, automation, 1, "held-signup", { formSignupAt: new Date() });
		const [reader] = await addPeople(user, automation, 1, "held-reader", { lastIssueAt: new Date(Date.now() - 86_400_000), lastSentAt: new Date() });
		const account = await m.Account.findById(user.accountId).lean();
		assert.equal(await m.checks.holdAccount({ account, reason: "Gmail opened 3.0% of the account's first 300 emails (under 15.0%)" }), true);

		assert.equal((await run(user, automation.id)).sent, 1, "a form signup's goes on, like a welcome email");
		assert.equal((await findRun(user, automation.id, signup._id)).status, "finished");
		assert.equal((await findRun(user, automation.id, reader._id)).status, "active", "the others wait for the look");

		const jobs = published.length;
		assert.deepEqual(await m.checks.releaseAccountHold({ accountId: user.accountId, admin: { email: "admin@example.com" }, queue: async () => {} }), { ok: true, resumed: 0 });
		assert.ok(
			published.slice(jobs).some(({ url, body }) => url.endsWith("/api/jobs/run-automation") && body?.automationId === automation.id),
			"its job is set at once"
		);
		assert.equal((await run(user, automation.id, new Date(Date.now() + 2 * 60 * MINUTE_MS))).sent, 1);
		assert.equal((await findRun(user, automation.id, reader._id)).status, "finished");
	});
});

describe("the API and MCP", () => {
	test("create from a template, list the people, and take one out", async () => {
		const user = await customer("agent@example.com");
		const created = await callTool(user.key, "create_automation", { newsletter: user.slug, template: "lead-magnet" });
		assert.equal(created.trigger.type, "tagged");
		assert.equal(created.trigger.tag, "guide");
		assert.match(created.problems[0].message, /button/i, "its button needs its link before it can go on");
		assert.equal(created.name, "Lead magnet");
		const blank = await callTool(user.key, "create_automation", { newsletter: user.slug, template: "blank" });
		assert.equal(blank.name, "Untitled automation", "a blank one isn't named after a template");
		assert.equal(blank.steps.length, 1);

		const automation = await createAutomation(user, { steps: SERIES });
		assert.equal(automation.name, "Untitled automation");
		await turnOn(user, automation.id);
		const contact = await signUp(user, "listed@example.com");
		const people = await callTool(user.key, "list_automation_people", { id: automation.id });
		assert.equal(people.people.length, 1);
		assert.equal(people.people[0].contact.email, "listed@example.com");
		assert.equal(people.people[0].nextEmail.number, 1);

		const removed = await callTool(user.key, "remove_from_automation", { id: automation.id, contact: "listed@example.com" });
		assert.deepEqual(removed, { removed: true });
		const gone = await findRun(user, automation.id, contact.id);
		assert.deepEqual([gone.status, gone.exitReason], ["exited", "removed"]);

		const listed = await callTool(user.key, "list_automations", { newsletter: user.slug });
		assert.deepEqual(listed.automations.map(({ people }) => people.exited).sort(), [0, 0, 1]);
		const deleted = await callApi("DELETE", `/api/v1/automations/${automation.id}`, { key: user.key });
		assert.deepEqual(deleted.body, { id: automation.id, deleted: true });
		assert.equal((await callApi("GET", `/api/v1/automations/${automation.id}`, { key: user.key })).status, 404);
	});

	test("another account's automation is never found", async () => {
		const owner = await customer("owner-auto@example.com");
		const other = await customer("other-auto@example.com");
		const automation = await createAutomation(owner, { steps: SERIES });
		for (const [method, path] of [
			["GET", `/api/v1/automations/${automation.id}`],
			["PATCH", `/api/v1/automations/${automation.id}`],
			["POST", `/api/v1/automations/${automation.id}/on`],
			["POST", `/api/v1/automations/${automation.id}/people`],
			["DELETE", `/api/v1/automations/${automation.id}`],
		]) {
			const body = { PATCH: { name: "Mine" }, POST: path.endsWith("/people") ? { contact: "someone@example.com" } : undefined }[method];
			const response = await callApi(method, path, { key: other.key, body });
			assert.equal(response.status, 404, `${method} ${path}`);
		}
		assert.equal((await m.Automation.findOne({ accountId: owner.accountId, _id: automation.id }).lean()).status, "off");
	});
});
