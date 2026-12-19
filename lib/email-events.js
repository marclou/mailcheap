import "server-only";
import mongoose from "mongoose";
import { blockAccount } from "@/lib/account-blocks";
import { checkAccountHealth } from "@/lib/account-health";
import { isBlocked } from "@/lib/account-state";
import { sendAlert } from "@/lib/alerts";
import { withEngagement } from "@/lib/cleanup";
import { UNSUBSCRIBABLE_STATUSES } from "@/lib/contact-status";
import { FULL_MAILBOX } from "@/lib/config";
import { connectDb } from "@/lib/db";
import { getEventPlan, getTrackingPlan, withRefusal } from "@/lib/email-event-rules";
import { suppressGlobally } from "@/lib/global-suppressions";
import { noteBlocklistRefusal, noteServerRefusal } from "@/lib/inbox-refusals";
import { backOffSender } from "@/lib/send-backoff";
import { pauseForSignupTrap, recheckCampaign } from "@/lib/sending";
import { addEmailStats, exitContactRuns } from "@/lib/automation-state";
import { enterClicker, recheckAutomation } from "@/lib/automations";
import { getLinkKey, isSystemLink, normalizeLink } from "@/lib/link-stats";
import { fillMergeTags } from "@/lib/merge-tags";
import { CAMPAIGN_MESSAGE_KINDS, SIGNUP_MESSAGE_KINDS, getCampaignStatsPath } from "@/lib/sending-rules";
import { checkSignupBounces } from "@/lib/signup-bounces";
import { mailboxProvider } from "@/lib/providers";
import { moveContacts } from "@/lib/status-changes";
import { isLikelyScanner } from "@/lib/tracking";
import Account from "@/models/Account";
import Campaign from "@/models/Campaign";
import CampaignLink from "@/models/CampaignLink";
import Contact from "@/models/Contact";
import Event from "@/models/Event";
import Message from "@/models/Message";
import Suppression from "@/models/Suppression";

const DAY_MS = 24 * 60 * 60 * 1000;

const SPAM_TRAP_REASON = "An email reached a spam trap, an address found only on bought, scraped or old lists";

// Every email carries its account in a tag or unique arg, so an event only ever looks inside that account.
// The message id covers events that arrive before providerMessageId is saved.
async function findMessage({ accountId, providerMessageId, messageId }) {
	if (!accountId) return null;
	if (providerMessageId) {
		const message = await Message.findOne({ accountId, providerMessageId }).lean();
		if (message) return message;
	}
	if (!messageId) return null;

	const message = await Message.findOne({ accountId, _id: messageId }).lean();
	if (!message) return null;
	if (message.providerMessageId && providerMessageId && message.providerMessageId !== providerMessageId) return null;
	if (!message.providerMessageId && providerMessageId) {
		await Message.updateOne({ accountId, _id: message._id, providerMessageId: null }, { $set: { providerMessageId } });
	}
	return message;
}

// Each counter moves only on the first transition, so redelivered events are harmless.
async function applyMessageUpdates(message, plan) {
	const { accountId } = message;
	const campaignInc = {};
	const contactInc = {};
	const statsPath = getCampaignStatsPath(message.kind);

	for (const { field, stat, contactStat } of plan.firsts) {
		const { matchedCount } = await Message.updateOne(
			{ accountId, _id: message._id, [field]: null },
			{ $set: { [field]: plan.occurredAt } }
		);
		if (!matchedCount) continue;
		if (stat) campaignInc[`${statsPath}.${stat}`] = 1;
		// A complaint from someone a form signed up in the last days only pauses (lib/rate-levels.js).
		if (stat === "complained" && message.recentSignup) campaignInc[`${statsPath}.signupComplained`] = 1;
		if (contactStat) contactInc[`stats.${contactStat}`] = 1;
	}

	if (plan.status) {
		const { matchedCount } = await Message.updateOne(
			{ accountId, _id: message._id, status: { $in: plan.status.from } },
			{ $set: { status: plan.status.to } }
		);
		if (matchedCount && plan.status.stat) campaignInc[`${statsPath}.${plan.status.stat}`] = 1;
	}

	if (plan.error) {
		await Message.updateOne({ accountId, _id: message._id }, { $set: { error: plan.error.slice(0, 500) } });
	}

	const updates = [];
	if (CAMPAIGN_MESSAGE_KINDS.includes(message.kind) && message.campaignId && Object.keys(campaignInc).length > 0) {
		updates.push(Campaign.updateOne({ accountId, _id: message.campaignId }, { $inc: campaignInc }));
	}
	if (message.kind === "automation") {
		const inc = Object.fromEntries(Object.entries(campaignInc).map(([path, value]) => [path.replace(/^stats\./, ""), value]));
		updates.push(addEmailStats(message, inc));
	}
	if (message.contactId && (plan.engagement || Object.keys(contactInc).length > 0)) {
		const update = {
			...(plan.engagement && { $max: plan.engagement }),
			...(Object.keys(contactInc).length > 0 && { $inc: contactInc }),
		};
		updates.push(
			Contact.updateOne(
				{ accountId, _id: message.contactId },
				plan.engagement ? withEngagement(update, plan.occurredAt) : update
			)
		);
	}
	await Promise.all(updates);
}

