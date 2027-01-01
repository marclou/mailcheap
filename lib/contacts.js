import crypto from "node:crypto";
import { Types } from "mongoose";
import { scoped, scopedNewsletter } from "@/lib/account-scope";
import { isBlocked } from "@/lib/account-state";
import { BLOCK_DELETION_DAYS, getReturnLock } from "@/lib/block-cleanup-rules";
import { getEngagedFilter, withEngagement } from "@/lib/cleanup";
import { getAppSecret } from "@/lib/config";
import { checkFieldDefinition } from "@/lib/contact-fields";
import { getBulkFromStatuses, getStatusChangeProblem, needsConsent } from "@/lib/contact-status";
import { getDomainLists } from "@/lib/domain-lists";
import { classifyDomain } from "@/lib/domain-reputation";
import { UNDELIVERABLE_MESSAGE, findGloballySuppressed } from "@/lib/global-suppressions";
import { getSignupEmailProblem } from "@/lib/import-checks";
import { findDomainsWithoutMail } from "@/lib/mail-domains";
import { moveContact, moveContacts, withStatusChange } from "@/lib/status-changes";
import { MAX_LISTED_TAGS, MAX_SEARCHED_TAGS, cleanSearch, escapeRegex } from "@/lib/tag-search";
import { isObjectIdString, normalizeEmail } from "@/lib/validation";
import Account from "@/models/Account";
import Contact, { CONTACT_STATUSES } from "@/models/Contact";
import DeletedContact from "@/models/DeletedContact";
import Newsletter from "@/models/Newsletter";
import Suppression from "@/models/Suppression";

export const CONTACTS_PAGE_SIZE = 50;
export const MAX_LISTED_SOURCES = 100;
export const FINAL_STATUSES = ["unsubscribed", "bounced", "complained"];
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

// Signup forms, add_contact and MCP, for one normalized address: what to tell the person typing it, or null. A listed
// address gets the same words whichever account's email listed it, its own included, and so does a spam domain, so
// neither list can be probed through a form.
export async function getSignupProblem(email) {
	const problem = getSignupEmailProblem(email);
	if (problem) return problem;
	const domain = email.split("@")[1];
	if (classifyDomain(domain, await getDomainLists()) === "spam") return UNDELIVERABLE_MESSAGE;
	if ((await findGloballySuppressed([email])).size > 0) return UNDELIVERABLE_MESSAGE;
	const withoutMail = await findDomainsWithoutMail([domain]);
	return withoutMail.size > 0 ? "This email's domain can't receive email" : null;
}

// An account's newsletters in creation order with their active contacts, counted from the index in the
// same round trip. Without their content checks, which an aggregation would otherwise return (select: false).
export function listNewslettersWithActiveCounts(account, fields) {
	return Newsletter.aggregate([
		{ $match: scopedNewsletter(account, {}, "_id") },
		{ $sort: { createdAt: 1, _id: 1 } },
		...(fields ? [{ $project: Object.fromEntries(fields.split(" ").map((field) => [field, 1])) }] : []),
		{
			$lookup: {
				from: Contact.collection.collectionName,
				localField: "_id",
				foreignField: "newsletterId",
				pipeline: [{ $match: { status: "active" } }, { $count: "count" }],
				as: "active",
			},
		},
		{ $set: { activeCount: { $ifNull: [{ $first: "$active.count" }, 0] } } },
		{ $unset: ["active", "reviews"] },
	]);
}

// What a search matches: its text anywhere in an address or a name, where * stands for any characters, as in
// *@example.com or jane*@example.com. null when there's nothing to look for. Each part only has to come after the one
// before, so the first place it fits is as good as any: atomic groups keep MongoDB from backtracking through every
// other, which grows with the address's length to the power of the number of *.
export function toSearchPattern(query) {
	const parts = String(query ?? "").toLowerCase().split("*").filter(Boolean).map(escapeRegex);
	if (parts.length < 2) return parts[0] ?? null;
	return `^${parts.map((part) => `(?>.*?${part})`).join("")}`;
}

