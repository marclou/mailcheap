import "server-only";
import { Types } from "mongoose";
import { blockAccount } from "@/lib/account-blocks";
import { scoped } from "@/lib/account-scope";
import { codedError, getAccountSendProblem, isTrustedAccount } from "@/lib/account-state";
import { sendAlert } from "@/lib/alerts";
import { getEmailReviewStatuses, reviewAutomationEmail, reviewAutomationEmails, toAutomationEmail } from "@/lib/automation-review";
import {
	AUTOMATION_LIMITS,
	EMAILS_PER_PERSON_PER_DAY,
	MIN_GAP_HOURS,
	READERS_FROM_EMAIL,
	READER_WAIT_DAYS,
	findAutomationProblems,
	findBranchStop,
	findEmailBefore,
	findNextStop,
	getEmailNumber,
	getLiveAutomationsLimit,
	getStepId,
	getWaitBefore,
	isReader,
	isStop,
	listEmails,
	mapRemovedStops,
	matchesLink,
} from "@/lib/automation-rules";
import { EXIT_BY_STATUS, addEmailStats, exitRun, getAutomationPath, pauseAutomation } from "@/lib/automation-state";
import { MAX_TAGS, cleanTags, readFieldValue } from "@/lib/contact-fields";
import { FIRST_SEND, LIMITS, getAppUrl, isCloud, isSendingEnabled } from "@/lib/config";
import { connectDb } from "@/lib/db";
import { NEW_CONTACT_KINDS, RESULT_FIELDS, countResults, findUnsettled, getFirstSendProblem, getResumeStepSize } from "@/lib/first-send";
import { formatCount, formatDate, formatNumber } from "@/lib/format";
import { CHANGE_PLAN_PATH, getAccountLimits, getSignupScale } from "@/lib/plans";
import { mailboxProvider } from "@/lib/providers";
import { describeRate, judgeRates } from "@/lib/rate-levels";
import { findContactSegments, findSectionSegments } from "@/lib/segment-queries";
import { loadSender } from "@/lib/sender";
import { isSenderReviewOn, loadSenderReview, reviewBeforeAutomationEmails, reviewBeforeSignupEmails } from "@/lib/sender-review";
import { SENDER_PENDING_STATUSES } from "@/lib/sender-review-codes";
import { getSendingDomain } from "@/lib/sender-rules";
import { getSenderWarmup } from "@/lib/sender-warmup";
import { MONTH_USED_UP_REASON, publishBatchRetry, publishJob, sendMessageBatch } from "@/lib/sending";
import { holdAccount } from "@/lib/sending-checks";
import { BULK_MESSAGE_KINDS, MAX_BATCH_MESSAGES, getSendProblem, isRecentSignup } from "@/lib/sending-rules";
import { siteExtensions } from "@/lib/site-extensions";
import { rollUsagePeriod } from "@/lib/usage";
import { isObjectIdString } from "@/lib/validation";
import Account from "@/models/Account";
import Automation from "@/models/Automation";
import AutomationRun from "@/models/AutomationRun";
import Contact from "@/models/Contact";
import Message from "@/models/Message";
import Newsletter from "@/models/Newsletter";

export const RUN_PATH = "/api/jobs/run-automation";
// What turned an automation off on its own (models/Automation.js pauseCode), which its page explains.
export const PAUSE_CODES = { rates: "high_rates", provider: "provider_refused", firstSend: "first_send" };

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
// QStash's free plan delays a message 7 days at most (lib/scheduling.js): a later run wakes up on the way.
const MAX_WAIT_MS = 6 * DAY_MS;
// A run due this long ago that no job came for is behind: the next signup or the hourly check schedules it again.
const LATE_MS = 10 * MINUTE_MS;
// An email on its way holds its person this long, then the job looks at what became of it.
const SENDING_LEASE_MS = HOUR_MS;
// Waiting for something outside the automation (sending, a review, the plan): looked at again later.
const RETRY_MS = HOUR_MS;
const RUN_BUDGET_MS = 4 * MINUTE_MS;
// Each newsletter's automation emails in 10 minutes, Starter's, which bigger plans multiply like its signup emails: a
// flood of signups goes out over the next minutes instead of at once.
const FLOOD_WINDOW_MS = 10 * MINUTE_MS;
// The owner hears once in this long that the month's emails ran out.
const WAITING_ALERT_MINUTES = 3 * 24 * 60;
function toObjectId(id) {
	return new Types.ObjectId(String(id));
}

function later(now, ms) {
	return new Date(now.getTime() + ms);
}

function findStep(automation, stepId) {
	return automation.steps.find((step) => getStepId(step) === String(stepId)) ?? null;
}

// The run of its job that QStash has next: only an earlier one is published, so a signup flood publishes a few.
export async function scheduleRun(automation, at, now = new Date()) {
	const runAt = new Date(Math.max(at.getTime(), now.getTime()));
	const { modifiedCount } = await Automation.updateOne(
		{
			accountId: automation.accountId,
			_id: automation._id,
			deletedAt: null,
			$or: [{ nextRunAt: null }, { nextRunAt: { $gt: runAt } }, { nextRunAt: { $lt: later(now, -LATE_MS) } }],
		},
		{ $set: { nextRunAt: runAt } }
	);
	if (!modifiedCount) return false;
	const notBefore = Math.floor(Math.min(runAt.getTime(), now.getTime() + MAX_WAIT_MS) / 1000);
	await publishJob({
		url: `${getAppUrl()}${RUN_PATH}`,
		body: { accountId: String(automation.accountId), automationId: String(automation._id) },
		notBefore,
		deduplicationId: `automation-${automation._id}-${notBefore}`,
		flowControl: { key: `automations-${automation.accountId}`, parallelism: 1 },
	});
	return true;
}

// The next run at its earliest person's time, once this one is done with what's due.
async function scheduleNext(automation, now) {
	const next = await AutomationRun.findOne({ accountId: automation.accountId, automationId: automation._id, status: "active" })
		.sort({ dueAt: 1 })
		.select({ dueAt: 1 })
		.lean();
	if (!next?.dueAt) return null;
	const at = next.dueAt.getTime() <= now.getTime() ? later(now, MINUTE_MS) : next.dueAt;
	await scheduleRun(automation, at, now);
	return at;
}

async function isInSegment(automation, contact, segmentId) {
	const account = { _id: automation.accountId };
	const segments = await findSectionSegments(account, automation.newsletterId, [segmentId]);
	return (await findContactSegments(account, contact, segments)).length > 0;
}

// When a stop is due: its waits after the stop they passed (anchor), and an email at least MIN_GAP_HOURS after the last one
// they got, whatever conditions came between.
function getDueAt(next, anchor, lastSentAt) {
	const due = new Date(new Date(anchor).getTime() + next.waitMs);
	if (next.step.type !== "email" || !lastSentAt) return due;
	return new Date(Math.max(due.getTime(), new Date(lastSentAt).getTime() + MIN_GAP_HOURS * HOUR_MS));
}

