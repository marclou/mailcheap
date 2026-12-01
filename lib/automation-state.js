import "server-only";
import { sendAlert } from "@/lib/alerts";
import { EMAIL_STATS } from "@/lib/automation-rules";
import { isObjectIdString } from "@/lib/validation";
import Automation from "@/models/Automation";
import AutomationRun from "@/models/AutomationRun";
import Contact from "@/models/Contact";

// What sending (lib/sending.js) and the email provider's events (lib/email-events.js) change on an automation, apart from
// the rest of lib/automations.js, which sends through them.

// Why someone leaves the automations they're in, by the status that took them off the list.
export const EXIT_BY_STATUS = { unsubscribed: "unsubscribed", bounced: "bounced", complained: "complained", dormant: "dormant" };

export function getAutomationPath(automationId) {
	return `/automations/${automationId}`;
}

// Counts on the step of the email they're about. inc: { sent: 1 }, { opened: 1 } and the like, only EMAIL_STATS.
export function addEmailStats({ accountId, automationId, stepId }, inc) {
	const fields = Object.entries(inc ?? {}).filter(([name, value]) => value && EMAIL_STATS.includes(name));
	if (!automationId || !isObjectIdString(String(stepId)) || fields.length === 0) return null;
	return Automation.updateOne(
		{ accountId, _id: automationId, "steps._id": stepId },
		{ $inc: Object.fromEntries(fields.map(([name, value]) => [`steps.$.stats.${name}`, value])) }
	);
}

// One person out of an automation for good. False when they weren't on their way through it anymore.
export async function exitRun(run, reason, now = new Date()) {
	const { modifiedCount } = await AutomationRun.updateOne(
		{ accountId: run.accountId, _id: run._id, status: "active" },
		{ $set: { status: "exited", exitReason: reason, endedAt: now }, $unset: { dueAt: 1, messageId: 1, readerWaitSince: 1 } }
	);
	if (modifiedCount) await Automation.updateOne({ accountId: run.accountId, _id: run.automationId }, { $inc: { "stats.exited": 1 } });
	return modifiedCount > 0;
}

// The contacts the filter picks that can't get emails anymore (EXIT_BY_STATUS) leave every automation they're in at
// once, rather than when their next email comes due, which sending would refuse anyway.
export async function exitContactRuns({ accountId, filter, at = new Date() }) {
	const contacts = await Contact.find({ ...filter, accountId, status: { $in: Object.keys(EXIT_BY_STATUS) } })
		.select({ status: 1 })
		.lean();
	if (contacts.length === 0) return 0;
	const statuses = new Map(contacts.map(({ _id, status }) => [String(_id), status]));
	const runs = await AutomationRun.find({ accountId, contactId: { $in: contacts.map(({ _id }) => _id) }, status: "active" })
		.select({ accountId: 1, automationId: 1, contactId: 1 })
		.lean();
	let exited = 0;
	for (const run of runs) {
		if (await exitRun(run, EXIT_BY_STATUS[statuses.get(String(run.contactId))], at)) exited += 1;
	}
	return exited;
}

// It turns itself off and its owner hears why: nobody new enters, and the people in it wait where they are until it's on
// again. code: what turned it off (lib/automations.js PAUSE_CODES). False when it was off already.
export async function pauseAutomation({ accountId, automationId, reason, code, isUrgent = false }) {
	const automation = await Automation.findOneAndUpdate(
		{ accountId, _id: automationId, status: "on" },
		{ $set: { status: "off", pauseReason: reason, pauseCode: code } },
		{ projection: { name: 1 } }
	).lean();
	if (!automation) return false;
	await sendAlert({
		accountId,
		key: `automation-paused-${automationId}`,
		title: "Automation turned off",
		detail: `${automation.name ? `“${automation.name}”` : "An automation"} stopped: ${reason.replace(/\.$/, "")}. The people in it wait where they are until you turn it back on.`,
		path: getAutomationPath(automationId),
		cooldownMinutes: 1,
		isUrgent,
	});
	return true;
}