// A YYYY-MM-DD day as its midnight UTC, or null for anything else.
export function readDay(value) {
	if (typeof value !== "string" || !DAY_PATTERN.test(value)) return null;
	const date = new Date(`${value}T00:00:00.000Z`);
	return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? null : date;
}

// The contacts list's filters: a newsletter, a search in the email address, a tag, where they came from, when they
// signed up: since that day's start, before another's, and whether they ever opened, clicked or confirmed anything
// (engaged, true or false, as the list cleanup tells: lib/cleanup.js hasEngaged).
export function contactSearchFilter(account, { newsletterId, query, tag, source, signedUpSince, signedUpBefore, engaged }) {
	const pattern = toSearchPattern(query);
	return scopedNewsletter(account, {
		...(newsletterId && { newsletterId: new Types.ObjectId(String(newsletterId)) }),
		...(pattern && { email: { $regex: pattern } }),
		...(tag && { tags: tag }),
		...(source && { source }),
		...((signedUpSince || signedUpBefore) && {
			subscribedAt: { ...(signedUpSince && { $gte: signedUpSince }), ...(signedUpBefore && { $lt: signedUpBefore }) },
		}),
		...(typeof engaged === "boolean" && { $and: [getEngagedFilter(engaged)] }),
	});
}

// The contacts a list, its counts, a bulk tag change and an export pick, built the same way for each so what an export
// counts is what its file holds. A segment's filter (lib/segment-queries.js) joins under $and: it only ever narrows.
export function contactListFilter(account, { status, segmentFilter = null, ...search }) {
	const filter = contactSearchFilter(account, search);
	const segment = segmentFilter ? [...(segmentFilter.newsletterId ? [{ newsletterId: segmentFilter.newsletterId }] : []), ...segmentFilter.$and] : [];
	return {
		...filter,
		...(segment.length > 0 && { $and: [...(filter.$and ?? []), ...segment] }),
		...(status && { status }),
	};
}

// What a picker offers as it's typed in: the contacts with the text in their address or first name, in any case, newest
// signups first. Without text, the newest.
export function findContactsMatching(account, { newsletterId, status, query, limit }) {
	const pattern = toSearchPattern(query);
	return Contact.find(
		scopedNewsletter(account, {
			...(newsletterId && { newsletterId: new Types.ObjectId(String(newsletterId)) }),
			...(status && { status }),
			...(pattern && { $or: [{ email: { $regex: pattern } }, { firstName: { $regex: pattern, $options: "i" } }] }),
		})
	)
		.sort({ subscribedAt: -1, _id: -1 })
		.limit(limit)
		.lean();
}

// One of a newsletter's contacts, by ID or address.
export function findNewsletterContact(account, newsletterId, reference) {
	const value = String(reference ?? "").trim().toLowerCase();
	const filter = isObjectIdString(value) ? { _id: value } : { email: normalizeEmail(value) ?? value };
	return Contact.findOne(scoped(account, { newsletterId, ...filter })).lean();
}

export function countContactsByStatus(baseFilter) {
	return Promise.all(CONTACT_STATUSES.map((key) => Contact.countDocuments({ ...baseFilter, status: key }))).then((counts) =>
		Object.fromEntries(CONTACT_STATUSES.map((key, index) => [key, counts[index]]))
	);
}

// One page of the contacts list, newest first, with the list's filters (contactListFilter) and within a segment's when
// one is given (lib/segment-queries.js). One count per status reads only the status indexes; grouping the contacts would
// read every one.
export async function findContactsPage(account, { status, page = 1, ...filters }) {
	const baseFilter = contactListFilter(account, filters);
	const filter = { ...baseFilter, ...(status && { status }) };
	const [statusCounts, contacts] = await Promise.all([
		Promise.all(CONTACT_STATUSES.map((key) => Contact.countDocuments({ ...baseFilter, status: key }))),
		Contact.find(filter)
			.sort({ subscribedAt: -1, _id: -1 })
			.skip((page - 1) * CONTACTS_PAGE_SIZE)
			.limit(CONTACTS_PAGE_SIZE)
			.lean(),
	]);
	const counts = Object.fromEntries(CONTACT_STATUSES.map((key, index) => [key, statusCounts[index]]));
	const totalAll = statusCounts.reduce((sum, count) => sum + count, 0);
	return { contacts, counts, totalAll, total: status ? counts[status] || 0 : totalAll };
}