// One contact into one live automation of their newsletter, at its first stop, unless they're in it already or its segment
// leaves them out. True when they entered.
async function enterOne({ automation, contact, trigger, now }) {
	const { accountId } = automation;
	if (contact.newsletterId && String(contact.newsletterId) !== String(automation.newsletterId)) return false;
	if (automation.trigger?.segmentId && !(await isInSegment(automation, contact, automation.trigger.segmentId))) return false;
	const first = findNextStop(automation.steps);
	if (!first) return false;
	const dueAt = getDueAt(first, now, null);
	try {
		await AutomationRun.create({
			accountId,
			newsletterId: automation.newsletterId,
			automationId: automation._id,
			contactId: contact._id,
			trigger,
			stepId: first.step._id,
			dueAt,
			passedAt: now,
			enteredAt: now,
		});
	} catch (error) {
		if (error?.code === 11000) return false;
		throw error;
	}
	await Automation.updateOne({ accountId, _id: automation._id }, { $inc: { "stats.entered": 1 } });
	await scheduleRun(automation, dueAt, now);
	return true;
}

// Someone just joined the newsletter, got tags (trigger "tagged") or clicked a link in an issue (trigger "clicked", url):
// the live automations it starts, each once per contact. Nobody enters an automation for what happened before it was on.
// The IDs of the automations they entered.
export async function enterAutomations({ newsletter, contact, trigger, tags = [], url = null, now = new Date() }) {
	if (contact?.status !== "active") return [];
	await connectDb();
	const { accountId } = newsletter;
	const filter = { accountId, newsletterId: newsletter._id, status: "on", deletedAt: null, "trigger.type": trigger };
	if (trigger === "tagged") {
		const added = cleanTags(tags);
		if (added.length === 0) return [];
		filter["trigger.tag"] = { $in: added };
	}
	const automations = await Automation.find(filter).select({ accountId: 1, newsletterId: 1, steps: 1, trigger: 1, nextRunAt: 1 }).lean();
	const entered = [];
	for (const automation of automations) {
		if (trigger === "clicked" && !matchesLink(url ?? "", automation.trigger?.link)) continue;
		if (await enterOne({ automation, contact, trigger, now })) entered.push(String(automation._id));
	}
	return entered;
}

// A reader clicked a link in an issue (lib/email-events.js, once the click is a person's): the clicked automations of its
// newsletter whose link it leads to start for them.
export async function enterClicker({ message, url, now = new Date() }) {
	if (message?.kind !== "campaign" || !message.contactId) return [];
	const contact = await Contact.findOne({ accountId: message.accountId, _id: message.contactId }).select({ status: 1, newsletterId: 1 }).lean();
	if (!contact) return [];
	return enterAutomations({ newsletter: { accountId: message.accountId, _id: message.newsletterId }, contact, trigger: "clicked", url, now });
}

// One contact added to a live automation that starts when someone is added to it, by hand or through the API. False when
// they're in it already, or its segment leaves them out.
export async function addToAutomation({ automation, contact, now = new Date() }) {
	if (automation.trigger?.type !== "added") throw codedError({ code: "conflict", message: "This automation starts on its own trigger: only one that starts when someone is added to it takes people by hand" });
	if (automation.status !== "on") throw codedError({ code: "conflict", message: "Turn the automation on first" });
	if (contact.status !== "active") throw codedError({ code: "conflict", message: "Only active contacts can be added to an automation" });
	return enterOne({ automation, contact, trigger: "added", now });
}

// A new subscriber (lib/signup-holds.js): the automations their joining starts, and those of the tags they joined with.
export async function enterNewSubscriber({ newsletter, contact }) {
	const joined = await enterAutomations({ newsletter, contact, trigger: "joined" });
	const tagged = contact.tags?.length ? await enterAutomations({ newsletter, contact, trigger: "tagged", tags: contact.tags }) : [];
	return [...joined, ...tagged];
}

// The end of their path: they got everything it had for them. set: what else the run keeps.
async function finishRun(run, endedAt, { set = {}, filter = {}, push = {} } = {}) {
	const { modifiedCount } = await AutomationRun.updateOne(
		{ accountId: run.accountId, _id: run._id, status: "active", ...filter },
		{ $set: { status: "finished", endedAt, ...set }, $unset: { stepId: 1, dueAt: 1, messageId: 1, readerWaitSince: 1 }, ...push }
	);
	if (modifiedCount) await Automation.updateOne({ accountId: run.accountId, _id: run.automationId }, { $inc: { "stats.finished": 1 } });
	return modifiedCount > 0;
}

// Its email went out: on to the next stop on its path, as long after it as the waits between them say (an email an hour at
// least), or done.
async function advanceRun(run, automation, sentAt) {
	const next = findNextStop(automation.steps, run.stepId);
	const filter = { stepId: run.stepId };
	const sent = { $addToSet: { sentStepIds: run.stepId } };
	if (!next) return void (await finishRun(run, sentAt, { set: { lastSentAt: sentAt }, filter, push: sent }));
	await AutomationRun.updateOne(
		{ accountId: run.accountId, _id: run._id, status: "active", ...filter },
		{
			$set: { stepId: next.step._id, dueAt: getDueAt(next, sentAt, sentAt), lastSentAt: sentAt, passedAt: sentAt },
			$unset: { messageId: 1, readerWaitSince: 1 },
			...sent,
		}
	);
}

// What a condition finds for this person: that they opened or clicked the email before it on their path, have its tag, or
// are in its segment as they are now.
async function checkCondition({ account, automation, step, contact }) {
	const { type, tag, segmentId } = step.check ?? {};
	if (type === "tagged") return Boolean(tag) && (contact.tags ?? []).includes(tag);
	if (type === "segment") return Boolean(segmentId) && isInSegment(automation, contact, segmentId);
	const before = findEmailBefore(automation.steps, getStepId(step));
	if (!before) return false;
	const message = await Message.findOne({
		accountId: account._id,
		kind: "automation",
		automationId: automation._id,
		stepId: before.step._id,
		contactId: contact._id,
	})
		.select({ openedAt: 1, clickedAt: 1 })
		.lean();
	if (type === "clicked") return Boolean(message?.clickedAt);
	return Boolean(message?.openedAt || message?.clickedAt);
}

// Past a condition or an action, on to next, its waits counted from now, or to the end of their path without one, and
// the step's count. The run as it is after, or null when it ended or another job moved it first.
async function moveRun({ account, automation, run, step, next, now, stat }) {
	const filter = { stepId: run.stepId, messageId: null };
	let passed;
	let after = null;
	if (next) {
		const set = { stepId: next.step._id, dueAt: getDueAt(next, now, run.lastSentAt), passedAt: now };
		const { modifiedCount } = await AutomationRun.updateOne(
			{ accountId: account._id, _id: run._id, status: "active", ...filter },
			{ $set: set, $unset: { readerWaitSince: 1 } }
		);
		passed = modifiedCount > 0;
		if (passed) after = { ...run, ...set, readerWaitSince: null };
	} else passed = await finishRun(run, now, { filter });
	if (passed) await Automation.updateOne({ accountId: account._id, _id: automation._id, "steps._id": step._id }, { $inc: { [`steps.$.stats.${stat}`]: 1 } });
	return after;
}

