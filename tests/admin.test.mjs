import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import mongoose from "mongoose";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { activate, as, catchNotFound, countDocsExamined, form, signIn, startTestApp, withEnv } from "./helpers/app.mjs";

const DAY_MS = 86_400_000;

let app;
let m;
let admin;
let customer;

before(async () => {
	app = await startTestApp({ ADMIN_EMAILS: "ops@example.com, owner@example.com" });
	m = {
		actions: await import("../app/admin/actions.js"),
		accounts: await import("../lib/accounts.js"),
		stats: await import("../lib/admin-stats.js"),
		contacts: await import("../app/(app)/contacts/actions.js"),
		newsletters: await import("../app/(app)/newsletters/actions.js"),
		Account: (await import("../models/Account.js")).default,
	};
	admin = await signIn("ops@example.com");
	customer = await signIn("customer@example.com");
	await activate(customer, { plan: "growth" });
});

after(() => app?.stop());

test("admin actions answer 404 to anyone outside ADMIN_EMAILS, and change nothing", async () => {
	const id = String(customer.accountId);
	assert.equal(await as(customer, () => catchNotFound(m.actions.blockAccountAction(id, "nope"))), true);
	assert.equal(await as(customer, () => catchNotFound(m.actions.unblockAccountAction(id))), true);
	assert.equal(
		await as(customer, () => catchNotFound(m.actions.saveLimits(null, form({ accountId: id, emailsPerMonth: "999999" })))),
		true
	);
	const untouched = await m.Account.findById(customer.accountId).lean();
	assert.equal(untouched.status, "active");
	assert.equal(untouched.limitOverrides?.emailsPerMonth, undefined);
});

test("blocking and unblocking an account", async () => {
	const id = String(customer.accountId);
	assert.deepEqual(await as(admin, () => m.actions.blockAccountAction(id, "Complaints spike")), { ok: true });
	let account = await m.Account.findById(id).lean();
	assert.equal(account.status, "paused");
	assert.equal(account.pauseReason, "Complaints spike");
	assert.equal(account.pausedBy, "admin");
	assert.ok(account.pausedAt instanceof Date);
	assert.deepEqual(await as(admin, () => m.actions.blockAccountAction(id, "again")), { error: "Already blocked" });

	assert.deepEqual(await as(admin, () => m.actions.unblockAccountAction(id)), { ok: true });
	account = await m.Account.findById(id).lean();
	assert.equal(account.status, "active");
	assert.equal(account.pausedAt, undefined);
	assert.equal(account.pauseReason, undefined);
	assert.equal(account.pausedBy, undefined);
	assert.deepEqual(await as(admin, () => m.actions.unblockAccountAction(id)), { error: "Not blocked" });
});

test("limit overrides replace the plan's numbers, and empty fields bring the plan's back", async () => {
	const id = String(customer.accountId);
	const saved = await as(admin, () => m.actions.saveLimits(null, form({ accountId: id, emailsPerMonth: "150,000", subscribers: "" })));
	assert.equal(saved.ok, true);
	let account = await m.Account.findById(id).lean();
	assert.equal(account.limitOverrides.emailsPerMonth, 150_000);
	assert.equal(account.limitOverrides.subscribers, undefined);

	assert.deepEqual(await as(admin, () => m.actions.saveLimits(null, form({ accountId: id, emailsPerMonth: "-5" }))), {
		error: "Use whole numbers, or leave empty for the plan's",
	});
	assert.deepEqual(await as(admin, () => m.actions.saveLimits(null, form({ accountId: id, emailsPerMonth: "1.5" }))), {
		error: "Use whole numbers, or leave empty for the plan's",
	});

	await as(admin, () => m.actions.saveLimits(null, form({ accountId: id, emailsPerMonth: "", subscribers: "" })));
	account = await m.Account.findById(id).lean();
	assert.equal(account.limitOverrides?.emailsPerMonth, undefined);
});