// Keyed like lib/deletion-records.js, since a plain hash of an email is easy to reverse with a list of emails, and
// salted with the newsletter, so one person's hashes don't match across newsletters.
function getDeletedEmailKey() {
	return Buffer.from(crypto.hkdfSync("sha256", getAppSecret(), "", "mailcheap-deleted-contact-v1", 32));
}

function hashDeletedEmail(key, newsletterId, email) {
	return crypto.createHmac("sha256", key).update(`${newsletterId}:${email}`).digest("base64url");
}

// What each address left when it was deleted from the newsletter, for those deleted after they left, or while its
// account was blocked: { status, blockCleanupAt }.
export async function findDeletedContacts({ accountId, newsletterId, emails }) {
	if (emails.length === 0) return new Map();
	const key = getDeletedEmailKey();
	const emailsByHash = new Map(emails.map((email) => [hashDeletedEmail(key, newsletterId, email), email]));
	const deleted = await DeletedContact.find({ accountId, newsletterId, emailHash: { $in: [...emailsByHash.keys()] } })
		.select({ emailHash: 1, status: 1, blockCleanupAt: 1 })
		.lean();
	return new Map(deleted.map(({ emailHash, status, blockCleanupAt }) => [emailsByHash.get(emailHash), { status, blockCleanupAt }]));
}

// The status each of them left.
export async function findDeletedStatuses(options) {
	return new Map([...(await findDeletedContacts(options))].map(([email, { status }]) => [email, status]));
}

// What a deleted contact leaves behind: its status when it unsubscribed, bounced or complained, which outlasts any
// other; "dormant" while its account is blocked, or while a block's cleanup still keeps it off the list
// (lib/block-cleanup-rules.js getReturnLock), so deleting then adding them again can't bring them back sooner. That one
// lasts BLOCK_DELETION_DAYS or until the wait ends, and the unblock pushes it to the wait's end (unblockAccount). null for
// anything else, which can sign up again like anyone.
function getDeletedWrite(account, { newsletterId, email, status, blockCleanupAt }, key, at) {
	const filter = scoped(account, { newsletterId, emailHash: hashDeletedEmail(key, newsletterId, email) });
	if (FINAL_STATUSES.includes(status)) return { filter, update: { $set: { status }, $unset: { blockCleanupAt: 1, expiresAt: 1 } } };
	const lock = blockCleanupAt ? getReturnLock({ blockCleanupAt }, account, at) : null;
	if (!isBlocked(account) && !lock) return null;
	const expiresAt = new Date(Math.max(at.getTime() + BLOCK_DELETION_DAYS * DAY_MS, lock?.until?.getTime() ?? 0));
	return { filter, update: { $setOnInsert: { status: "dormant", blockCleanupAt: lock ? new Date(blockCleanupAt) : at, expiresAt } } };
}

// False when the contact changed since it was read.
export async function removeContact(account, contact) {
	const write = getDeletedWrite(account, contact, getDeletedEmailKey(), new Date());
	if (write) await DeletedContact.updateOne(write.filter, write.update, { upsert: true });
	// Only as it was read: an unsubscribe landing in between would leave nothing behind.
	const { deletedCount } = await Contact.deleteOne(scoped(account, { _id: contact._id, status: contact.status }));
	return deletedCount === 1;
}

export const MAX_DELETED_AT_ONCE = 5000;

