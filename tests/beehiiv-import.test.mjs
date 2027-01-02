import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, beforeEach, describe, test } from "node:test";
import mongoose from "mongoose";
import sharp from "sharp";
import { published as jobs } from "./stubs/qstash.mjs";
import { remoteFiles, remoteImages } from "./stubs/remote-image.mjs";
import { activate, as, callApi, form, mockService, signIn, startTestApp } from "./helpers/app.mjs";

// beehiiv's API v2 as its docs describe it, with made-up people and posts.
const KEY = "made_up_beehiiv_key_0123456789";
const PUBLICATION = "pub_00000000-0000-4000-8000-000000000001";
const EXPORT_LINK = "https://exports.example.com/subscribers.csv";
const DAY = 24 * 60 * 60;
const NOW = Math.floor(Date.now() / 1000);

let app;
let m;
let beehiiv;
let count = 0;

function deny(status, code = "TOKEN_FORBIDDEN") {
	return Response.json({ status, errors: [{ message: "no", code }] }, { status });
}

function page(data, query) {
	const limit = Number(query.get("limit"));
	const number = Number(query.get("page") ?? 1);
	return { data: data.slice((number - 1) * limit, number * limit), page: number, total_pages: Math.max(1, Math.ceil(data.length / limit)) };
}

function answerBeehiiv(url, init) {
	const path = url.pathname.replace("/v2", "");
	beehiiv.requests.push(`${init.method ?? "GET"} ${path}${url.search}`);
	if (new Headers(init.headers).get("authorization") !== `Bearer ${KEY}`) return deny(401, "INVALID_API_KEY");
	const answer = beehiiv.override?.(path, url, init);
	if (answer) return answer;
	const query = url.searchParams;
	if (path === "/publications") return page(beehiiv.publications, query);
	const inside = path.replace(`/publications/${PUBLICATION}`, "");
	if (inside === "/custom_fields") return page(beehiiv.customFields, query);
	if (inside === "/subscriptions") {
		const start = Number(query.get("cursor") ?? 0);
		const end = start + Number(query.get("limit"));
		const hasMore = end < beehiiv.subscribers.length;
		return { data: beehiiv.subscribers.slice(start, end), limit: 100, has_more: hasMore, next_cursor: hasMore ? String(end) : null };
	}
	if (inside === "/exports/subscriptions") {
		if (!beehiiv.csv) return deny(403);
		return { data: { id: "exp_1", status: "pending" } };
	}
	if (inside === "/exports/subscriptions/exp_1") return { data: { id: "exp_1", status: "completed", download_url: EXPORT_LINK } };
	if (inside === "/posts") return page(beehiiv.posts.map(({ content, ...post }) => post), query);
	const post = beehiiv.posts.find(({ id }) => inside === `/posts/${id}`);
	return post ? { data: post } : null;
}

function makePost(number, set = {}) {
	return {
		id: `post_${number}`,
		title: `Letter ${number}`,
		subtitle: `About ${number}`,
		slug: `letter-${number}`,
		status: "confirmed",
		platform: "both",
		audience: "free",
		publish_date: NOW - number * DAY,
		web_url: `https://letters.example.com/p/letter-${number}`,
		thumbnail_url: "",
		hidden_from_feed: false,
		content: { free: { rss: `<div class='beehiiv'><div class='beehiiv__body'><p>Hello from letter ${number}.</p></div></div>` } },
		...set,
	};
}

async function newUser() {
	const user = await signIn(`beehiiv-${++count}@example.com`);
	await activate(user);
	const { default: Newsletter } = await import("../models/Newsletter.js");
	user.newsletter = await Newsletter.create({ accountId: user.accountId, name: "Letters", slug: `letters-${count}`, fromName: "Jane", fromEmail: "jane@example.com", archiveEnabled: true });
	user.newsletterId = String(user.newsletter._id);
	return user;
}

const start = (user, set = {}) =>
	as(user, () =>
		m.actions.importFromBeehiiv({ newsletterId: user.newsletterId, key: KEY, publicationId: PUBLICATION, subscribers: true, posts: false, consent: true, ...set })
	);

