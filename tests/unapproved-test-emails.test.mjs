import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { ERROR_CODES } from "../lib/account-state.js";
import {
	FREE_TEST_CAP_MESSAGE,
	PAID_TEST_CAP_MESSAGE,
	TEST_CONTENT_REFUSED_MESSAGE,
	TESTS_PER_FREE_ACCOUNT_PER_DAY,
	TESTS_PER_PAID_ACCOUNT_PER_DAY,
	UNAPPROVED_TEST_RECIPIENT_MESSAGE,
} from "../lib/test-email-rules.js";
import { activate, addAuthor, as, callApi, catchRedirect, form, mockOpenAI, platformEmails, signIn, startTestApp } from "./helpers/app.mjs";
import { state as ses, sent as sesEmails } from "./stubs/ses.mjs";

// Test emails: content-checked for every account; owner-only until a sender is approved; capped at
// TESTS_PER_FREE_ACCOUNT_PER_DAY without a plan and TESTS_PER_PAID_ACCOUNT_PER_DAY with one
// (lib/test-recipients.js, lib/test-send-review.js).
describe("test email guards", () => {
	let app;
	let m;
	let answer = "clean";

	function answerOpenAI({ path }) {
		if (path === "/moderations") return { model: "omni-moderation-latest", results: [{ category_scores: { sexual: 0.01, hate: 0.01 } }] };
		const body =
			answer === "phishing"
				? { verdict: "violation", categories: ["phishing"], reasons: ["Asks readers to log in on a fake page"], confidence: 0.97, tips: [] }
				: { verdict: "clean", categories: [], reasons: [], confidence: 0.93, tips: [] };
		return { model: "gpt-6-luna", status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(body) }] }] };
	}

	before(async () => {
		app = await startTestApp({ OPENAI_MODERATION_API_KEY: "sk-test-moderation", SENDER_REVIEW: "" });
		mockOpenAI(answerOpenAI);
		m = {
			newsletters: await import("../app/(app)/newsletters/actions.js"),
			campaigns: await import("../app/(app)/campaigns/actions.js"),
			apiKeys: await import("../app/(app)/api-keys/actions.js"),
			team: await import("../app/(app)/newsletters/team/actions.js"),
			join: await import("../app/join/actions.js"),
			siteExtensions: (await import("@/lib/site-extensions")).siteExtensions,
			Account: (await import("../models/Account.js")).default,
			Newsletter: (await import("../models/Newsletter.js")).default,
		};
		m.siteExtensions.senderReview = {
			isEnabled: async () => true,
			review: async () => null,
		};
	});

	after(() => app?.stop());

	async function customer(email, { withPlan = true } = {}) {
		const user = await signIn(email);
		if (withPlan) await activate(user);
		const slug = email.split("@")[0];
		user.newsletterId = (
			await as(user, () =>
				catchRedirect(
					m.newsletters.saveNewsletter(null, form({ name: `${slug} news`, slug, fromEmail: `hello@${slug}.mailcheapmail.com`, postalAddress: "1 Main St, Paris" }))
				)
			)
		)
			.split("/")
			.at(-1);
		await addAuthor(user);
		if (withPlan) user.key = (await as(user, () => m.apiKeys.createApiKey(null, form({ name: "Agent", level: "full" })))).key;
		return user;
	}

	async function approve(user) {
		await m.Newsletter.updateOne(
			{ accountId: user.accountId, _id: user.newsletterId },
			{ $set: { senderReview: { status: "approved", checkedAt: new Date(), decidedAt: new Date(), decidedBy: "admin@example.com" } } }
		);
	}

	async function draft(user, values = {}) {
		const id = (await as(user, () => catchRedirect(m.campaigns.createCampaign(user.newsletterId)))).split("/").at(-1);
		const { revision } = await as(user, () => m.campaigns.loadDraft(id));
		const saved = await as(user, () =>
			m.campaigns.saveCampaign(id, { subject: "Hello", previewText: "News", body: "<p>Hi</p>", ...values, revision })
		);
		assert.equal(saved.ok, true, JSON.stringify(saved));
		return id;
	}

	async function sendTest(user, values, id) {
		const before = sesEmails.length;
		const result = await as(user, () => m.campaigns.sendTestCampaign(id, values));
		return { result, emails: sesEmails.slice(before) };
	}

	test("until approved, refuses an address that isn't the owner's, and lets the owner's through", async () => {
		answer = "clean";
		const user = await customer("unapproved-owner@example.com");
		const id = await draft(user);
		const before = sesEmails.length;
		assert.deepEqual(await as(user, () => m.campaigns.sendTestCampaign(id, { to: ["stranger@example.org"] })), {
			error: UNAPPROVED_TEST_RECIPIENT_MESSAGE,
		});
		assert.equal(sesEmails.length, before);
		const own = await sendTest(user, { to: ["unapproved-owner@example.com"] }, id);
		assert.deepEqual([own.result, own.emails.map(({ to }) => to)], [{ ok: true }, ["unapproved-owner@example.com"]]);
		const api = await callApi("POST", `/api/v1/campaigns/${id}/test`, { key: user.key, body: { to: ["other@example.org"] } });
		assert.deepEqual([api.status, api.body.error], [403, { code: "forbidden", message: UNAPPROVED_TEST_RECIPIENT_MESSAGE }]);
	});

	test("a team member's address is allowed, and content the check would hold never goes out, even once approved", async () => {
		answer = "clean";
		const owner = await customer("unapproved-team@example.com");
		const id = await draft(owner);
		const member = await signIn("teammate-unapproved@example.com");
		const invited = await as(owner, () =>
			m.team.inviteTeamMember(null, form({ newsletterId: owner.newsletterId, name: "Teammate", email: member.email, role: "member" }))
		);
		assert.equal(invited.ok, true, JSON.stringify(invited));
		const token = /\/join\/([A-Za-z0-9_-]{43})/.exec(platformEmails.findLast(({ to }) => to.includes(member.email)).text)[1];
		assert.equal(await as(member, () => catchRedirect(m.join.joinTeam(null, form({ token })))), "/");
		assert.deepEqual((await sendTest(owner, { to: ["teammate-unapproved@example.com"] }, id)).result, { ok: true });

		answer = "phishing";
		const bait = await draft(owner, { subject: "Studio Profile Update 2026", body: "<p>Log in to keep your Studio profile.</p>" });
		const before = sesEmails.length;
		assert.deepEqual(await as(owner, () => m.campaigns.sendTestCampaign(bait, { to: ["unapproved-team@example.com"] })), {
			error: TEST_CONTENT_REFUSED_MESSAGE,
		});
		assert.equal(sesEmails.length, before);

		await approve(owner);
		assert.deepEqual(await as(owner, () => m.campaigns.sendTestCampaign(bait, { to: ["friend@example.org"] })), {
			error: TEST_CONTENT_REFUSED_MESSAGE,
		}, "approved accounts are content-checked too");
		assert.equal(sesEmails.length, before);
		answer = "clean";
	});

	test("a free account is capped at 5 a day across newsletter changes, and a paid account at 50", async () => {
		answer = "clean";
		const free = await customer("free-cap@example.com", { withPlan: false });
		const first = await draft(free);
		for (let index = 0; index < TESTS_PER_FREE_ACCOUNT_PER_DAY; index++) {
			assert.deepEqual((await sendTest(free, { to: ["free-cap@example.com"] }, first)).result, { ok: true }, `free ${index}`);
		}
		assert.deepEqual(await as(free, () => m.campaigns.sendTestCampaign(first, { to: ["free-cap@example.com"] })), {
			error: FREE_TEST_CAP_MESSAGE,
			code: ERROR_CODES.subscriptionRequired,
		});

		await m.Newsletter.updateOne({ accountId: free.accountId, _id: free.newsletterId }, { $set: { name: "Renamed", fromName: "TT Tick" } });
		assert.deepEqual(
			(await sendTest(free, { to: ["free-cap@example.com"] }, first)).result,
			{ error: FREE_TEST_CAP_MESSAGE, code: ERROR_CODES.subscriptionRequired },
			"renaming doesn't reset it"
		);

		const paid = await customer("paid-cap@example.com");
		await approve(paid);
		const paidId = await draft(paid);
		assert.deepEqual((await sendTest(paid, { to: ["paid-cap@example.com"] }, paidId)).result, { ok: true }, "a plan gets more than five");
		// Fill the paid daily bucket without 50 real sends (the dashboard also caps tests at 30 an hour).
		const { isRateLimited } = await import("../lib/rate-limit.js");
		const paidBucket = { name: "paid-account-test-emails", limit: TESTS_PER_PAID_ACCOUNT_PER_DAY, window: "1 d", key: String(paid.accountId) };
		for (let index = 1; index < TESTS_PER_PAID_ACCOUNT_PER_DAY; index++) assert.equal(await isRateLimited(paidBucket), false, `fill ${index}`);
		assert.deepEqual((await sendTest(paid, { to: ["paid-cap@example.com"] }, paidId)).result, { error: PAID_TEST_CAP_MESSAGE });
	});

	test("a sender already rejected refuses the test", async () => {
		answer = "clean";
		const user = await customer("unapproved-rejected@example.com");
		await m.Newsletter.updateOne(
			{ accountId: user.accountId, _id: user.newsletterId },
			{ $set: { senderReview: { status: "rejected", checkedAt: new Date(), note: "Not this time" } } }
		);
		const id = await draft(user);
		assert.deepEqual(await as(user, () => m.campaigns.sendTestCampaign(id, { to: ["unapproved-rejected@example.com"] })), {
			error: TEST_CONTENT_REFUSED_MESSAGE,
		});
	});

	test("a free account's failed test doesn't drive the plan count negative", async () => {
		answer = "clean";
		const free = await customer("free-fail@example.com", { withPlan: false });
		const id = await draft(free);
		assert.equal((await m.Account.findById(free.accountId).lean()).usage?.emailsSent ?? 0, 0);
		ses.failNext = { name: "sendSesEmail", error: new Error("Throttled") };
		assert.ok((await as(free, () => m.campaigns.sendTestCampaign(id, { to: ["free-fail@example.com"] }))).error);
		assert.equal((await m.Account.findById(free.accountId).lean()).usage?.emailsSent ?? 0, 0, "no claim, no refund into the red");
	});
});
