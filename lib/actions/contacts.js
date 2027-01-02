import "server-only";
import { after } from "next/server";
import * as z from "zod";
import { scoped, scopedNewsletter } from "@/lib/account-scope";
import { ERROR_CODES, getBlockedMessage, hasActiveSubscription, isBlocked } from "@/lib/account-state";
import { defineAction } from "@/lib/actions/define-action";
import { actionError } from "@/lib/actions/errors";
import { afterCursor, dateOutput, encodeCursor, findNewsletter, newsletterFilterInput, newsletterInput, tagInput, toIso } from "@/lib/actions/shared";
import { sendAlert } from "@/lib/alerts";
import { enterAutomations } from "@/lib/automations";
import { checkReactivations, recordBlockCleanup, requestBlockReview } from "@/lib/block-cleanup";
import { BLOCK_CLEANUP_LOCK_DAYS, BLOCK_REVIEW_NOTE_MAX, REACTIVATION_REVIEW } from "@/lib/block-cleanup-rules";
import { LIMITS, getAppUrl, isSendingEnabled } from "@/lib/config";
import { getSupportChatUrl } from "@/lib/support";
import {
	FIELD_TYPE_IDS,
	MAX_CHANGED_TAGS,
	MAX_CONTACT_FIELDS,
	MAX_FIELD_LABEL,
	MAX_TAG_LENGTH,
	MAX_TAGS,
	TAG_RULE,
	cleanFirstName,
	cleanTag,
	cleanTags,
	contactFieldValues,
	readFieldValues,
} from "@/lib/contact-fields";
import { CONTACT_EMAIL_KINDS, listContactEmails } from "@/lib/contact-emails";
import { LEFT_OUT_PAGE_SIZE, bringBackLeftOut, listLeftOut } from "@/lib/contact-import";
import { SETTABLE_STATUSES } from "@/lib/contact-status";
import {
	MAX_CHANGED_AT_ONCE,
	MAX_DELETED_AT_ONCE,
	MAX_LISTED_SOURCES,
	MAX_LISTED_TAGS,
	MAX_SEARCHED_TAGS,
	addContactField,
	changeContactStatus,
	changeContactTags,
	changeContactsStatus,
	contactListFilter,
	countContactsByStatus,
	findContactsMatching,
	getSignupProblem,
	listContactSources,
	listContactTags,
	readDay,
	removeContact,
	removeContactField,
	removeContacts,
	updateContactDetails,
	upsertContact,
} from "@/lib/contacts";
import { MAX_IMPORT_ROWS, MAX_IMPORT_ROWS_PER_REQUEST, STATUS_RANK } from "@/lib/csv-import";
import { EMAIL_OUTCOMES } from "@/lib/email-outcome";
import { createExportToken } from "@/lib/export-token";
import { formatNumber, formatPercent, formatWindow } from "@/lib/format";
import { CONSENT_TEXT, DROP_REASONS, UNLISTED_REASONS } from "@/lib/import-checks";
import { addImportRows, getImport, listImports, startImport, toImportView } from "@/lib/import-jobs";
import { getInbox } from "@/lib/inbox-links";
import { MAX_PRINTED_TEXT } from "@/lib/plain-values";
import { scaleSignupLimit } from "@/lib/plans";
import { isRateLimited } from "@/lib/rate-limit";
import { MAX_SECTION_GROUPS } from "@/lib/sections";
import { findExportFilter, findSegmentListFilter, findSegmentMembers } from "@/lib/segment-queries";
import { queueSignupEmail } from "@/lib/signup-holds";
import { STATUS_CHANGES_KEPT } from "@/lib/status-changes";
import { isObjectIdString, normalizeEmail } from "@/lib/validation";
import Automation from "@/models/Automation";
import Contact, { CONTACT_STATUSES } from "@/models/Contact";
import { MESSAGE_STATUSES } from "@/models/Message";
import Segment from "@/models/Segment";

const GROUP = "Contacts";
// Each signup can send a welcome email, so a leaked key or a form without its own limit must not be
// able to flood the list. Starter's: bigger plans multiply it (lib/plans.js getSignupScale). Sites that pass their
// visitor's IP get the archive form's per-visitor limit.
export const SIGNUPS_PER_KEY = { name: "api-contacts-key", limit: 600, window: "1 h" };
export const SIGNUPS_PER_VISITOR = { name: "api-contacts-ip", limit: 5, window: "10 m" };
// And an account gets a key's signups across all its keys, connected apps and contacts added by hand, who get the
// welcome email too.
const SIGNUPS_PER_ACCOUNT = { ...SIGNUPS_PER_KEY, name: "account-signups" };
// Enough to add yourself and try the dashboard without a plan, not enough to build a list for free.
export const TRIAL_CONTACTS = { name: "contact-trial", limit: 3, window: "1 d" };
const IP_PATTERN = /^[0-9a-f.:]{3,45}$/i;
const SORT = { subscribedAt: -1, _id: -1 };

const contactReference = z.string().trim().min(1).max(320).describe("The contact's ID or email address");
const contactNewsletterInput = newsletterFilterInput.describe(
	"The newsletter's ID or slug, needed for an email address that is a contact of several newsletters"
);
const searchInput = z
	.string()
	.trim()
	.toLowerCase()
	.max(254)
	.optional()
	.describe("Contacts whose email contains this, like @example.com for everyone at a domain. * stands for any characters: jane*@example.com.");
const statusInput = z.enum(CONTACT_STATUSES).optional().describe("Only contacts with this status");
const tagFilterInput = tagInput.optional().describe("Only contacts with this tag");
const sourceFilterInput = z
	.string()
	.trim()
	.max(100)
	.optional()
	.describe("Only contacts from this source: website, embed, import, dashboard, api, or a source an API caller gave (list_contact_sources)");
const dayInput = z.string().trim().max(10);
const signedUpSinceInput = dayInput.optional().describe("Only contacts who signed up on this day or after it, YYYY-MM-DD (UTC)");
const signedUpBeforeInput = dayInput.optional().describe("Only contacts who signed up before this day, YYYY-MM-DD (UTC)");
const engagedInput = z
	.boolean()
	.optional()
	.describe(
		"false: only contacts who never opened, clicked or confirmed anything, here or on the platform they were imported from; true: only those who did"
	);

// The signup days a list's filters give, as the start of each day.
function readSignedUp({ signedUpSince, signedUpBefore }) {
	const since = signedUpSince ? readDay(signedUpSince) : null;
	const before = signedUpBefore ? readDay(signedUpBefore) : null;
	if (signedUpSince && !since) throw actionError("validation_failed", "signedUpSince must be a date, YYYY-MM-DD");
	if (signedUpBefore && !before) throw actionError("validation_failed", "signedUpBefore must be a date, YYYY-MM-DD");
	return { signedUpSince: since, signedUpBefore: before };
}
const firstNameInput = z
	.string()
	.max(200)
	.nullable()
	.optional()
	.describe('The first name {{first_name}} prints in emails. null or "" removes it.');
const TAGS_LIMIT = `${MAX_TAGS} at most, up to ${MAX_TAG_LENGTH} characters each`;
const tagsInput = z
	.array(tagInput)
	.max(MAX_TAGS)
	.optional()
	.describe(`Labels, ${TAGS_LIMIT}. Tags are lowercase: "VIP" is saved as "vip". No commas.`);
const fieldsInput = z
	.record(z.string(), z.union([z.string(), z.number(), z.null()]))
	.optional()
	.describe("Values for the account's own fields, by key (list_contact_fields): text, a number, or YYYY-MM-DD for a date. null removes one.");
const segmentInput = z
	.string()
	.trim()
	.max(100)
	.optional()
	.describe(
		"Only the contacts a segment picks (its ID, from list_segments), whatever their status unless status is given. With newsletter, one of that newsletter's segments."
	);

// The filter of a segment the account has, or not_found. With a newsletter asked for too, the segment has to be one of
// its own, as on campaigns: another newsletter's would pick by conditions written for a different list.
async function readSegmentFilter(account, id, newsletter) {
	if (!id) return null;
	const filter = await findSegmentListFilter(account, id);
	if (!filter) throw actionError("not_found", "Segment not found");
	if (newsletter && !filter.newsletterId.equals(newsletter._id)) throw actionError("validation_failed", "segment: it belongs to another newsletter");
	return filter;
}