// The address is never emailed again by this account, from any of its newsletters.
export async function suppressEmails({ accountId, emails, reason, detail, contactStatus, contactStatusFrom }) {
	if (emails.length === 0) return;
	await Promise.all(
		emails.map((email) =>
			Suppression.updateOne(
				{ accountId, email },
				// A complaint outranks an earlier bounce or manual suppression.
				reason === "complaint"
					? { $set: { reason, detail } }
					: { $setOnInsert: { reason, detail } },
				{ upsert: true }
			)
		)
	);
	if (!contactStatus) return;
	await moveContacts({ accountId, email: { $in: emails } }, { from: contactStatusFrom, to: contactStatus, via: reason });
	await exitContactRuns({ accountId, filter: { email: { $in: emails } } });
}

// A full mailbox: the first bounce since an email last reached the contact starts the count, and one FULL_MAILBOX.days
// later with nothing delivered in between stops it, as a bounce. at: the bounce's time.
async function noteFullMailbox({ accountId, message, at }) {
	const contact = await Contact.findOne({ accountId, _id: message.contactId }).select({ email: 1, mailboxFullAt: 1 }).lean();
	if (!contact) return;
	const since = contact.mailboxFullAt;
	const isReachedSince = since && (await Message.exists({ accountId, contactId: contact._id, deliveredAt: { $gt: since } }));
	if (!since || isReachedSince) {
		await Contact.updateOne({ accountId, _id: contact._id }, { $set: { mailboxFullAt: at } }, { timestamps: false });
		return;
	}
	if (new Date(at).getTime() - new Date(since).getTime() < FULL_MAILBOX.days * DAY_MS) return;
	await suppressEmails({
		accountId,
		emails: [contact.email],
		reason: "bounce",
		detail: "mailbox full",
		contactStatus: "bounced",
		contactStatusFrom: ["active", "dormant", "unsubscribed"],
	});
	await Contact.updateOne({ accountId, _id: contact._id }, { $unset: { mailboxFullAt: 1 } }, { timestamps: false });
}

// The provider suppresses the address for the whole tenant, so every newsletter of the account loses it.
async function unsubscribe({ accountId, email, message }) {
	if (!email) return;
	const at = new Date();
	const moved = await moveContacts(
		{ accountId, email },
		{ from: UNSUBSCRIBABLE_STATUSES, to: "unsubscribed", via: "provider", at, update: { $set: { unsubscribedAt: at } } }
	);
	if (moved > 0) await exitContactRuns({ accountId, filter: { email }, at });
	if (moved > 0 && message?.kind === "automation") {
		const { modifiedCount } = await Message.updateOne({ accountId, _id: message._id }, { $min: { unsubscribedAt: at } }, { timestamps: false });
		if (modifiedCount) await addEmailStats(message, { unsubscribed: 1 });
	}
	if (moved > 0 && message?.kind === "campaign" && message.campaignId) {
		// Once per email, like an unsubscribe link's (app/api/unsubscribe).
		const { modifiedCount } = await Message.updateOne(
			{ accountId, _id: message._id },
			{ $min: { unsubscribedAt: at } },
			{ timestamps: false }
		);
		if (modifiedCount) {
			await Campaign.updateOne({ accountId, _id: message.campaignId }, { $inc: { "stats.unsubscribed": 1 } });
			await recheckCampaign({ accountId, campaignId: message.campaignId });
		}
	}
	if (moved > 0) await checkAccountHealth(accountId);
}

