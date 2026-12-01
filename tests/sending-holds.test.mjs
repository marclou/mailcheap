import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { activate, addAuthor, as, catchRedirect, form, signIn, startTestApp } from "./helpers/app.mjs";

// What keeps a newsletter's issues waiting on someone else, as its owner sees it (lib/sending-holds.js): one card on the
// overview, the campaigns page and a held issue's own page, for the review of who sends it, the content check and the
// email provider, with the chat beside it.
let app;
let m;
let original;

before(async () => {
	app = await startTestApp();
	m = {
		newsletters: await import("../app/(app)/newsletters/actions.js"),
		campaigns: await import("../app/(app)/campaigns/actions.js"),
		overviewPage: (await import("../app/(app)/(overview)/page.js")).default,
		campaignsPage: (await import("../app/(app)/campaigns/(list)/page.js")).default,
		campaignPage: (await import("../app/(app)/campaigns/[id]/page.js")).default,
		holds: await import("../lib/sending-holds.js"),
		siteExtensions: (await import("@/lib/site-extensions")).siteExtensions,
		TooltipProvider: (await import("../components/ui/tooltip.jsx")).TooltipProvider,
		Account: (await import("../models/Account.js")).default,
		Campaign: (await import("../models/Campaign.js")).default,
		Newsletter: (await import("../models/Newsletter.js")).default,
	};
	original = { reviewerAside: m.siteExtensions.reviewerAside, supportChatPath: m.siteExtensions.supportChatPath };
	Object.assign(m.siteExtensions, { reviewerAside: null, supportChatPath: "/account?chat=open" });
});

after(async () => {
	Object.assign(m.siteExtensions, original);
	await app?.stop();
});

async function customer(email) {
	const user = await signIn(email);
	await activate(user);
	const slug = email.split("@")[0];
	const url = await as(user, () =>
		catchRedirect(
			m.newsletters.saveNewsletter(null, form({ name: "Field notes", slug, fromEmail: `hello@${slug}.mailcheapmail.com`, postalAddress: "1 Main St, Lyon" }))
		)
	);
	user.newsletterId = url.split("/").at(-1);
	await addAuthor(user);
	return user;
}

async function heldIssue(user, subject, pauseCode, pauseReason = "The reason it keeps") {
	const url = await as(user, () => catchRedirect(m.campaigns.createCampaign(user.newsletterId)));
	const id = url.split("/").at(-1);
	await as(user, () => m.campaigns.saveCampaign(id, { subject, previewText: "News", body: "<p>Hello</p>" }));
	await m.Campaign.updateOne({ accountId: user.accountId, _id: id }, { $set: { status: "paused", pauseCode, pauseReason } });
	return id;
}

const render = (element) => renderToStaticMarkup(createElement(m.TooltipProvider, null, element));
const pages = (user) => ({
	overview: async () => render(await as(user, () => m.overviewPage({ searchParams: Promise.resolve({}) }))),
	campaigns: async () => render(await as(user, () => m.campaignsPage())),
	issue: async (id) => render(await as(user, () => m.campaignPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }))),
});
const load = async (user) => [await m.Account.findById(user.accountId).lean(), await m.Newsletter.findOne({ accountId: user.accountId, _id: user.newsletterId }).lean()];

test("with nothing waiting, no card", async () => {
	const user = await customer("nothing-held@example.com");
	await heldIssue(user, "Paused by its owner", null);
	assert.equal(await m.holds.findSendingHolds(...(await load(user))), null);
	assert.doesNotMatch(await pages(user).campaigns(), /in review|under review|Chat with us/i);
});