// The contacts a filter of the account picks, MAX_DELETED_AT_ONCE at most, each the way removeContact deletes one.
// remaining: the contacts the filter still picks afterwards, for the next call.
export async function removeContacts(account, filter) {
	const contacts = await Contact.find(filter).select({ newsletterId: 1, email: 1, status: 1, blockCleanupAt: 1 }).limit(MAX_DELETED_AT_ONCE).lean();
	const key = getDeletedEmailKey();
	const at = new Date();
	const writes = contacts.map((contact) => getDeletedWrite(account, contact, key, at)).filter(Boolean);
	if (writes.length > 0) {
		await DeletedContact.bulkWrite(
			writes.map(({ filter: where, update }) => ({ updateOne: { filter: where, update, upsert: true } })),
			{ ordered: false }
		);
	}
	let deleted = 0;
	for (const [status, group] of Map.groupBy(contacts, (contact) => contact.status)) {
		const { deletedCount } = await Contact.deleteMany(scoped(account, { _id: { $in: group.map(({ _id }) => _id) }, status }));
		deleted += deletedCount;
	}
	return { deleted, remaining: await Contact.countDocuments(filter) };
}

// Only an explicit resubscribe reverses an opt-out; bounces, complaints and a deleted contact's status never reverse.
const REACTIVATABLE_STATUSES = ["unsubscribed", "dormant"];
const SUPPRESSED_STATUSES = { bounce: "bounced", complaint: "complained", manual: "unsubscribed" };

// consent: a dashboard user's word that the person agreed, which stands in for the confirmation email. profile: a first
// name, tags and field values (checked, lib/contact-fields.js) from the form or the caller. Signing up again only fills
// in what the contact doesn't have and adds tags: a form can't rename someone. keepExisting: the profile is for a new
// contact only, as the dashboard tells someone adding a contact by hand that the address is already one. country: the
// visitor's (lib/countries.js), for a new contact only, since anyone can type someone else's address in a form.
export async function upsertContact({ newsletter, email, source, resubscribe, consent, profile = {}, keepExisting = false, country = null }) {
	const { accountId } = newsletter;
	const joinStatus = newsletter.requireConfirmation && !consent ? "pending" : "active";
	const [suppression, deletedContacts] = await Promise.all([
		Suppression.findOne({ accountId, email }).select({ reason: 1 }).lean(),
		findDeletedContacts({ accountId, newsletterId: newsletter._id, emails: [email] }),
	]);
	const deleted = deletedContacts.get(email);
	const deletedStatus = deleted?.status;
	// Deleted while its account was blocked: back dormant by hand, or pending the person's own confirmation from a signup.
	const blockCleanupAt = deletedStatus === "dormant" ? deleted.blockCleanupAt : null;
	const status = suppression
		? (SUPPRESSED_STATUSES[suppression.reason] ?? "unsubscribed")
		: blockCleanupAt
			? consent
				? "dormant"
				: "pending"
			: (deletedStatus ?? joinStatus);
	const now = new Date();
	const fieldValues = Object.entries(profile.fields ?? {}).filter(([, value]) => value !== null);
	const result = await Contact.findOneAndUpdate(
		{ accountId, newsletterId: newsletter._id, email },
		{
			$setOnInsert: {
				status,
				source,
				subscribedAt: now,
				...(blockCleanupAt && { blockCleanupAt }),
				...(consent && { consent }),
				...(country && { country }),
				...(profile.firstName && { firstName: profile.firstName }),
				...(profile.tags?.length && { tags: profile.tags }),
				...(fieldValues.length > 0 && { fields: Object.fromEntries(fieldValues) }),
			},
		},
		{ upsert: true, returnDocument: "after", includeResultMetadata: true }
	).lean();
	const created = !result.lastErrorObject?.updatedExisting;
	let contact = result.value;
	if (!created && !keepExisting) contact = await fillMissingProfile(contact, profile);

	if (created || !resubscribe || suppression || deletedStatus) return { contact, created };
	// Signing up again is a sign of life, and brings back a contact who left or went dormant.
	if (contact.status === "active") {
		await Contact.updateOne({ accountId, _id: contact._id }, withEngagement());
		return { contact, created };
	}
	if (!REACTIVATABLE_STATUSES.includes(contact.status)) return { contact, created };
	const at = new Date();
	// Someone MailCheap made dormant, or taken off the list during a block, confirms by email before they're back: a
	// signup or the API alone could be anyone's doing.
	const isRetired = Boolean(contact.blockCleanupAt) || (contact.status === "dormant" && !contact.ownerDormantAt);
	const to = isRetired ? "pending" : joinStatus;
	const update = { $set: { subscribedAt: at }, $unset: { unsubscribedAt: 1 } };
	const reactivated = await moveContact(
		{ accountId, _id: contact._id },
		{
			from: [contact.status],
			to,
			via: "signup",
			source,
			at,
			update: to === "pending" ? update : withEngagement(update, at),
			options: { returnDocument: "after" },
		}
	);
	return { contact: reactivated ?? contact, created };
}