const ContactSchema = z.object({
	id: z.string(),
	newsletterId: z.string(),
	email: z.string(),
	status: z
		.enum(CONTACT_STATUSES)
		.describe(
			"active: gets issues. pending: hasn't confirmed yet. dormant: gets no issues, stopped by the list cleanup or by hand; back if they sign up again and confirm, or are made active (with their consent unless dormantByYou). unsubscribed: gets nothing; back if they sign up again or are resubscribed with their consent. bounced, complained: final. bounced also covers a contact a send skipped because MailCheap knows the address can't receive email, and one the daily list hygiene stopped for its domain (see stoppedReason)."
		),
	stoppedReason: z
		.enum(["no-mail-server", "spam-domain"])
		.nullable()
		.describe(
			"Why the daily list hygiene stopped this contact: its domain can't receive email (it comes back once the domain can), or it's a known spam domain. Null otherwise."
		),
	stoppedAt: dateOutput.describe("When the list hygiene stopped it"),
	dormantByYou: z
		.boolean()
		.describe(
			"Dormant because your team made them so: they come back to active without consent, and many at once. False otherwise, like for a contact MailCheap's list cleanup, an import or a block made dormant"
		),
	source: z.string().nullable(),
	sourceDomain: z.string().nullable().describe("The site whose signup form they used, for the source embed"),
	country: z
		.string()
		.nullable()
		.describe(
			"Where they signed up, confirmed or first clicked a link in an email from, as a two-letter country code (ISO 3166-1), from their IP address, which isn't kept. Null until then."
		),
	firstName: z.string().nullable().describe("What {{first_name}} prints in its emails"),
	tags: z.array(z.string()),
	fields: z
		.record(z.string(), z.union([z.string(), z.number()]))
		.describe(`Its values for the account's own fields, by key (list_contact_fields), which {{key}} prints in its emails: a text value when it's ${MAX_PRINTED_TEXT} characters at most and without a web or email address, the tag's fallback otherwise. Dates are YYYY-MM-DD.`),
	subscribedAt: dateOutput,
	confirmedAt: dateOutput,
	unsubscribedAt: dateOutput,
	lastSentAt: dateOutput,
	lastOpenAt: dateOutput,
	lastClickAt: dateOutput,
	stats: z.object({ sent: z.number().int(), opens: z.number().int(), clicks: z.number().int() }),
	createdAt: dateOutput,
});

const FieldSchema = z.object({
	key: z.string().describe("What the API, segments (fields.<key>) and CSV columns call it, and the merge tag that prints it in emails: {{key}}"),
	label: z.string(),
	type: z.enum(FIELD_TYPE_IDS),
});

function toContact(contact, account) {
	return {
		id: String(contact._id),
		newsletterId: String(contact.newsletterId),
		email: contact.email,
		status: contact.status,
		stoppedReason: contact.undeliverableReason ?? null,
		stoppedAt: toIso(contact.undeliverableReason ? contact.undeliverableAt : null),
		dormantByYou: contact.status === "dormant" && Boolean(contact.ownerDormantAt),
		source: contact.source ?? null,
		sourceDomain: contact.sourceDomain ?? null,
		country: contact.country ?? null,
		firstName: contact.firstName || null,
		tags: contact.tags ?? [],
		fields: contactFieldValues(contact, account.contactFields ?? []),
		subscribedAt: toIso(contact.subscribedAt),
		confirmedAt: toIso(contact.confirmedAt),
		unsubscribedAt: toIso(contact.unsubscribedAt),
		lastSentAt: toIso(contact.lastSentAt),
		lastOpenAt: toIso(contact.lastOpenAt),
		lastClickAt: toIso(contact.lastClickAt),
		stats: { sent: contact.stats?.sent ?? 0, opens: contact.stats?.opens ?? 0, clicks: contact.stats?.clicks ?? 0 },
		createdAt: toIso(contact.createdAt),
	};
}

// The tag a list or an export filters on, as saved: one that can't be a tag matches no contact.
function readTagFilter(value) {
	return value ? (cleanTag(value) ?? value) : undefined;
}

// A first name, tags and field values as given, checked against the account's fields. Only what's given is in it.
function readProfile(account, { firstName, tags, fields }) {
	const read = readFieldValues(fields, account.contactFields ?? []);
	if (read.problem) throw actionError("validation_failed", read.problem);
	const badTag = tags?.find((tag) => !cleanTag(tag));
	if (badTag !== undefined) throw actionError("validation_failed", `tags: "${badTag}" isn't a tag (${TAG_RULE})`);
	return {
		...(firstName !== undefined && { firstName: cleanFirstName(firstName) }),
		...(tags !== undefined && { tags: cleanTags(tags) }),
		fields: read.values,
	};
}

// By ID or by address; an address in several newsletters needs the newsletter.
async function findContact(account, reference, newsletterReference) {
	const value = reference.toLowerCase();
	const newsletter = newsletterReference ? await findNewsletter(account, newsletterReference, { _id: 1 }) : null;
	const filter = isObjectIdString(value) ? { _id: value } : { email: normalizeEmail(value) ?? value };
	const [contact, other] = await Contact.find(scopedNewsletter(account, { ...filter, ...(newsletter && { newsletterId: newsletter._id }) }))
		.sort({ createdAt: 1 })
		.limit(2)
		.lean();
	if (!contact) throw actionError("not_found", "Contact not found");
	if (other) throw actionError("validation_failed", "newsletter is required: this address is a contact of several newsletters");
	return contact;
}

// The key's and the visitor's limits first: a flood they stop doesn't use up the account's signups.
async function signupLimitProblem({ account, apiKey, connection, ip, via }) {
	const caller = apiKey ? String(apiKey._id) : connection && `oauth-${connection.id}`;
	const perKey = scaleSignupLimit(SIGNUPS_PER_KEY, account);
	const perAccount = scaleSignupLimit(SIGNUPS_PER_ACCOUNT, account);
	if (apiKey && (await isRateLimited({ ...perKey, key: caller }))) {
		await sendAlert({
			accountId: account._id,
			key: `api-signup-flood:${caller}`,
			title: "API signups paused",
			detail: `The "${apiKey.name}" key sent over ${formatNumber(perKey.limit)} signups in an hour. New ones are refused until it slows down. If that isn't your site, revoke the key.`,
			path: "/api-keys",
		});
		return "Too many signups, try again later";
	}
	if (caller && ip && (await isRateLimited({ ...SIGNUPS_PER_VISITOR, key: `${caller}:${ip}` }))) {
		return "Too many signups from this visitor, try again later";
	}
	if (!(await isRateLimited({ ...perAccount, key: String(account._id) }))) return null;
	if (via === "dashboard") return `You can add ${formatNumber(perAccount.limit)} contacts ${formatWindow(perAccount.window)}. Try again later.`;
	await sendAlert({
		accountId: account._id,
		key: "account-signup-flood",
		title: "Signups paused",
		detail: `Your API keys, connected apps and the dashboard added over ${formatNumber(perAccount.limit)} contacts in an hour. New signups are refused until it slows down. If that isn't you, revoke the key or app on the API keys page.`,
		path: "/api-keys",
	});
	return "Too many signups on this account, try again later";
}

const listContacts = defineAction({
	name: "list_contacts",
	role: "member",
	tryWithoutPlan: true,
	title: "List contacts",
	group: GROUP,
	description:
		"Lists contacts, newest signups first, 50 a page, with their first name, tags and field values. Filter by newsletter, status, segment, tag, source, signup date, whether they ever engaged, or part of the email address, like @example.com for everyone at a domain; pass nextCursor back as cursor for the next page. counts has every status for the same filters.",
	http: { method: "GET", path: "/contacts" },
	readOnly: true,
	example: { status: "active", search: "jane" },
	input: z.object({
		newsletter: newsletterFilterInput,
		status: statusInput,
		segment: segmentInput,
		tag: tagFilterInput,
		source: sourceFilterInput,
		signedUpSince: signedUpSinceInput,
		signedUpBefore: signedUpBeforeInput,
		engaged: engagedInput,
		search: searchInput,
		limit: z.number().int().min(1).max(100).optional().describe("Contacts per page, 50 by default, 100 at most"),
		cursor: z.string().max(200).optional().describe("nextCursor from the previous page"),
	}),
	output: z.object({
		contacts: z.array(ContactSchema),
		nextCursor: z.string().nullable().describe("null on the last page"),
		counts: z.object(Object.fromEntries(CONTACT_STATUSES.map((status) => [status, z.number().int()]))),
	}),
	handler: async ({ account, input }) => {
		const newsletter = input.newsletter ? await findNewsletter(account, input.newsletter, { _id: 1 }) : null;
		const limit = input.limit ?? 50;
		const baseFilter = contactListFilter(account, {
			newsletterId: newsletter?._id,
			query: input.search,
			tag: readTagFilter(input.tag),
			source: input.source,
			...readSignedUp(input),
			engaged: input.engaged,
			segmentFilter: await readSegmentFilter(account, input.segment, newsletter),
		});
		const filter = {
			...baseFilter,
			...(input.status && { status: input.status }),
			...(input.cursor && afterCursor(input.cursor, "subscribedAt")),
		};
		const [contacts, counts] = await Promise.all([
			Contact.find(filter).sort(SORT).limit(limit + 1).lean(),
			countContactsByStatus(baseFilter),
		]);
		const page = contacts.slice(0, limit);
		const last = page.at(-1);
		return {
			contacts: page.map((contact) => toContact(contact, account)),
			nextCursor: contacts.length > limit ? encodeCursor(last.subscribedAt, last._id) : null,
			counts,
		};
	},
});