// A condition they reached: down its yes or no branch, to the branch's first stop, or to the end of their path when the
// branch is empty.
async function passCondition({ account, automation, run, step, contact, now }) {
	const branch = (await checkCondition({ account, automation, step, contact })) ? "yes" : "no";
	const next = findBranchStop(automation.steps, getStepId(step), branch);
	return moveRun({ account, automation, run, step, next, now, stat: branch });
}

// An action they reached: their contact changes as it says, then on to the next stop. Each change is the same done twice,
// so a job that stops between the two only does it again.
async function passAction({ account, automation, run, step, contact, now }) {
	await applyAction({ account, automation, action: step.action ?? {}, contact });
	const next = findNextStop(automation.steps, getStepId(step));
	return moveRun({ account, automation, run, step, next, now, stat: "done" });
}

// The change on the contact, and on the copy this job reads, for the conditions after it. A tag it adds starts the
// automations that tag starts, as one contact tagged on their page does; a contact with MAX_TAGS tags gets no more. A
// field the account deleted since is left alone.
async function applyAction({ account, automation, action, contact }) {
	const filter = scoped(account, { _id: contact._id });
	const tags = contact.tags ?? [];
	if (action.type === "add_tag" && action.tag && !tags.includes(action.tag)) {
		const { modifiedCount } = await Contact.updateOne({ ...filter, [`tags.${MAX_TAGS - 1}`]: { $exists: false } }, { $addToSet: { tags: action.tag } });
		if (!modifiedCount) return;
		contact.tags = [...tags, action.tag];
		await enterAutomations({ newsletter: { accountId: account._id, _id: automation.newsletterId }, contact, trigger: "tagged", tags: [action.tag] });
	} else if (action.type === "remove_tag" && action.tag) {
		const { modifiedCount } = await Contact.updateOne(filter, { $pull: { tags: action.tag } });
		contact.tags = tags.filter((tag) => tag !== action.tag);
		// Without tags, none rather than an empty list, as changeContactTags leaves them (lib/contacts.js).
		if (modifiedCount) await Contact.updateOne({ ...filter, tags: { $size: 0 } }, { $unset: { tags: 1 } });
	} else if (action.type === "set_field") {
		const field = (account.contactFields ?? []).find(({ key }) => key === action.field);
		const read = field ? readFieldValue(field.type, action.value) : null;
		if (!read || read.problem) return;
		const path = `fields.${field.key}`;
		await Contact.updateOne(filter, read.value === null ? { $unset: { [path]: 1 } } : { $set: { [path]: read.value } });
	}
}

// A run's email that can still go out: waiting in the queue, or skipped while the month's emails were used up.
function isSendable(message) {
	if (message.sentAt) return false;
	return message.status === "queued" || (message.status === "skipped" && message.error === MONTH_USED_UP_REASON);
}

// What became of the email a run sent (messageId): on to the next one once it went out, out of the automation when its
// address can't be emailed or the provider refused it, and again when it waits for room in the plan. Still on its way,
// it's looked at again later.
async function settleRun(run, automation, message, now) {
	if (message?.sentAt) return advanceRun(run, automation, new Date(message.sentAt));
	if (!message) return advanceRun(run, automation, now);
	if (message.status === "failed") return exitRun(run, "failed", now);
	if (message.status === "suppressed") return exitRun(run, "suppressed", now);
	return null;
}

// Gmail rate limiting the domain the newsletter sends from (lib/send-backoff.js): its automations wait with its sends.
async function findGmailWait(account, newsletter, now) {
	if (!isCloud()) return null;
	const domain = newsletter.sendingDomain ?? getSendingDomain(newsletter);
	if (!domain) return null;
	const { resumeAt } = await getSenderWarmup(account, domain, now);
	return resumeAt && resumeAt > now ? resumeAt : null;
}

// While MailCheap Cloud's review of who sends the newsletter waits for a person, or rejected it, its automations wait
// too; one never reviewed is reviewed first, as its signup emails are (lib/signup-holds.js).
async function isSenderReviewWaiting(account, newsletter) {
	if (!siteExtensions.senderReview) return false;
	const stored = await loadSenderReview(newsletter);
	if (stored?.status === "rejected" || SENDER_PENDING_STATUSES.has(stored?.status)) return true;
	if (stored && stored.status !== "checking") return false;
	if (!(await isSenderReviewOn())) return false;
	const status = await reviewBeforeSignupEmails({ account, newsletter });
	return status === "rejected" || status === "checking" || SENDER_PENDING_STATUSES.has(status);
}

// Why nothing goes now, and until when: { waitUntil, reason }. Otherwise { sender, isHeld }. isHeld: the account's sending
// waits for a person (lib/sending-checks.js holdAccount), so its automations only email people who just signed up on a form,
// as its welcome emails go on, until its release lets the others go.
async function readGate({ account, newsletter, now }) {
	if (!isSendingEnabled()) return { waitUntil: later(now, RETRY_MS), reason: "sending is off" };
	const problem = getAccountSendProblem(account);
	if (problem) return { waitUntil: later(now, 6 * RETRY_MS), reason: problem.code };
	if (await isSenderReviewWaiting(account, newsletter)) return { waitUntil: later(now, RETRY_MS), reason: "newsletter in review" };
	const gmailWait = await findGmailWait(account, newsletter, now);
	if (gmailWait) return { waitUntil: gmailWait, reason: "gmail backoff" };
	const sender = await loadSender(account, newsletter);
	if (sender.problem) return { waitUntil: later(now, RETRY_MS), reason: sender.problem };
	return { sender, isHeld: Boolean(account.sendingHold?.at) };
}

// The emails left in the month (null: no limit), and the room under the newsletter's 10-minute cap.
async function readRoom(account, newsletter, now) {
	const limits = getAccountLimits(account);
	const emailsLeft = limits ? Math.max(0, limits.emails - (account.usage?.emailsSent ?? 0)) : null;
	const recent = await Message.countDocuments({
		accountId: account._id,
		newsletterId: newsletter._id,
		kind: "automation",
		createdAt: { $gte: later(now, -FLOOD_WINDOW_MS) },
	});
	const cap = LIMITS.welcomeEmailsPer10Minutes * getSignupScale(account);
	return { emailsLeft, floodRoom: Math.max(0, cap - recent) };
}

async function alertEmailsUsedUp(account) {
	const limits = getAccountLimits(account);
	const resetsOn = formatDate(account.usage?.periodEnd);
	await sendAlert({
		accountId: account._id,
		key: "automations-waiting",
		title: `Automations are waiting: you've used this month's ${formatNumber(limits?.emails ?? 0)} emails`,
		detail: `Their emails go out as soon as you upgrade${resetsOn ? `, or when your emails reset on ${resetsOn}` : ""}. Nobody misses one: the people in them wait where they are.`,
		path: CHANGE_PLAN_PATH,
		cooldownMinutes: WAITING_ALERT_MINUTES,
	});
}

// Each contact's automation emails of the last day, and the first of them: past EMAILS_PER_PERSON_PER_DAY, the next one
// waits until that first one is a day old.
async function countRecentEmails(account, contactIds, now) {
	const rows = await Message.aggregate([
		{ $match: scoped(account, { kind: "automation", contactId: { $in: contactIds }, createdAt: { $gte: later(now, -DAY_MS) } }) },
		{ $group: { _id: "$contactId", count: { $sum: 1 }, first: { $min: "$createdAt" } } },
	]);
	return new Map(rows.map(({ _id, count, first }) => [String(_id), { count, first }]));
}