// A first name and field values the contact doesn't have yet, and tags it doesn't have; the contact as it is then.
async function fillMissingProfile(contact, { firstName, tags = [], fields = {} }) {
	const set = {
		...(firstName && !contact.firstName && { firstName }),
		...Object.fromEntries(
			Object.entries(fields)
				.filter(([key, value]) => value !== null && (contact.fields?.[key] ?? null) === null)
				.map(([key, value]) => [`fields.${key}`, value])
		),
	};
	const newTags = tags.filter((tag) => !contact.tags?.includes(tag));
	if (Object.keys(set).length === 0 && newTags.length === 0) return contact;
	return (
		(await Contact.findOneAndUpdate(
			{ accountId: contact.accountId, _id: contact._id },
			{ ...(Object.keys(set).length > 0 && { $set: set }), ...(newTags.length > 0 && { $addToSet: { tags: { $each: newTags } } }) },
			{ returnDocument: "after" }
		).lean()) ?? contact
	);
}

// The dashboard's contact sheet, update_contact: a first name ("" removes it), field values by key (null removes one)
// and tags, which replace the contact's own when given.
export async function updateContactDetails(account, contact, { firstName, fields = {}, tags }) {
	const set = {};
	const unset = {};
	if (firstName !== undefined) {
		if (firstName) set.firstName = firstName;
		else unset.firstName = 1;
	}
	for (const [key, value] of Object.entries(fields)) {
		if (value === null) unset[`fields.${key}`] = 1;
		else set[`fields.${key}`] = value;
	}
	if (tags !== undefined) {
		if (tags.length > 0) set.tags = tags;
		else unset.tags = 1;
	}
	if (Object.keys(set).length === 0 && Object.keys(unset).length === 0) return contact;
	return Contact.findOneAndUpdate(
		scoped(account, { _id: contact._id }),
		{ ...(Object.keys(set).length > 0 && { $set: set }), ...(Object.keys(unset).length > 0 && { $unset: unset }) },
		{ returnDocument: "after" }
	).lean();
}

// Adds tags to some of the account's contacts, or takes them off: how many it matched and changed. The contacts are
// given by ID, or by a filter like the contacts list's (contactSearchFilter, a segment, a status).
// MAX_CHANGED_AT_ONCE contacts a call at most. remaining: those the change is still for, for the next call.
export async function changeContactTags(account, { contactIds, filter, add = [], remove = [] }) {
	const where = scoped(account, filter ?? { _id: { $in: contactIds } });
	const isAdding = add.length > 0;
	// Only the contacts the change is for, as updatedAt would count every contact found as changed. The account stays at
	// the top, where lib/account-scope.js looks for it.
	const changeable = { accountId: where.accountId, $and: [where, isAdding ? { tags: { $not: { $all: add } } } : { tags: { $in: remove } }] };
	const update = isAdding ? { $addToSet: { tags: { $each: add } } } : { $pull: { tags: { $in: remove } } };
	// Counted first: a filter on the tag being taken off would no longer find them after.
	const matched = await Contact.countDocuments(where);
	const batch = await Contact.find(changeable).select({ _id: 1 }).limit(MAX_CHANGED_AT_ONCE).lean();
	const { modifiedCount } =
		batch.length > 0 ? await Contact.updateMany(scoped(account, { _id: { $in: batch.map(({ _id }) => _id) } }), update) : { modifiedCount: 0 };
	// Taking a contact's last tag off leaves an empty list, which reads like no tags anywhere. The filter may have been on
	// that tag, so it no longer finds them: every empty list of the newsletter goes.
	if (!isAdding && modifiedCount > 0) {
		await Contact.updateMany(
			{ accountId: where.accountId, ...(where.newsletterId && { newsletterId: where.newsletterId }), tags: { $size: 0 } },
			{ $unset: { tags: 1 } }
		);
	}
	return { matched, changed: modifiedCount, remaining: await Contact.countDocuments(changeable) };
}