const searchContacts = defineAction({
	name: "search_contacts",
	role: "member",
	tryWithoutPlan: true,
	title: "Search contacts",
	group: GROUP,
	description:
		"Finds contacts whose email address or first name contains the text, in any case, newest signups first, to pick one: 10 by default, 20 at most. * stands for any characters, as in jane*@example.com. Without text, the newest. list_contacts goes through a whole list with its filters and counts.",
	http: { method: "GET", path: "/contacts/search" },
	readOnly: true,
	example: { query: "jane", status: "active" },
	input: z.object({
		newsletter: newsletterFilterInput,
		query: z.string().trim().max(100).optional().describe("Part of the email address or of the first name, like @example.com for everyone at a domain"),
		status: statusInput,
		limit: z.number().int().min(1).max(20).optional().describe("How many, 10 by default, 20 at most"),
		inSegments: z
			.array(z.string().trim().max(24))
			.max(MAX_SECTION_GROUPS)
			.optional()
			.describe(`Segment IDs (list_segments), ${MAX_SECTION_GROUPS} at most: each contact's inSegments says which of them it's in now`),
	}),
	output: z.object({
		contacts: z.array(
			ContactSchema.extend({
				inSegments: z.array(z.string()).optional().describe("With inSegments: those of the segments it's in now, of its own newsletter's"),
			})
		),
	}),
	handler: async ({ account, input }) => {
		const newsletter = input.newsletter ? await findNewsletter(account, input.newsletter, { _id: 1 }) : null;
		const contacts = await findContactsMatching(account, {
			newsletterId: newsletter?._id,
			status: input.status,
			query: input.query,
			limit: input.limit ?? 10,
		});
		if (!input.inSegments) return { contacts: contacts.map((contact) => toContact(contact, account)) };
		if (!input.inSegments.every(isObjectIdString)) throw actionError("validation_failed", "inSegments: use segment IDs (list_segments)");
		const segments = await Segment.find(scopedNewsletter(account, { _id: { $in: input.inSegments }, deletedAt: null }))
			.select({ newsletterId: 1, match: 1, conditions: 1 })
			.lean();
		const members = await findSegmentMembers(account, contacts.map(({ _id }) => _id), segments);
		return {
			contacts: contacts.map((contact) => ({
				...toContact(contact, account),
				inSegments: segments
					.filter(({ _id, newsletterId }) => String(newsletterId) === String(contact.newsletterId) && members.get(String(_id)).has(String(contact._id)))
					.map(({ _id }) => String(_id)),
			})),
		};
	},
});

const StatusChangeSchema = z.object({
	from: z.enum(CONTACT_STATUSES).nullable(),
	to: z.enum(CONTACT_STATUSES),
	at: z.string(),
	via: z
		.string()
		.nullable()
		.describe(
			"What made it: dashboard, api or mcp (someone set it), signup (signed up again), confirmation, link (the unsubscribe link in an email), mail-app (their mail app's unsubscribe button), provider (the email provider's unsubscribe), bounce, complaint, cleanup (the list cleanup made them dormant), keep (they answered its last-chance email), hygiene (the list hygiene stopped them for their domain, or let them back), undeliverable (MailCheap knows the address can't receive email), admin (MailCheap let it back) or import"
		),
	consent: z.boolean().describe("For a change by hand, the API or MCP that needed it: the person asked for it"),
});

const getContact = defineAction({
	name: "get_contact",
	role: "member",
	tryWithoutPlan: true,
	title: "Get a contact",
	group: GROUP,
	description:
		"Gets one contact by ID or email address, with its status, first name, tags, field values, country, dates, engagement and the latest changes of its status. list_contact_emails has each email it got.",
	http: { method: "GET", path: "/contacts/{id}" },
	readOnly: true,
	input: z.object({ id: contactReference, newsletter: contactNewsletterInput }),
	output: ContactSchema.extend({
		statusChanges: z
			.array(StatusChangeSchema)
			.describe(`Every change of its status, oldest first, whatever made it: the latest ${STATUS_CHANGES_KEPT} are kept`),
	}),
	handler: async ({ account, input }) => {
		const contact = await findContact(account, input.id, input.newsletter);
		return {
			...toContact(contact, account),
			statusChanges: (contact.statusChanges ?? [])
				.filter(({ to, at }) => CONTACT_STATUSES.includes(to) && at)
				.map(({ from, to, at, via, consent }) => ({
					from: CONTACT_STATUSES.includes(from) ? from : null,
					to,
					at: toIso(at),
					via: via ?? null,
					consent: consent === true,
				})),
		};
	},
});

const ContactEmailSchema = z.object({
	id: z.string(),
	kind: z
		.enum(CONTACT_EMAIL_KINDS)
		.describe(
			"campaign: an issue. welcome, confirmation: the emails a signup gets. last-chance: the list cleanup's email before going dormant. automation: one of an automation's emails."
		),
	campaign: z
		.object({ id: z.string(), subject: z.string().nullable() })
		.nullable()
		.describe("The issue of a campaign email: its ID, and its subject as written, merge tags included"),
	automation: z
		.object({ id: z.string(), name: z.string(), subject: z.string().nullable() })
		.nullable()
		.describe("The automation of an automation email: its ID and name, and the email's subject as it's written now"),
	status: z
		.enum(MESSAGE_STATUSES)
		.describe(
			"held, queued: waiting to go out. sent: handed to the email provider. delivered: their server took it. bounced, complained: it bounced, or they marked it as spam. failed, suppressed, skipped: never sent, after an error, to an address the account won't email, or as a welcome email the month's emails had no room for."
		),
	outcome: z
		.enum(EMAIL_OUTCOMES)
		.describe(
			"What it came to: complained (they marked it as spam), bounced, clicked, opened, delivered, undelivered (it went out but their inbox never took it, after a soft bounce or a drop), sent (on its way, or tried again later), waiting (not sent yet) or unsent (never sent)."
		),
	deliveryReason: z
		.string()
		.nullable()
		.describe(
			"Why it wasn't delivered, when outcome is undelivered or bounced: a short line from their inbox's reply. null when MailCheap has nothing safe to show, or for every other outcome."
		),
	sentAt: dateOutput,
	deliveredAt: dateOutput,
	openedAt: dateOutput.describe("Their first open"),
	clickedAt: dateOutput.describe("Their first click"),
	bouncedAt: dateOutput,
	complainedAt: dateOutput.describe("When they marked it as spam"),
	clickedLinks: z.array(z.string()).describe("The links they clicked in a campaign email, without tracking parameters"),
	createdAt: dateOutput,
});

const listContactEmailsAction = defineAction({
	name: "list_contact_emails",
	role: "member",
	tryWithoutPlan: true,
	title: "List a contact's emails",
	group: GROUP,
	description:
		"Lists the emails a contact got, newest first, 50 a page: issues, welcome, confirmation and last-chance emails, each with when it was sent, delivered, first opened and first clicked, the links they clicked, and whether it bounced or they marked it as spam. undelivered and bounced rows can include deliveryReason, a short line from their inbox's reply. Pass nextCursor back as cursor for the next page.",
	http: { method: "GET", path: "/contacts/{id}/emails" },
	readOnly: true,
	input: z.object({
		id: contactReference,
		newsletter: contactNewsletterInput,
		limit: z.number().int().min(1).max(100).optional().describe("Emails per page, 50 by default, 100 at most"),
		cursor: z.string().max(100).optional().describe("nextCursor from the previous page"),
	}),
	output: z.object({
		emails: z.array(ContactEmailSchema),
		nextCursor: z.string().nullable().describe("null on the last page"),
	}),
	handler: async ({ account, input }) => {
		if (input.cursor && !isObjectIdString(input.cursor)) throw actionError("validation_failed", "cursor: use the nextCursor of the previous page");
		const contact = await findContact(account, input.id, input.newsletter);
		const { emails, nextCursor } = await listContactEmails(account, contact, { limit: input.limit ?? 50, before: input.cursor ?? null });
		return {
			emails: emails.map((email) => ({
				id: email.id,
				kind: email.kind,
				campaign: email.campaign,
				automation: email.automation,
				status: email.status,
				outcome: email.outcome,
				deliveryReason: email.deliveryReason,
				sentAt: toIso(email.sentAt),
				deliveredAt: toIso(email.deliveredAt),
				openedAt: toIso(email.openedAt),
				clickedAt: toIso(email.clickedAt),
				bouncedAt: toIso(email.bouncedAt),
				complainedAt: toIso(email.complainedAt),
				clickedLinks: email.clickedLinks,
				createdAt: toIso(email.createdAt),
			})),
			nextCursor,
		};
	},
});