// Runs the jobs waiting in QStash, as it would, until none is left.
async function runJobs({ max = 60 } = {}) {
	const ran = [];
	while (jobs.length > 0 && ran.length < max) {
		const { url, body, delay } = jobs.shift();
		ran.push({ url, delay });
		if (url.endsWith("/api/jobs/import-beehiiv")) await m.beehiiv.runBeehiivImport(body);
		else if (url.endsWith("/api/jobs/import-contacts")) await m.imports.runImport(body);
	}
	return ran;
}

const getView = async (user) => (await as(user, () => m.actions.getImports(user.newsletterId))).beehiiv;
const findContacts = (user) => m.Contact.find({ accountId: user.accountId }).sort({ email: 1 }).lean();
const findPosts = (user) => m.Campaign.find({ accountId: user.accountId, newsletterId: user.newsletterId }).sort({ startedAt: -1 }).lean();
const findJob = (user) => mongoose.connection.db.collection("beehiivimports").findOne({ accountId: user.accountId });

before(async () => {
	app = await startTestApp();
	mockService("https://api.beehiiv.com/", answerBeehiiv);
	m = {
		actions: await import("../app/(app)/contacts/actions.js"),
		beehiiv: await import("../lib/beehiiv-import.js"),
		api: await import("../lib/beehiiv-api.js"),
		imports: await import("../lib/import-jobs.js"),
		archive: await import("../lib/archive-data.js"),
		getStarted: await import("../lib/get-started.js"),
		Contact: (await import("../models/Contact.js")).default,
		Campaign: (await import("../models/Campaign.js")).default,
		Account: (await import("../models/Account.js")).default,
		BeehiivImport: (await import("../models/BeehiivImport.js")).default,
		ContactImport: (await import("../models/ContactImport.js")).default,
		Notification: (await import("../models/Notification.js")).default,
	};
	await Promise.all([m.BeehiivImport.init(), m.Campaign.init()]);
});

after(() => app?.stop());

beforeEach(() => {
	jobs.length = 0;
	remoteFiles.clear();
	remoteImages.clear();
	beehiiv = {
		requests: [],
		publications: [{ id: PUBLICATION, name: "Letters", stats: { active_subscriptions: 2 } }],
		customFields: [{ id: "cf_1", display: "Company", kind: "string" }],
		subscribers: [
			{
				email: "reader.one@example.com",
				status: "active",
				created: 1_700_000_000,
				tags: ["vip"],
				stats: { total_sent: 10, total_received: 10, total_unique_opened: 5, total_clicked: 3, total_unique_clicked: 1, open_rate: 50, click_rate: 20 },
				custom_fields: [{ name: "Company", kind: "string", value: "Example Co" }],
			},
			{ email: "reader.two@example.com", status: "inactive", created: 1_700_000_000, tags: [], stats: {}, custom_fields: [] },
		],
		csv: null,
		posts: [],
	};
});