// A new field for the account's contacts, at the end of its list, or what's wrong with it.
export async function addContactField(account, input) {
	const { field, problem } = checkFieldDefinition(input, account.contactFields ?? []);
	if (problem) return { problem };
	const { matchedCount } = await Account.updateOne(
		{ _id: account._id, "contactFields.key": { $ne: field.key } },
		{ $push: { contactFields: { ...field, createdAt: new Date() } } }
	);
	return matchedCount ? { field } : { problem: `There's already a field called "${field.label}"` };
}

// The field goes from the account's list; contacts keep their values, which come back if it's added again.
export async function removeContactField(account, key) {
	const { modifiedCount } = await Account.updateOne({ _id: account._id }, { $pull: { contactFields: { key } } });
	return modifiedCount > 0;
}

export { MAX_LISTED_TAGS, MAX_SEARCHED_TAGS };

// The tags a newsletter's contacts have (the account's without one), most used first, with how many contacts have each.
// search: only the tags whose name has it, whatever its case, by name.
export async function listContactTags(account, newsletterId = null, { search } = {}) {
	const query = cleanSearch(search);
	const match = query ? { $regex: escapeRegex(query), $options: "i" } : null;
	const rows = await Contact.aggregate([
		{
			$match: scopedNewsletter(account, {
				...(newsletterId && { newsletterId: new Types.ObjectId(String(newsletterId)) }),
				// Not $exists: the index can't tell a contact without tags from a tagged one, so it read every contact of
				// the newsletter. A string reads only the tagged ones, from the newsletter's tags index.
				tags: match ?? { $type: "string" },
			}),
		},
		{ $unwind: "$tags" },
		...(match ? [{ $match: { tags: match } }] : []),
		{ $group: { _id: "$tags", contacts: { $sum: 1 } } },
		{ $sort: query ? { _id: 1 } : { contacts: -1, _id: 1 } },
		{ $limit: query ? MAX_SEARCHED_TAGS : MAX_LISTED_TAGS },
	]);
	return rows.map(({ _id, contacts }) => ({ name: _id, contacts }));
}

// Where a newsletter's contacts came from (the account's without one), most first, with how many each: website, embed,
// import, dashboard, api, or a source an API caller gave.
export async function listContactSources(account, newsletterId = null) {
	const rows = await Contact.aggregate([
		{ $match: scopedNewsletter(account, { ...(newsletterId && { newsletterId: new Types.ObjectId(String(newsletterId)) }), source: { $type: "string" } }) },
		{ $group: { _id: "$source", contacts: { $sum: 1 } } },
		{ $sort: { contacts: -1, _id: 1 } },
		{ $limit: MAX_LISTED_SOURCES },
	]);
	return rows.map(({ _id, contacts }) => ({ name: _id, contacts }));
}