// Whether the email a step is can go: written, within its size, and not held by the content check, checked once per job.
function createStepGate({ account, automation, newsletter, sender }) {
	const known = new Map();
	return async (step) => {
		const id = getStepId(step);
		if (!known.has(id)) {
			const content = toAutomationEmail(step);
			const problem = getSendProblem({ campaign: content, newsletter, sender });
			const held = problem ? false : (await reviewAutomationEmail({ account, automation, newsletter, step })).held;
			known.set(id, !problem && !held);
		}
		return known.get(id);
	};
}

function latestDate(...dates) {
	const times = dates.filter(Boolean).map((date) => new Date(date).getTime());
	return times.length > 0 ? new Date(Math.max(...times)) : null;
}

function nameOf(automation) {
	return automation.name?.trim() ? `the automation “${automation.name.trim()}”` : "an automation";
}

// Contacts the account never emailed, whom nothing proves signed up themselves, go out in steps across the account, like a
// campaign's first send (lib/first-send.js): an issue or an automation's email makes a contact one it emailed, and a form
// signup of the last LIMITS.signupDays goes at once, as its welcome email would. The API and imports never mark one
// (lib/signups.js). Their IDs.
async function findNewContacts(account, contacts, now) {
	const candidates = contacts.filter((contact) => !contact.lastIssueAt && !isRecentSignup(contact, now.getTime()));
	const unsure = candidates.filter(({ lastSentAt }) => lastSentAt).map(({ _id }) => _id);
	const emailed = unsure.length
		? await Message.distinct("contactId", scoped(account, { contactId: { $in: unsure }, kind: { $in: BULK_MESSAGE_KINDS }, sentAt: { $type: "date" } }))
		: [];
	const known = new Set(emailed.map(String));
	return new Set(candidates.map(({ _id }) => String(_id)).filter((id) => !known.has(id)));
}

// Its emails to new contacts since its steps started, sent or on their way.
function countOwnNewContacts(account, automation, since) {
	return Message.countDocuments(scoped(account, { kind: "automation", automationId: automation._id, firstSend: true, createdAt: { $gte: new Date(since) } }));
}

async function setNewContactCheck(account, automation, at) {
	await Automation.updateOne({ accountId: account._id, _id: automation._id }, { $set: { "firstSend.checkAt": at } });
	await scheduleRun(automation, at);
	return at;
}

// Its steps start again from now: its first one is what's left of FIRST_SEND.steps[0]'s size once the account's other new
// contacts of the last FIRST_SEND.accountDays are counted, and none left means a look at how theirs went comes first.
async function startNewContactSteps(account, automation, now) {
	const accountSince = later(now, -FIRST_SEND.accountDays * DAY_MS);
	const earlier = await Message.countDocuments(scoped(account, { kind: { $in: NEW_CONTACT_KINDS }, firstSend: true, sentAt: { $gte: accountSince } }));
	const allowed = Math.max(0, FIRST_SEND.steps[0].max - earlier);
	const firstSend = { since: now, allowed, step: 0, ...(earlier > 0 && { accountSince }), ...(allowed === 0 && { checkAt: now }) };
	await Automation.updateOne({ accountId: account._id, _id: automation._id }, { $set: { firstSend } });
	return firstSend;
}

// What came back from its emails to new contacts, those sent since `since`: the ones not out yet (due), then counted as a
// campaign's steps count theirs (lib/first-send.js countResults). With the account's other new contacts too when its first
// step counted them (accountSince), its own included (across): theirs can't make up for its own.
async function countNewContactResults(account, automation, state, since) {
	const isCounted = { $gte: ["$sentAt", since] };
	const stepsSince = new Date(state.since);
	const [[own], [earlier]] = await Promise.all([
		Message.aggregate([
			{ $match: scoped(account, { kind: "automation", automationId: automation._id, firstSend: true, createdAt: { $gte: stepsSince } }) },
			{ $group: { _id: null, due: { $sum: { $cond: [{ $eq: ["$status", "queued"] }, 1, 0] } }, ...countResults(isCounted) } },
		]),
		state.accountSince
			? Message.aggregate([
					{
						$match: scoped(account, {
							kind: { $in: NEW_CONTACT_KINDS },
							firstSend: true,
							sentAt: { $gte: latestDate(state.accountSince, since) },
							$nor: [{ automationId: automation._id, createdAt: { $gte: stepsSince } }],
						}),
					},
					{ $group: { _id: null, ...countResults(true) } },
				])
			: [],
	]);
	const counts = Object.fromEntries(RESULT_FIELDS.map((field) => [field, own?.[field] ?? 0]));
	const across = state.accountSince ? Object.fromEntries(RESULT_FIELDS.map((field) => [field, counts[field] + (earlier?.[field] ?? 0)])) : null;
	return { due: own?.due ?? 0, lastSentAt: own?.lastSentAt ?? null, own: counts, across };
}

// New contacts over a level: over the block level the account is blocked, over the hold level, or what MailCheap Cloud's count
// takes out, the account's sending waits for a person, as a campaign's would (lib/sending.js checkFirstSend), and over the
// pause level it turns itself off until its owner takes out what they can't vouch for. True when it stopped.
async function stopForNewContacts({ account, automation, holdReason, problem }) {
	if (problem?.level === "block") {
		await blockAccount(account._id, { reason: problem.reason, by: "slice" });
		await Automation.updateOne(
			{ accountId: account._id, _id: automation._id, status: "on" },
			{ $set: { status: "off", pauseCode: PAUSE_CODES.firstSend, pauseReason: "Its account was blocked" } }
		);
		return true;
	}
	if (holdReason) {
		await holdAccount({ account, reason: `${holdReason}, from ${nameOf(automation)}` });
		return true;
	}
	if (!problem) return false;
	await pauseAutomation({
		accountId: account._id,
		automationId: automation._id,
		code: PAUSE_CODES.firstSend,
		reason: `${problem.reason}. Take out the contacts you can't vouch for, then turn it back on: the next ones go in a step checked like this one`,
	});
	return true;
}