test("issues the content check or the email provider hold get a card on the overview and the campaigns page", async () => {
	const user = await customer("issues-held@example.com");
	const first = await heldIssue(user, "Spring glazes", "content_review");
	const second = await heldIssue(user, "Autumn kilns", "content_review");
	const stopped = await heldIssue(user, "Winter sale", "provider_hold");
	const bounced = await heldIssue(user, "Too many bounces", "high_rates");

	const holds = await m.holds.findSendingHolds(...(await load(user)));
	assert.equal(holds.sender, null);
	assert.deepEqual(
		holds.issues.map(({ kind, title, count, campaigns }) => ({ kind, title, count, ids: campaigns.map(({ id }) => id) })),
		[
			{ kind: "review", title: undefined, count: 2, ids: [second, first] },
			{ kind: "provider", title: "Sending from issues-held.mailcheapmail.com is under review", count: 1, ids: [stopped] },
		]
	);

	for (const html of [await pages(user).overview(), await pages(user).campaigns()]) {
		assert.match(html, /2 issues are in review/);
		assert.match(html, /A person at MailCheap checks them before they go out, and we typically\s+reply within 24 hours\./);
		assert.match(html, /href="\/help\/sending#content-check"/);
		assert.match(html, new RegExp(`Waiting: </span><a href="/campaigns/${second}"[^>]*>Autumn kilns</a>, <a href="/campaigns/${first}"`));
		assert.match(html, /Sending from issues-held\.mailcheapmail\.com is under review/);
		assert.match(html, /Sending goes on by itself once it(&#x27;|')s done, and you(&#x27;|')ll get an email\./);
		assert.equal(html.match(/>Chat with us</g)?.length, 2, "each card has the chat");
		const waiting = [...html.matchAll(/Waiting: <\/span>([\s\S]*?)<\/p>/g)].map(([, links]) => links).join(" ");
		assert.ok([first, second, stopped].every((id) => waiting.includes(id)), waiting);
		assert.ok(!waiting.includes(bounced), "a pause of its own isn't a hold");
	}
});

test("a held issue's own page shows its card in place of its pause reason, and any other pause says why it paused", async () => {
	const user = await customer("issue-page@example.com");
	const inReview = await heldIssue(user, "Spring glazes", "content_review");
	const stopped = await heldIssue(user, "Winter sale", "provider_hold");
	const bounced = await heldIssue(user, "Too many bounces", "high_rates", "Too many emails bounced");
	const [account, newsletter] = await load(user);
	const campaign = (id) => m.Campaign.findOne({ accountId: user.accountId, _id: id }).lean();
	assert.deepEqual(await m.holds.findCampaignHold(account, newsletter, await campaign(inReview)), { sender: null, issues: [{ kind: "review" }] });
	assert.equal(await m.holds.findCampaignHold(account, newsletter, await campaign(bounced)), null);

	const review = await pages(user).issue(inReview);
	assert.match(review, /This issue is in review/);
	assert.match(review, /A person at MailCheap checks it before it goes out/);
	assert.doesNotMatch(review, /The reason it keeps|Waiting: /);
	const provider = await pages(user).issue(stopped);
	assert.match(provider, /Sending from issue-page\.mailcheapmail\.com is under review/);
	assert.match(provider, />Chat with us</);
	assert.match(await pages(user).issue(bounced), /Paused: Too many emails bounced/);
});

test("a send a check during it holds, and an account whose sends wait, get a card that says who looks and when we reply, never why", async () => {
	const user = await customer("checked-held@example.com");
	const checked = await heldIssue(user, "Spring glazes", "send_review", "In review: a person at MailCheap takes a look before the rest goes out.");
	for (const html of [await pages(user).overview(), await pages(user).campaigns()]) {
		assert.match(html, /An issue is in review/);
		assert.match(html, /A person at MailCheap takes a look before the rest goes out, and we typically\s+reply within 24 hours\./);
		assert.match(html, /href="\/help\/sending#in-review"/);
		assert.match(html, new RegExp(`Waiting: </span><a href="/campaigns/${checked}"`));
	}
	const page = await pages(user).issue(checked);
	assert.match(page, /This issue is in review/);
	assert.match(page, /takes a look before the rest goes out/);
	assert.doesNotMatch(page, /Paused: /);

	await m.Account.updateOne({ _id: user.accountId }, { $set: { sendingHold: { at: new Date(), reason: "Only the admins read this" } } });
	const waiting = await heldIssue(user, "Autumn kilns", "account_review", "In review: a person at MailCheap takes a look before your next emails go out.");
	for (const html of [await pages(user).overview(), await pages(user).campaigns(), await pages(user).issue(waiting)]) {
		assert.match(html, /Your sending is in review/);
		assert.match(html, /A person at MailCheap takes a look before your next emails go out, and we typically\s+reply within 24 hours\./);
		assert.match(html, /Welcome and confirmation\s+emails keep going out\./);
		assert.doesNotMatch(html, /Only the admins read this/);
	}
});

test("a newsletter in review shows the same card on all three pages, an issue's own page listing the others that wait", async () => {
	const user = await customer("sender-held@example.com");
	await m.Newsletter.updateOne({ accountId: user.accountId, _id: user.newsletterId }, { $set: { senderReview: { status: "review", checkedAt: new Date() } } });
	const first = await heldIssue(user, "Spring glazes", "sender_review");
	const second = await heldIssue(user, "Autumn kilns", "sender_review");

	for (const html of [await pages(user).overview(), await pages(user).campaigns()]) {
		assert.match(html, /“Field notes” is in review/);
		assert.match(html, /<a [^>]*href="\/help\/sending#review-why"[^>]*>Learn why<\/a>/);
		assert.match(html, new RegExp(`href="/campaigns/${first}"`));
		assert.match(html, new RegExp(`href="/campaigns/${second}"`));
	}
	const page = await pages(user).issue(first);
	assert.match(page, /“Field notes” is in review/);
	assert.match(page, new RegExp(`Waiting: </span><a href="/campaigns/${second}"`), "the others that wait");
	assert.doesNotMatch(page, new RegExp(`<a href="/campaigns/${first}"`), "not the one it's on");
	assert.doesNotMatch(page, /The reason it keeps/);
});