// The click on the confirmation link. A contact that already confirmed stays as it is. country: the browser's that
// confirmed, which only the address's owner can do, over the signup form's.
export async function confirmContact({ accountId, contactId, newsletterId, country = null }) {
	const at = new Date();
	const confirmed = await Contact.findOneAndUpdate(
		{ accountId, _id: contactId, newsletterId, status: "pending" },
		withStatusChange(withEngagement({ $set: { confirmedAt: at, ...(country && { country }) } }, at), {
			from: "pending",
			to: "active",
			at,
			via: "confirmation",
		}),
		{ returnDocument: "after" }
	).lean();
	if (confirmed) return { contact: confirmed, confirmed: true };
	const contact = await Contact.findOne({ accountId, _id: contactId, newsletterId }).lean();
	return { contact, confirmed: false };
}

const SUPPRESSED_MESSAGES = {
	bounce: "Their address bounced, so it can't be emailed again",
	complaint: "They marked an email as spam, so they can't be emailed again",
	provider: "The email provider refused this address, so it can't be emailed again",
	manual: "This address is on your account's do-not-email list",
};

// A status set by hand or through the API and MCP, as lib/contact-status.js allows it. Back to active, the list
// cleanup starts over, and an address the account or MailCheap won't email stays where it is. Only as it was read,
// so a bounce or an unsubscribe landing in between isn't overwritten. actor: { via, userId, apiKeyId, connectionId }.
export async function changeContactStatus({ account, contact, status, consent, actor }) {
	const from = contact.status;
	if (from === status) return { contact };
	const problem = getStatusChangeProblem({
		from,
		to: status,
		consent,
		reason: contact.undeliverableReason,
		isOwnerDormant: Boolean(contact.ownerDormantAt),
		returnLock: getReturnLock(contact, account),
	});
	if (problem) return { problem };
	if (status === "active") {
		const [suppression, globallySuppressed] = await Promise.all([
			Suppression.findOne(scoped(account, { email: contact.email })).select({ reason: 1 }).lean(),
			findGloballySuppressed([contact.email]),
		]);
		if (globallySuppressed.size > 0) return { problem: { code: "conflict", message: UNDELIVERABLE_MESSAGE } };
		if (suppression) return { problem: { code: "conflict", message: SUPPRESSED_MESSAGES[suppression.reason] ?? SUPPRESSED_MESSAGES.manual } };
	}
	const at = new Date();
	const change = {
		from,
		to: status,
		at,
		via: actor.via,
		...(actor.userId && { userId: actor.userId }),
		...(actor.apiKeyId && { apiKeyId: actor.apiKeyId }),
		...(actor.connectionId && { connectionId: actor.connectionId }),
		...(needsConsent(from, status, { isOwnerDormant: Boolean(contact.ownerDormantAt) }) && { consent: true }),
		...(status === "active" && contact.blockCleanupAt && { blockCleanup: true }),
	};
	// Only as it was read, with who made it dormant and whether a block took it off the list.
	const updated = await Contact.findOneAndUpdate(
		scoped(account, { _id: contact._id, status: from, ownerDormantAt: contact.ownerDormantAt ?? null, blockCleanupAt: contact.blockCleanupAt ?? null }),
		withStatusChange(getStatusUpdate(from, status, at, { isBlocked: isBlocked(account) }), change),
		{ returnDocument: "after" }
	).lean();
	if (!updated) return { problem: { code: "conflict", message: "This contact just changed, try again" } };
	return { contact: updated };
}

// isBlocked: the account is blocked, so what it takes off its list waits before it can come back (blockCleanupAt).
function getStatusUpdate(from, to, at, { isBlocked: blocked = false } = {}) {
	if (to === "unsubscribed") return { $set: { unsubscribedAt: at, ...(blocked && { blockCleanupAt: at }) } };
	if (to === "dormant") return { $set: blocked ? { blockCleanupAt: at } : { ownerDormantAt: at } };
	// Like signing up again, or clicking the confirmation email.
	if (from === "unsubscribed") return withEngagement({ $set: { subscribedAt: at }, $unset: { unsubscribedAt: 1 } }, at);
	if (from === "pending") return withEngagement({ $set: { confirmedAt: at } }, at);
	// Back from dormant on the team's word, which isn't a sign of life from the person: the list cleanup goes on from
	// what they did before, and asks them once more before they go dormant again.
	return { $unset: { lastChanceAt: 1 } };
}