// Its check (firstSend.checkAt), as a campaign's steps have theirs: MailCheap Cloud's look at how Gmail took its new
// contacts' emails holds the account's sending for a person, like a send's; then what came back, once it's in, stops it over
// a level (stopForNewContacts). With room left, that's all, and the check comes back while there's more to read. With its
// room used up, it waits for what came back, then for the review when one is due, then lets the next step go: the second
// step's size, of what it may send so far. What an admin let go on or unblocked since isn't judged again.
// { state } to go on with, { waitUntil } while it waits, or { stopped }.
async function checkNewContacts({ account, automation, newsletter, state, now }) {
	const since = latestDate(state.since, account.unblockedAt, account.holdReleasedAt);
	const opens = await siteExtensions.sendCheck?.judgeAutomation?.({ account, automation, since, now });
	if (opens?.hold && !isTrustedAccount(account)) {
		await holdAccount({ account, reason: `${opens.reason}, ${opens.isOwn === false ? "read at a check of" : "from"} ${nameOf(automation)}` });
		return { stopped: true };
	}
	const counts = await countNewContactResults(account, automation, state, since);
	const isPastWait = now.getTime() - new Date(counts.lastSentAt ?? now).getTime() >= FIRST_SEND.resultsWaitMinutes * MINUTE_MS;
	const isSettled = counts.due === 0 && !findUnsettled([counts.own, counts.across].filter(Boolean), isPastWait);
	if (isSettled) {
		const scope = { accountId: account._id, firstSend: true };
		const judged = await Promise.all([
			siteExtensions.adjustRates(counts.own, { ...scope, kinds: ["automation"], automationId: automation._id, sentSince: since }),
			counts.across && siteExtensions.adjustRates(counts.across, { ...scope, kinds: NEW_CONTACT_KINDS, sentSince: latestDate(state.accountSince, since) }),
		]);
		const isAfterResume = Boolean(state.resumedAt);
		const problems = judged
			.filter(Boolean)
			.map((group) => getFirstSendProblem(group, { isAfterResume }))
			.filter(Boolean);
		const problem = problems.find(({ level }) => level === "block") ?? problems.find(({ level }) => level === "hold") ?? problems[0] ?? null;
		const holdReason = judged.find((group) => group?.holdReason)?.holdReason ?? (problem?.level === "hold" ? problem.reason : null);
		if (await stopForNewContacts({ account, automation, holdReason, problem })) return { stopped: true };
	}
	const nextRead = opens?.checkAt ? new Date(opens.checkAt) : null;
	const sent = await countOwnNewContacts(account, automation, state.since);
	if (sent < state.allowed) {
		if (nextRead) await setNewContactCheck(account, automation, nextRead);
		else await Automation.updateOne({ accountId: account._id, _id: automation._id }, { $unset: { "firstSend.checkAt": 1 } });
		return { state: { ...state, checkAt: nextRead } };
	}
	const waitFor = async (minutes) => ({ waitUntil: await setNewContactCheck(account, automation, later(now, minutes * MINUTE_MS)) });
	if (!isSettled) return waitFor(isPastWait ? FIRST_SEND.waitMinutes : FIRST_SEND.recheckMinutes);
	if (await reviewBeforeAutomationEmails({ account, newsletter, now })) return waitFor(RETRY_MS / MINUTE_MS);
	const next = { ...state, allowed: state.allowed + getResumeStepSize(Math.max(state.allowed, sent, 1)), step: (state.step ?? 0) + 1, checkAt: nextRead };
	const { modifiedCount } = await Automation.updateOne(
		{ accountId: account._id, _id: automation._id, "firstSend.since": state.since, "firstSend.step": state.step ?? 0 },
		{ $set: { "firstSend.allowed": next.allowed, "firstSend.step": next.step, ...(nextRead && { "firstSend.checkAt": nextRead }) }, ...(!nextRead && { $unset: { "firstSend.checkAt": 1 } }) }
	);
	if (!modifiedCount) return { waitUntil: later(now, MINUTE_MS) };
	if (nextRead) await scheduleRun(automation, nextRead);
	return { state: next };
}

// What one job may send to new contacts: its steps started again when they're due (startNewContactSteps), its check run when
// it's due before anything goes (checkIfDue), then room taken one new contact at a time (take), or when the ones who wait
// are due again. stopped: the check turned it off, blocked the account or holds its sending for a person. used: new
// contacts got an email in this job, whose check comes FIRST_SEND.waitMinutes later.
function createNewContactGate({ account, automation, newsletter, now }) {
	let state = automation.firstSend?.since ? automation.firstSend : null;
	let room = null;
	let waitUntil = null;
	const gate = { stopped: false, used: false };
	const apply = (checked) => {
		if (checked.stopped) gate.stopped = true;
		if (checked.stopped || checked.waitUntil) {
			room = 0;
			waitUntil = checked.waitUntil ?? null;
		} else state = checked.state;
	};
	const isStale = () => !state?.since || now.getTime() - new Date(state.since).getTime() > FIRST_SEND.accountDays * DAY_MS;
	gate.checkIfDue = async () => {
		if (isStale() || !state.checkAt || new Date(state.checkAt) > now) return;
		apply(await checkNewContacts({ account, automation, newsletter, state, now }));
	};
	gate.take = async () => {
		if (room === null) {
			if (isStale()) {
				state = await startNewContactSteps(account, automation, now);
				// Before its first step: the review, when one is due, as before an issue.
				if (await reviewBeforeAutomationEmails({ account, newsletter, now })) apply({ waitUntil: later(now, RETRY_MS) });
				else if (state.checkAt) apply(await checkNewContacts({ account, automation, newsletter, state, now }));
			}
			if (room === null) {
				room = state.allowed - (await countOwnNewContacts(account, automation, state.since));
				if (room <= 0 && !state.checkAt) state = { ...state, checkAt: await setNewContactCheck(account, automation, later(now, FIRST_SEND.waitMinutes * MINUTE_MS)) };
				if (room <= 0) waitUntil = new Date(state.checkAt);
			}
		}
		if (room <= 0) return { waitUntil: waitUntil ?? later(now, RETRY_MS) };
		room -= 1;
		gate.used = true;
		return { ok: true };
	};
	// After the job: new contacts that got an email have their check, unless one is set already.
	gate.finish = async () => {
		if (gate.used && !gate.stopped && !state?.checkAt) await setNewContactCheck(account, automation, later(now, FIRST_SEND.waitMinutes * MINUTE_MS));
	};
	return gate;
}

