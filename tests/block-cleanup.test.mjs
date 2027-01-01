import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import {
	BLOCK_CLEANUP_LOCK_DAYS,
	REACTIVATION_REVIEW,
	canAskForReview,
	getCleanupSignedUpBefore,
	getReturnLock,
	hasAskedForReview,
} from "../lib/block-cleanup-rules.js";
import { createConfirmToken } from "../lib/confirmation.js";
import { activate, as, callApi, catchNotFound, catchRedirect, confirmFromPage, form, signIn, startTestApp } from "./helpers/app.mjs";

// A blocked account cleans its own list: its contacts made dormant, unsubscribed or deleted while it's blocked stay off
// until a while after the unblock, a review is asked for and only an admin unblocks, and many contacts brought back
// soon after puts its sends in review.
const DAY = 86_400_000;
let app;
let m;
let admin;

test("a contact taken off during a block waits for the unblock and the days after, unless an admin lets it back", () => {
	const cleanedAt = new Date("2026-01-10T00:00:00Z");
	const contact = { blockCleanupAt: cleanedAt };
	const blocked = { status: "paused", pausedAt: new Date("2026-01-05T00:00:00Z") };
	assert.equal(getReturnLock({}, blocked), null, "never taken off during a block");
	assert.deepEqual(getReturnLock(contact, blocked), { until: null });

	const unblockedAt = new Date("2026-02-01T00:00:00Z");
	const unblocked = { status: "active", unblockedAt };
	const until = new Date(unblockedAt.getTime() + BLOCK_CLEANUP_LOCK_DAYS * DAY);
	assert.deepEqual(getReturnLock(contact, unblocked, new Date("2026-03-01T00:00:00Z")), { until });
	assert.equal(getReturnLock(contact, unblocked, until), null);
	const released = { ...unblocked, blockCleanupReleasedAt: new Date("2026-02-02T00:00:00Z") };
	assert.equal(getReturnLock(contact, released, new Date("2026-03-01T00:00:00Z")), null);
	const later = { blockCleanupAt: new Date("2026-02-10T00:00:00Z") };
	assert.ok(getReturnLock(later, { ...released, unblockedAt: new Date("2026-02-15T00:00:00Z") }, new Date("2026-03-01T00:00:00Z")), "a release lets back only what came before it");
});

test("only a block for spam signals is its owner's to clean and ask a review of", () => {
	for (const by of ["gmail", "rates", "campaign", "automation", "slice", "trap"]) assert.equal(canAskForReview({ status: "paused", pausedBy: by }), true, by);
	for (const by of ["admin", "ses", "postshiba", undefined]) assert.equal(canAskForReview({ status: "paused", pausedBy: by }), false, String(by));
	assert.equal(canAskForReview({ status: "active", pausedBy: "rates" }), false);
	const pausedAt = new Date("2026-01-05T00:00:00Z");
	assert.equal(hasAskedForReview({ status: "paused", pausedAt, blockReview: { requestedAt: new Date("2026-01-06T00:00:00Z") } }), true);
	assert.equal(hasAskedForReview({ status: "paused", pausedAt, blockReview: { requestedAt: new Date("2026-01-04T00:00:00Z") } }), false, "an earlier block's");
	assert.equal(getCleanupSignedUpBefore(new Date("2026-03-31T12:00:00Z")), "2026-03-01");
});

async function customer(email, rows) {
	const user = await signIn(email);
	await activate(user);
	user.slug = email.split("@")[0];
	const fields = { name: `${user.slug} news`, slug: user.slug, postalAddress: "1 Main St, Paris" };
	const url = await as(user, () => catchRedirect(m.newsletters.saveNewsletter(null, form(fields))));
	user.newsletterId = url.split("/").at(-1);
	user.key = (await as(user, () => m.apiKeys.createApiKey(null, form({ name: "Agent", level: "full" })))).key;
	if (rows.length > 0) {
		const old = new Date(Date.now() - 90 * DAY);
		await m.Contact.insertMany(
			rows.map(([name, status, fields = {}]) => ({
				accountId: user.accountId,
				newsletterId: user.newsletterId,
				email: `${name}@example.org`,
				status,
				subscribedAt: old,
				...fields,
			}))
		);
	}
	return user;
}