// The tags a change gave a contact that it didn't have.
function getAddedTags(before = [], after = []) {
	return (after ?? []).filter((tag) => !(before ?? []).includes(tag));
}

// One contact getting tags starts the automations those tags start (lib/automations.js), once the response is out.
// Tagging many contacts at once, or importing them, never does.
function enterTagged(account, contact, tags) {
	if (contact?.status !== "active" || tags.length === 0) return;
	after(() =>
		enterAutomations({ newsletter: { accountId: account._id, _id: contact.newsletterId }, contact, trigger: "tagged", tags }).catch((error) =>
			console.error(`[contacts] Automations for ${contact._id} failed:`, error.message)
		)
	);
}

const addContact = defineAction({
	name: "add_contact",
	role: "member",
	tryWithoutPlan: true,
	title: "Add a contact",
	group: GROUP,
	description:
		`Signs someone up, like the archive's form: they get the welcome email, or the confirmation email when the newsletter asks new subscribers to confirm. While MailCheap hasn't passed the newsletter's review of who sends it (get_newsletter's senderReview), or never reviewed it, that email waits and goes out once it passes; a rejected newsletter sends none. Signing up again keeps the contact as it is unless resubscribe is true. Works with signups only keys, for website forms. A newsletter sends ${formatNumber(LIMITS.confirmationEmailsPerDay)} confirmation emails in 24 hours at most on Starter, more on bigger plans: past that, the contact joins without one until there's room again (get_newsletter's signupEmails). Confirmation emails to contacts added through the API or MCP go out ${formatNumber(LIMITS.confirmationRates.minSent)} an hour at most until that many people had ${LIMITS.confirmationRates.judgeAfterHours} hours to confirm, and once fewer than ${formatPercent(LIMITS.confirmationRates.minRate)} of the last ones did, overall or at one inbox provider, the next ones wait for a person at MailCheap (get_newsletter's signupEmails.held): add only people who asked for the newsletter. Signups and confirmation emails keep coming in over the plan's limits; welcome emails count toward the month's emails and are skipped once they're used up, never sent later (get_overview's usage.welcomeEmailsPaused). A misspelled domain (gmial.com) answers validation_failed with the address it was likely meant to be; spam trap addresses, domains that can't receive email, and addresses MailCheap knows can't receive email (they hard bounced or hit a spam trap, from any sender on MailCheap) answer validation_failed too. All of these, and an address that isn't valid, have reason address_rejected; anything else wrong in the request is invalid_request.`,
	http: { method: "POST", path: "/contacts", status: (output) => (output.created ? 201 : 200) },
	permission: "signups",
	openWorld: true,
	example: { email: "jane@example.com", source: "website" },
	input: z.object({
		newsletter: newsletterInput,
		email: z.string().trim().max(320).describe("The subscriber's email address"),
		firstName: firstNameInput.describe(
			"Their first name, which {{first_name}} prints in emails. For a contact who signs up again, only saved if they had none."
		),
		tags: tagsInput.describe(`Tags to add, ${TAGS_LIMIT}, lowercase, no commas. A contact who signs up again keeps theirs and gets these too.`),
		fields: fieldsInput.describe(
			"Values for the account's own fields, by key (list_contact_fields). For a contact who signs up again, only the ones they had no value for."
		),
		source: z.string().trim().max(100).optional().describe("Where they signed up, e.g. website. Default: api."),
		resubscribe: z
			.boolean()
			.optional()
			.describe(
				"Bring back a contact who unsubscribed or went dormant. Someone MailCheap made dormant, or taken off the list while the account was blocked, becomes pending and gets the confirmation email instead. Bounced and complained addresses never come back, nor does a contact deleted after it unsubscribed."
			),
		ip: z.string().trim().max(45).optional().describe("The visitor's IP address: one visitor gets 5 signups in 10 minutes"),
	}),
	// Add contact's "This person agreed to get my emails" box: added by hand, they skip the confirmation email.
	dashboardInput: z.object({ consent: z.boolean().optional() }),
	output: z.object({
		id: z.string(),
		email: z.string(),
		newsletterId: z.string(),
		status: z.enum(CONTACT_STATUSES),
		created: z.boolean().describe("False when the address was already a contact"),
		inbox: z
			.object({ name: z.string(), url: z.string() })
			.nullable()
			.describe("For pending contacts on a known webmail: a link for a \"check your inbox\" button"),
	}),
	handler: async ({ account, user, apiKey, connection, input, via }) => {
		const isByHand = via === "dashboard";
		if (isByHand && input.consent !== true) throw actionError("validation_failed", "Check that this person agreed to get your emails");
		if (!input.email) throw actionError("validation_failed", "email is required");
		const email = normalizeEmail(input.email);
		if (!email) throw actionError("validation_failed", "email is invalid", "address_rejected");
		const ip = input.ip && IP_PATTERN.test(input.ip) ? input.ip : null;
		const limitProblem = await signupLimitProblem({ account, apiKey, connection, ip, via });
		if (limitProblem) throw actionError("rate_limited", limitProblem);
		const emailProblem = await getSignupProblem(email);
		if (emailProblem) throw actionError("validation_failed", emailProblem, "address_rejected");
		const profile = readProfile(account, input);

		const newsletter = await findNewsletter(account, input.newsletter);
		if (!hasActiveSubscription(account) && (await isRateLimited({ ...TRIAL_CONTACTS, key: String(account._id) }))) {
			throw actionError(ERROR_CODES.subscriptionRequired, "Pick a plan to add more contacts");
		}
		const before = profile.tags?.length
			? await Contact.findOne(scoped(account, { newsletterId: newsletter._id, email })).select({ tags: 1 }).lean()
			: null;
		const { contact, created } = await upsertContact({
			newsletter,
			email,
			source: isByHand ? "dashboard" : input.source || "api",
			resubscribe: input.resubscribe === true,
			consent: isByHand ? { userId: user.id, at: new Date() } : null,
			profile,
			keepExisting: isByHand,
		});
		// A pending contact who signs up again gets the confirmation again (throttled per address), unless it's
		// someone added by hand. Nothing proves the person asked, so it waits while the newsletter's review hasn't passed it
		// (lib/signup-holds.js).
		const isPending = contact.status === "pending";
		const needsConfirmation = isPending && !isByHand;
		if (isSendingEnabled() && (needsConfirmation || (created && contact.status === "active"))) {
			after(() =>
				queueSignupEmail({ newsletter, contact, kind: needsConfirmation ? "confirmation" : "welcome" }).catch((error) =>
					console.error(`[contacts] Signup email for ${contact._id} failed:`, error.message)
				)
			);
		}
		if (before) enterTagged(account, contact, getAddedTags(before.tags, contact.tags));
		return {
			id: String(contact._id),
			email: contact.email,
			newsletterId: String(newsletter._id),
			status: contact.status,
			created,
			inbox: isPending ? getInbox({ email: contact.email, fromEmail: newsletter.fromEmail }) : null,
		};
	},
});

// A blocked account can still make contacts dormant, unsubscribe and delete them, so its owner can clean the list before
// asking for a review; bringing anyone back stays off (lib/actions/run-action.js whileBlocked). What it takes off then
// waits BLOCK_CLEANUP_LOCK_DAYS after the unblock before it can come back (lib/block-cleanup-rules.js).
function assertStatusWhileBlocked(account, status, via) {
	if (!isBlocked(account) || status === "unsubscribed" || status === "dormant") return;
	throw actionError(ERROR_CODES.accountBlocked, getBlockedMessage(account, via === "dashboard" ? null : getSupportChatUrl()));
}

// After a change of status: what a blocked account took off its list, for the review of its block, and what came back
// to active soon after an unblock, which may put its sends in review. contactId: when only one changed.
async function afterStatusChange(account, { status, count, via, contactId }) {
	if (count === 0) return;
	if (isBlocked(account)) await recordBlockCleanup(account, { action: status, count, via });
	else if (status === "active") await checkReactivations(account, { contactId });
}