describe("subscribers from beehiiv", () => {
	test("come in from its list, through the checks of a CSV import, with the key gone at the end", async () => {
		const user = await newUser();
		beehiiv.subscribers.push(
			{ email: "someone@gmial.com", status: "active", created: 1_700_000_000, stats: {}, custom_fields: [] },
			{ email: "info@example.com", status: "active", created: 1_700_000_000, stats: {}, custom_fields: [] },
			{ email: "not an address", status: "active", created: 1_700_000_000, stats: {}, custom_fields: [] }
		);
		const started = await start(user, { tags: ["from-beehiiv"] });
		assert.equal(started.error, null);
		assert.equal(started.status, "processing");
		const waiting = await findJob(user);
		assert.ok(waiting.secret && !JSON.stringify(waiting).includes(KEY), "the key is encrypted while it runs");
		assert.ok(!JSON.stringify(jobs).includes(KEY), "and isn't in the job");
		assert.ok(!JSON.stringify(started).includes(waiting.secret));

		await runJobs();
		const view = await getView(user);
		assert.equal(view.status, "done");
		assert.equal(view.posts, null);
		assert.equal(view.contacts.status, "done");
		assert.equal(view.contacts.source, "beehiiv");
		assert.equal(view.contacts.total, 5);
		assert.equal(view.contacts.created, 2);
		assert.deepEqual([view.contacts.dropped.typo, view.contacts.dropped.role, view.contacts.dropped.invalid], [1, 1, 1]);
		assert.equal((await findJob(user)).secret, undefined);

		const [one, two] = await findContacts(user);
		assert.equal(one.status, "active");
		assert.deepEqual(one.tags, ["vip", "from-beehiiv"]);
		assert.equal(one.fields.company, "Example Co");
		assert.equal(one.subscribedAt.getTime(), 1_700_000_000_000);
		assert.equal(one.imported.openRate, 0.5);
		assert.deepEqual([one.stats.opens, one.stats.clicks], [5, 1]);
		assert.equal(two.status, "unsubscribed");
		const account = await m.Account.findById(user.accountId).lean();
		assert.deepEqual(account.contactFields.map(({ key }) => key), ["company"]);
		const [notification] = await m.Notification.find({ accountId: user.accountId, key: /^import:/ }).lean();
		assert.equal(notification.kind, "import-done");
	});

	test("come from its export when it makes one, with the dates of their last open and click", async () => {
		const user = await newUser();
		beehiiv.csv = true;
		remoteFiles.set(
			EXPORT_LINK,
			[
				"subscriber_id,email,tags,status,created_at,unsubscribed_at,total_delivered,total_unique_opened,total_unique_clicked,open_rate,click_rate,last_opened_at,last_clicked_at,Company",
				'1,reader.one@example.com,"vip, early",active,2024-03-24 10:23:10 UTC,,63,41,7,65.08,11.11,2026-10-12 07:41:00,2026-09-02 18:05:00,Example Co',
				"2,reader.two@example.com,,inactive,2024-03-24 10:23:10 UTC,2025-06-01 12:00:00 UTC,10,0,0,0,0,,,",
			].join("\n")
		);
		await start(user);
		await runJobs();
		const view = await getView(user);
		assert.equal(view.status, "done");
		assert.equal(view.contacts.created, 2);
		const [one, two] = await findContacts(user);
		assert.equal(one.lastOpenAt.toISOString(), "2026-10-12T07:41:00.000Z");
		assert.equal(one.lastClickAt.toISOString(), "2026-09-02T18:05:00.000Z");
		assert.equal(one.stats.opens, 41);
		assert.deepEqual(one.tags, ["vip", "early"]);
		assert.equal(two.status, "unsubscribed");
		assert.ok(!beehiiv.requests.some((request) => request.includes("cursor=")), "the list isn't read past the key's check");
	});

	test("fall back to the list when the export is a file without addresses", async () => {
		const user = await newUser();
		beehiiv.csv = true;
		remoteFiles.set(EXPORT_LINK, "nothing,here\n1,2");
		await start(user);
		await runJobs();
		assert.equal((await getView(user)).contacts.created, 2);
	});

	test("are all read over several pages, and go on after beehiiv asks to wait", async () => {
		const user = await newUser();
		beehiiv.subscribers = Array.from({ length: 2350 }, (_, index) => ({
			email: `reader.${index}@example.com`,
			status: "active",
			created: 1_700_000_000,
			stats: {},
			custom_fields: index === 2300 ? [{ name: "Company", value: "Late Co" }] : [],
		}));
		let refusals = 0;
		beehiiv.override = (path, url) => {
			if (path.endsWith("/subscriptions") && url.searchParams.get("cursor") === "1500" && refusals++ < 2) {
				return new Response("{}", { status: 429, headers: { "ratelimit-reset": String(Math.floor(Date.now() / 1000) + 20) } });
			}
			return null;
		};
		await start(user);
		const ran = await runJobs();
		assert.ok(ran.some(({ delay }) => delay > 0 && delay <= 21), "the next run waits for the window");
		const view = await getView(user);
		assert.equal(view.status, "done");
		assert.deepEqual([view.contacts.total, view.contacts.processed, view.contacts.created], [2350, 2350, 2350]);
		assert.equal(view.contacts.status, "done");
		const late = await m.Contact.findOne({ accountId: user.accountId, email: "reader.2300@example.com" }).lean();
		assert.equal(late.fields.company, "Late Co", "a field nobody had before the last page comes too");
	});

	test("stay out when the consent, the key or what it can read is missing", async () => {
		const user = await newUser();
		assert.match((await start(user, { consent: false })).error, /agreed/);
		assert.match((await start(user, { key: "another_key_that_is_wrong" })).error, /refused this key/);
		assert.match((await start(user, { key: "bad key\nx-injected: 1 and more" })).error, /isn't a beehiiv API key/);
		assert.match((await start(user, { publicationId: "pub_other" })).error, /doesn't have this publication/);
		beehiiv.override = (path) => (path.endsWith("/subscriptions") ? deny(403) : null);
		assert.match((await start(user)).error, /can't read subscribers/);
		assert.equal(await m.BeehiivImport.countDocuments({ accountId: user.accountId }), 0);
		assert.equal(await m.ContactImport.countDocuments({ accountId: user.accountId }), 0);
	});

	test("stop, saying why, when beehiiv turns the key down halfway", async () => {
		const user = await newUser();
		await start(user);
		beehiiv.override = () => deny(401);
		await runJobs();
		const view = await getView(user);
		assert.equal(view.status, "failed");
		assert.match(view.error, /refused this key/);
		assert.equal(view.contacts.status, "failed");
		assert.match(view.contacts.error, /refused this key/);
		assert.equal((await findJob(user)).secret, undefined);
	});

	test("one import at a time, and another can start once it's over", async () => {
		const user = await newUser();
		await start(user);
		assert.match((await start(user)).error, /already importing/);
		await runJobs();
		assert.equal((await start(user)).error, null);
		await runJobs();
		const view = await getView(user);
		assert.deepEqual([view.contacts.created, view.contacts.existing], [0, 2]);
	});

	test("a lost job starts again within the hour, and an import being read doesn't fail as a stopped upload", async () => {
		const user = await newUser();
		await start(user);
		jobs.length = 0;
		const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
		await mongoose.connection.db.collection("beehiivimports").updateOne({ accountId: user.accountId }, { $set: { runAt: old } });
		await mongoose.connection.db.collection("contactimports").updateOne({ accountId: user.accountId }, { $set: { updatedAt: old } });
		await m.imports.mendStalledImports();
		assert.equal((await m.ContactImport.findOne({ accountId: user.accountId }).lean()).status, "processing");
		assert.ok((await m.beehiiv.mendBeehiivImports()).resumed >= 1);
		await runJobs();
		assert.equal((await getView(user)).status, "done");
	});

	test("two runs at once bring nothing twice", async () => {
		const user = await newUser();
		await start(user);
		const { body } = jobs.shift();
		const results = await Promise.all([m.beehiiv.runBeehiivImport(body), m.beehiiv.runBeehiivImport(body)]);
		assert.ok(results.some(({ skipped }) => skipped));
		await runJobs();
		const view = await getView(user);
		assert.deepEqual([view.contacts.processed, view.contacts.created], [2, 2]);
	});
});

describe("posts from beehiiv", () => {
	const startPosts = (user, set = {}) => start(user, { subscribers: false, posts: true, consent: false, ...set });

	test("go on the website with their date, address, pictures and content, and nobody is emailed", async () => {
		const user = await newUser();
		const picture = await sharp({ create: { width: 1200, height: 600, channels: 3, background: "#123456" } }).png().toBuffer();
		remoteImages.set("https://media.beehiiv.com/uploads/cup.png", picture);
		beehiiv.posts = [
			makePost(1, {
				thumbnail_url: "https://media.beehiiv.com/uploads/cup.png",
				content: {
					free: { rss: `<div class='beehiiv__body'><p>See <a href="https://letters.example.com/p/letter-2">the last one</a></p><img src="https://media.beehiiv.com/uploads/cup.png"></div>` },
				},
			}),
			makePost(2, { hidden_from_feed: true }),
		];
		assert.equal((await startPosts(user)).error, null);
		await runJobs();
		const view = await getView(user);
		assert.equal(view.status, "done");
		assert.deepEqual(view.posts, { total: 2, published: 2, held: 0, drafts: 0, skipped: 0, isInReview: false });
		const [first, second] = await findPosts(user);
		assert.equal(first.subject, "Letter 1");
		assert.equal(first.previewText, "About 1");
		assert.equal(first.publishTo, "web");
		assert.equal(first.status, "sent");
		assert.equal(first.startedAt.getTime(), (NOW - DAY) * 1000, "the day it went out on beehiiv");
		assert.equal(first.sentAt.getTime(), (NOW - DAY) * 1000);
		assert.equal(first.archiveSlug, "letter-1");
		assert.match(first.html, /<img src="https:\/\/blob\.example\.com\/accounts\/[^"]+cup-\d+\.png" alt="" width="600" height="300">/);
		assert.match(first.html, /href="https:\/\/[^"]+\/p\/letter-2"/);
		assert.doesNotMatch(first.html, /beehiiv\.com|letters\.example\.com/);
		assert.match(first.web.image, /^https:\/\/blob\.example\.com\//);
		assert.equal(second.archiveListed, false, "hidden from the feed there, off the home page here");
		assert.equal(first.stats.sent, 0);
		assert.ok(!jobs.some(({ url }) => /send|batch/.test(url)));
		const listed = await m.archive.listArchiveIssues(user.newsletter);
		assert.deepEqual(listed.map(({ subject }) => subject), ["Letter 1"]);
	});

	test("email-only, paid, scheduled, draft and archived ones stay on beehiiv", async () => {
		const user = await newUser();
		beehiiv.posts = [
			makePost(1),
			makePost(2, { platform: "email" }),
			makePost(3, { audience: "premium" }),
			makePost(4, { publish_date: NOW + DAY }),
			makePost(5, { status: "draft" }),
			makePost(6, { status: "archived" }),
			makePost(7, { publish_date: null }),
		];
		await startPosts(user);
		await runJobs();
		assert.deepEqual((await findPosts(user)).map(({ subject }) => subject), ["Letter 1"]);
	});

	test("an address another newsletter has gets a number, and the old link still leads to it", async () => {
		const other = await newUser();
		await m.Campaign.create({ accountId: other.accountId, newsletterId: other.newsletterId, subject: "Mine", archiveSlug: "letter-31", status: "sent" });
		const user = await newUser();
		beehiiv.posts = [makePost(31)];
		await startPosts(user);
		await runJobs();
		const [post] = await findPosts(user);
		assert.equal(post.archiveSlug, "letter-31-2");
		assert.equal(await m.archive.findImportedPostSlug(user.newsletter, "letter-31"), "letter-31-2");
		assert.equal(await m.archive.findImportedPostSlug(user.newsletter, "letter-31-2"), null);
		assert.equal(await m.archive.findImportedPostSlug(other.newsletter, "letter-31"), null, "only on its own newsletter");
		const { default: IssuePage } = await import("../app/archive/[slug]/p/[post]/page.js");
		const open = (post) => IssuePage({ params: Promise.resolve({ slug: user.newsletter.slug, post }), searchParams: Promise.resolve({}) });
		await assert.rejects(open("letter-31"), (error) => error.url?.endsWith("/p/letter-31-2"));
		await assert.rejects(open("letter-99"), /NEXT_NOT_FOUND/);
	});

	test("importing again brings only the new ones", async () => {
		const user = await newUser();
		beehiiv.posts = [makePost(41)];
		await startPosts(user);
		await runJobs();
		beehiiv.posts.unshift(makePost(40));
		await startPosts(user);
		await runJobs();
		assert.equal((await getView(user)).posts.total, 1);
		assert.deepEqual((await findPosts(user)).map(({ subject }) => subject), ["Letter 40", "Letter 41"]);
	});

	test("one that can't be read is left out and the others go on", async () => {
		const user = await newUser();
		beehiiv.posts = [makePost(51), makePost(52), makePost(53, { content: { free: { rss: "" } } })];
		beehiiv.override = (path) => (path.endsWith("/posts/post_51") ? new Response("{}", { status: 500 }) : null);
		await startPosts(user);
		await runJobs();
		const view = await getView(user);
		assert.equal(view.status, "done");
		assert.deepEqual([view.posts.published, view.posts.skipped], [1, 2]);
	});

	test("a leftover draft someone set to go out by email isn't sent", async () => {
		const user = await newUser();
		beehiiv.posts = [makePost(55)];
		await m.Campaign.create({
			accountId: user.accountId,
			newsletterId: user.newsletterId,
			subject: "Letter 55",
			html: "<p>Hello</p>",
			publishTo: "both",
			status: "draft",
			imported: { platform: "beehiiv", postId: "post_55", slug: "letter-55", publishedAt: new Date() },
		});
		await startPosts(user);
		await runJobs();
		assert.equal((await getView(user)).posts.drafts, 1);
		const [post] = await findPosts(user);
		assert.deepEqual([post.status, post.publishTo], ["draft", "both"]);
		const { queueCampaign } = await import("../lib/sending.js");
		await assert.rejects(queueCampaign({ accountId: user.accountId, campaignId: String(post._id), isWebOnly: true }), { code: "sends_email" });
	});

	test("one that ends the run each time is left out after three, and the others go on", async () => {
		const user = await newUser();
		beehiiv.posts = [makePost(56), makePost(57)];
		await startPosts(user);
		const { body } = jobs.shift();
		const collection = mongoose.connection.db.collection("beehiivimports");
		await collection.updateOne(
			{ accountId: user.accountId },
			{ $set: { step: "posts", posts: [{ id: "post_56", slug: "letter-56" }, { id: "post_57", slug: "letter-57" }], attempts: 2, lockedUntil: new Date(Date.now() - 1000) } }
		);
		await m.beehiiv.runBeehiivImport(body);
		const view = await getView(user);
		assert.deepEqual([view.status, view.posts.published, view.posts.skipped], ["done", 1, 1]);
		assert.deepEqual((await findPosts(user)).map(({ subject }) => subject), ["Letter 57"]);
	});

	test("five waiting for a person's check stop it, and the next import too", async () => {
		const user = await newUser();
		const held = Array.from({ length: 5 }, (_, index) => ({
			accountId: user.accountId,
			newsletterId: user.newsletterId,
			subject: `Held ${index}`,
			publishTo: "web",
			status: "paused",
			pauseCode: "content_review",
			imported: { platform: "beehiiv", postId: `post_held_${index}`, slug: `held-${index}`, publishedAt: new Date() },
		}));
		await m.Campaign.create(held);
		beehiiv.posts = [makePost(58)];
		await startPosts(user);
		await runJobs();
		const view = await getView(user);
		assert.equal(view.status, "failed");
		assert.match(view.error, /checking 5 of these posts/);
		assert.equal(view.posts.published, 0);
	});

	test("don't count as written or sent here in the get-started list", async () => {
		const user = await newUser();
		beehiiv.posts = [makePost(61)];
		await startPosts(user);
		await runJobs();
		const { steps } = await m.getStarted.getGetStartedSteps(user.account, user.newsletter._id);
		assert.deepEqual(steps.filter(({ id }) => ["write", "send"].includes(id)).map(({ isDone }) => isDone), [false, false]);
	});

	test("need the newsletter's website", async () => {
		const user = await newUser();
		await mongoose.connection.db.collection("newsletters").updateOne({ _id: user.newsletter._id }, { $set: { archiveEnabled: false } });
		assert.match((await startPosts(user)).error, /Turn on the newsletter's website/);
	});

	test("stop when the account is blocked", async () => {
		const user = await newUser();
		beehiiv.posts = [makePost(71)];
		await startPosts(user);
		await m.Account.updateOne({ _id: user.accountId }, { $set: { status: "paused" } });
		await runJobs();
		assert.equal((await findJob(user)).status, "failed");
		assert.equal((await findPosts(user)).length, 0);
	});
});

describe("the key", () => {
	test("lists the publications it reaches, over the API too, which finds only its own account's import", async () => {
		const user = await newUser();
		const { publications } = await as(user, () => m.actions.getBeehiivPublications(KEY));
		assert.deepEqual(publications, [{ id: PUBLICATION, name: "Letters", subscribers: 2 }]);
		await start(user);
		await runJobs();
		const other = await newUser();
		const view = await as(other, () => m.actions.getImports(user.newsletterId));
		assert.ok(view.error, "another account's newsletter isn't found");
		assert.equal(await getView(other), null);
	});

	test("never goes anywhere but beehiiv's API", async () => {
		const source = await readFile(new URL("../lib/beehiiv-api.js", import.meta.url), "utf8");
		assert.match(source, /redirect: "error"/);
		assert.equal(source.match(/fetch\(/g).length, 1);
	});

	test("waits as long as beehiiv asks, within reason", () => {
		const wait = (headers) => m.api.readRetryMs(new Headers(headers), 1_000_000_000_000);
		assert.equal(wait({ "retry-after": "3" }), 3000);
		assert.equal(wait({ "ratelimit-reset": "1000000040" }), 40_000);
		assert.equal(wait({ "retry-after": "99999" }), 300_000);
		assert.equal(wait({}), 30_000);
	});
});