// The message a tracking link names, whatever its account, with that account's status: one query, both by _id.
// Null when either is gone.
export async function findTrackedMessage(messageId) {
	await connectDb();
	const [message] = await Message.aggregate([
		{ $match: { _id: new mongoose.Types.ObjectId(String(messageId)) } },
		{ $project: { accountId: 1, newsletterId: 1, kind: 1, campaignId: 1, automationId: 1, stepId: 1, contactId: 1, sentAt: 1, deliveredAt: 1 } },
		{
			$lookup: {
				from: Account.collection.collectionName,
				localField: "accountId",
				foreignField: "_id",
				pipeline: [{ $project: { status: 1 } }],
				as: "account",
			},
		},
		{ $unwind: "$account" },
	]).option({ crossAccount: true });
	return message ?? null;
}

// Where a tracked link takes the reader who clicked it. Merge tags in a link's address go out unfilled in its tracked
// address (lib/sending-rules.js), so its clicks count as one link's: they're filled in here, from the reader's own values
// and by the email's rules (lib/merge-tags.js). It stays on the site the content check read, the one its fallbacks
// give: a reader whose values would lead elsewhere, or who is gone, gets that address. Without the message, or when
// the address can't be read once filled, it goes on as written.
export async function fillTrackedLink(url, message) {
	if (!url.includes("{{") || !message?.accountId) return url;
	try {
		const [contact, account] = await Promise.all([
			message.contactId && Contact.findOne({ accountId: message.accountId, _id: message.contactId }).select("email firstName fields").lean(),
			Account.findById(message.accountId).select("contactFields").lean(),
		]);
		const fill = (reader) => new URL(fillMergeTags(url, { ...reader, contactFields: account?.contactFields ?? [] }));
		const asChecked = fill({});
		if (!["http:", "https:"].includes(asChecked.protocol)) return url;
		// In an address, a + or & in the email would read as something else.
		const own = fill({ firstName: contact?.firstName, email: contact?.email ? encodeURIComponent(contact.email) : "", values: contact?.fields });
		return own.origin === asChecked.origin ? own.href : asChecked.href;
	} catch (error) {
		console.error("[tracking] Link not filled:", error);
		return url;
	}
}

// MailCheap's own open pixel and click links update messages the way provider events do. A blocked account's
// opens and clicks don't count. country: the clicking browser's, for a contact without one; opens come through the
// inboxes' image proxies, so they never give one.
export async function recordEngagement({ message, type, userAgent, url, country = null }) {
	if (!message || isBlocked(message.account)) return;
	if (type === "Click" && isLikelyScanner({ userAgent, sentAt: message.sentAt, deliveredAt: message.deliveredAt })) return;
	await applyMessageUpdates(message, getTrackingPlan(type));
	if (type !== "Click") return;
	if (url) await recordLinkClick(message, url);
	await enterClicker({ message, url }).catch((error) => console.error("[automations] A click started no automation:", error.message));
	if (country && message.contactId) {
		await Contact.updateOne({ accountId: message.accountId, _id: message.contactId, country: null }, { $set: { country } });
	}
}

// The issue's clicks per link: every click, and its reader once per link and once per issue. The message keeps the links
// its reader clicked, and the first time one is added says whether the click is the reader's first on it.
async function recordLinkClick(message, href) {
	if (message.kind !== "campaign" || !message.campaignId) return;
	const url = normalizeLink(href);
	if (!url || isSystemLink(url)) return;
	const { accountId, campaignId } = message;
	const key = getLinkKey(url);
	const before = await Message.findOneAndUpdate(
		{ accountId, _id: message._id, clickedLinks: { $ne: key } },
		{ $push: { clickedLinks: key } },
		{ projection: { clickedLinks: 1 } }
	).lean();
	await Promise.all([
		CampaignLink.updateOne(
			{ accountId, campaignId, key },
			{ $inc: { clicks: 1, clickers: before ? 1 : 0 }, $setOnInsert: { url } },
			{ upsert: true }
		),
		before && !before.clickedLinks?.length
			? Campaign.updateOne({ accountId, _id: campaignId }, { $inc: { "links.clickers": 1 } })
			: null,
	]);
}

async function recordEvent({ accountId, plan, message }) {
	try {
		await Event.create({
			accountId,
			type: plan.type,
			providerMessageId: plan.providerMessageId,
			...(plan.providerEventId && { providerEventId: plan.providerEventId }),
			messageId: message?._id,
			campaignId: message?.campaignId,
			email: plan.email ?? message?.email,
			occurredAt: plan.occurredAt,
			data: plan.data,
		});
	} catch (error) {
		// The same event delivered twice keeps its first record.
		if (error?.code !== 11000) throw error;
	}
}