// Who is due: what stops their email (the contact, its gates), else their claimed email, as a message to send. One that's
// stopped moves its due time and is left out. isHeld: the account's sending waits for a person, and only form signups of the
// last LIMITS.signupDays get theirs.
async function prepareRuns({ account, automation, newsletter, runs, canSend, newContacts, isHeld = false, now }) {
	const contactIds = runs.map(({ contactId }) => contactId);
	const [contacts, recent] = await Promise.all([
		Contact.find(scoped(account, { _id: { $in: contactIds } }))
			.select({ email: 1, status: 1, tags: 1, confirmedAt: 1, consent: 1, lastOpenAt: 1, lastClickAt: 1, formSignupAt: 1, lastSentAt: 1, lastIssueAt: 1 })
			.lean(),
		countRecentEmails(account, contactIds, now),
	]);
	const byId = new Map(contacts.map((contact) => [String(contact._id), contact]));
	const newIds = await findNewContacts(account, contacts, now);
	const messageIds = [];
	const defer = (run, at, set = {}) =>
		AutomationRun.updateOne({ accountId: account._id, _id: run._id, status: "active" }, { $set: { dueAt: at, ...set } });
	// Not a reader yet, or not active yet (a contact waiting to confirm again): looked at again each day, for a while.
	const waitForReader = async (run) => {
		const since = run.readerWaitSince ?? now;
		if (now.getTime() - new Date(since).getTime() >= READER_WAIT_DAYS * DAY_MS) await exitRun(run, "not_reading", now);
		else await defer(run, later(now, DAY_MS), { readerWaitSince: since });
	};

	for (const run of runs) {
		if (newContacts.stopped) break;
		if (isHeld && !isRecentSignup(byId.get(String(run.contactId)), now.getTime())) {
			await defer(run, later(now, RETRY_MS));
			continue;
		}
		if (run.messageId) {
			const message = await Message.findOne({ accountId: account._id, _id: run.messageId }).lean();
			if (message && isSendable(message)) {
				await Message.updateOne({ accountId: account._id, _id: message._id, status: message.status }, { $set: { status: "queued" } });
				await defer(run, later(now, SENDING_LEASE_MS));
				messageIds.push(message._id);
			} else {
				await settleRun(run, automation, message, now);
			}
			continue;
		}
		const contact = byId.get(String(run.contactId));
		if (!contact) {
			await exitRun(run, "deleted", now);
			continue;
		}
		if (contact.status !== "active") {
			const reason = EXIT_BY_STATUS[contact.status];
			if (reason) await exitRun(run, reason, now);
			else await waitForReader(run);
			continue;
		}
		// A stop an edit took out while the job ran: reschedulePeople moves the others on.
		let step = findStep(automation, run.stepId);
		if (!step) {
			await finishRun(run, now);
			continue;
		}
		// Conditions pick each person's branch and actions change their contact as they reach them, and an email due right
		// after goes out in the same job.
		let current = run;
		for (let hops = 0; (step?.type === "condition" || step?.type === "action") && hops <= AUTOMATION_LIMITS.steps; hops += 1) {
			const pass = step.type === "condition" ? passCondition : passAction;
			current = await pass({ account, automation, run: current, step, contact, now });
			if (!current || current.dueAt > now) break;
			step = findStep(automation, current.stepId);
		}
		if (!current || current.dueAt > now || step?.type !== "email") continue;
		if (!(await canSend(step))) {
			await defer(current, later(now, RETRY_MS));
			continue;
		}
		if ((current.sentStepIds?.length ?? 0) >= READERS_FROM_EMAIL - 1 && !isReader(contact, current.enteredAt)) {
			await waitForReader(current);
			continue;
		}
		const today = recent.get(String(contact._id));
		if (today && today.count >= EMAILS_PER_PERSON_PER_DAY) {
			await defer(current, new Date(new Date(today.first).getTime() + DAY_MS));
			continue;
		}
		const isNew = newIds.has(String(contact._id));
		if (isNew) {
			const taken = await newContacts.take();
			if (!taken.ok) {
				await defer(current, taken.waitUntil);
				continue;
			}
		}
		const messageId = await claimEmail({ account, automation, run: current, contact, isNew, now });
		if (messageId) {
			messageIds.push(messageId);
			recent.set(String(contact._id), { count: (today?.count ?? 0) + 1, first: today?.first ?? now });
		}
	}
	return messageIds;
}

// The run's next email, claimed so no other job sends it: its message, or the one a job before made for it. isNew: a contact
// the account never emailed, whose email counts in its steps (createNewContactGate).
async function claimEmail({ account, automation, run, contact, isNew = false, now }) {
	const messageId = new Types.ObjectId();
	const claimed = await AutomationRun.updateOne(
		{ accountId: account._id, _id: run._id, status: "active", messageId: null, dueAt: run.dueAt },
		{ $set: { messageId, dueAt: later(now, SENDING_LEASE_MS) } }
	);
	if (!claimed.modifiedCount) return null;
	try {
		await Message.create({
			_id: messageId,
			kind: "automation",
			accountId: account._id,
			newsletterId: automation.newsletterId,
			automationId: automation._id,
			stepId: run.stepId,
			contactId: contact._id,
			email: contact.email,
			provider: mailboxProvider(contact.email),
			...(isNew && { firstSend: true }),
			...(isRecentSignup(contact) && { recentSignup: true }),
		});
		return messageId;
	} catch (error) {
		if (error?.code !== 11000) throw error;
	}
	// Sent before: this run's email already has its message, which says what to do.
	const existing = await Message.findOne({
		accountId: account._id,
		kind: "automation",
		automationId: automation._id,
		stepId: run.stepId,
		contactId: contact._id,
	}).lean();
	await AutomationRun.updateOne({ accountId: account._id, _id: run._id }, { $set: { messageId: existing?._id ?? null } });
	if (existing && isSendable(existing)) {
		await Message.updateOne({ accountId: account._id, _id: existing._id }, { $set: { status: "queued" } });
		return existing._id;
	}
	await settleRun({ ...run, messageId: existing?._id }, automation, existing, now);
	return null;
}

// What its emails' bounces and complaints say: past the pause level it turns off and its owner hears why, past the block
// level the account is blocked, as a campaign's would be (lib/rate-levels.js).
export async function recheckAutomation({ accountId, automationId }) {
	if (!isObjectIdString(String(automationId))) return null;
	const automation = await Automation.findOne({ accountId, _id: automationId }).select({ steps: 1, status: 1 }).lean();
	if (!automation) return null;
	const counts = { sent: 0, bounced: 0, complained: 0 };
	for (const step of listEmails(automation.steps)) {
		for (const key of Object.keys(counts)) counts[key] += step.stats?.[key] ?? 0;
	}
	const judged = judgeRates(counts);
	if (!judged) return null;
	if (judged.level === "block") {
		await blockAccount(accountId, { reason: describeRate(judged, "on an automation"), by: "automation" });
		await Automation.updateOne({ accountId, _id: automationId, status: "on" }, { $set: { status: "off", pauseCode: PAUSE_CODES.rates, pauseReason: "Its account was blocked" } });
		return "block";
	}
	if (automation.status !== "on") return judged.level;
	const check = judged.metric === "bounce" ? "Check where these contacts came from" : "Check that these contacts asked for your emails";
	await pauseAutomation({
		accountId,
		automationId,
		code: PAUSE_CODES.rates,
		reason: `${describeRate(judged, "on this automation")}. ${check} before you turn it back on`,
	});
	return judged.level;
}