test("the account list shows each owner, plan, status, usage and creation date, newest first", async () => {
	const url = await as(customer, async () => {
		const { catchRedirect } = await import("./helpers/app.mjs");
		return catchRedirect(
			m.newsletters.saveNewsletter(null, form({ name: "News", slug: "customer-news", fromEmail: "hello@customer-news.mailcheapmail.com", postalAddress: "1 Main St" }))
		);
	});
	await as(customer, () =>
		m.contacts.importContacts({ newsletterId: url.split("/").at(-1), consent: true, rows: [{ email: "a@example.org", status: "active" }, { email: "b@example.org", status: "unsubscribed" }] })
	);

	const accounts = await m.accounts.listAccountsForAdmin();
	assert.deepEqual(accounts.map(({ ownerEmail }) => ownerEmail), ["customer@example.com", "ops@example.com"]);
	const [listed] = accounts;
	assert.equal(listed.plan, "growth");
	assert.equal(listed.subscriptionStatus, "active");
	assert.equal(listed.activeContacts, 1);
	assert.equal(listed.usage.emailsSent, 0);
	assert.ok(listed.createdAt instanceof Date);

	const pinned = await m.accounts.listAccountsForAdmin({ accountId: String(admin.accountId) });
	assert.deepEqual(
		pinned.map(({ ownerEmail, activeContacts }) => [ownerEmail, activeContacts]),
		[["ops@example.com", 0]],
		"one account's own link: it alone, with its owner and contacts"
	);
});

test("the numbers at the top count every account, not just the ones listed", async () => {
	const third = await signIn("third@example.com");
	await m.Account.updateOne({ _id: third.accountId }, { $set: { status: "paused", pausedBy: "admin", pauseReason: "Spam" } });

	assert.equal((await m.accounts.listAccountsForAdmin({ limit: 2 })).length, 2);
	assert.deepEqual(await m.stats.getAccountTotals(), { accounts: 3, newThisWeek: 3, paying: 1, pastDue: 0, billingPaused: 0, onFreePlan: 0, blocked: 1 });

	await m.Account.updateOne(
		{ _id: third.accountId },
		{ $set: { subscriptionStatus: "active", stripeSubscriptionId: `sub_${third.accountId}`, billingPausedAt: new Date() } }
	);
	const totals = await m.stats.getAccountTotals();
	assert.deepEqual([totals.paying, totals.billingPaused], [1, 1], "a blocked plan whose billing is paused isn't paying");
});

test("search finds accounts in the whole database by owner email, newsletter name or account id, in any case", async () => {
	const emails = async (search) => (await m.accounts.listAccountsForAdmin({ search })).map(({ ownerEmail }) => ownerEmail);
	assert.deepEqual(await emails("CUSTOMER@"), ["customer@example.com"]);
	assert.deepEqual(await emails("news"), ["customer@example.com"], "its newsletter is named News");
	assert.deepEqual(await emails(String(admin.accountId)), ["ops@example.com"]);
	assert.deepEqual(await emails("example.com"), ["third@example.com", "customer@example.com", "ops@example.com"], "newest first");
	assert.deepEqual(await emails("a+b(["), [], "a pattern's characters are only text");
	assert.equal((await emails("  ")).length, 3, "a blank search lists the newest");
});

test("email stats count customers' emails of the last 30 days, never test emails or the admins' accounts", async () => {
	const now = new Date();
	const campaignId = new mongoose.Types.ObjectId();
	const email = (accountId, fields) => ({
		accountId,
		newsletterId: new mongoose.Types.ObjectId(),
		campaignId,
		contactId: new mongoose.Types.ObjectId(),
		kind: "campaign",
		email: "reader@example.org",
		sentAt: now,
		...fields,
	});
	await mongoose.connection.db.collection("messages").insertMany([
		...Array.from({ length: 8 }, () => email(customer.accountId, { deliveredAt: now })),
		email(customer.accountId, { bouncedAt: now }),
		email(customer.accountId, { deliveredAt: now, complainedAt: now }),
		email(customer.accountId, { kind: "welcome", sentAt: new Date(now.getTime() - 40 * DAY_MS) }),
		...Array.from({ length: 3 }, () => email(customer.accountId, { kind: "test" })),
		...Array.from({ length: 5 }, () => email(admin.accountId, {})),
	]);

	const stats = await m.stats.getEmailStats({ now });
	assert.deepEqual([stats.sent, stats.total, stats.bounceRate, stats.complaintRate], [10, 11, 0.1, 0.1]);
	assert.equal(stats.days.length, 30);
	assert.deepEqual(stats.days.at(-1), { day: now.toISOString().slice(0, 10), sent: 10 });
	assert.equal(stats.days.reduce((sum, { sent }) => sum + sent, 0), 10);
});