function findContact(user, name) {
	return m.Contact.findOne({ accountId: user.accountId, email: `${name}@example.org` }).lean();
}

function patch(user, name, body) {
	return callApi("PATCH", `/api/v1/contacts/${encodeURIComponent(`${name}@example.org`)}`, { key: user.key, body });
}

function bulk(user, body) {
	return callApi("POST", "/api/v1/contacts/status", { key: user.key, body: { newsletter: user.slug, ...body } });
}

before(async () => {
	app = await startTestApp();
	m = {
		newsletters: await import("../app/(app)/newsletters/actions.js"),
		contacts: await import("../app/(app)/contacts/actions.js"),
		apiKeys: await import("../app/(app)/api-keys/actions.js"),
		admin: await import("../app/admin/actions.js"),
		blocks: await import("../lib/account-blocks.js"),
		cleanup: await import("../lib/block-cleanup.js"),
		Account: (await import("../models/Account.js")).default,
		Alert: (await import("../models/Alert.js")).default,
		Contact: (await import("../models/Contact.js")).default,
		DeletedContact: (await import("../models/DeletedContact.js")).default,
		Newsletter: (await import("../models/Newsletter.js")).default,
	};
	admin = await signIn("admin@example.com");
});

after(() => app?.stop());

describe("while blocked", () => {
	let user;

	before(async () => {
		user = await customer("cleaner@example.com", [
			["quiet1", "active"],
			["quiet2", "active"],
			["quiet3", "active"],
			["reader", "active", { lastOpenAt: new Date() }],
			["gone", "active", { lastOpenAt: new Date() }],
			["left", "unsubscribed", { unsubscribedAt: new Date() }],
		]);
		await m.blocks.blockAccount(user.accountId, { reason: "Bounce rate of 2.50% over the last 7 days (limit 2.00%)", by: "rates" });
	});

	test("the never engaged become dormant in one go, the rest by hand or the API, and nobody comes back", async () => {
		const quiet = await callApi("GET", `/api/v1/contacts?newsletter=${user.slug}&status=active&engaged=false`, { key: user.key });
		assert.deepEqual(quiet.body.contacts.map(({ email }) => email).sort(), ["quiet1@example.org", "quiet2@example.org", "quiet3@example.org"]);

		const cleaned = await as(user, () => m.contacts.makeNeverEngagedDormant(user.newsletterId, getCleanupSignedUpBefore()));
		assert.deepEqual(cleaned, { changed: 3, remaining: 0 });
		const contact = await findContact(user, "quiet1");
		assert.deepEqual([contact.status, Boolean(contact.blockCleanupAt), contact.ownerDormantAt], ["dormant", true, undefined]);
		assert.equal((await callApi("GET", `/api/v1/contacts/quiet1%40example.org`, { key: user.key })).body.dormantByYou, false);

		const gone = await findContact(user, "gone");
		assert.equal((await callApi("DELETE", `/api/v1/contacts/${gone._id}`, { key: user.key })).status, 200);
		const trace = await m.DeletedContact.findOne({ accountId: user.accountId }).lean();
		assert.deepEqual([trace.status, Boolean(trace.blockCleanupAt), Boolean(trace.expiresAt)], ["dormant", true, true], "a deleted contact leaves a trace too");

		const back = await patch(user, "quiet2", { status: "active", consent: true });
		assert.equal(back.status, 403);
		assert.equal(back.body.error.code, "account_blocked");
		assert.equal((await bulk(user, { all: true, status: "active" })).status, 403);
		assert.equal((await findContact(user, "quiet2")).status, "dormant");
	});

	test("its owner asks for a review once the list is clean, and the admins see what was cleaned", async () => {
		const asked = await callApi("POST", "/api/v1/contacts/block-review", { key: user.key, body: { note: "Removed my old list" } });
		assert.equal(asked.status, 200, JSON.stringify(asked.body));
		const account = await m.Account.findById(user.accountId).lean();
		assert.equal(account.status, "paused", "only a person unblocks it");
		assert.equal(account.blockReview.note, "Removed my old list");
		assert.equal(hasAskedForReview(account), true);
		const alert = await m.Alert.findOne({ accountId: null, key: `block-review:${user.accountId}` }).lean();
		assert.ok(alert, "the admins hear of it");
		assert.ok(!JSON.stringify(alert).includes("Removed my old list"), "the note stays on the admin page");

		const summary = await m.cleanup.getBlockCleanupSummary(account);
		assert.deepEqual(summary.changes, [{ to: "dormant", via: "dashboard", count: 3 }]);
		assert.deepEqual([summary.deleted, summary.active, summary.neverEngaged], [1, 1, 0]);
		assert.equal(summary.review.note, "Removed my old list");
		assert.deepEqual(account.blockCleanups.map(({ action, count, via }) => [action, count, via]), [["dormant", 3, "dashboard"], ["deleted", 1, "api"]]);

		assert.equal(await as(user, () => catchNotFound(m.admin.releaseBlockCleanupAction(String(user.accountId)))), true, "a 404 for anyone else");
		assert.deepEqual(await as(admin, () => m.admin.releaseBlockCleanupAction(String(user.accountId))), { error: "Unblock it first" });
	});

	test("after the unblock, they wait or confirm by email, and an admin can let them back", async () => {
		assert.deepEqual(await as(admin, () => m.admin.unblockAccountAction(String(user.accountId))), { ok: true });
		assert.equal((await m.Account.findById(user.accountId).lean()).blockReview, undefined);

		const waiting = await patch(user, "quiet1", { status: "active", consent: true });
		assert.equal(waiting.status, 409, JSON.stringify(waiting.body));
		assert.match(waiting.body.error.message, /can't come back before/);
		assert.deepEqual((await bulk(user, { all: true, status: "active" })).body, { changed: 0, remaining: 0 });

		const readded = await callApi("POST", "/api/v1/contacts", { key: user.key, body: { newsletter: user.slug, email: "gone@example.org" } });
		assert.equal(readded.body.status, "pending", "deleted then added again: they confirm by email");
		const resubscribed = await callApi("POST", "/api/v1/contacts", { key: user.key, body: { newsletter: user.slug, email: "quiet2@example.org", resubscribe: true } });
		assert.equal(resubscribed.body.status, "pending");
		const pending = await findContact(user, "quiet2");
		assert.deepEqual((await confirmFromPage(createConfirmToken({ contactId: pending._id, newsletterId: user.newsletterId }))).body, { ok: true });
		const confirmed = await findContact(user, "quiet2");
		assert.deepEqual([confirmed.status, confirmed.blockCleanupAt], ["active", undefined], "their own word brings them back");

		const quiet3 = await findContact(user, "quiet3");
		assert.equal((await callApi("DELETE", `/api/v1/contacts/${quiet3._id}`, { key: user.key })).status, 200);
		const waitEnds = Date.now() + (BLOCK_CLEANUP_LOCK_DAYS - 1) * DAY;
		const traces = await m.DeletedContact.find({ accountId: user.accountId }).lean();
		assert.deepEqual(traces.map(({ status }) => status), ["dormant", "dormant"], "deleted after the unblock, while it still waits");
		assert.ok(traces.every(({ expiresAt }) => expiresAt.getTime() > waitEnds), "kept until the wait ends");
		const imported = await as(user, () =>
			m.contacts.importContacts({ newsletterId: user.newsletterId, consent: true, rows: [{ email: "quiet3@example.org", status: "active" }] })
		);
		assert.ok(imported.importId, JSON.stringify(imported));
		assert.equal(await findContact(user, "quiet3"), null, "an import leaves them out");
		const readdedByHand = await callApi("POST", "/api/v1/contacts", { key: user.key, body: { newsletter: user.slug, email: "quiet3@example.org", resubscribe: true } });
		assert.equal(readdedByHand.body.status, "pending");

		const page = await as(admin, () => m.cleanup.countWaitingContacts({ _id: user.accountId }));
		assert.equal(page, 3, "quiet1, and the two added again");
		assert.deepEqual(await as(admin, () => m.admin.releaseBlockCleanupAction(String(user.accountId))), { ok: true });
		assert.equal((await patch(user, "quiet1", { status: "active" })).status, 400, "still with their word, one at a time");
		assert.equal((await patch(user, "quiet1", { status: "active", consent: true })).status, 200);
		assert.deepEqual((await bulk(user, { all: true, status: "active" })).body, { changed: 0, remaining: 0 }, "MailCheap made them dormant, not the team");
	});
});

describe("asking for a review", () => {
	test("is refused when the account isn't blocked, or for a block its owner can't fix", async () => {
		const user = await customer("not-blocked@example.com", []);
		const ask = () => callApi("POST", "/api/v1/contacts/block-review", { key: user.key, body: {} });
		assert.equal((await ask()).status, 409);
		await m.blocks.blockAccount(user.accountId, { reason: "Review" });
		assert.equal((await ask()).status, 409);
		assert.equal((await m.Account.findById(user.accountId).lean()).blockReview, undefined);
	});

	test("an admin makes a blocked account's never engaged dormant for its owner", async () => {
		const user = await customer("admin-cleans@example.com", [
			["quiet1", "active"],
			["quiet2", "active"],
			["new", "active", { subscribedAt: new Date() }],
			["reader", "active", { lastClickAt: new Date() }],
		]);
		await m.blocks.blockAccount(user.accountId, { reason: "Spam trap", by: "trap" });
		assert.equal(await as(user, () => catchNotFound(m.admin.cleanBlockedListAction(String(user.accountId), user.newsletterId))), true);
		assert.deepEqual(await as(admin, () => m.admin.cleanBlockedListAction(String(user.accountId), user.newsletterId)), { changed: 2 });
		const quiet = await findContact(user, "quiet1");
		assert.deepEqual([quiet.status, quiet.statusChanges.at(-1).via, Boolean(quiet.blockCleanupAt)], ["dormant", "admin", true]);
		assert.equal((await findContact(user, "new")).status, "active", "joined too recently to judge");
		const { blockCleanups } = await m.Account.findById(user.accountId).lean();
		assert.deepEqual(blockCleanups.map(({ action, count, via, by }) => [action, count, via, by]), [["dormant", 2, "admin", "admin@example.com"]]);
	});
});

describe("after an unblock", () => {
	test(`bringing back ${REACTIVATION_REVIEW.contacts} contacts or more within ${REACTIVATION_REVIEW.days} days puts its sends in review`, async () => {
		const rows = Array.from({ length: REACTIVATION_REVIEW.contacts }, (_, index) => [`reader${index}`, "active"]);
		const user = await customer("comeback@example.com", rows);
		assert.deepEqual((await bulk(user, { all: true, status: "dormant" })).body, { changed: REACTIVATION_REVIEW.contacts, remaining: 0 });
		assert.deepEqual((await bulk(user, { all: true, status: "active" })).body, { changed: REACTIVATION_REVIEW.contacts, remaining: 0 });
		assert.equal((await m.Account.findById(user.accountId).lean()).sendingHold?.at, undefined, "never blocked");

		await m.Account.updateOne({ _id: user.accountId }, { $set: { unblockedAt: new Date(Date.now() - 2 * DAY) } });
		assert.deepEqual((await bulk(user, { all: true, status: "dormant" })).body, { changed: REACTIVATION_REVIEW.contacts, remaining: 0 });
		assert.deepEqual((await bulk(user, { all: true, status: "active" })).body, { changed: REACTIVATION_REVIEW.contacts, remaining: 0 });
		const { sendingHold } = await m.Account.findById(user.accountId).lean();
		assert.ok(sendingHold?.at, "in review");
		assert.match(sendingHold.reason, /contacts brought back to active/);
	});

	// An account unblocked 2 days ago, one contact short of the review: made dormant by its team, then active again.
	async function almostHeld(email, extra) {
		const rows = Array.from({ length: REACTIVATION_REVIEW.contacts - 1 }, (_, index) => [`reader${index}`, "active"]);
		const user = await customer(email, [...rows, ...extra]);
		await m.Account.updateOne({ _id: user.accountId }, { $set: { unblockedAt: new Date(Date.now() - 2 * DAY) } });
		const status = { filter: { status: "active" }, status: "dormant" };
		assert.equal((await bulk(user, status)).body.changed, rows.length);
		assert.equal((await bulk(user, { all: true, status: "active" })).body.changed, rows.length);
		assert.equal(await isHeld(user), false, "one short");
		return user;
	}

	async function isHeld(user) {
		return Boolean((await m.Account.findById(user.accountId).lean()).sendingHold?.at);
	}

	async function confirmByApi(user, name) {
		const { status, body } = await patch(user, name, { status: "active", consent: true });
		assert.deepEqual([status, body.status], [200, "active"], JSON.stringify(body));
	}

	const before = { createdAt: new Date(Date.now() - 60 * DAY) };

	test("new signups confirmed through the API don't count, however many", async () => {
		const names = Array.from({ length: REACTIVATION_REVIEW.contacts + 1 }, (_, index) => `new${index}`);
		const user = await customer("own-opt-in@example.com", names.map((name) => [name, "pending"]));
		await m.Account.updateOne({ _id: user.accountId }, { $set: { unblockedAt: new Date(Date.now() - 2 * DAY) } });
		for (const name of names) await confirmByApi(user, name);
		assert.equal(await m.Contact.countDocuments({ accountId: user.accountId, status: "active" }), names.length);
		assert.equal(await isHeld(user), false);
	});

	test("a new signup doesn't tip the count, one who was pending before the unblock does", async () => {
		const user = await almostHeld("old-pending@example.com", [["new", "pending"], ["old", "pending", before]]);
		await confirmByApi(user, "new");
		assert.equal(await isHeld(user), false);
		await confirmByApi(user, "old");
		assert.equal(await isHeld(user), true);
	});

	for (const from of ["dormant", "unsubscribed"]) {
		test(`a contact who went from ${from} to pending still counts`, async () => {
			const user = await almostHeld(`${from}-return@example.com`, [["returning", from]]);
			await m.Newsletter.updateOne({ accountId: user.accountId, _id: user.newsletterId }, { $set: { requireConfirmation: true } });
			const again = await callApi("POST", "/api/v1/contacts", { key: user.key, body: { newsletter: user.slug, email: "returning@example.org", resubscribe: true } });
			assert.equal(again.body.status, "pending", JSON.stringify(again.body));
			await confirmByApi(user, "returning");
			assert.equal(await isHeld(user), true);
		});
	}

	test("a contact a block took off, deleted and added again, counts once an admin lets it back", async () => {
		const user = await almostHeld("released@example.com", [["cleaned", "pending", { blockCleanupAt: new Date(Date.now() - 3 * DAY) }]]);
		assert.equal((await patch(user, "cleaned", { status: "active", consent: true })).status, 409, "still waits");
		await m.cleanup.releaseBlockCleanup(user.accountId);
		await confirmByApi(user, "cleaned");
		const contact = await findContact(user, "cleaned");
		assert.deepEqual([contact.blockCleanupAt, contact.statusChanges.at(-1).blockCleanup], [undefined, true]);
		assert.equal(await isHeld(user), true);
	});

	for (const [when, days, held] of [["since the unblock", 0, false], ["before the block", 10, true]]) {
		test(`an account an admin trusted ${when} ${held ? "is still" : "isn't"} held`, async () => {
			const user = await almostHeld(`trusted${days}@example.com`, [["old", "pending", before]]);
			const sendingTrust = { at: new Date(Date.now() - days * DAY), by: "admin@example.com" };
			await m.Account.updateOne({ _id: user.accountId }, { $set: { sendingTrust } });
			await confirmByApi(user, "old");
			assert.equal(await isHeld(user), held);
		});
	}
});