export const MAX_CHANGED_AT_ONCE = 5000;
const STATUS_BATCH = 1000;

// The status of the contacts a filter of the account picks, from the statuses getBulkFromStatuses allows,
// MAX_CHANGED_AT_ONCE at most, each changed and recorded the way changeContactStatus changes one. Back to active, an
// address the account or MailCheap won't email stays where it is. remaining: those the filter still picks that could
// change, for the next call.
export async function changeContactsStatus({ account, filter, status, actor }) {
	const from = getBulkFromStatuses(status);
	const where = scoped(account, filter);
	// The filter's own status only narrows the change. The account stays at the top, where lib/account-scope.js looks
	// for it. Back to active, only the contacts the team made dormant.
	const changeable = {
		accountId: where.accountId,
		$and: [where, { status: { $in: from } }, ...(status === "active" ? [{ ownerDormantAt: { $ne: null } }] : [])],
	};
	const at = new Date();
	const change = {
		to: status,
		at,
		via: actor.via,
		...(actor.userId && { userId: actor.userId }),
		...(actor.apiKeyId && { apiKeyId: actor.apiKeyId }),
		...(actor.connectionId && { connectionId: actor.connectionId }),
	};
	const kept = [];
	let changed = 0;
	while (changed < MAX_CHANGED_AT_ONCE) {
		const contacts = await Contact.find({ ...changeable, ...(kept.length > 0 && { _id: { $nin: kept } }) })
			.select({ email: 1 })
			.limit(Math.min(STATUS_BATCH, MAX_CHANGED_AT_ONCE - changed))
			.lean();
		if (contacts.length === 0) break;
		const unreachable = status === "active" ? await findUnreachable(account, contacts.map(({ email }) => email)) : new Set();
		const ids = [];
		for (const contact of contacts) (unreachable.has(contact.email) ? kept : ids).push(contact._id);
		let moved = 0;
		for (const fromStatus of from) {
			if (ids.length === 0) break;
			moved += await moveContacts(scoped(account, { _id: { $in: ids }, ...(status === "active" && { ownerDormantAt: { $ne: null } }) }), {
				...change,
				from: [fromStatus],
				update: getStatusUpdate(fromStatus, status, at, { isBlocked: isBlocked(account) }),
			});
		}
		changed += moved;
		if (moved === 0 && unreachable.size === 0) break;
	}
	return { changed, remaining: Math.max(0, (await Contact.countDocuments(changeable)) - kept.length) };
}

// The addresses of a list the account or MailCheap won't email.
async function findUnreachable(account, emails) {
	const [suppressed, globallySuppressed] = await Promise.all([
		Suppression.distinct("email", scoped(account, { email: { $in: emails } })),
		findGloballySuppressed(emails),
	]);
	return new Set([...suppressed, ...globallySuppressed]);
}

// The "Yes, keep sending it" click in the last-chance email. It also brings back a contact who went
// dormant; unsubscribes, bounces and complaints stay as they are.
export async function keepContact({ accountId, contactId, newsletterId }) {
	const contact = await Contact.findOne({ accountId, _id: contactId, newsletterId })
		.select({ email: 1, status: 1 })
		.lean();
	if (!contact || !["active", "dormant"].includes(contact.status)) return null;
	if (contact.status === "dormant" && (await Suppression.exists({ accountId, email: contact.email }))) return null;
	const at = new Date();
	const update = withEngagement({}, at);
	const kept = await moveContact(
		{ accountId, _id: contact._id },
		{ from: ["dormant"], to: "active", via: "keep", at, update, options: { returnDocument: "after" } }
	);
	return kept ?? Contact.findOneAndUpdate({ accountId, _id: contact._id, status: "active" }, update, { returnDocument: "after" }).lean();
}