const updateContactStatus = defineAction({
	name: "update_contact_status",
	role: "admin",
	tryWithoutPlan: true,
	title: "Change a contact's status",
	group: GROUP,
	description:
		`Sets a contact's status to active, dormant or unsubscribed. active brings back a dormant contact, resubscribes one who unsubscribed, or makes a pending one active without the confirmation email; dormant stops issues to an active contact without unsubscribing them; unsubscribed stops every email. Resubscribing, making a pending contact active, and bringing back a contact MailCheap made dormant (its list cleanup, an import, a block: get_contact's dormantByYou is false) need consent: true, your word that the person asked for it. Coming back doesn't count as the person engaging: the list cleanup asks them once more before they go dormant again. Someone who unsubscribed can only become active. Bounced and complained contacts never change, and an address the account or MailCheap won't email (it bounced, complained or hit a spam trap) can't become active. No email goes out. A blocked account can set dormant and unsubscribed to clean its list, never active; what it takes off its list then can't come back until ${BLOCK_CLEANUP_LOCK_DAYS} days after the unblock, unless the person signs up again and confirms by email. Within ${REACTIVATION_REVIEW.days} days of an unblock, bringing back ${REACTIVATION_REVIEW.contacts} contacts or more puts the account's sends in review; people who signed up since and confirmed don't count.`,
	http: { method: "PATCH", path: "/contacts/{id}" },
	destructive: true,
	idempotent: true,
	whileBlocked: true,
	example: { status: "dormant" },
	input: z.object({
		id: contactReference,
		newsletter: contactNewsletterInput,
		status: z.enum(SETTABLE_STATUSES).describe("active, dormant or unsubscribed"),
		consent: z
			.boolean()
			.optional()
			.describe("true when the person asked for it: needed to resubscribe someone who unsubscribed, or to make a pending contact active"),
	}),
	output: ContactSchema,
	handler: async ({ account, user, apiKey, connection, input, via }) => {
		assertStatusWhileBlocked(account, input.status, via);
		const contact = await findContact(account, input.id, input.newsletter);
		const result = await changeContactStatus({
			account,
			contact,
			status: input.status,
			consent: input.consent === true,
			actor: { via, userId: user?.id, apiKeyId: apiKey?._id, connectionId: connection?.id },
		});
		if (result.problem) throw actionError(result.problem.code, result.problem.message);
		await afterStatusChange(account, { status: input.status, count: result.contact.status === contact.status ? 0 : 1, via, contactId: contact._id });
		return toContact(result.contact, account);
	},
});

const updateContact = defineAction({
	name: "update_contact",
	role: "member",
	tryWithoutPlan: true,
	title: "Update a contact",
	group: GROUP,
	description:
		"Changes a contact's first name, field values or tags. Send only what changes: tags replace the contact's own (tag_contacts and untag_contacts add or remove some), fields only change the keys given. update_contact_status changes the status.",
	http: { method: "PATCH", path: "/contacts/{id}/details" },
	idempotent: true,
	openWorld: true,
	example: { firstName: "Jane", tags: ["vip", "podcast"], fields: { company: "Acme" } },
	input: z.object({
		id: contactReference,
		newsletter: contactNewsletterInput,
		firstName: firstNameInput,
		tags: tagsInput.describe(`The contact's tags, ${TAGS_LIMIT}, replacing the ones it has. [] removes them all.`),
		fields: fieldsInput,
	}),
	output: ContactSchema,
	handler: async ({ account, input }) => {
		const contact = await findContact(account, input.id, input.newsletter);
		const updated = await updateContactDetails(account, contact, readProfile(account, input));
		if (!updated) throw actionError("not_found", "Contact not found");
		enterTagged(account, updated, getAddedTags(contact.tags, updated.tags));
		return toContact(updated, account);
	},
});

const contactsListInput = z
	.array(z.string().trim().min(1).max(320))
	.min(1)
	.max(1000)
	.optional()
	.describe("Contact IDs or email addresses, 1,000 at most. An address matches its contact in every newsletter unless newsletter is given.");
const contactsFilterInput = z
	.object({
		segment: segmentInput,
		status: statusInput,
		tag: tagFilterInput,
		source: sourceFilterInput,
		signedUpSince: signedUpSinceInput,
		signedUpBefore: signedUpBeforeInput,
		engaged: engagedInput,
		search: searchInput,
	})
	.optional()
	.describe("Instead of contacts: every contact of the newsletter these pick, like list_contacts' filters. Needs newsletter.");
const allContactsInput = z
	.boolean()
	.optional()
	.describe("true instead of contacts or filter: every contact of the newsletter. Needs newsletter.");
const changedTagsInput = z
	.array(tagInput)
	.min(1)
	.max(MAX_CHANGED_TAGS)
	.describe(`Tags, ${MAX_CHANGED_TAGS} at most, up to ${MAX_TAG_LENGTH} characters each. Tags are lowercase.`);
const TagChangeOutput = z.object({
	matched: z.number().int().describe("Contacts found"),
	changed: z.number().int().describe("Contacts whose tags changed"),
	remaining: z.number().int().describe("Contacts the list, the filter or all still picks whose tags would change: call again to change them"),
});

// The account's contacts by ID or address, within a newsletter when one is given.
async function findContactIds(account, references, newsletterReference) {
	const newsletter = newsletterReference ? await findNewsletter(account, newsletterReference, { _id: 1 }) : null;
	const ids = references.filter((value) => isObjectIdString(value));
	const emails = references.filter((value) => !isObjectIdString(value)).map((value) => normalizeEmail(value) ?? value.toLowerCase());
	const contacts = await Contact.find(
		scopedNewsletter(account, {
			$or: [...(ids.length ? [{ _id: { $in: ids } }] : []), ...(emails.length ? [{ email: { $in: emails } }] : [])],
			...(newsletter && { newsletterId: newsletter._id }),
		})
	)
		.select({ _id: 1 })
		.lean();
	return contacts.map(({ _id }) => _id);
}

// Which contacts a bulk change or a delete is for: { contactIds } from a list, or { filter } from the list's filters or,
// with all, every contact of the newsletter. A filter without any condition is refused, so a whole list only goes with
// all: true, on purpose.
async function readContactsTarget(account, input) {
	const given = [Boolean(input.contacts), Boolean(input.filter), input.all === true].filter(Boolean).length;
	if (given !== 1) throw actionError("validation_failed", "Give one of contacts, filter or all: true");
	if (input.contacts) return { contactIds: await findContactIds(account, input.contacts, input.newsletter) };
	if (!input.newsletter) throw actionError("validation_failed", `${input.all ? "all" : "filter"} needs newsletter`);
	if (input.filter && !Object.values(input.filter).some((value) => Boolean(value) || value === false)) {
		throw actionError("validation_failed", "filter needs at least one condition: all: true takes every contact of the newsletter");
	}
	const newsletter = await findNewsletter(account, input.newsletter, { _id: 1 });
	if (input.all) return { filter: contactListFilter(account, { newsletterId: newsletter._id }) };
	const { segment, status, tag, source, search, engaged } = input.filter;
	return {
		filter: contactListFilter(account, {
			newsletterId: newsletter._id,
			status,
			query: search,
			tag: readTagFilter(tag),
			source,
			engaged,
			...readSignedUp(input.filter),
			segmentFilter: await readSegmentFilter(account, segment, newsletter),
		}),
	};
}

function readChangedTags(tags) {
	const cleaned = cleanTags(tags);
	if (cleaned.length !== tags.length) throw actionError("validation_failed", `tags: each is ${TAG_RULE}, and listed once`);
	return cleaned;
}

const tagContacts = defineAction({
	name: "tag_contacts",
	role: "member",
	tryWithoutPlan: true,
	title: "Tag contacts",
	group: GROUP,
	description:
		`Adds tags to contacts, keeping the tags they have: a list of contacts, every contact a filter picks (a segment, a status, a tag, a source, signup dates, part of the address), or every contact of the newsletter (all: true), ${formatNumber(MAX_CHANGED_AT_ONCE)} a call. Segments can then pick them by tag (field tag, op has).`,
	http: { method: "POST", path: "/contacts/tag" },
	idempotent: true,
	openWorld: true,
	rateLimit: { limit: 120, window: "1 h" },
	limitDashboard: false,
	example: { contacts: ["jane@example.com"], tags: ["vip"] },
	input: z.object({
		newsletter: contactNewsletterInput,
		contacts: contactsListInput,
		filter: contactsFilterInput,
		all: allContactsInput,
		tags: changedTagsInput,
	}),
	output: TagChangeOutput,
	handler: async ({ account, input }) => {
		const add = readChangedTags(input.tags);
		const target = await readContactsTarget(account, input);
		const single =
			target.contactIds?.length === 1
				? await Contact.findOne(scoped(account, { _id: target.contactIds[0] })).select({ tags: 1, status: 1, newsletterId: 1 }).lean()
				: null;
		const result = await changeContactTags(account, { ...target, add });
		if (single && result.changed > 0) enterTagged(account, single, getAddedTags(single.tags, [...(single.tags ?? []), ...add]));
		return result;
	},
});

const untagContacts = defineAction({
	name: "untag_contacts",
	role: "member",
	tryWithoutPlan: true,
	title: "Untag contacts",
	group: GROUP,
	description: `Takes tags off contacts, a list of them, every contact a filter picks or all of the newsletter's, like tag_contacts, ${formatNumber(MAX_CHANGED_AT_ONCE)} a call. Other tags stay.`,
	http: { method: "POST", path: "/contacts/untag" },
	idempotent: true,
	rateLimit: { limit: 120, window: "1 h" },
	example: { contacts: ["jane@example.com"], tags: ["vip"] },
	input: z.object({
		newsletter: contactNewsletterInput,
		contacts: contactsListInput,
		filter: contactsFilterInput,
		all: allContactsInput,
		tags: changedTagsInput,
	}),
	output: TagChangeOutput,
	handler: async ({ account, input }) => {
		const remove = readChangedTags(input.tags);
		return changeContactTags(account, { ...(await readContactsTarget(account, input)), remove });
	},
});