test("email stats read a secondary, and count every email ever from the index alone", async () => {
	const exec = mongoose.Query.prototype.exec;
	const aggregateExec = mongoose.Aggregate.prototype.exec;
	const reads = [];
	const counts = [];
	mongoose.Query.prototype.exec = async function (...args) {
		const result = await exec.apply(this, args);
		if (this.model?.modelName === "Message") {
			reads.push(this.getOptions().readPreference?.mode);
			counts.push(this.getFilter());
		}
		return result;
	};
	mongoose.Aggregate.prototype.exec = function (...args) {
		if (this.model()?.modelName === "Message") reads.push(this.options.readPreference?.mode);
		return aggregateExec.apply(this, args);
	};
	try {
		assert.equal((await m.stats.getEmailStats({ now: new Date() })).total, 11);
	} finally {
		mongoose.Query.prototype.exec = exec;
		mongoose.Aggregate.prototype.exec = aggregateExec;
	}
	assert.deepEqual(reads, ["secondaryPreferred", "secondaryPreferred", "secondaryPreferred"]);
	const ever = counts.find(({ kind }) => kind === undefined);
	assert.equal(await countDocsExamined("messages", [{ $match: ever }, { $group: { _id: 1, n: { $sum: 1 } } }]), 0);
});

test("recent campaigns are customers', upcoming first, with their owner and numbers; drafts and the admins' stay out", async () => {
	const now = Date.now();
	const campaign = (accountId, fields) => ({ accountId, newsletterId: new mongoose.Types.ObjectId(), subject: "Issue", createdAt: new Date(now), ...fields });
	await mongoose.connection.db.collection("campaigns").insertMany([
		campaign(customer.accountId, { subject: "Sent", status: "sent", startedAt: new Date(now - DAY_MS), stats: { recipients: 100, delivered: 97, bounced: 3, complained: 1 } }),
		campaign(customer.accountId, { subject: "Upcoming", status: "scheduled", scheduledAt: new Date(now + DAY_MS) }),
		campaign(customer.accountId, { subject: "Draft", status: "draft" }),
		campaign(admin.accountId, { subject: "Admin's", status: "sent", startedAt: new Date(now) }),
	]);

	const campaigns = await m.stats.listRecentCampaigns();
	assert.deepEqual(campaigns.map(({ subject, status }) => [subject, status]), [["Upcoming", "scheduled"], ["Sent", "sent"]]);
	assert.deepEqual(
		{ ownerEmail: campaigns[1].ownerEmail, recipients: campaigns[1].recipients, bounced: campaigns[1].bounced, complained: campaigns[1].complained },
		{ ownerEmail: "customer@example.com", recipients: 100, bounced: 3, complained: 1 }
	);
});

test("needs a look: customers' paused campaigns with their reason, blocked accounts and the last 7 days' alerts", async () => {
	const now = new Date();
	await mongoose.connection.db.collection("campaigns").insertOne({ accountId: customer.accountId, newsletterId: new mongoose.Types.ObjectId(), subject: "Paused one", status: "paused", pauseReason: "Too many bounces", updatedAt: now });
	await mongoose.connection.db.collection("alerts").insertMany([
		{ accountId: customer.accountId, key: "campaign-paused", title: "Campaign paused", lastSentAt: now },
		{ key: "qstash-refused", title: "QStash refused a job", lastSentAt: new Date(now.getTime() - 8 * DAY_MS) },
	]);

	const attention = await m.stats.listAttention({ now });
	assert.deepEqual(attention.pausedCampaigns.map(({ subject, reason, ownerEmail }) => [subject, reason, ownerEmail]), [["Paused one", "Too many bounces", "customer@example.com"]]);
	assert.deepEqual(attention.blockedAccounts.map(({ ownerEmail, by, reason }) => [ownerEmail, by, reason]), [["third@example.com", "admin", "Spam"]]);
	const alerts = Object.fromEntries(attention.alerts.map(({ title, ownerEmail }) => [title, ownerEmail]));
	assert.equal(alerts["Campaign paused"], "customer@example.com");
	assert.equal("Account blocked" in alerts, true, "from the block earlier");
	assert.equal("QStash refused a job" in alerts, false, "8 days old");
});