// The job (app/api/jobs/run-automation): the emails due go out, within the plan's month, the newsletter's 10-minute cap
// and every check a send passes, then the next run is set for the next one due.
export async function runAutomation({ accountId, automationId, now = new Date() }) {
	if (!isObjectIdString(String(accountId)) || !isObjectIdString(String(automationId))) return { skipped: "invalid job" };
	await connectDb();
	const automation = await Automation.findOne({ accountId, _id: automationId }).select("+reviews").lean();
	if (!automation || automation.deletedAt) return { skipped: "automation not found" };
	// This is the run that was set: the next one is set again below, or by a signup meanwhile.
	await Automation.updateOne({ accountId, _id: automation._id, nextRunAt: { $lte: later(now, MINUTE_MS) } }, { $unset: { nextRunAt: 1 } });
	if (automation.status !== "on") return { skipped: "automation is off" };
	const [stored, newsletter] = await Promise.all([
		Account.findById(automation.accountId).lean(),
		Newsletter.findOne({ accountId: automation.accountId, _id: automation.newsletterId }).lean(),
	]);
	if (!stored || !newsletter) return { skipped: "newsletter not found" };
	const account = await rollUsagePeriod(stored);
	const gate = await readGate({ account, newsletter, now });
	if (gate.waitUntil) {
		await scheduleRun(automation, gate.waitUntil, now);
		return { waiting: gate.reason };
	}

	const newContacts = createNewContactGate({ account, automation, newsletter, now });
	// While the account's sending waits for a person, new contacts wait with it, and so does their check.
	if (!gate.isHeld) await newContacts.checkIfDue();
	// The account's sending waits for a person, or it turned off: tried again later, as a closed gate is.
	if (newContacts.stopped) {
		await scheduleRun(automation, later(now, RETRY_MS), now);
		return { stopped: "new contacts" };
	}
	const canSend = createStepGate({ account, automation, newsletter, sender: gate.sender });
	const result = { sent: 0, batches: 0 };
	const startedAt = Date.now();
	// Each run once per job, whatever happened to it, so one that couldn't move on can't hold the job.
	const seen = [];
	let { emailsLeft, floodRoom } = await readRoom(account, newsletter, now);
	while (floodRoom > 0 && Date.now() - startedAt < RUN_BUDGET_MS) {
		if (emailsLeft === 0) {
			await alertEmailsUsedUp(account);
			result.waiting = "emails used up";
			break;
		}
		const size = Math.min(MAX_BATCH_MESSAGES, floodRoom, emailsLeft ?? Infinity);
		const runs = await AutomationRun.find({
			accountId: account._id,
			automationId: automation._id,
			status: "active",
			dueAt: { $lte: now },
			_id: { $nin: seen },
		})
			.sort({ dueAt: 1, _id: 1 })
			.limit(size)
			.lean();
		if (runs.length === 0) break;
		seen.push(...runs.map(({ _id }) => _id));
		const messageIds = await prepareRuns({ account, automation, newsletter, runs, canSend, newContacts, isHeld: gate.isHeld, now });
		// Stopped for its new contacts: what it claimed stays queued for when it goes on.
		if (newContacts.stopped) {
			result.stopped = "new contacts";
			break;
		}
		if (messageIds.length === 0) continue;
		const job = { accountId: String(account._id), messageIds: messageIds.map(String) };
		const sent = await sendMessageBatch(job);
		if (sent.retry) await publishBatchRetry(job, sent.retryAfter).catch((error) => console.error(`[automations] A batch stays queued: ${error.message}`));
		const messages = await Message.find({ accountId: account._id, _id: { $in: messageIds } }).lean();
		const byMessage = new Map(messages.map((message) => [String(message._id), message]));
		const claimed = await AutomationRun.find({ accountId: account._id, messageId: { $in: messageIds } }).lean();
		for (const run of claimed) await settleRun(run, automation, byMessage.get(String(run.messageId)), now);
		result.sent += sent.sent;
		result.batches += 1;
		floodRoom -= messageIds.length;
		if (emailsLeft !== null) emailsLeft = Math.max(0, emailsLeft - messageIds.length);
		if (!(await Automation.exists({ accountId: account._id, _id: automation._id, status: "on" }))) break;
	}
	await newContacts.finish();
	if (newContacts.stopped) {
		const retryAt = later(now, RETRY_MS);
		await scheduleRun(automation, retryAt, now);
		return { ...result, nextAt: retryAt.toISOString() };
	}
	const waitsForEmails = result.waiting === "emails used up";
	const nextAt = waitsForEmails ? later(now, RETRY_MS) : await scheduleNext(automation, now);
	if (waitsForEmails) await scheduleRun(automation, nextAt, now);
	return { ...result, nextAt: nextAt?.toISOString() ?? null };
}

// The hourly check (app/api/cron/hourly): automations whose people are due and that no job came for, in every account, get
// one. A job QStash lost costs an hour at most.
export async function sweepAutomations({ now = new Date(), limit = 500 } = {}) {
	await connectDb();
	const late = await AutomationRun.aggregate([
		{ $match: { status: "active", dueAt: { $lte: later(now, -LATE_MS) } } },
		{ $group: { _id: "$automationId", accountId: { $first: "$accountId" } } },
		{ $limit: limit },
	]).option({ crossAccount: true });
	let scheduled = 0;
	for (const { _id, accountId } of late) {
		const automation = await Automation.findOne({ accountId, _id, status: "on", deletedAt: null }).select({ accountId: 1 }).lean();
		if (automation && (await scheduleRun(automation, now, now))) scheduled += 1;
	}
	return { late: late.length, scheduled };
}

// An account's sending an admin let go on (lib/sending-checks.js releaseAccountHold): its live automations, which waited
// with its issues, go on now rather than at their next try.
export async function resumeAccountAutomations(accountId, now = new Date()) {
	await connectDb();
	const live = await Automation.find({ accountId, status: "on", deletedAt: null }).select({ accountId: 1 }).limit(100).lean();
	for (const automation of live) await scheduleRun(automation, now, now);
	return live.length;
}

// What an edit changed for the people on their way: those waiting at a stop taken out go on to the next one in its list, or
// finish, and every stop's wait is counted again from the stop they passed before it, an email an hour at least after
// their last one.
export async function reschedulePeople(automation, before, now = new Date()) {
	const { accountId } = automation;
	for (const [removed, next] of mapRemovedStops(before, automation.steps)) {
		const waiting = { accountId, automationId: automation._id, status: "active", stepId: toObjectId(removed), messageId: null };
		if (next) await AutomationRun.updateMany(waiting, { $set: { stepId: toObjectId(next) } });
		else {
			const { modifiedCount } = await AutomationRun.updateMany(waiting, {
				$set: { status: "finished", endedAt: now },
				$unset: { stepId: 1, dueAt: 1, readerWaitSince: 1 },
			});
			if (modifiedCount) await Automation.updateOne({ accountId, _id: automation._id }, { $inc: { "stats.finished": modifiedCount } });
		}
	}
	const passedAt = { $ifNull: ["$passedAt", { $ifNull: ["$lastSentAt", "$enteredAt"] }] };
	for (const step of automation.steps.filter(isStop)) {
		const due = { $add: [passedAt, getWaitBefore(automation.steps, getStepId(step)) ?? 0] };
		const gap = { $add: [{ $ifNull: ["$lastSentAt", new Date(0)] }, MIN_GAP_HOURS * HOUR_MS] };
		await AutomationRun.updateMany(
			{ accountId, automationId: automation._id, status: "active", stepId: step._id, messageId: null, readerWaitSince: null },
			[{ $set: { dueAt: step.type === "email" ? { $max: [due, gap] } : due } }],
			{ updatePipeline: true }
		);
	}
	if (automation.status === "on") await scheduleNext(automation, now);
}