const deleteContacts = defineAction({
	name: "delete_contacts",
	role: "admin",
	tryWithoutPlan: true,
	title: "Delete contacts",
	group: GROUP,
	description: `Deletes contacts like delete_contact, with their dates and engagement: a list of them, every contact a filter picks (a segment, a status, a tag, a source, signup dates, whether they ever engaged, part of the address), or every contact of the newsletter (all: true), ${formatNumber(MAX_DELETED_AT_ONCE)} a call. It can't be undone: count them first (list_contacts with the same filters) and say how many it deletes before calling it. Unsubscribed, bounced and complained addresses stay blocked, so they're never emailed again, and so do the others while the account is blocked, as delete_contact says.`,
	http: { method: "POST", path: "/contacts/delete" },
	destructive: true,
	idempotent: true,
	whileBlocked: true,
	rateLimit: { limit: 60, window: "1 h" },
	example: { newsletter: "weekly", filter: { status: "bounced" } },
	input: z.object({ newsletter: contactNewsletterInput, contacts: contactsListInput, filter: contactsFilterInput, all: allContactsInput }),
	output: z.object({
		deleted: z.number().int().describe("Contacts deleted"),
		remaining: z.number().int().describe("Contacts the list, the filter or all still picks: call again to delete them"),
	}),
	handler: async ({ account, input, via }) => {
		const target = await readContactsTarget(account, input);
		const result = await removeContacts(account, target.filter ?? scopedNewsletter(account, { _id: { $in: target.contactIds } }));
		await recordBlockCleanup(account, { action: "deleted", count: result.deleted, via });
		return result;
	},
});

const updateContactsStatus = defineAction({
	name: "update_contacts_status",
	role: "admin",
	tryWithoutPlan: true,
	title: "Change contacts' status",
	group: GROUP,
	description: `Changes the status of many contacts at once, like update_contact_status: a list of them, every contact a filter picks (a segment, a status, a tag, a source, signup dates, whether they ever engaged, part of the address), or every contact of the newsletter (all: true), ${formatNumber(MAX_CHANGED_AT_ONCE)} a call. dormant stops issues to active contacts; unsubscribed stops every email to active, dormant and pending contacts; active brings back the dormant contacts your team made dormant. The others stay as they are: resubscribing someone who unsubscribed, making a pending contact active and bringing back a contact MailCheap made dormant take their consent, one contact at a time with update_contact_status; bounced and complained contacts never change; and an address the account or MailCheap won't email stays dormant. Count them first (list_contacts with the same filters) and say how many it changes before calling it. No email goes out. A blocked account can set dormant and unsubscribed to clean its list, like filter: { status: "active", engaged: false } for everyone who never engaged, never active.`,
	http: { method: "POST", path: "/contacts/status" },
	destructive: true,
	idempotent: true,
	whileBlocked: true,
	rateLimit: { limit: 60, window: "1 h" },
	example: { newsletter: "weekly", filter: { tag: "paused" }, status: "dormant" },
	input: z.object({
		newsletter: contactNewsletterInput,
		contacts: contactsListInput,
		filter: contactsFilterInput,
		all: allContactsInput,
		status: z.enum(SETTABLE_STATUSES).describe("active, dormant or unsubscribed"),
	}),
	output: z.object({
		changed: z.number().int().describe("Contacts whose status changed"),
		remaining: z.number().int().describe("Contacts the list, the filter or all still picks that can change: call again to change them"),
	}),
	handler: async ({ account, user, apiKey, connection, input, via }) => {
		assertStatusWhileBlocked(account, input.status, via);
		const target = await readContactsTarget(account, input);
		const result = await changeContactsStatus({
			account,
			filter: target.filter ?? scopedNewsletter(account, { _id: { $in: target.contactIds } }),
			status: input.status,
			actor: { via, userId: user?.id, apiKeyId: apiKey?._id, connectionId: connection?.id },
		});
		await afterStatusChange(account, { status: input.status, count: result.changed, via });
		return result;
	},
});

const requestBlockReviewAction = defineAction({
	name: "request_block_review",
	requiresPlan: false,
	title: "Ask for a review of the block",
	group: GROUP,
	description:
		"Once the list of an account blocked for spam signals (its sends answer account_blocked) is clean, asks MailCheap to review it: a person looks at what was taken off the list and decides whether to unblock it. Clean it first: make dormant or unsubscribe the contacts who never engaged or didn't agree to get your emails (update_contacts_status), or delete them. note: what you changed, for the reviewer. An account an admin blocked, or that the email provider stopped, answers conflict: those are sorted out in the support chat.",
	http: { method: "POST", path: "/contacts/block-review" },
	whileBlocked: true,
	rateLimit: { limit: 5, window: "1 d" },
	limitDashboard: true,
	example: { note: "Made everyone who never opened dormant" },
	input: z.object({
		note: z
			.string()
			.trim()
			.max(BLOCK_REVIEW_NOTE_MAX)
			.optional()
			.describe(`What you cleaned and why, ${BLOCK_REVIEW_NOTE_MAX} characters at most`),
	}),
	output: z.object({ requestedAt: dateOutput }),
	handler: async ({ account, input }) => {
		const result = await requestBlockReview(account, { note: input.note });
		if (result.problem) throw actionError(result.problem.code, result.problem.message);
		return { requestedAt: toIso(result.requestedAt) };
	},
});

const listTags = defineAction({
	name: "list_contact_tags",
	role: "member",
	tryWithoutPlan: true,
	title: "List tags",
	group: GROUP,
	description: `Lists the tags contacts have, most used first, with how many contacts have each (${MAX_LISTED_TAGS} at most). With search, the tags whose name has it, by name (${MAX_SEARCHED_TAGS} at most).`,
	http: { method: "GET", path: "/contacts/tags" },
	readOnly: true,
	input: z.object({
		newsletter: newsletterFilterInput,
		search: z.string().max(MAX_TAG_LENGTH).optional().describe("Only the tags whose name has this, whatever its case"),
	}),
	output: z.object({ tags: z.array(z.object({ name: z.string(), contacts: z.number().int() })) }),
	handler: async ({ account, input }) => {
		const newsletter = input.newsletter ? await findNewsletter(account, input.newsletter, { _id: 1 }) : null;
		return { tags: await listContactTags(account, newsletter?._id, { search: input.search }) };
	},
});

const listSources = defineAction({
	name: "list_contact_sources",
	role: "member",
	tryWithoutPlan: true,
	title: "List contact sources",
	group: GROUP,
	description: `Lists where contacts came from, most first, with how many contacts each (${MAX_LISTED_SOURCES} at most): website (the newsletter's own signup form), embed (the form on the owner's site), import, dashboard (added by hand), api, or a source an API caller gave. list_contacts filters by one.`,
	http: { method: "GET", path: "/contacts/sources" },
	readOnly: true,
	input: z.object({ newsletter: newsletterFilterInput }),
	output: z.object({ sources: z.array(z.object({ name: z.string(), contacts: z.number().int() })) }),
	handler: async ({ account, input }) => {
		const newsletter = input.newsletter ? await findNewsletter(account, input.newsletter, { _id: 1 }) : null;
		return { sources: await listContactSources(account, newsletter?._id) };
	},
});

const listFields = defineAction({
	name: "list_contact_fields",
	role: "member",
	tryWithoutPlan: true,
	title: "List contact fields",
	group: GROUP,
	description:
		"Lists the account's own contact fields, shared by its newsletters: their key (for fields on contacts, segments as fields.<key>, CSV columns, and merge tags as {{key}} or {{key|fallback}} in emails), name and type. Every contact also has a first name, which {{first_name}} prints, and tags, which emails don't print.",
	http: { method: "GET", path: "/contacts/fields" },
	readOnly: true,
	input: z.object({}),
	output: z.object({ fields: z.array(FieldSchema) }),
	handler: async ({ account }) => ({ fields: (account.contactFields ?? []).map(({ key, label, type }) => ({ key, label, type })) }),
});

const createField = defineAction({
	name: "create_contact_field",
	role: "admin",
	tryWithoutPlan: true,
	title: "Create a contact field",
	group: GROUP,
	description: `Adds a field contacts can hold, like a company or a birthday, ${MAX_CONTACT_FIELDS} at most. Its key comes from the name: "Company size" becomes company_size.`,
	http: { method: "POST", path: "/contacts/fields", status: 201 },
	additive: true,
	rateLimit: { limit: 60, window: "1 h" },
	example: { label: "Company", type: "text" },
	input: z.object({
		label: z.string().trim().min(1).max(MAX_FIELD_LABEL).describe(`The field's name, ${MAX_FIELD_LABEL} characters at most`),
		type: z.enum(FIELD_TYPE_IDS).describe("text, number or date"),
	}),
	output: FieldSchema,
	handler: async ({ account, input }) => {
		const { field, problem } = await addContactField(account, input);
		if (problem) throw actionError(problem.startsWith("There's already") ? "conflict" : "validation_failed", problem);
		return field;
	},
});