// One normalized event (lib/email-event-rules.js), only ever inside the account it names. Without a known
// message, it only shows in the logs, unless isAccountTrusted: the provider named the account itself
// (its tenant), so its suppressions and unsubscribes still apply there.
export async function handleEmailEvent(event, { isAccountTrusted = false } = {}) {
	const plan = getEventPlan(event);
	if (!plan) return { handled: false };

	await connectDb();
	const message = await findMessage(plan);
	// An ObjectId either way: the account check aggregates, and aggregation stages don't cast strings.
	const accountId = message?.accountId ?? (isAccountTrusted && plan.accountId ? new mongoose.Types.ObjectId(String(plan.accountId)) : null);
	if (!accountId) {
		if (plan.suppression || plan.unsubscribe) {
			console.warn(`[email-events] ${plan.type} for an unknown message (${plan.providerMessageId ?? "no id"})`);
		}
		return { handled: true, messageId: null };
	}

	if (message) await applyMessageUpdates(message, withRefusal(plan, message.email));
	if (plan.suppression) await suppressEmails({ accountId, ...plan.suppression });
	// Every account skips these, so only the address of an email MailCheap sent: an account's events never list another.
	if (message && plan.globalSuppression) {
		const { emails, ...listing } = plan.globalSuppression;
		await suppressGlobally({ ...listing, emails: emails.filter((email) => email === message.email), at: plan.occurredAt });
	}
	if (plan.unsubscribe) await unsubscribe({ accountId, email: plan.email, message });
	// The trap's address and the server's words go to the admins only. One a form signed up in the last days, which a script
	// can fill in with any address, pauses its send instead.
	if (plan.isSpamTrap) {
		const detail = `${plan.email ?? message?.email ?? "An address"} bounced: ${plan.error}`.slice(0, 300);
		if (message?.recentSignup) await pauseForSignupTrap({ accountId, message, detail });
		else await blockAccount(accountId, { reason: SPAM_TRAP_REASON, by: "trap", detail });
	}
	// A send stops as soon as its own bounces, complaints or refusals are over its limits, and the account over its last
	// days. Complaints are few, so each one is counted at once instead of waiting for the next check.
	const isCounted = Boolean(plan.suppression || plan.isRefusal);
	if (isCounted && message?.campaignId && CAMPAIGN_MESSAGE_KINDS.includes(message.kind)) {
		await recheckCampaign({ accountId, campaignId: message.campaignId });
	}
	if (isCounted && message?.kind === "automation") await recheckAutomation({ accountId, automationId: message.automationId });
	// A form signup's welcome or confirmation email that bounced: likely an address a bot typed into the form.
	const isBounce = plan.firsts?.some(({ field }) => field === "bouncedAt");
	if (isBounce && message?.recentSignup && SIGNUP_MESSAGE_KINDS.includes(message.kind)) {
		await checkSignupBounces({ accountId, newsletterId: message.newsletterId });
	}
	if (isCounted) await checkAccountHealth(accountId, { isUrgent: plan.suppression?.reason === "complaint" });
	if (message && plan.serverRefusal) await noteServerRefusal({ accountId, email: message.email, reason: plan.serverRefusal });
	if (message && plan.blocklist) await noteBlocklistRefusal({ accountId, email: message.email, blocklist: plan.blocklist });
	if (message?.contactId && plan.isMailboxFull) await noteFullMailbox({ accountId, message, at: plan.occurredAt });
	if (plan.suppression?.reason === "complaint") {
		await sendAlert({
			accountId,
			key: "complaints",
			title: "Spam complaint",
			detail: `${plan.suppression.emails.join(", ")} marked an email as spam. Contacts are suppressed.`,
			path: message?.campaignId ? `/campaigns/${message.campaignId}` : "",
		});
	}
	if (plan.isRecorded) await recordEvent({ accountId, plan, message });
	// Only an email to a Gmail or Yahoo address, whichever said it: any other mail server can answer with their words, to
	// stall a newsletter. Each email counts once toward its domain's hour (lib/send-backoff.js).
	if (message && plan.rateLimit && mailboxProvider(message.email) === plan.rateLimiter) {
		await Message.updateOne({ accountId, _id: message._id, rateLimitedAt: null }, { $set: { rateLimitedAt: plan.occurredAt } });
		await backOffSender({ accountId, newsletterId: message.newsletterId, reason: plan.rateLimit, inbox: plan.rateLimiter });
	}
	return { handled: true, messageId: message ? String(message._id) : null };
}