// Turns an automation on: everything it needs written, its emails checked, and the people who waited while it was off on
// their way again. A first email that goes out as people join replaces the newsletter's welcome email, which turns off.
// { held: the step IDs of emails the check holds, welcomeTurnedOff }.
export async function turnOnAutomation({ account, automation, now = new Date() }) {
	const problem = findAutomationProblems({ ...automation, fields: account.contactFields })[0];
	if (problem) throw codedError({ code: "validation_failed", message: problem.message });
	const newsletter = await Newsletter.findOne(scoped(account, { _id: automation.newsletterId })).lean();
	if (!newsletter) throw codedError({ code: "not_found", message: "Newsletter not found" });
	const sender = await loadSender(account, newsletter);
	if (sender.problem) throw codedError({ code: "sender_not_allowed", message: sender.problem });
	for (const step of listEmails(automation.steps)) {
		const sendProblem = getSendProblem({ campaign: toAutomationEmail(step), newsletter, sender });
		if (sendProblem) throw codedError({ code: "send_check_failed", message: `${step.subject?.trim() || `Email ${getEmailNumber(automation.steps, getStepId(step))}`}: ${sendProblem}` });
	}
	const live = await Automation.countDocuments(scoped(account, { newsletterId: automation.newsletterId, status: "on", deletedAt: null, _id: { $ne: automation._id } }));
	const limit = isCloud() ? getLiveAutomationsLimit(getSignupScale(account)) : Infinity;
	if (live >= limit) {
		throw codedError({ code: "conflict", message: `A newsletter on your plan has ${formatCount(limit, "live automation")} at most: turn another one off first, or upgrade` });
	}
	const held = await reviewAutomationEmails({ account, automationId: automation._id, newsletter });
	// Back on after a step of new contacts over the pause level: the next step goes, the second step's size of what it could
	// send before, judged on its own emails, as a campaign resumed after one (lib/sending.js releaseNextStep).
	const resumed = automation.pauseCode === PAUSE_CODES.firstSend && {
		since: now,
		allowed: getResumeStepSize(Math.max(automation.firstSend?.allowed ?? 0, 1)),
		step: (automation.firstSend?.step ?? 0) + 1,
		resumedAt: now,
	};
	await Automation.updateOne(scoped(account, { _id: automation._id, deletedAt: null }), {
		$set: { status: "on", onAt: now, ...(resumed && { firstSend: resumed }) },
		$unset: { pauseReason: 1, pauseCode: 1 },
	});
	const first = findNextStop(automation.steps);
	const replacesWelcome = automation.trigger?.type === "joined" && first?.step.type === "email" && first.waitMs === 0 && newsletter.welcome?.enabled;
	if (replacesWelcome) await Newsletter.updateOne(scoped(account, { _id: newsletter._id }), { $set: { "welcome.enabled": false } });
	await scheduleNext({ ...automation, status: "on" }, now);
	return { held, welcomeTurnedOff: Boolean(replacesWelcome) };
}

// Off: nobody new enters, and the people in it wait where they are until it's on again.
export async function turnOffAutomation({ account, automation }) {
	await Automation.updateOne(scoped(account, { _id: automation._id }), { $set: { status: "off" }, $unset: { pauseReason: 1, pauseCode: 1 } });
}

// Kept with deletedAt, like segments, for its emails' messages; everyone in it leaves.
export async function deleteAutomation({ account, automation, now = new Date() }) {
	await Automation.updateOne(scoped(account, { _id: automation._id }), { $set: { deletedAt: now, status: "off" }, $unset: { nextRunAt: 1 } });
	const { modifiedCount } = await AutomationRun.updateMany(scoped(account, { automationId: automation._id, status: "active" }), {
		$set: { status: "exited", exitReason: "automation_deleted", endedAt: now },
		$unset: { dueAt: 1, messageId: 1, readerWaitSince: 1 },
	});
	if (modifiedCount) await Automation.updateOne(scoped(account, { _id: automation._id }), { $inc: { "stats.exited": modifiedCount } });
}

// One person out of it, by hand or through the API. False when they weren't on their way through it.
export async function removeFromAutomation({ account, automation, contactId, now = new Date() }) {
	const run = await AutomationRun.findOne(scoped(account, { automationId: automation._id, contactId, status: "active" })).lean();
	return run ? exitRun(run, "removed", now) : false;
}

// How many people wait for each email now, by its step's ID.
export async function countWaiting(account, automationId) {
	const rows = await AutomationRun.aggregate([
		{ $match: scoped(account, { automationId: toObjectId(automationId), status: "active" }) },
		{ $group: { _id: "$stepId", count: { $sum: 1 } } },
	]);
	return Object.fromEntries(rows.filter(({ _id }) => _id).map(({ _id, count }) => [String(_id), count]));
}

// The people of an automation, the newest first: where each is and their contact. before: the previous page's last run.
export async function listAutomationPeople(account, automation, { status = null, before = null, limit = 50 } = {}) {
	const runs = await AutomationRun.find(
		scoped(account, {
			automationId: automation._id,
			...(status && { status }),
			...(before && { _id: { $lt: toObjectId(before) } }),
		})
	)
		.sort({ _id: -1 })
		.limit(limit + 1)
		.lean();
	const page = runs.slice(0, limit);
	const contacts = await Contact.find(scoped(account, { _id: { $in: page.map(({ contactId }) => contactId) } }))
		.select({ email: 1, firstName: 1, status: 1 })
		.lean();
	const byId = new Map(contacts.map((contact) => [String(contact._id), contact]));
	return {
		people: page.map((run) => ({ run, contact: byId.get(String(run.contactId)) ?? null })),
		nextCursor: runs.length > limit ? String(page.at(-1)._id) : null,
	};
}

// The automations a contact is in or went through, with where they are.
export async function listContactAutomations(account, contact) {
	const runs = await AutomationRun.find(scoped(account, { contactId: contact._id })).sort({ _id: -1 }).limit(50).lean();
	if (runs.length === 0) return [];
	const automations = await Automation.find(scoped(account, { _id: { $in: runs.map(({ automationId }) => automationId) } }))
		.select({ name: 1, steps: 1, deletedAt: 1 })
		.lean();
	const byId = new Map(automations.map((automation) => [String(automation._id), automation]));
	return runs.filter((run) => byId.has(String(run.automationId))).map((run) => ({ run, automation: byId.get(String(run.automationId)) }));
}

// A newsletter's live automations that start when someone is added to them, which a contact's page offers.
export function listManualAutomations(account, newsletterId) {
	return Automation.find(scoped(account, { newsletterId, status: "on", deletedAt: null, "trigger.type": "added" }))
		.sort({ createdAt: -1 })
		.limit(50)
		.select({ name: 1 })
		.lean();
}

// The newsletter's live automations' emails in review, for its owner's pages.
export function readReviewStatuses(automation, newsletter) {
	return getEmailReviewStatuses(automation, newsletter);
}

// Unsubscribing through an email's link or a mail app's button credits the email the contact got last (app/api/unsubscribe):
// an automation's, when that's what came last. True when it was one.
export async function creditAutomationUnsubscribe({ accountId, contactId, newsletterId, at }) {
	const latest = await Message.findOne({
		accountId,
		...(newsletterId && { newsletterId }),
		contactId,
		kind: { $in: ["campaign", "automation"] },
		sentAt: { $ne: null },
	})
		.sort({ _id: -1 })
		.select({ kind: 1, automationId: 1, stepId: 1 })
		.lean();
	if (latest?.kind !== "automation") return false;
	const { modifiedCount } = await Message.updateOne({ accountId, _id: latest._id }, { $min: { unsubscribedAt: at } }, { timestamps: false });
	if (modifiedCount) await addEmailStats({ accountId, automationId: latest.automationId, stepId: latest.stepId }, { unsubscribed: 1 });
	return true;
}

export { getAutomationPath };
