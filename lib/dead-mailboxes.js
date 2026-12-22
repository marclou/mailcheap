import "server-only";
import { connectDb } from "@/lib/db";
import { isAbandonedMailbox } from "@/lib/email-event-rules";
import { suppressEmails } from "@/lib/email-events";
import { suppressGlobally } from "@/lib/global-suppressions";
import { SCAN_READ } from "@/lib/list-hygiene";
import Contact from "@/models/Contact";
import Event from "@/models/Event";
import Message from "@/models/Message";

const DAY_MS = 24 * 60 * 60 * 1000;
const LOOKBACK_DAYS = 60;
const CHUNK = 1000;
const STOPPABLE_STATUSES = ["active", "dormant", "unsubscribed"];
const DETAIL = "mailbox inactive";
// A deferral's words are in the provider's own event (lib/email-provider/postshiba-events.js). A first pass in the
// database; isAbandonedMailbox decides.
const ABANDONED_DEFERRAL = /inactive|disabled|deactivated|OverQuotaPerm|no mail-enabled subscriptions/i;

// Contacts still emailed whose mailbox an email of the last LOOKBACK_DAYS came back from as abandoned
// (lib/email-event-rules.js): in a soft bounce from before such a bounce stopped a contact, or in the retries before the
// provider gave up, since its last bounce has words of its own. Microsoft says a domain has no mailboxes left on each
// retry and sometimes takes the email after all, so only an email that gave up counts. Each stops as that bounce would
// now, for every account, unless an email reached it since. The sends those emails came from keep the counts they had. Runs
// with the list hygiene (app/api/cron/list-hygiene).
export async function settleDeadMailboxes({ now = new Date() } = {}) {
	await connectDb();
	const since = new Date(now.getTime() - LOOKBACK_DAYS * DAY_MS);
	const [events, deferrals] = await Promise.all([
		Event.find({ type: "bounce", occurredAt: { $gte: since }, messageId: { $ne: null } })
			.select({ messageId: 1, occurredAt: 1 })
			.setOptions({ crossAccount: true })
			.read(SCAN_READ)
			.lean(),
		Event.find({
			type: "deferred",
			occurredAt: { $gte: since },
			messageId: { $ne: null },
			$or: [{ "data.reason": ABANDONED_DEFERRAL }, { "data.response": ABANDONED_DEFERRAL }],
		})
			.select({ messageId: 1, "data.reason": 1, "data.response": 1 })
			.setOptions({ crossAccount: true })
			.read(SCAN_READ)
			.lean(),
	]);
	const bouncedAt = new Map(events.map(({ messageId, occurredAt }) => [String(messageId), occurredAt]));
	const deferredAbandoned = new Set(
		deferrals.filter(({ data }) => isAbandonedMailbox(`${data?.reason ?? ""} ${data?.response ?? ""}`)).map(({ messageId }) => String(messageId))
	);
	const ids = [...bouncedAt.keys()];
	let settled = 0;
	for (let index = 0; index < ids.length; index += CHUNK) {
		const messages = (
			await Message.find({ _id: { $in: ids.slice(index, index + CHUNK) }, error: /^Soft bounce: /, contactId: { $ne: null } })
				.select({ accountId: 1, contactId: 1, email: 1, error: 1 })
				.setOptions({ crossAccount: true })
				.lean()
		).filter(({ _id, error }) => isAbandonedMailbox(error) || deferredAbandoned.has(String(_id)));
		if (messages.length === 0) continue;
		const stoppable = await Contact.find({ _id: { $in: messages.map(({ contactId }) => contactId) }, status: { $in: STOPPABLE_STATUSES } })
			.select({ accountId: 1, email: 1 })
			.setOptions({ crossAccount: true })
			.lean();
		const contacts = new Map(stoppable.map((contact) => [String(contact._id), contact]));
		for (const message of messages) {
			const contact = contacts.get(String(message.contactId));
			// One whose address changed since isn't the one that bounced.
			if (!contact || contact.email !== message.email || String(contact.accountId) !== String(message.accountId)) continue;
			if (await settle(message, bouncedAt.get(String(message._id)))) {
				contacts.delete(String(message.contactId));
				settled++;
			}
		}
	}
	return { bounces: ids.length, settled };
}

async function settle({ accountId, contactId, email }, at) {
	if (await Message.exists({ accountId, contactId, deliveredAt: { $gt: at } })) return false;
	await suppressEmails({ accountId, emails: [email], reason: "bounce", detail: DETAIL, contactStatus: "bounced", contactStatusFrom: STOPPABLE_STATUSES });
	await suppressGlobally({ emails: [email], reason: "bounce", detail: DETAIL, at });
	return true;
}