test("needs a look never names the email provider, in alert titles or pause reasons", async () => {
	const now = new Date();
	await mongoose.connection.db.collection("campaigns").insertOne({ accountId: customer.accountId, newsletterId: new mongoose.Types.ObjectId(), subject: "Refused one", status: "paused", pauseReason: "Refused by PostShiba: 550 sending disabled", updatedAt: now });
	await mongoose.connection.db.collection("alerts").insertMany([
		{ key: "postshiba-cap:BuLk01", title: "PostShiba cluster at its cap", lastSentAt: now },
		{ key: "tenant-create:x", title: "Amazon SES tenant not created", lastSentAt: now },
	]);

	const attention = await m.stats.listAttention({ now });
	assert.equal(attention.pausedCampaigns.find(({ subject }) => subject === "Refused one").reason, "Refused by the email provider: 550 sending disabled");
	const titles = attention.alerts.map(({ title }) => title);
	assert.ok(titles.includes("Email provider cluster at its cap"));
	assert.ok(titles.includes("Email provider tenant not created"));
	assert.doesNotMatch(JSON.stringify(attention), /PostShiba|\bSES\b/);
});

test("a one-off job runs for admins only, on MailCheap Cloud, a part at a time, and as a dry run unless asked otherwise", async () => {
	const { siteExtensions } = await import("@/lib/site-extensions");
	const runs = [];
	const task = {
		id: "test-job",
		title: "Test job",
		description: "Counts what it would change.",
		run: async ({ dryRun, cursor }) => {
			runs.push(dryRun);
			if (cursor === "broken") throw new Error("The database went away");
			return { rows: [{ label: "Done", items: [{ text: cursor ? "2 of 2" : "1 of 2" }] }], cursor: cursor ? null : "second-part" };
		},
	};
	siteExtensions.adminTasks.push(task);
	try {
		assert.equal(await as(customer, () => catchNotFound(m.actions.runAdminTaskAction("test-job", { dryRun: false }))), true);
		assert.deepEqual(runs, [], "nothing ran");

		const first = await as(admin, () => m.actions.runAdminTaskAction("test-job"));
		assert.deepEqual(first, { rows: [{ label: "Done", items: [{ text: "1 of 2" }] }], cursor: "second-part" });
		const last = await as(admin, () => m.actions.runAdminTaskAction("test-job", { dryRun: false, cursor: first.cursor }));
		assert.deepEqual(last, { rows: [{ label: "Done", items: [{ text: "2 of 2" }] }], cursor: null });
		await as(admin, () => m.actions.runAdminTaskAction("test-job", { dryRun: "false" }));
		assert.deepEqual(runs, [true, false, true], "only dryRun: false changes anything");

		assert.deepEqual(await as(admin, () => m.actions.runAdminTaskAction("test-job", { cursor: "broken" })), { error: "It stopped before the end: run it again" });
		assert.deepEqual(await as(admin, () => m.actions.runAdminTaskAction("no-such-job")), { error: "Not found" });
		assert.deepEqual(await withEnv({ MAILCHEAP_CLOUD: "" }, () => as(admin, () => m.actions.runAdminTaskAction("test-job"))), { error: "Not found" }, "a self-hosted server runs none");

		const { default: CardAdminTask } = await import("../components/CardAdminTask.jsx");
		const card = renderToStaticMarkup(createElement(CardAdminTask, { id: task.id, title: task.title, description: task.description }));
		for (const text of ["Test job", "Counts what it would change.", "Dry run", "Run"]) assert.ok(card.includes(text), text);
		assert.equal(card.match(/disabled=""/g)?.length, 1, "the run waits for a dry run");
	} finally {
		siteExtensions.adminTasks.splice(siteExtensions.adminTasks.indexOf(task), 1);
	}
});