const deleteField = defineAction({
	name: "delete_contact_field",
	tryWithoutPlan: true,
	title: "Delete a contact field",
	group: GROUP,
	description:
		"Deletes one of the account's contact fields. Contacts keep their values, hidden, and get them back if a field with the same key is added again. A segment using it, or an automation's action that updates it, answers conflict: change that first.",
	http: { method: "DELETE", path: "/contacts/fields/{key}" },
	destructive: true,
	idempotent: true,
	input: z.object({ key: z.string().trim().min(1).max(40).describe("The field's key, from list_contact_fields") }),
	output: z.object({ key: z.string(), deleted: z.literal(true) }),
	handler: async ({ account, input }) => {
		if (!(account.contactFields ?? []).some(({ key }) => key === input.key)) throw actionError("not_found", "Field not found");
		const segment = await Segment.findOne(scoped(account, { deletedAt: null, "conditions.field": `fields.${input.key}` }))
			.select({ name: 1 })
			.lean();
		if (segment) throw actionError("conflict", `The "${segment.name}" segment uses this field: change it first`);
		const automation = await Automation.findOne(
			scoped(account, { deletedAt: null, steps: { $elemMatch: { type: "action", "action.type": "set_field", "action.field": input.key } } })
		)
			.select({ name: 1 })
			.lean();
		if (automation) throw actionError("conflict", `The "${automation.name || "Untitled automation"}" automation updates this field: change it first`);
		await removeContactField(account, input.key);
		return { key: input.key, deleted: true };
	},
});

const deleteContact = defineAction({
	name: "delete_contact",
	role: "admin",
	tryWithoutPlan: true,
	title: "Delete a contact",
	group: GROUP,
	description:
		`Deletes a contact from its newsletter, with its dates and engagement. It can't be undone. For a contact who unsubscribed, bounced or complained, MailCheap keeps a hash of the address so the newsletter never emails it again: import_contacts leaves it out, and add_contact or a signup form adds it back with that status. A contact deleted while the account is blocked is kept the same way for ${BLOCK_CLEANUP_LOCK_DAYS} days after the block: import_contacts leaves it out, and it comes back dormant, or pending its confirmation email from add_contact or a signup form. Any other contact can be added again like a new one.`,
	http: { method: "DELETE", path: "/contacts/{id}" },
	destructive: true,
	idempotent: true,
	whileBlocked: true,
	rateLimit: { limit: 120, window: "1 h" },
	input: z.object({ id: contactReference, newsletter: contactNewsletterInput }),
	output: z.object({ id: z.string(), deleted: z.literal(true) }),
	handler: async ({ account, input, via }) => {
		const contact = await findContact(account, input.id, input.newsletter);
		if (!(await removeContact(account, contact))) throw actionError("conflict", "This contact just changed, try again");
		await recordBlockCleanup(account, { action: "deleted", count: 1, via });
		return { id: String(contact._id), deleted: true };
	},
});

export const importOutput = z.object({
	importId: z.string(),
	status: z
		.enum(["processing", "done", "failed"])
		.describe("processing while rows wait for the background job or for more rows, then done; failed says why in error"),
	source: z.enum(["file", "beehiiv"]).describe("A file or rows sent here, or a list read from beehiiv (import_from_beehiiv)"),
	fileName: z.string().nullable().describe("The file's name, for imports from the dashboard, or the beehiiv publication's"),
	total: z.number().int().nullable().describe("The rows the import said it sends, if it did, or a beehiiv list's once it's read"),
	received: z.number().int().describe("Rows received so far"),
	processed: z.number().int().describe("Rows processed so far"),
	created: z.number().int().describe("New contacts so far"),
	existing: z.number().int().describe("Rows that were already contacts: their status stays unless a row gave a stricter one"),
	dropped: z.object(Object.fromEntries(Object.keys(DROP_REASONS).map((reason) => [reason, z.number().int()]))),
	createdAt: dateOutput,
	finishedAt: z.string().nullable(),
	error: z.string().nullable(),
});

const importContacts = defineAction({
	name: "import_contacts",
	role: "member",
	title: "Import contacts",
	group: GROUP,
	description: `Queues up to ${MAX_IMPORT_ROWS_PER_REQUEST} contacts per call for a background import, with the same checks as the dashboard's CSV import: invalid, misspelled (gmial.com…), spam trap, role (info@, support@…), throwaway, duplicate and suppressed addresses, undeliverable ones (MailCheap knows they can't receive email: they hard bounced or hit a spam trap, from any sender on MailCheap), and addresses on domains that can't receive email, are left out and counted: list_left_out shows who, and bring_back_contacts adds the role addresses and throwaway inboxes of people who signed up themselves. consent must be true: "${CONSENT_TEXT}". Existing contacts keep their status unless a row gives a stricter one (unsubscribed, bounced, complained), which is final. No welcome emails go out. For more rows, send the next chunk with the importId of the first, one call after the other: chunks are processed in the order they arrive, ${formatNumber(MAX_IMPORT_ROWS)} rows at most per import. Answers right away with the import's status and counts so far; get_import shows them as it goes, and with total set, status turns done once every row is in.`,
	http: { method: "POST", path: "/contacts/import" },
	destructive: true,
	idempotent: true,
	rateLimit: { limit: 120, window: "1 h" },
	// A file is one import: the dashboard sends it in chunks, and only the first counts.
	limitDashboard: (input) => !input.importId,
	example: {
		consent: true,
		contacts: [{ email: "jane@example.com", subscribedAt: "2025-03-01T00:00:00Z" }, { email: "sam@example.com", status: "unsubscribed" }],
	},
	input: z.object({
		newsletter: newsletterInput,
		consent: z.boolean().describe(`Must be true: ${CONSENT_TEXT}. Bought or scraped lists aren't allowed.`),
		contacts: z
			.array(
				z.object({
					email: z.string().max(1000).describe("Invalid addresses are left out and counted"),
					status: z
						.enum(Object.keys(STATUS_RANK))
						.optional()
						.describe("active (default), dormant, unsubscribed, bounced or complained"),
					subscribedAt: z.string().max(40).optional().describe("When they signed up, ISO 8601"),
					emailsReceived: z.number().min(0).optional().describe("Emails they got on the previous platform"),
					openRate: z.number().min(0).optional().describe("0 to 1, from the previous platform: sends reach the most engaged first"),
					clickRate: z.number().min(0).optional().describe("0 to 1, from the previous platform"),
					lastOpenAt: z.string().max(40).optional().describe("Their last open on the previous platform, ISO 8601: segments on opens use it"),
					lastClickAt: z.string().max(40).optional().describe("Their last click on the previous platform, ISO 8601"),
					opens: z.number().int().min(0).optional().describe("How many emails they opened on the previous platform"),
					clicks: z.number().int().min(0).optional().describe("How many emails they clicked on the previous platform"),
					firstName: z.string().max(200).optional().describe("Their first name, replacing the contact's"),
					tags: z.array(tagInput).max(MAX_TAGS).optional().describe(`Tags added to the contact's own, up to ${MAX_TAG_LENGTH} characters each`),
					fields: z
						.record(z.string(), z.union([z.string(), z.number(), z.null()]))
						.optional()
						.describe("Values for the account's own fields, by key: values that don't fit the field's type are left out"),
				})
			)
			.min(1)
			.max(MAX_IMPORT_ROWS_PER_REQUEST)
			.describe(`The rows, ${MAX_IMPORT_ROWS_PER_REQUEST} at most`),
		importId: z.string().max(100).optional().describe("The importId of the first chunk, to add rows to the same import"),
		total: z
			.number()
			.int()
			.min(1)
			.max(MAX_IMPORT_ROWS)
			.optional()
			.describe("With the first chunk: the rows the whole import sends, so its status turns done once they're all processed"),
		duplicates: z.number().int().min(0).optional().describe("Duplicates you removed before sending, counted in the import's report"),
	}),
	dashboardInput: z.object({ fileName: z.string().max(200).optional() }),
	output: importOutput,
	handler: async ({ account, user, apiKey, input, via }) => {
		// A later chunk only needs its importId; with a newsletter too, the import has to be that newsletter's.
		const newsletter = !input.importId || input.newsletter ? await findNewsletter(account, input.newsletter, { _id: 1 }) : null;
		if (input.consent !== true) throw actionError("validation_failed", "Confirm that these people agreed to receive your emails");
		let importId = input.importId;
		if (!importId) {
			const started = await startImport({
				account,
				userId: user?.id,
				apiKeyId: apiKey?._id,
				newsletterId: String(newsletter._id),
				consent: input.consent,
				source: via === "dashboard" ? "dashboard" : "api",
				fileName: input.fileName,
				total: input.total,
				duplicates: input.duplicates,
			});
			if (started.error) throw actionError("validation_failed", started.error);
			importId = String(started.contactImport._id);
		}
		const added = await addImportRows({
			account,
			importId,
			newsletterId: newsletter?._id,
			rows: input.contacts.map((row) => ({ ...row, status: row.status ?? "active" })),
		});
		if (added.error) throw actionError(added.error === "Import not found" ? "not_found" : "validation_failed", added.error);
		return toImportView(added.job);
	},
});

