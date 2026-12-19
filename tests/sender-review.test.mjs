import assert from "node:assert/strict";
import { after, afterEach, before, describe, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { serialize } from "../lib/serialize.js";
import { activate, addAuthor, as, billingPauseRequests, callApi, catchRedirect, form, jsonRequest, platformEmails, signIn, startTestApp, withEnv } from "./helpers/app.mjs";
import { flushAfter } from "./stubs/next-server.mjs";
import { published } from "./stubs/qstash.mjs";

// The review of who sends a newsletter as every server runs it (lib/sender-review.js): what holds a send, what its owner
// and the admins see, and the decisions. MailCheap Cloud's own review fills siteExtensions.senderReview; these tests
// stand in for it with reviews of their own, and without one nothing is held.
let app;
let m;
let admin;
let original;

const HELD = {
	status: "review",
	contacts: 2,
	summary: "A ceramics shop with a list from another platform.",
	reasons: ["Its list came in one import"],
	suggested: ["How did the people on your list sign up?"],
	details: { kept: "only the review reads this" },
};

// A review that looks at a newsletter once, as long as nothing changes, and counts how often it's asked.
function standIn(answer, reread = null) {
	const calls = [];
	m.siteExtensions.senderReview = {
		review: async (args) => {
			calls.push(args);
			return !args.stored && answer ? { checkedAt: new Date(), ...answer } : null;
		},
		reread: async () => reread,
	};
	return calls;
}

// MailCheap's alerts to that address, not its sign-in codes.
const emailsTo = (to, since) => platformEmails.slice(since).filter((email) => [email.to].flat().includes(to) && email.subject.startsWith("[MailCheap]"));

// A newsletter on the shared address with two contacts, and an API key.
async function customer(email) {
	const user = await signIn(email);
	await activate(user);
	const slug = email.split("@")[0];
	const url = await as(user, () =>
		catchRedirect(
			m.newsletters.saveNewsletter(null, form({ name: `${slug} news`, slug, fromEmail: `hello@${slug}.mailcheapmail.com`, postalAddress: "1 Main St, Lyon" }))
		)
	);
	user.newsletterId = url.split("/").at(-1);
	await addAuthor(user);
	const rows = [0, 1].map((index) => ({ email: `reader${index}@${slug}-readers.example.org`, status: "active" }));
	await as(user, () => m.contacts.importContacts({ newsletterId: user.newsletterId, consent: true, rows }));
	user.key = (await as(user, () => m.apiKeys.createApiKey(null, form({ name: "Agent" })))).key;
	return user;
}

async function draft(user, subject = "This week") {
	const url = await as(user, () => catchRedirect(m.campaigns.createCampaign(user.newsletterId)));
	const id = url.split("/").at(-1);
	await as(user, () => m.campaigns.saveCampaign(id, { subject, previewText: "News", body: "<p>Hello</p>" }));
	return id;
}

const loadCampaign = (user, id) => m.Campaign.findOne({ accountId: user.accountId, _id: id }).lean();
const loadReview = async (user) => (await m.Newsletter.findOne({ accountId: user.accountId, _id: user.newsletterId }).select("+senderReview").lean()).senderReview;
const loadAccount = (user) => m.Account.findById(user.accountId).lean();
const loadNewsletter = (user) => m.Newsletter.findOne({ accountId: user.accountId, _id: user.newsletterId }).lean();

async function hold(email) {
	standIn(HELD);
	const user = await customer(email);
	const id = await draft(user);
	assert.deepEqual(await as(user, () => m.campaigns.sendCampaign(id, {})), { ok: true, held: true });
	return { user, id };
}

// A rejected newsletter's two kept issues: one that had started going out when its review held it, and one that hadn't.
async function rejectWithIssues(email, { block = false } = {}) {
	standIn(null);
	const user = await customer(email);
	const started = await draft(user, "Half sent");
	assert.deepEqual(await as(user, () => m.campaigns.sendCampaign(started, {})), { ok: true });
	await m.Campaign.updateOne({ accountId: user.accountId, _id: started }, { $set: { status: "paused", pauseCode: "sender_review", pauseReason: "In review" } });
	standIn(HELD);
	const held = await draft(user);
	assert.deepEqual(await as(user, () => m.campaigns.sendCampaign(held, {})), { ok: true, held: true });
	assert.deepEqual(await as(admin, () => m.admin.rejectSenderReviewAction(user.newsletterId, { note: "Not this time", block })), { ok: true });
	for (const id of [started, held]) assert.equal((await loadCampaign(user, id)).pauseCode, "sender_rejected");
	return { user, started, held };
}

before(async () => {
	app = await startTestApp({ QSTASH_CURRENT_SIGNING_KEY: "sig-current", QSTASH_NEXT_SIGNING_KEY: "sig-next" });
	m = {
		newsletters: await import("../app/(app)/newsletters/actions.js"),
		campaigns: await import("../app/(app)/campaigns/actions.js"),
		contacts: await import("../app/(app)/contacts/actions.js"),
		apiKeys: await import("../app/(app)/api-keys/actions.js"),
		admin: await import("../app/admin/actions.js"),
		notifications: await import("../app/(app)/(notifications)/actions.js"),
		adminPage: (await import("../app/admin/newsletters/[id]/page.js")).default,
		ListAttention: (await import("../components/ListAttention.jsx")).default,
		review: await import("../lib/sender-review.js"),
		adminStats: await import("../lib/admin-stats.js"),
		accountState: await import("../lib/account-state.js"),
		format: await import("../lib/format.js"),
		holds: await import("../lib/sending-holds.js"),
		resumeRoute: await import("../app/api/jobs/resume-send/route.js"),
		scheduledRoute: await import("../app/api/jobs/send-scheduled/route.js"),
		scheduling: await import("../lib/scheduling.js"),
		sending: await import("../lib/sending.js"),
		siteExtensions: (await import("@/lib/site-extensions")).siteExtensions,
		Account: (await import("../models/Account.js")).default,
		Alert: (await import("../models/Alert.js")).default,
		Campaign: (await import("../models/Campaign.js")).default,
		Newsletter: (await import("../models/Newsletter.js")).default,
	};
	original = {
		senderReview: m.siteExtensions.senderReview,
		getSenderAdminRows: m.siteExtensions.getSenderAdminRows,
		reviewerAside: m.siteExtensions.reviewerAside,
		supportChatPath: m.siteExtensions.supportChatPath,
	};
	admin = await signIn("admin@example.com");
});

afterEach(() => Object.assign(m.siteExtensions, original));

after(() => app?.stop());

describe("what its owner sees", () => {
	const notice = { newsletterId: "6a0000000000000000000001", name: "Field notes", questions: [], note: null, campaigns: [{ id: "6a0000000000000000000002", subject: "This week" }] };
	const card = async (props, options = {}) =>
		renderToStaticMarkup(createElement((await import("../components/CardSenderReview.jsx")).default, { notice: { ...notice, ...props }, ...options }));

	test("its card says where the review is at, why we look, who and how long, what waits, with the chat beside it, and never the review's reasons", async () => {
		Object.assign(m.siteExtensions, { reviewerAside: null, supportChatPath: "/account?chat=open" });
		const review = await card({ status: "review" });
		assert.match(review, /“Field notes” is in review/);
		assert.match(review, /We look at new newsletters before they send because we care about your deliverability/);
		assert.match(review, /A person at MailCheap takes a look, and we typically reply within 24 hours\./);
		assert.match(review, /<a [^>]*href="\/help\/sending#review-why"[^>]*>Learn why<\/a>/);
		assert.match(review, /Waiting: <\/span><a href="\/campaigns\/6a0000000000000000000002"/);
		assert.ok(review.indexOf("Chat with us") < review.indexOf("Waiting: "), "the chat sits beside what it says, not under the issues");

		const questions = await card({ status: "questions", questions: ["How did the people on your list sign up?"] });
		assert.match(questions, /A few questions about “Field notes”/);
		assert.match(questions, /<label[^>]*>How did the people on your list sign up\?<\/label>/);
		assert.match(questions, /Send answers/);
		assert.match(questions, /Your answers go straight to a person at MailCheap, and we typically reply within 24 hours once you(&#x27;|')ve sent them/);
		const forTeam = await card({ status: "questions", questions: ["How did the people on your list sign up?"] }, { canAnswer: false });
		assert.doesNotMatch(forTeam, /Send answers|<label/, "a newsletter's team sees they were asked, its owner answers");
		assert.match(forTeam, /from its owner, who answers on their overview/);

		const answered = await card({ status: "answered" });
		assert.match(answered, /Thanks, we(&#x27;|')re reading your answers/);
		assert.match(answered, /A person at MailCheap reads them, and we typically reply within 24 hours\./);
		const rejected = await card({ status: "rejected", note: "Your list was bought from another newsletter" });
		assert.match(rejected, /“Field notes” can(&#x27;|')t send for now/);
		assert.match(rejected, /Your list was bought from another newsletter\./);
		assert.match(rejected, /Not sent: /);
		assert.match(rejected, /href="\/help\/sending#newsletter-review"/);
		assert.doesNotMatch(rejected, /Learn why|deliverability/, "a decision says what it is");

		const checking = await card({ status: "checking" });
		assert.match(checking, /We(&#x27;|')re checking “Field notes”/);
		assert.match(checking, /usually takes a few minutes\. There(&#x27;|')s nothing to do meanwhile/);
		assert.match(checking, /Waiting: /);
		assert.doesNotMatch(checking, /24 hours|in review/, "nobody needs to look at it");
	});

	test("who takes a look is the server's own word: MailCheap Cloud's aside, or none", async () => {
		m.siteExtensions.reviewerAside = "it's just Ada";
		assert.match(await card({ status: "review" }), /A person at MailCheap \(it(&#x27;|')s just Ada\) takes a look/);
		assert.match(await card({ status: "questions", questions: ["Why?"] }), /go straight to a person at MailCheap \(it(&#x27;|')s just Ada\),/);
		assert.match(await card({ status: "answered" }), /A person at MailCheap \(it(&#x27;|')s just Ada\) reads them/);
		m.siteExtensions.reviewerAside = null;
		assert.doesNotMatch(await card({ status: "review" }), /\(it/);
	});
});

describe("before a newsletter's first issues", () => {
	test("without a review, nothing is held: a server without one sends as it did", async () => {
		m.siteExtensions.senderReview = null;
		const user = await customer("no-review@example.com");
		const id = await draft(user);
		assert.deepEqual(await as(user, () => m.campaigns.sendCampaign(id, {})), { ok: true });
		assert.equal((await loadCampaign(user, id)).status, "sending");
		assert.equal(await loadReview(user), undefined);
		assert.equal(await m.review.getSenderReviewNotice(await loadAccount(user), await loadNewsletter(user)), null);
	});

	test("a review with nothing new to look at lets the send go, and keeps nothing", async () => {
		const calls = standIn(null);
		const user = await customer("nothing-new@example.com");
		const id = await draft(user);
		assert.deepEqual(await as(user, () => m.campaigns.sendCampaign(id, {})), { ok: true });
		assert.equal(calls.length, 1);
		assert.equal(String(calls[0].newsletter._id), user.newsletterId);
		assert.equal(await loadReview(user), undefined);
	});

	test("an account an admin trusts isn't reviewed, nor are its signup emails, though a rejection still holds", async () => {
		const trust = (user) => m.Account.updateOne({ _id: user.accountId }, { $set: { sendingTrust: { at: new Date(), by: "admin@example.com" } } });
		const calls = standIn(HELD);
		const user = await customer("trusted-sender@example.com");
		await trust(user);
		const id = await draft(user);
		assert.deepEqual(await as(user, () => m.campaigns.sendCampaign(id, {})), { ok: true });
		assert.equal((await loadCampaign(user, id)).status, "sending");
		assert.equal(await m.review.reviewBeforeSignupEmails({ account: await loadAccount(user), newsletter: await loadNewsletter(user) }), null);
		assert.deepEqual([calls.length, await loadReview(user)], [0, undefined], "never asked");

		const { user: rejected } = await rejectWithIssues("trusted-rejected@example.com");
		await trust(rejected);
		const next = await draft(rejected, "After the rejection");
		assert.deepEqual(await as(rejected, () => m.campaigns.sendCampaign(next, {})), { ok: true, held: true });
		assert.equal((await loadCampaign(rejected, next)).pauseCode, "sender_rejected");
	});

	test("one it holds waits, paused, and its owner hears of it while Needs a look shows it, never its details; approving sends it", async () => {
		m.siteExtensions.reviewerAside = null;
		const emailsBefore = platformEmails.length;
		const { user, id } = await hold("held-sender@example.com");
		const campaign = await loadCampaign(user, id);
		assert.deepEqual([campaign.status, campaign.pauseCode], ["paused", "sender_review"]);
		assert.match(campaign.pauseReason, /^In review: a person at MailCheap looks at this newsletter/);
		assert.deepEqual((await loadReview(user)).details, HELD.details, "what the review keeps for itself");

		const toOwner = emailsTo("held-sender@example.com", emailsBefore);
		assert.deepEqual(toOwner.map(({ subject }) => subject), ["[MailCheap] Your newsletter is in review"]);
		assert.match(toOwner[0].text, /^Your newsletter is in review\nA person at MailCheap takes a look at “held-sender news” before its next issues go out\./);
		assert.doesNotMatch(JSON.stringify(toOwner), /one import|ceramics shop|only the review/, "never the review's reasons");
		assert.deepEqual(emailsTo("admin@example.com", emailsBefore), [], "Needs a look, not an email");
		const waiting = await m.Alert.findOne({ accountId: null, key: `sender-review:${user.newsletterId}` }).lean();
		assert.match(waiting.occurrences.at(-1).detail, /held-sender news \(\/held-sender, [^)]*, 2 contacts\): A ceramics shop with a list from another platform\. Its list came in one import/);
		assert.doesNotMatch(waiting.occurrences.at(-1).detail, /only the review reads this/, "its details stay with it");

		const notifications = (await as(user, () => m.notifications.getNotifications())).notifications;
		assert.ok(notifications.some(({ title }) => title === "Your newsletter is in review"), "the bell says so");
		const holds = await m.holds.findSendingHolds(await loadAccount(user), await loadNewsletter(user));
		assert.deepEqual([holds.sender.status, holds.sender.campaigns.map((campaign) => campaign.id), holds.issues], ["review", [id], []]);
		assert.match((await as(user, () => m.campaigns.resumeCampaign(id))).error, /^In review/, "its owner can't resume it");
		const attention = await m.adminStats.listAttention();
		assert.ok(attention.senderReviews.some(({ id: newsletterId }) => newsletterId === user.newsletterId), "on the admin page");

		const got = await callApi("GET", `/api/v1/newsletters/${user.newsletterId}`, { key: user.key });
		assert.equal(got.status, 200, JSON.stringify(got.body));
		assert.deepEqual((got.body.data ?? got.body).senderReview, { status: "in_review", questions: [], note: null });
		assert.doesNotMatch(JSON.stringify(got.body), /one import|ceramics shop|only the review|details/, "the API says where it's at, never why");

		const approvedBefore = platformEmails.length;
		assert.deepEqual(await as(admin, () => m.admin.approveSenderReviewAction(user.newsletterId)), { ok: true, released: 1 });
		assert.equal((await loadCampaign(user, id)).status, "sending");
		assert.equal((await loadReview(user)).status, "approved");
		assert.deepEqual(emailsTo("held-sender@example.com", approvedBefore).map(({ subject }) => subject), ["[MailCheap] Your newsletter is approved"]);
		assert.equal(await m.holds.findSendingHolds(await loadAccount(user), await loadNewsletter(user)), null, "nothing waits anymore");
	});

	test("a send to more contacts that calls for a person is refused, and its owner hears of it like any hold while Needs a look shows it", async () => {
		m.siteExtensions.reviewerAside = null;
		standIn(null);
		const user = await customer("more-sender@example.com");
		const id = await draft(user);
		assert.deepEqual(await as(user, () => m.campaigns.sendCampaign(id, {})), { ok: true });
		await m.Campaign.updateOne({ accountId: user.accountId, _id: id }, { $set: { status: "sent" } });
		standIn(HELD);

		const emailsBefore = platformEmails.length;
		const refused = await as(user, () => m.campaigns.sendCampaignToMore(id, {}));
		assert.match(refused.error ?? "", /^In review: a person at MailCheap looks at this newsletter/);
		assert.equal((await loadReview(user)).status, "review");
		assert.equal((await loadCampaign(user, id)).status, "sent", "a sent issue stays as it was");
		const toOwner = emailsTo("more-sender@example.com", emailsBefore);
		assert.deepEqual(toOwner.map(({ subject }) => subject), ["[MailCheap] Your newsletter is in review"]);
		assert.match(toOwner[0].text, /and you can send “This week” to more contacts as soon as it's approved\./);
		assert.deepEqual(emailsTo("admin@example.com", emailsBefore), [], "Needs a look, not an email");
		assert.equal((await m.Alert.findOne({ accountId: null, key: `sender-review:${user.newsletterId}` }).lean())?.title, "A newsletter waits for your review");
		assert.ok((await m.adminStats.listAttention()).senderReviews.some(({ id: newsletterId }) => newsletterId === user.newsletterId), "on the admin page");
	});

	test("asked a few questions, its owner answers on the overview or through the API, and Needs a look shows the review's new take", async () => {
		const { user, id } = await hold("questioned-sender@example.com");
		m.siteExtensions.reviewerAside = "it's just Ada";
		m.siteExtensions.senderReview.reread = async ({ answers }) => ({
			details: { afterAnswers: { said: answers[0].answer }, "senderReview.status": "approved" },
			note: "The check now reads it as clean",
		});
		const askedBefore = platformEmails.length;
		const questions = ["How did the people on your list sign up?", "Which website do you sell on?"];
		const reviewer = { REVIEW_REPLY_TO: "reviewer@example.com", URGENT_REPLY_TO: "owner-help@example.com" };
		assert.deepEqual(await withEnv(reviewer, () => as(admin, () => m.admin.askSenderQuestionsAction(user.newsletterId, questions))), { ok: true });
		const [asked] = emailsTo("questioned-sender@example.com", askedBefore);
		assert.equal(asked.subject, "[MailCheap] A few questions about your newsletter");
		assert.equal(asked.reply_to, "reviewer@example.com", "replies go to whoever reviews");
		assert.match(asked.text, /1\. How did the people on your list sign up\? 2\. Which website do you sell on\?/);
		assert.match(
			asked.text,
			/Answer them on your overview, it takes a minute: your answers go straight to a person at MailCheap \(it's just Ada\), and we typically reply within 24 hours\./
		);
		assert.match((await loadCampaign(user, id)).pauseReason, /a few questions/);
		const notice = await m.review.getSenderReviewNotice(await loadAccount(user), await loadNewsletter(user));
		assert.deepEqual([notice.status, notice.questions], ["questions", questions]);

		assert.deepEqual(await as(user, () => m.newsletters.answerReviewQuestions(user.newsletterId, ["On our shop's checkout"])), { error: "Answer every question" });
		const answeredBefore = platformEmails.length;
		const answered = await callApi("POST", `/api/v1/newsletters/${user.newsletterId}/review-answers`, {
			key: user.key,
			body: { answers: ["On our shop's checkout", "questioned-sender.example"] },
		});
		assert.equal(answered.status, 200, JSON.stringify(answered.body));
		assert.equal((answered.body.data ?? answered.body).senderReview.status, "in_review");
		const review = await loadReview(user);
		assert.equal(review.status, "answered", "a key the review gives that isn't a plain name stays out");
		assert.deepEqual(review.questions.map(({ answer }) => answer), ["On our shop's checkout", "questioned-sender.example"]);
		assert.deepEqual(review.details, { ...HELD.details, afterAnswers: { said: "On our shop's checkout" } });
		assert.deepEqual(emailsTo("admin@example.com", answeredBefore), [], "Needs a look, not an email");
		const answeredAlert = await m.Alert.findOne({ accountId: null, key: `sender-answered:${user.newsletterId}` }).lean();
		assert.match(answeredAlert.occurrences.at(-1).detail, /questioned-sender news \(\/questioned-sender\) answered: How did the people on your list sign up\? “On our shop's checkout”/);
		assert.match(answeredAlert.occurrences.at(-1).detail, /The check now reads it as clean/);
		assert.equal((await loadCampaign(user, id)).status, "paused", "it still waits for an admin");
		const [thanks] = emailsTo("questioned-sender@example.com", answeredBefore);
		assert.equal(thanks?.subject, "[MailCheap] Thanks for your answers");
		assert.match(
			thanks.text,
			/A person at MailCheap \(it's just Ada\) reads your answers about “questioned-sender news”\. We typically reply within 24 hours, and its issues wait until then\./
		);
		assert.doesNotMatch(thanks.text, /The check now reads/, "never what the check makes of them");
		const twice = await callApi("POST", `/api/v1/newsletters/${user.newsletterId}/review-answers`, { key: user.key, body: { answers: ["Again", "Again"] } });
		assert.equal(twice.status, 409);

		assert.equal((await as(admin, () => m.admin.approveSenderReviewAction(user.newsletterId))).ok, true);
		assert.equal((await loadCampaign(user, id)).status, "sending");
	});

	test("long answers land on Needs a look cut short, and the admin page has them whole", async () => {
		const { user } = await hold("long-answers@example.com");
		const questions = ["How did the people on your list sign up?", "Which website do you sell on?", "What do you send them?"];
		assert.deepEqual(await as(admin, () => m.admin.askSenderQuestionsAction(user.newsletterId, questions)), { ok: true });
		const answers = ["markets", "fairs", "workshops"].map((place) => `We met them at ${place} over the years `.repeat(40).slice(0, 1000).trim());
		const answeredBefore = platformEmails.length;
		assert.deepEqual(await as(user, () => m.newsletters.answerReviewQuestions(user.newsletterId, answers)), { ok: true });
		assert.deepEqual((await loadReview(user)).questions.map(({ answer }) => answer), answers, "kept whole");

		assert.deepEqual(emailsTo("admin@example.com", answeredBefore), [], "Needs a look, not an email");
		const answeredAlert = await m.Alert.findOne({ accountId: null, key: `sender-answered:${user.newsletterId}` }).lean();
		const said = answeredAlert.occurrences.at(-1).detail;
		assert.match(said, /^long-answers news \(\/long-answers\) answered: How did the people on your list sign up\? “We met them at markets/);
		assert.ok(!said.includes(answers[2]), "the alert keeps a cut of them");
		const page = renderToStaticMarkup(await as(admin, () => m.adminPage({ params: Promise.resolve({ id: user.newsletterId }) })));
		for (const answer of answers) assert.ok(page.includes(`“${answer}”`), "the admin page shows each answer whole");
	});

	test("rejected, its issues stay unsent, its owner reads why, and its next sends wait without another look", async () => {
		const { user, id } = await hold("rejected-sender@example.com");
		const calls = standIn(HELD);
		const rejectedBefore = platformEmails.length;
		const note = "Your list was bought from another newsletter";
		assert.deepEqual(await as(admin, () => m.admin.rejectSenderReviewAction(user.newsletterId, { note })), { ok: true });
		const campaign = await loadCampaign(user, id);
		assert.deepEqual([campaign.pauseCode, campaign.pauseReason], ["sender_rejected", `This newsletter can't send for now: ${note}`]);
		const [rejected] = emailsTo("rejected-sender@example.com", rejectedBefore);
		assert.equal(rejected.subject, "[MailCheap] Your newsletter can't send for now");
		assert.match(rejected.text, /Your list was bought from another newsletter\. Its issues stay unsent/);

		const next = await draft(user, "Another one");
		assert.deepEqual(await as(user, () => m.campaigns.sendCampaign(next, {})), { ok: true, held: true });
		assert.equal((await loadCampaign(user, next)).pauseCode, "sender_rejected");
		assert.equal(calls.length, 0, "rejected stays rejected until an admin says otherwise");
		assert.match((await as(user, () => m.campaigns.resumeCampaign(next))).error, /can't send for now/);
	});

	test("an approval keeps what the review says held it then, before the release asks it again, so the issues aren't held again", async () => {
		const { user, id } = await hold("approved-holds@example.com");
		const asked = [];
		m.siteExtensions.senderReview = {
			// Like a review that finds a hold it didn't know of: it holds unless the approval kept it.
			review: async ({ stored }) => {
				asked.push(stored?.details ?? null);
				return stored?.details?.known ? null : { checkedAt: new Date(), ...HELD };
			},
			reread: async () => null,
			onApprove: async () => ({ details: { known: "a hold at approval", "senderReview.status": "rejected", empty: undefined } }),
		};
		const emailsBefore = platformEmails.length;
		assert.deepEqual(await as(admin, () => m.admin.approveSenderReviewAction(user.newsletterId)), { ok: true, released: 1 });
		assert.equal((await loadCampaign(user, id)).status, "sending");
		const review = await loadReview(user);
		assert.deepEqual([review.status, review.details.known, review.details.kept], ["approved", "a hold at approval", "only the review reads this"]);
		assert.equal(asked.at(-1)?.known, "a hold at approval", "kept before the release asked");
		assert.deepEqual(emailsTo("approved-holds@example.com", emailsBefore).map(({ subject }) => subject), ["[MailCheap] Your newsletter is approved"]);
	});

	test("discarding the latest hold keeps the review and never promotes an older issue on approval", async () => {
		const { user, id: older } = await hold("withdraw-latest@example.com");
		const latest = await draft(user, "Instead");
		await as(user, () => m.campaigns.sendCampaign(latest, {}));
		const review = await loadReview(user);
		assert.deepEqual(await as(user, () => m.campaigns.discardCampaign(latest)), { ok: true });
		assert.deepEqual(await loadReview(user), review);
		const discarded = await loadCampaign(user, latest);
		assert.equal(discarded.status, "canceled");
		assert.equal(discarded.pauseCode, "sender_review");
		assert.equal(String(discarded.discarded.userId), String(user.userId));
		assert.ok(discarded.discarded.at && discarded.heldAt);
		const page = renderToStaticMarkup(await as(admin, () => m.adminPage({ params: Promise.resolve({ id: user.newsletterId }) })));
		assert.doesNotMatch(page, /Goes out if you approve|Approve and send/);
		assert.match(page, /Goes back to drafts if you approve/);
		assert.match(page, /Canceled/);
		assert.deepEqual(await as(admin, () => m.admin.approveSenderReviewAction(user.newsletterId)), { ok: true, released: 0, older: 1 });
		assert.equal((await loadCampaign(user, older)).status, "draft");
		assert.equal((await loadCampaign(user, latest)).status, "canceled");
	});

	test("a rejected sender can withdraw an unsent issue without undoing rejection or resuming an earlier send", async () => {
		const { user, started, held } = await rejectWithIssues("withdraw-rejected@example.com");
		const review = await loadReview(user);
		assert.ok((await as(user, () => m.campaigns.discardCampaign(started))).error);
		const campaign = await loadCampaign(user, held);
		assert.deepEqual(await as(user, () => m.campaigns.discardCampaign(held)), { ok: true });
		const canceled = (await m.adminStats.getCampaignForAdmin(held)).campaign;
		assert.equal(canceled.status, "canceled");
		assert.equal(canceled.pauseCode, "sender_rejected");
		assert.equal(canceled.pauseReason, campaign.pauseReason);
		assert.equal(canceled.html, campaign.html);
		assert.deepEqual(await loadReview(user), review);
		assert.deepEqual(await as(admin, () => m.admin.approveSenderReviewAction(user.newsletterId)), { ok: true, released: 0, older: 1 });
		const previous = await loadCampaign(user, started);
		assert.equal(previous.status, "paused");
		assert.match(previous.pauseReason, /discarded/);
	});

	test("a web-only issue with a custom address stays private during sender review and after discard", async () => {
		standIn(HELD);
		const user = await customer("withdraw-web@example.com");
		await m.Newsletter.updateOne({ accountId: user.accountId, _id: user.newsletterId }, { $set: { archiveEnabled: true } });
		const id = await draft(user, "Website notes");
		await as(user, () => m.campaigns.setCampaignPublishTo(id, "web"));
		await as(user, () => m.campaigns.updateArchiveSlug(id, "held-web-notes"));
		assert.deepEqual(await as(user, () => m.campaigns.sendCampaign(id, {})), { ok: true, held: true });
		const newsletter = await loadNewsletter(user);
		const archive = await import("../lib/archive-data.js");
		assert.equal((await loadCampaign(user, id)).archiveSlug, "held-web-notes");
		assert.equal(archive.getIssuePageUrl({ campaign: await loadCampaign(user, id), newsletter }), null);
		assert.equal(await archive.getArchiveIssue(newsletter, "held-web-notes"), null);
		assert.ok((await as(user, () => m.campaigns.unpublishCampaign(id))).error);
		assert.deepEqual(await as(user, () => m.campaigns.discardCampaign(id)), { ok: true });
		assert.deepEqual(await as(admin, () => m.admin.approveSenderReviewAction(user.newsletterId)), { ok: true, released: 0 });
		assert.equal(await archive.hasPublishedIssue(newsletter), false);
	});

	test("a discard doesn't stop an explicitly requested later issue or bypass the rejection", async () => {
		const { user, id } = await hold("withdraw-earlier@example.com");
		await as(admin, () => m.admin.rejectSenderReviewAction(user.newsletterId, {}));
		assert.deepEqual(await as(user, () => m.campaigns.discardCampaign(id)), { ok: true });
		const latest = await draft(user, "Fresh issue");
		assert.deepEqual(await as(user, () => m.campaigns.sendCampaign(latest, {})), { ok: true, held: true });
		assert.equal((await loadCampaign(user, latest)).pauseCode, "sender_rejected");
		assert.deepEqual(await as(admin, () => m.admin.approveSenderReviewAction(user.newsletterId)), { ok: true, released: 1 });
		assert.equal((await loadCampaign(user, latest)).status, "sending");
	});

	test("approving a newsletter sends the latest issue it held, and its older ones go back to drafts, its owner told", async () => {
		const { user, id: older } = await hold("latest-sender@example.com");
		const latest = await draft(user, "Next week");
		await m.Campaign.updateOne({ accountId: user.accountId, _id: older }, { $set: { scheduledAt: new Date(Date.now() + 86_400_000) } });
		assert.deepEqual(await as(user, () => m.campaigns.sendCampaign(latest, {})), { ok: true, held: true });

		const approvedBefore = platformEmails.length;
		assert.deepEqual(await as(admin, () => m.admin.approveSenderReviewAction(user.newsletterId)), { ok: true, released: 1, older: 1 });
		assert.equal((await loadCampaign(user, latest)).status, "sending");
		const drafted = await loadCampaign(user, older);
		assert.deepEqual([drafted.status, drafted.pauseCode, drafted.pauseReason, drafted.scheduledAt, drafted.heldAt], ["draft", undefined, undefined, undefined, undefined]);
		const [approved] = emailsTo("latest-sender@example.com", approvedBefore);
		assert.match(
			approved.text,
			/sends as usual now, and “Next week” is on the way\. An older issue that waited, “This week”, is back in your drafts, so you can check it before sending\./
		);
		assert.equal(await m.holds.findSendingHolds(await loadAccount(user), await loadNewsletter(user)), null, "nothing waits anymore");
	});

	test("approving a rejected newsletter undoes it: its latest kept issue goes on, an older one that had started stays paused, and its owner hears of it", async () => {
		const { user, started, held } = await rejectWithIssues("undone-sender@example.com");
		const approvedBefore = platformEmails.length;
		assert.deepEqual(await as(admin, () => m.admin.approveSenderReviewAction(user.newsletterId)), { ok: true, released: 1, older: 1 });
		const sending = await loadCampaign(user, held);
		assert.deepEqual([sending.status, sending.pauseCode ?? null], ["sending", null]);
		const waiting = await loadCampaign(user, started);
		assert.deepEqual(
			[waiting.status, waiting.pauseCode ?? null, waiting.pauseReason],
			["paused", null, "a later issue went out when its newsletter was approved"],
			"its owner resumes it, or not"
		);
		const review = await loadReview(user);
		assert.deepEqual([review.status, review.decidedBy, review.note], ["approved", "admin@example.com", undefined]);
		const [approved] = emailsTo("undone-sender@example.com", approvedBefore);
		assert.equal(approved.subject, "[MailCheap] Your newsletter is approved");
		assert.match(approved.text, /sends as usual now, and “This week” is on the way\. “Half sent” had started going out: it stays paused until you resume it\./);
		const { notifications } = await as(user, () => m.notifications.getNotifications());
		assert.ok(notifications.some(({ title }) => title === "Your newsletter is approved"), "the bell says so");
		assert.equal(await m.holds.findSendingHolds(await loadAccount(user), await loadNewsletter(user)), null, "nothing waits anymore");
		assert.deepEqual(await as(admin, () => m.admin.approveSenderReviewAction(user.newsletterId)), { error: "Nothing waits for a review here" });
	});

	test("a review's hold leaves billing alone; rejecting with a block pauses it like any block, and only the unblock bills it again", async () => {
		const { user } = await hold("billed-rejected@example.com");
		const sub = `/v1/subscriptions/sub_${user.accountId}`;
		const pauseChanges = () => billingPauseRequests.filter(({ method, path }) => method === "POST" && path === sub).map(({ body }) => [...body.keys()].join(","));
		assert.deepEqual([pauseChanges(), (await loadAccount(user)).billingPausedAt], [[], undefined], "a newsletter in review is billed as usual");

		const rejectedBefore = platformEmails.length;
		assert.deepEqual(await as(admin, () => m.admin.rejectSenderReviewAction(user.newsletterId, { block: true })), { ok: true });
		const blocked = await loadAccount(user);
		assert.deepEqual([blocked.status, Boolean(blocked.billingPausedAt), pauseChanges()], ["paused", true, ["pause_collection[behavior]"]]);
		const blockedEmail = emailsTo(user.email, rejectedBefore).find(({ subject }) => subject === "[MailCheap] Account blocked");
		const planEnds = m.format.formatDate(m.accountState.getBlockedPlanEnd(blocked.billingPausedAt));
		assert.ok(blockedEmail.text.includes(`Your plan isn't billed while it's blocked, and ends on ${planEnds} if it's still blocked then.`), blockedEmail.text);

		const approvedBefore = platformEmails.length;
		assert.deepEqual(await as(admin, () => m.admin.approveSenderReviewAction(user.newsletterId)), { ok: true, released: 0, isAccountBlocked: true });
		const approved = await loadAccount(user);
		assert.deepEqual([approved.status, Boolean(approved.billingPausedAt), pauseChanges().length], ["paused", true, 1], "approving neither unblocks nor bills");
		const [approvedEmail] = emailsTo(user.email, approvedBefore);
		assert.ok(
			approvedEmail.text.includes(`can send as soon as your account is unblocked. Your plan isn't billed until then, and ends on ${planEnds} if it's still blocked then.`),
			approvedEmail.text
		);

		assert.equal((await as(admin, () => m.admin.unblockAccountAction(String(user.accountId)))).ok, true);
		const unblocked = await loadAccount(user);
		assert.deepEqual([unblocked.status, unblocked.billingPausedAt ?? null, pauseChanges().at(-1)], ["active", null, "pause_collection"]);
	});

	test("the admin page knows when rejecting would leave the account nothing that can send", async () => {
		const { user } = await hold("last-sender@example.com");
		const isLastSender = async () => (await m.adminStats.getNewsletterForAdmin(user.newsletterId)).isLastSender;
		assert.equal(await isLastSender(), true);
		const url = await as(user, () => catchRedirect(m.newsletters.saveNewsletter(null, form({ name: "Second", slug: "last-sender-second", postalAddress: "1 Main St" }))));
		assert.equal(await isLastSender(), false, "another newsletter can send");
		await m.Newsletter.updateOne({ accountId: user.accountId, _id: url.split("/").at(-1) }, { $set: { "senderReview.status": "rejected" } });
		assert.equal(await isLastSender(), true, "a rejected one can't");
	});

	test("an admin can reject a newsletter that already passed: what's going out stops, its next issues wait, and its owner hears of it", async () => {
		standIn({ status: "clear", contacts: 2, summary: "A ceramics studio's newsletter.", reasons: [], details: {} });
		const user = await customer("passed-rejected@example.com");
		const id = await draft(user);
		assert.deepEqual(await as(user, () => m.campaigns.sendCampaign(id, {})), { ok: true });
		assert.deepEqual([(await loadReview(user)).status, (await loadCampaign(user, id)).status], ["clear", "sending"]);
		const page = renderToStaticMarkup(await as(admin, () => m.adminPage({ params: Promise.resolve({ id: user.newsletterId }) })));
		assert.match(page, />Revoke approval</);
		assert.match(page, />Reject</);

		const rejectedBefore = platformEmails.length;
		const note = "Your list came from another newsletter";
		assert.deepEqual(await as(admin, () => m.admin.rejectSenderReviewAction(user.newsletterId, { note })), { ok: true });
		const stopped = await loadCampaign(user, id);
		assert.deepEqual([stopped.status, stopped.pauseCode, stopped.pauseReason], ["paused", "sender_rejected", `This newsletter can't send for now: ${note}`]);
		assert.equal((await loadReview(user)).status, "rejected");
		const toOwner = emailsTo("passed-rejected@example.com", rejectedBefore);
		assert.deepEqual(toOwner.map(({ subject }) => subject), ["[MailCheap] Your newsletter can't send for now"]);
		const next = await draft(user, "Next week");
		assert.deepEqual(await as(user, () => m.campaigns.sendCampaign(next, {})), { ok: true, held: true }, "nor do its next issues");
		assert.deepEqual(await as(admin, () => m.admin.rejectSenderReviewAction(user.newsletterId, {})), { error: "Nothing waits for a review here" }, "once");
	});

	test("revoking an approval sends it back to review: what's going out pauses, its owner hears of it, and approving sends it on", async () => {
		m.siteExtensions.reviewerAside = null;
		const { user, id } = await hold("revoked-sender@example.com");
		assert.deepEqual(await as(admin, () => m.admin.approveSenderReviewAction(user.newsletterId)), { ok: true, released: 1 });
		assert.equal((await loadCampaign(user, id)).status, "sending");

		const revokedBefore = platformEmails.length;
		assert.deepEqual(await as(admin, () => m.admin.revokeSenderApprovalAction(user.newsletterId)), { ok: true, paused: 1 });
		const review = await loadReview(user);
		assert.deepEqual([review.status, review.revokedBy, review.decidedAt], ["review", "admin@example.com", undefined]);
		const paused = await loadCampaign(user, id);
		assert.deepEqual([paused.status, paused.pauseCode], ["paused", "sender_review"]);
		const toOwner = emailsTo("revoked-sender@example.com", revokedBefore);
		assert.deepEqual(toOwner.map(({ subject }) => subject), ["[MailCheap] Your newsletter is in review"]);
		assert.match(
			toOwner[0].text,
			/A person at MailCheap takes another look at “revoked-sender news” before its next issues go out\. We typically reply within 24 hours, and its issues wait until then\. What was going out paused where it was, and goes on once it's approved\./
		);
		const page = renderToStaticMarkup(await as(admin, () => m.adminPage({ params: Promise.resolve({ id: user.newsletterId }) })));
		assert.match(page, /<dt[^>]*>Revoked<\/dt><dd[^>]*>admin@example\.com, /);
		assert.match(page, /Approve and send/, "it waits for an admin again");
		assert.deepEqual(await as(admin, () => m.admin.revokeSenderApprovalAction(user.newsletterId)), { error: "It hasn't passed its review" }, "once");

		assert.deepEqual(await as(admin, () => m.admin.approveSenderReviewAction(user.newsletterId)), { ok: true, released: 1 });
		assert.equal((await loadCampaign(user, id)).status, "sending", "it goes on where it was");
	});

	test("approving a rejected newsletter never unblocks its account: its issues wait for the unblock, and the admin page says so", async () => {
		const { user, started, held } = await rejectWithIssues("undone-blocked@example.com", { block: true });
		const rejectedPage = renderToStaticMarkup(await as(admin, () => m.adminPage({ params: Promise.resolve({ id: user.newsletterId }) })));
		assert.ok(rejectedPage.includes("doesn&#x27;t unblock its account"), "the page says so");
		assert.match(rejectedPage, new RegExp(`<a [^>]*href="/admin\\?account=${user.accountId}"[^>]*>Unblock the account</a>`));
		assert.ok(rejectedPage.includes(">Approve<") && !rejectedPage.includes("Ask questions"), "approving is what's left");

		const approvedBefore = platformEmails.length;
		assert.deepEqual(await as(admin, () => m.admin.approveSenderReviewAction(user.newsletterId)), { ok: true, released: 0, isAccountBlocked: true });
		assert.equal((await loadAccount(user)).status, "paused", "still blocked");
		const startedCampaign = await loadCampaign(user, started);
		assert.deepEqual([startedCampaign.status, startedCampaign.pauseCode, startedCampaign.pauseReason], ["paused", "account_blocked", "the account is blocked"]);
		const heldCampaign = await loadCampaign(user, held);
		assert.deepEqual([heldCampaign.status, heldCampaign.pauseCode ?? null, heldCampaign.scheduledAt ?? null], ["draft", null, null]);
		const [approved] = emailsTo("undone-blocked@example.com", approvedBefore);
		assert.match(approved.text, /is approved, and can send as soon as your account is unblocked\./);

		assert.equal((await as(admin, () => m.admin.unblockAccountAction(String(user.accountId)))).ok, true);
		await as(user, () => m.campaigns.resumeCampaign(started));
		assert.equal((await loadCampaign(user, started)).status, "sending", "once unblocked, its owner resumes it");
		assert.deepEqual(await as(user, () => m.campaigns.sendCampaign(held, {})), { ok: true });
	});

	test("a review that couldn't run lets the issue go out, and the admin page shows it", async () => {
		standIn({ status: "error", contacts: 2, reasons: ["The classifier didn't answer"] });
		const user = await customer("unreviewed-sender@example.com");
		const emailsBefore = platformEmails.length;
		const id = await draft(user);
		assert.deepEqual(await as(user, () => m.campaigns.sendCampaign(id, {})), { ok: true });
		assert.equal((await loadCampaign(user, id)).status, "sending");
		assert.equal((await loadReview(user)).status, "error");
		assert.deepEqual(emailsTo("admin@example.com", emailsBefore), [], "it runs again at the next send: nothing waits for the admins");
		const alert = await m.Alert.findOne({ accountId: null, key: "sender-review-failed" }).lean();
		assert.match(alert.occurrences.at(-1).detail, /: The classifier didn't answer\. Its issue went out as usual/);
	});

	// The review's answers in turn: being checked first, then what it found once it could run.
	function checkingThen(...answers) {
		const calls = [];
		m.siteExtensions.senderReview = {
			review: async (args) => {
				calls.push(args);
				return { checkedAt: new Date(), contacts: 2, ...(answers.shift() ?? { status: "clear" }) };
			},
		};
		return calls;
	}
	const runJob = async (job) => (await m.resumeRoute.POST(jsonRequest(job.url, { method: "POST", body: job.body }))).json();
	const checkJobs = (since) => published.slice(since).filter(({ url, body }) => url.endsWith("/api/jobs/resume-send") && body.kind === "sender-check");

	test("a review that can't run yet holds the issue while it's tried again, its card says it's being checked, and it goes on by itself", async () => {
		const calls = checkingThen({ status: "checking" });
		const user = await customer("checking-sender@example.com");
		const emailsBefore = platformEmails.length;
		const publishedBefore = published.length;
		const id = await draft(user);
		assert.deepEqual(await as(user, () => m.campaigns.sendCampaign(id, {})), { ok: true, held: true });
		const campaign = await loadCampaign(user, id);
		assert.deepEqual([campaign.status, campaign.pauseCode], ["paused", "sender_check"]);
		assert.match(campaign.pauseReason, /^Being checked/);
		assert.ok(campaign.heldAt, "when it started waiting, so an approval sends the latest of those held");
		assert.match((await as(user, () => m.campaigns.resumeCampaign(id))).error, /^Being checked/, "it goes on by itself");
		const notice = await m.review.getSenderReviewNotice(await loadAccount(user), await loadNewsletter(user));
		assert.deepEqual([notice.status, notice.campaigns.map(({ id: campaignId }) => campaignId)], ["checking", [id]]);
		assert.deepEqual(emailsTo("checking-sender@example.com", emailsBefore), [], "nothing for its owner to do");
		assert.deepEqual(emailsTo("admin@example.com", emailsBefore), [], "nor for the admins");

		const [job] = checkJobs(publishedBefore);
		assert.ok(job.notBefore * 1000 >= Date.now() + 9 * 60 * 1000, "a few minutes later");
		assert.equal((await runJob(job)).resumed, true);
		assert.equal((await loadCampaign(user, id)).status, "sending");
		assert.equal(calls.length, 2, "read again first");
		assert.equal(await m.review.getSenderReviewNotice(await loadAccount(user), await loadNewsletter(user)), null);
		assert.deepEqual(await runJob(job), { skipped: "not waiting for its check anymore" }, "a job delivered twice does nothing");
	});

	test("automatic retries skip the discarded issue and return an older one to drafts", async () => {
		checkingThen({ status: "checking" }, { status: "checking" });
		const user = await customer("withdraw-check@example.com");
		const before = published.length;
		const older = await draft(user, "Last month");
		await as(user, () => m.campaigns.sendCampaign(older, {}));
		const id = await draft(user);
		await as(user, () => m.campaigns.sendCampaign(id, {}));
		const [earlier, job] = checkJobs(before);
		assert.deepEqual(await as(user, () => m.campaigns.discardCampaign(id)), { ok: true });
		assert.deepEqual(await runJob(job), { skipped: "not waiting for its check anymore" });
		assert.match((await runJob(earlier)).skipped, /later issue was discarded/);
		assert.equal((await loadCampaign(user, older)).status, "draft");
		assert.equal((await loadCampaign(user, id)).status, "canceled");
	});

	test("a send that waited for its check and can't go on after it goes back to its owner, who hears why", async () => {
		checkingThen({ status: "checking" });
		const user = await customer("checked-blocked@example.com");
		const publishedBefore = published.length;
		const id = await draft(user);
		assert.deepEqual(await as(user, () => m.campaigns.sendCampaign(id, {})), { ok: true, held: true });
		await m.Account.updateOne({ _id: user.accountId }, { $set: { status: "paused" } });
		const emailsBefore = platformEmails.length;
		assert.ok((await runJob(checkJobs(publishedBefore)[0])).skipped);
		const campaign = await loadCampaign(user, id);
		assert.deepEqual([campaign.status, campaign.pauseCode], ["draft", undefined], "a draft again");
		const [email] = emailsTo("checked-blocked@example.com", emailsBefore);
		assert.equal(email?.subject, "[MailCheap] Send didn't start");
		assert.match(email.text, /“This week” couldn't go out: .+\. It's a draft again, ready to send once that's sorted\./);
	});

	test("a send to more contacts while its newsletter is being checked waits for its owner to try again", async () => {
		checkingThen({ status: "clear" }, { status: "checking" });
		const user = await customer("checked-more@example.com");
		const id = await draft(user);
		assert.deepEqual(await as(user, () => m.campaigns.sendCampaign(id, {})), { ok: true });
		await m.Campaign.updateOne({ accountId: user.accountId, _id: id }, { $set: { status: "sent" } });
		const publishedBefore = published.length;
		const result = await callApi("POST", `/api/v1/campaigns/${id}/send-more`, { key: user.key, body: { additional: 10 } });
		assert.equal(result.status, 409, JSON.stringify(result.body));
		assert.match(JSON.stringify(result.body), /Being checked/);
		assert.deepEqual(checkJobs(publishedBefore), [], "nothing waits, so nothing is tried again");
	});

	test("the admins see the longest waiting first, sorted before the list is cut, and how many more wait past it", async () => {
		const owner = await signIn("queue-owner@example.com");
		await activate(owner);
		// The oldest of all, stored newest first, so the order they're stored in isn't the one shown.
		await m.Newsletter.create(
			Array.from({ length: 22 }, (_, index) => ({
				accountId: owner.accountId,
				name: `Queued ${index}`,
				slug: `queued-${index}`,
				fromEmail: `hello@queued-${index}.example.com`,
				senderReview: { status: "review", checkedAt: new Date(Date.UTC(2001, 0, 22 - index)) },
			}))
		);
		const attention = await m.adminStats.listAttention();
		assert.deepEqual(
			attention.senderReviews.map(({ name }) => name),
			Array.from({ length: 20 }, (_, index) => `Queued ${21 - index}`),
			"the 20 that waited longest, the longest first"
		);
		assert.ok(attention.moreSenderReviews >= 2, String(attention.moreSenderReviews));
		const markup = renderToStaticMarkup(createElement(m.ListAttention, { attention: serialize(attention), now: Date.now() }));
		assert.ok(markup.includes(`${attention.moreSenderReviews} more newsletters wait for your review, after these`), "the page says how many more");
	});

	test("the admin page shows the review, what MailCheap Cloud adds about who sends it, and the decisions", async () => {
		const { user, id } = await hold("admin-page@example.com");
		m.siteExtensions.getSenderAdminRows = async () => ({
			account: [{ label: "Signed up", items: [{ text: "Two days ago" }] }],
			review: [
				{ label: "Found", items: [{ text: "Nothing it can name", tone: "muted" }, { text: "See the account", link: { href: "/admin", label: "Admin" } }] },
				{ label: "Shop", items: [{ website: "shop.example.com", text: "where it sells" }] },
			],
		});
		const markup = renderToStaticMarkup(await as(admin, () => m.adminPage({ params: Promise.resolve({ id: user.newsletterId }) })));
		for (const text of ["Who sends it", "Waiting for you", HELD.summary, HELD.reasons[0], "Signed up", "Two days ago", "Nothing it can name", "Approve and send", "Ask questions", "Reject"]) {
			assert.ok(markup.includes(text), text);
		}
		assert.match(markup, /See the account <a [^>]*href="\/admin"/);
		assert.match(
			markup,
			/<a href="https:\/\/shop\.example\.com\/" target="_blank" rel="noopener noreferrer"[^>]*>(<[^>]+>)*shop\.example\.com<\/span>(<[^>]+>)*<\/a> · where it sells/,
			"a website opens in a new tab, ahead of what the row says about it"
		);
		assert.ok(!markup.includes("only the review reads this"), "its details stay on the server");
		assert.ok(markup.includes("This week") && markup.includes("Hello") && markup.includes("News"), "the issue itself, not only who and why");
		assert.ok(markup.includes("Goes out if you approve"));
		assert.ok(markup.includes(`/admin/campaigns/${id}`));
		assert.ok(markup.indexOf(HELD.summary) < markup.indexOf("This week") && markup.indexOf("This week") < markup.indexOf("Approve and send"), "the issue sits between what the review found and the decision");
		assert.match(markup, /<iframe(?=[^>]*title="This week")(?=[^>]*sandbox="")[^>]*>/);
		m.siteExtensions.getSenderAdminRows = original.getSenderAdminRows;
		const plain = renderToStaticMarkup(await as(admin, () => m.adminPage({ params: Promise.resolve({ id: user.newsletterId }) })));
		assert.ok(plain.includes(HELD.summary));
	});

	test("a rejected newsletter's page shows the issue an approval would send ahead of the older one", async () => {
		const { user, started, held } = await rejectWithIssues("rejected-issues@example.com");
		const markup = renderToStaticMarkup(await as(admin, () => m.adminPage({ params: Promise.resolve({ id: user.newsletterId }) })));
		const startedCampaign = await loadCampaign(user, started);
		const olderNote = startedCampaign.startedAt ? "Stays paused for its owner if you approve" : "Goes back to drafts if you approve";
		assert.ok(markup.includes("Goes out if you approve"));
		assert.ok(markup.includes(olderNote), olderNote);
		assert.ok(markup.indexOf("This week") < markup.indexOf("Half sent"), "the latest held issue comes first");
		assert.ok(markup.indexOf("Goes out if you approve") < markup.indexOf(olderNote));
		assert.ok(markup.includes(`/admin/campaigns/${held}`) && markup.includes(`/admin/campaigns/${started}`));
	});
});

describe("as an issue is scheduled", () => {
	// A day ahead, on the minute.
	const tomorrow = () => new Date(Math.ceil((Date.now() + 86_400_000) / 60_000) * 60_000);

	// Its scheduled send's job, as its time comes.
	async function runAtItsTime(user, id) {
		const due = new Date();
		await m.Campaign.updateOne({ accountId: user.accountId, _id: id }, { $set: { scheduledAt: due } });
		return m.scheduling.runScheduledSend({ accountId: String(user.accountId), campaignId: id, scheduledAt: due.toISOString() });
	}

	const schedule = (user, id, at = tomorrow()) => as(user, () => m.campaigns.scheduleCampaign(id, { scheduledAt: at.toISOString() }));

	test("who sends it is reviewed then: its owner hears of it at once, Needs a look with its time, and it's held at its time", async () => {
		m.siteExtensions.reviewerAside = null;
		const calls = standIn(HELD);
		const user = await customer("scheduled-held@example.com");
		const id = await draft(user);
		const at = tomorrow();
		const emailsBefore = platformEmails.length;
		assert.deepEqual(await schedule(user, id, at), { ok: true });
		await flushAfter();
		assert.equal(calls.length, 1);
		assert.equal(String(calls[0].campaign._id), id, "it reads the issue scheduled");
		assert.equal((await loadReview(user)).status, "review");
		const scheduled = await loadCampaign(user, id);
		assert.deepEqual([scheduled.status, scheduled.scheduledAt.toISOString()], ["scheduled", at.toISOString()], "the issue keeps its time");

		const toOwner = emailsTo("scheduled-held@example.com", emailsBefore);
		assert.deepEqual(toOwner.map(({ subject }) => subject), ["[MailCheap] Your newsletter is in review"]);
		assert.match(toOwner[0].text, /We typically reply within 24 hours, and “This week” goes out as scheduled once it's approved\./);
		assert.deepEqual(emailsTo("admin@example.com", emailsBefore), [], "Needs a look, not an email");
		const waiting = await m.Alert.findOne({ accountId: null, key: `sender-review:${user.newsletterId}` }).lean();
		assert.ok(waiting.occurrences.at(-1).action.includes(`“This week” is scheduled for ${m.format.formatScheduledTime(at, "UTC")}.`), waiting.occurrences.at(-1).action);

		const heldBefore = platformEmails.length;
		assert.equal((await runAtItsTime(user, id)).held, true);
		const held = await loadCampaign(user, id);
		assert.deepEqual([held.status, held.pauseCode], ["paused", "sender_review"]);
		assert.equal(calls.length, 1, "it isn't reviewed again");
		assert.deepEqual(emailsTo("scheduled-held@example.com", heldBefore), [], "its owner already knows");
		assert.deepEqual(emailsTo("admin@example.com", heldBefore), [], "Needs a look already has it");
	});

	test("approved before its time, it goes out on time", async () => {
		standIn(HELD);
		const user = await customer("scheduled-approved@example.com");
		const id = await draft(user);
		assert.deepEqual(await schedule(user, id), { ok: true });
		await flushAfter();
		assert.deepEqual(await as(admin, () => m.admin.approveSenderReviewAction(user.newsletterId)), { ok: true, released: 0 });
		assert.equal((await loadCampaign(user, id)).status, "scheduled", "it keeps its time");
		assert.equal((await runAtItsTime(user, id)).started, true);
		assert.equal((await loadCampaign(user, id)).status, "sending");
	});

	test("Needs a look's alert of the answers says when its next issue is scheduled", async () => {
		const { user } = await hold("answers-deadline@example.com");
		const next = await draft(user, "Next week");
		const at = tomorrow();
		assert.deepEqual(await schedule(user, next, at), { ok: true });
		await flushAfter();
		assert.equal((await loadCampaign(user, next)).status, "scheduled", "a newsletter already in review holds it at its time");
		assert.deepEqual(await as(admin, () => m.admin.askSenderQuestionsAction(user.newsletterId, ["How did the people on your list sign up?"])), { ok: true });
		const answeredBefore = platformEmails.length;
		assert.deepEqual(await as(user, () => m.newsletters.answerReviewQuestions(user.newsletterId, ["At our shop's checkout"])), { ok: true });
		assert.deepEqual(emailsTo("admin@example.com", answeredBefore), [], "Needs a look, not an email");
		const answered = await m.Alert.findOne({ accountId: null, key: `sender-answered:${user.newsletterId}` }).lean();
		assert.ok(answered.occurrences.at(-1).action.includes(`“Next week” is scheduled for ${m.format.formatScheduledTime(at, "UTC")}.`), answered.occurrences.at(-1).action);
	});

	test("a review that can't run yet keeps nothing and tells no one: its send runs it, as before", async () => {
		const answers = [{ status: "checking" }, { status: "clear" }];
		const calls = [];
		m.siteExtensions.senderReview = {
			review: async (args) => {
				calls.push(args);
				return { checkedAt: new Date(), contacts: 2, ...answers.shift() };
			},
		};
		const user = await customer("scheduled-unchecked@example.com");
		const id = await draft(user);
		const emailsBefore = platformEmails.length;
		assert.deepEqual(await schedule(user, id), { ok: true });
		await flushAfter();
		assert.deepEqual([calls.length, await loadReview(user)], [1, undefined]);
		assert.deepEqual(emailsTo("admin@example.com", emailsBefore), []);
		assert.equal((await runAtItsTime(user, id)).started, true);
		assert.equal(calls.length, 2, "its send ran it");
		assert.equal((await loadReview(user)).status, "clear");
	});

	test("the schedule never waits for the review, nor fails with it", async () => {
		let finish;
		const asked = new Promise((resolve) => {
			m.siteExtensions.senderReview = {
				review: () => {
					resolve();
					return new Promise((done) => {
						finish = done;
					});
				},
			};
		});
		const user = await customer("scheduled-slow@example.com");
		const id = await draft(user);
		assert.deepEqual(await schedule(user, id), { ok: true });
		await asked;
		assert.equal((await loadCampaign(user, id)).status, "scheduled", "scheduled while the review still runs");
		finish(null);
		await flushAfter();

		m.siteExtensions.senderReview = {
			review: async () => {
				throw new Error("The classifier is down");
			},
		};
		const next = await draft(user, "Next week");
		assert.deepEqual(await schedule(user, next), { ok: true });
		await flushAfter();
		assert.equal((await loadCampaign(user, next)).status, "scheduled");
		assert.equal(await loadReview(user), undefined);
	});

	test("scheduled again for the same time, it goes out once: the other deliveries wait, then find it gone out", async () => {
		const calls = standIn({ status: "clear", contacts: 2, details: {} });
		const user = await customer("scheduled-thrice@example.com");
		const id = await draft(user);
		const at = tomorrow();
		const publishedBefore = published.length;
		for (let times = 0; times < 3; times += 1) {
			assert.deepEqual(await schedule(user, id, at), { ok: true });
			await flushAfter();
		}
		const jobs = published.slice(publishedBefore).filter(({ url, body }) => url.endsWith("/api/jobs/send-scheduled") && body.campaignId === id);
		assert.equal(jobs.length, 3, "a job each time");
		assert.equal(calls.filter(({ stored }) => !stored).length, 1, "reviewed once");

		const due = new Date();
		await m.Campaign.updateOne({ accountId: user.accountId, _id: id }, { $set: { scheduledAt: due } });
		const deliver = async (job) => {
			const response = await m.scheduledRoute.POST(jsonRequest(job.url, { method: "POST", body: { ...job.body, scheduledAt: due.toISOString() } }));
			return [response.status, await response.json()];
		};
		const outcomes = await Promise.all(jobs.map(deliver));
		assert.equal(outcomes.filter(([status, body]) => status === 200 && body.started).length, 1, "one delivery starts it");
		assert.deepEqual(
			outcomes.filter(([status]) => status !== 200),
			[
				[503, { busy: "another delivery is starting it" }],
				[503, { busy: "another delivery is starting it" }],
			],
			"QStash tries the others again"
		);
		const sending = await loadCampaign(user, id);
		assert.deepEqual([sending.status, sending.scheduleClaimedAt], ["sending", undefined], "the claim is given back");
		for (const job of jobs) assert.deepEqual(await deliver(job), [200, { skipped: "not scheduled for this time anymore" }]);
	});

	test("a delivery never sends an issue unscheduled or moved after it started, nor reviews one unscheduled before its review ran", async () => {
		const calls = standIn(HELD);
		const user = await customer("unscheduled-meanwhile@example.com");
		const id = await draft(user);
		const at = tomorrow();
		assert.deepEqual(await schedule(user, id, at), { ok: true });
		await flushAfter();
		assert.deepEqual(await as(user, () => m.campaigns.unscheduleCampaign(id)), { ok: true });
		const job = { accountId: String(user.accountId), campaignId: id, scheduledAt: at };
		await assert.rejects(m.sending.queueCampaign(job), { code: "conflict" });
		assert.equal((await loadCampaign(user, id)).status, "draft", "it stays a draft");

		assert.deepEqual(await schedule(user, id, new Date(at.getTime() + 3_600_000)), { ok: true });
		await flushAfter();
		await assert.rejects(m.sending.queueCampaign(job), { code: "conflict" }, "an earlier time's delivery");
		assert.equal((await loadCampaign(user, id)).status, "scheduled");

		const other = await customer("unscheduled-first@example.com");
		const unscheduled = await draft(other);
		const asked = calls.length;
		const result = await m.review.reviewScheduled({ account: await loadAccount(other), campaign: await loadCampaign(other, unscheduled), newsletter: await loadNewsletter(other) });
		assert.deepEqual([result, calls.length, await loadReview(other)], [null, asked, undefined], "its send reviews it, if it's ever sent");
	});
});

describe("when reviews and decisions cross", () => {
	// A review that answers when the test says, each run in turn.
	function heldOpen() {
		const pending = [];
		m.siteExtensions.senderReview = { review: (args) => new Promise((resolve) => pending.push({ args, resolve })), reread: async () => null };
		return pending;
	}

	async function until(count, pending) {
		while (pending.length < count) await new Promise((resolve) => setImmediate(resolve));
		assert.equal(pending.length, count);
	}

	const runReview = async (user, id) =>
		m.review.ensureSenderReview({
			account: await loadAccount(user),
			campaign: await loadCampaign(user, id),
			newsletter: await loadNewsletter(user),
			heldStatuses: ["draft", "scheduled"],
		});

	test("two reviews at once, like a scheduled send delivered twice: the slower can't turn its questions into clear, and its issue waits", async () => {
		const user = await customer("two-at-once@example.com");
		const id = await draft(user);
		await m.Campaign.updateOne({ accountId: user.accountId, _id: id }, { $set: { status: "scheduled", scheduledAt: new Date() } });
		await flushAfter();
		const pending = heldOpen();
		const runs = [runReview(user, id), runReview(user, id)];
		await until(2, pending);
		assert.deepEqual(
			pending.map(({ args }) => args.stored),
			[null, null],
			"both read it before either kept anything"
		);

		const emailsBefore = platformEmails.length;
		// Whichever reached the review first is unsure of its list, asks its owner and holds the issue; the other is clear, later.
		pending[0].resolve({ checkedAt: new Date(), ...HELD, ask: ["How did the people on your list sign up?"] });
		assert.deepEqual(await Promise.race(runs), { held: true });
		pending[1].resolve({ checkedAt: new Date(), status: "clear", contacts: 2, details: {} });
		const settled = await Promise.allSettled(runs);
		assert.deepEqual(settled.find(({ status }) => status === "fulfilled"), { status: "fulfilled", value: { held: true } });
		assert.equal(settled.find(({ status }) => status === "rejected")?.reason?.code, "conflict", "the slower finds the issue already held");

		const review = await loadReview(user);
		assert.deepEqual([review.status, review.questions.map(({ text }) => text)], ["questions", ["How did the people on your list sign up?"]]);
		const held = await loadCampaign(user, id);
		assert.deepEqual([held.status, held.pauseCode], ["paused", "sender_review"]);
		assert.deepEqual(
			emailsTo("two-at-once@example.com", emailsBefore).map(({ subject }) => subject),
			["[MailCheap] A few questions about your newsletter"],
			"its owner hears of it once"
		);
		assert.equal((await m.review.getSenderReviewNotice(await loadAccount(user), await loadNewsletter(user))).status, "questions", "they can answer");
	});

	test("a review that finishes after an admin's decision keeps nothing, and its issue does what the admin decided", async () => {
		const user = await customer("decided-meanwhile@example.com");
		await m.Newsletter.updateOne(
			{ accountId: user.accountId, _id: user.newsletterId },
			{ $set: { senderReview: { status: "clear", checkedAt: new Date(Date.now() - 86_400_000), contacts: 2 } } }
		);
		const id = await draft(user);
		await flushAfter();
		const pending = heldOpen();
		const run = runReview(user, id);
		await until(1, pending);
		assert.deepEqual(await as(admin, () => m.admin.rejectSenderReviewAction(user.newsletterId, { note: "Not this time" })), { ok: true });
		pending[0].resolve({ checkedAt: new Date(), status: "clear", contacts: 2, details: {} });
		assert.deepEqual(await run, { held: true });
		assert.equal((await loadReview(user)).status, "rejected");
		assert.equal((await loadCampaign(user, id)).pauseCode, "sender_rejected");
	});

	test("what the review makes of the answers is kept only while they still wait for an admin", async () => {
		const { user } = await hold("reread-meanwhile@example.com");
		assert.deepEqual(await as(admin, () => m.admin.askSenderQuestionsAction(user.newsletterId, ["How did the people on your list sign up?"])), { ok: true });
		let finish;
		const reading = new Promise((resolve) => {
			m.siteExtensions.senderReview.reread = () => {
				resolve();
				return new Promise((done) => {
					finish = done;
				});
			};
		});
		const answering = as(user, () => m.newsletters.answerReviewQuestions(user.newsletterId, ["At our shop's checkout"]));
		await reading;
		assert.deepEqual(await as(admin, () => m.admin.rejectSenderReviewAction(user.newsletterId, { note: "Not this time" })), { ok: true });
		finish({ details: { afterAnswers: { said: "too late" } }, note: "The check now reads it as clean" });
		assert.deepEqual(await answering, { ok: true });
		const review = await loadReview(user);
		assert.deepEqual([review.status, review.details.afterAnswers], ["rejected", undefined]);
	});

	test("an issue still held for a review that passed is approved and sent from its admin page", async () => {
		standIn(null);
		const user = await customer("stranded@example.com");
		const id = await draft(user);
		await m.Newsletter.updateOne({ accountId: user.accountId, _id: user.newsletterId }, { $set: { senderReview: { status: "clear", checkedAt: new Date(), contacts: 2 } } });
		const page = async () => renderToStaticMarkup(await as(admin, () => m.adminPage({ params: Promise.resolve({ id: user.newsletterId }) })));
		assert.doesNotMatch(await page(), /Approve and send/, "nothing to approve while nothing waits");
		assert.deepEqual(await as(admin, () => m.admin.approveSenderReviewAction(user.newsletterId)), { error: "Nothing waits for a review here" });

		await m.Campaign.updateOne(
			{ accountId: user.accountId, _id: id },
			{ $set: { status: "paused", pauseCode: "sender_review", pauseReason: "In review", heldAt: new Date() } }
		);
		const stuck = await page();
		for (const text of ["Approve and send", "Goes out if you approve", ">Revoke approval<", ">Reject<"]) assert.ok(stuck.includes(text), text);
		assert.deepEqual(await as(admin, () => m.admin.approveSenderReviewAction(user.newsletterId)), { ok: true, released: 1 });
		assert.equal((await loadCampaign(user, id)).status, "sending");
		assert.equal((await loadReview(user)).status, "approved");
	});
});