const importIdInput = z.string().trim().min(1).max(100).describe("The importId import_contacts answered with");

const getImportAction = defineAction({
	name: "get_import",
	role: "member",
	title: "Get an import",
	group: GROUP,
	description:
		"An import's status and counts as its rows go in: processing while they wait for the background job or for more rows, then done, or failed with the reason in error.",
	http: { method: "GET", path: "/contacts/imports/{id}" },
	readOnly: true,
	input: z.object({ id: importIdInput }),
	output: importOutput,
	handler: async ({ account, input }) => {
		const view = await getImport(account, input.id);
		if (!view) throw actionError("not_found", "Import not found");
		return view;
	},
});

const listImportsAction = defineAction({
	name: "list_imports",
	role: "member",
	title: "List imports",
	group: GROUP,
	description: "The latest imports, newest first, with their status and counts.",
	http: { method: "GET", path: "/contacts/imports" },
	readOnly: true,
	input: z.object({
		newsletter: newsletterFilterInput,
		limit: z.number().int().min(1).max(20).optional().describe("How many, 5 by default"),
	}),
	output: z.object({ imports: z.array(importOutput) }),
	handler: async ({ account, input }) => {
		const newsletter = input.newsletter ? await findNewsletter(account, input.newsletter, { _id: 1 }) : null;
		return { imports: await listImports(account, { newsletterId: newsletter?._id, limit: input.limit ?? 5 }) };
	},
});

const LISTED_REASONS = Object.keys(DROP_REASONS).filter((reason) => !UNLISTED_REASONS.includes(reason));

// The last address of a page, in the order the left-out list goes.
function encodeLeftOutCursor({ canBringBack, email }) {
	return Buffer.from(JSON.stringify([canBringBack, email])).toString("base64url");
}

function decodeLeftOutCursor(cursor) {
	try {
		const [canBringBack, email] = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
		if (typeof canBringBack === "boolean" && typeof email === "string") return { canBringBack, email };
	} catch {
		// Falls through to the error below.
	}
	throw actionError("validation_failed", "cursor: use the nextCursor of the previous page");
}

const listLeftOutAction = defineAction({
	name: "list_left_out",
	role: "member",
	title: "List left-out contacts",
	group: GROUP,
	description:
		"The addresses an import left out, with why: role addresses (info@, support@…) and throwaway inboxes first, which bring_back_contacts adds after all, then the ones that stay out, each group by address. Invalid addresses, duplicates and addresses MailCheap knows can't receive email are only counted, in get_import. Kept 7 days after the import.",
	http: { method: "GET", path: "/contacts/imports/{id}/left-out" },
	readOnly: true,
	input: z.object({
		id: importIdInput,
		search: z.string().trim().toLowerCase().max(254).optional().describe("Only addresses containing this. * stands for any characters: info@*.co.za."),
		cursor: z.string().max(1000).optional().describe("The nextCursor of the previous page"),
		limit: z.number().int().min(1).max(100).optional().describe(`How many, ${LEFT_OUT_PAGE_SIZE} by default`),
	}),
	output: z.object({
		contacts: z.array(
			z.object({
				email: z.string(),
				reason: z.enum(LISTED_REASONS).describe(LISTED_REASONS.map((reason) => `${reason}: ${DROP_REASONS[reason]}`).join("; ")),
				canBringBack: z.boolean().describe("A role address or a throwaway inbox, which bring_back_contacts can add"),
				broughtBackAt: dateOutput.describe("When it was brought back, or null"),
			})
		),
		nextCursor: z.string().nullable().describe("For the next page, null on the last one"),
	}),
	handler: async ({ account, input }) => {
		const after = input.cursor ? decodeLeftOutCursor(input.cursor) : null;
		const page = await listLeftOut(account, input.id, { search: input.search, after, limit: input.limit ?? LEFT_OUT_PAGE_SIZE });
		if (!page) throw actionError("not_found", "Import not found");
		return {
			contacts: page.contacts.map(({ email, reason, canBringBack, broughtBackAt }) => ({ email, reason, canBringBack, broughtBackAt: toIso(broughtBackAt) })),
			nextCursor: page.hasMore ? encodeLeftOutCursor(page.contacts.at(-1)) : null,
		};
	},
});

const bringBackContacts = defineAction({
	name: "bring_back_contacts",
	role: "member",
	title: "Bring back left-out contacts",
	group: GROUP,
	description:
		"Adds role addresses (info@, support@…) and throwaway inboxes an import left out, from list_left_out, as the import would have: with the status, signup date, first name, fields, tags and engagement their row had. Imports leave them out because they complain and bounce more than personal addresses, which hurts deliverability: only bring back people who signed up themselves. An address that unsubscribed, bounced or complained before, that MailCheap knows can't receive email, or on a domain that can't receive email or a spam domain still stays out, with the reason in error. No welcome email goes out. An address already brought back answers broughtBack again.",
	http: { method: "POST", path: "/contacts/imports/{id}/left-out" },
	additive: true,
	idempotent: true,
	rateLimit: { limit: 120, window: "1 h" },
	example: { emails: ["info@example.com"] },
	input: z.object({
		id: importIdInput,
		emails: z.array(z.string().trim().toLowerCase().max(320)).min(1).max(100).describe("The addresses, as list_left_out gives them, 100 at most"),
	}),
	output: z.object({
		contacts: z.array(z.object({ email: z.string(), broughtBack: z.boolean(), error: z.string().nullable().describe("Why it stays out") })),
		import: importOutput.describe("The import's counts afterwards"),
	}),
	handler: async ({ account, input }) => {
		const result = await bringBackLeftOut({ account, importId: input.id, emails: input.emails });
		if (result.error) throw actionError("not_found", result.error);
		return { contacts: result.results, import: await getImport(account, input.id) };
	},
});

const exportContacts = defineAction({
	name: "export_contacts",
	role: "admin",
	title: "Export contacts",
	group: GROUP,
	description:
		"Makes a CSV download link for the contacts matching the filters, valid for an hour, no API key needed to open it. The columns go back in through the import as they are.",
	http: { method: "GET", path: "/contacts/export" },
	readOnly: true,
	rateLimit: { limit: 30, window: "1 h" },
	example: { status: "active" },
	input: z.object({
		newsletter: newsletterFilterInput,
		status: statusInput,
		segment: segmentInput,
		tag: tagFilterInput,
		source: sourceFilterInput,
		signedUpSince: signedUpSinceInput,
		signedUpBefore: signedUpBeforeInput,
		search: searchInput,
	}),
	output: z.object({
		url: z.string().describe("The CSV file. Anyone with the link can download it until it expires."),
		expiresAt: z.string(),
		count: z.number().int().describe("Contacts in the file"),
	}),
	handler: async ({ account, input }) => {
		const newsletter = input.newsletter ? await findNewsletter(account, input.newsletter, { _id: 1 }) : null;
		await readSegmentFilter(account, input.segment, newsletter);
		readSignedUp(input);
		const filters = {
			newsletterId: newsletter?._id,
			status: input.status,
			query: input.search,
			tag: readTagFilter(input.tag),
			source: input.source,
			signedUpSince: input.signedUpSince,
			signedUpBefore: input.signedUpBefore,
			segmentId: input.segment,
		};
		// The download reads the link's filters with the same function, so the file holds what this counts.
		const filter = await findExportFilter(account, filters);
		if (!filter) throw actionError("not_found", "Segment not found");
		const count = await Contact.countDocuments(filter);
		const { token, expiresAt } = createExportToken({ accountId: account._id, ...filters });
		return { url: `${getAppUrl()}/api/v1/contacts/export.csv?token=${token}`, expiresAt: expiresAt.toISOString(), count };
	},
});

export const contactActions = [
	listContacts,
	searchContacts,
	getContact,
	listContactEmailsAction,
	addContact,
	updateContact,
	updateContactStatus,
	updateContactsStatus,
	tagContacts,
	untagContacts,
	deleteContact,
	deleteContacts,
	requestBlockReviewAction,
	importContacts,
	getImportAction,
	listImportsAction,
	listLeftOutAction,
	bringBackContacts,
	exportContacts,
	listTags,
	listSources,
	listFields,
	createField,
	deleteField,
];
