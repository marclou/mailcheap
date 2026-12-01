import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import { isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { activate, as, callApi, catchRedirect, form, listPlanPrices, mockStripe, platformEmails, signIn, startTestApp, telegramMessages } from "./helpers/app.mjs";

// Stripe keeps each subscription as the code last left it: canceling at the period's end sets cancel_at to it, as
// Stripe's classic billing does, and Stripe's portal ends one with a date of its own.
let app;
let m;
let fake;

const DAY_MS = 86_400_000;

function toSeconds(date) {
	return Math.floor(new Date(date).getTime() / 1000);
}

function subscriptionOf(user, { status = "active", lookupKey = "mailcheap_starter_monthly", end, cancelAt = null }) {
	return {
		id: `sub_${user.accountId}`,
		object: "subscription",
		customer: `cus_${user.accountId}`,
		status,
		metadata: { accountId: String(user.accountId) },
		cancel_at: cancelAt,
		cancel_at_period_end: false,
		canceled_at: null,
		ended_at: null,
		cancellation_details: { comment: null, feedback: null, reason: null },
		items: {
			object: "list",
			data: [
				{
					id: `si_${user.accountId}`,
					object: "subscription_item",
					price: { id: `price_${lookupKey}`, object: "price", lookup_key: lookupKey, currency: "usd", recurring: { interval: lookupKey.endsWith("yearly") ? "year" : "month" } },
					current_period_start: end - 30 * 86_400,
					current_period_end: end,
				},
			],
		},
	};
}

function update(subscription, body) {
	const next = structuredClone(subscription);
	const end = next.items.data[0].current_period_end;
	if (body.has("cancel_at_period_end")) {
		next.cancel_at_period_end = body.get("cancel_at_period_end") === "true";
		next.cancel_at = next.cancel_at_period_end ? end : null;
	}
	if (body.has("cancel_at")) next.cancel_at = body.get("cancel_at") ? Number(body.get("cancel_at")) : null;
	for (const field of ["feedback", "comment"]) {
		if (body.has(`cancellation_details[${field}]`)) next.cancellation_details[field] = body.get(`cancellation_details[${field}]`);
	}
	return next;
}

function stripeApi({ method, path, query, body }) {
	fake.calls.push({ method, path, body });
	if (method === "GET" && path === "/v1/prices") return listPlanPrices(query);
	const subscription = /^\/v1\/subscriptions\/(sub_\w+)$/.exec(path);
	if (subscription) {
		const current = fake.subscriptions.get(subscription[1]);
		if (!current) return { status: 404, error: { type: "invalid_request_error", message: "No such subscription" } };
		if (method === "GET") return current;
		const next = update(current, body);
		fake.subscriptions.set(subscription[1], next);
		return next;
	}
	if (method === "GET" && path === "/v1/billing_portal/configurations") return { object: "list", data: fake.portals, has_more: false };
	const portal = /^\/v1\/billing_portal\/configurations\/(bpc_\w+)$/.exec(path);
	if (method === "POST" && portal) {
		const found = fake.portals.find(({ id }) => id === portal[1]);
		found.features.subscription_cancel.enabled = body.get("features[subscription_cancel][enabled]") === "true";
		return found;
	}
	if (method === "POST" && path === "/v1/billing_portal/configurations") {
		const created = { id: `bpc_${fake.portals.length + 1}`, object: "billing_portal.configuration", is_default: false, metadata: { purpose: body.get("metadata[purpose]") } };
		fake.portals.push(created);
		return created;
	}
	if (method === "POST" && path === "/v1/billing_portal/sessions") return { id: "bps_1", object: "billing_portal.session", url: "https://billing.stripe.com/p/session/bps_1" };
	return { status: 404, error: { type: "invalid_request_error", message: `No mock for ${method} ${path}` } };
}

// A paying customer whose month ends in endsIn days, with the subscription Stripe has for it.
async function customer(email, { plan = "starter", interval = "month", endsIn = 20 } = {}) {
	const user = await signIn(email);
	const end = new Date(toSeconds(Date.now() + endsIn * DAY_MS) * 1000);
	await activate(user, { plan, interval, currentPeriodStart: new Date(end.getTime() - 30 * DAY_MS), currentPeriodEnd: end });
	const lookupKey = `mailcheap_${plan}_${interval === "year" ? "yearly" : "monthly"}`;
	fake.subscriptions.set(`sub_${user.accountId}`, subscriptionOf(user, { lookupKey, end: toSeconds(end) }));
	return user;
}

function updates(user) {
	return fake.calls.filter(({ method, path }) => method === "POST" && path === `/v1/subscriptions/sub_${user.accountId}`).map(({ body }) => Object.fromEntries(body));
}

function emailsTo(user, since) {
	return platformEmails.slice(since).filter(({ to }) => String(to).includes(user.email));
}

function account(user) {
	return m.Account.findById(user.accountId).lean();
}

async function renderCancelPage(user, searchParams = {}) {
	return renderToStaticMarkup(await as(user, () => m.cancelPage({ searchParams: Promise.resolve(searchParams) })));
}

function findElement(node, type) {
	if (Array.isArray(node)) return node.map((child) => findElement(child, type)).find(Boolean) ?? null;
	if (!isValidElement(node)) return null;
	return node.type === type ? node : findElement(node.props.children, type);
}

function billingPage(user) {
	return as(user, () => m.billingPage({ searchParams: Promise.resolve({}) }));
}

before(async () => {
	app = await startTestApp();
	m = {
		billing: await import("../app/(account)/billing/actions.js"),
		cancelPage: (await import("../app/(account)/billing/cancel/page.js")).default,
		billingPage: (await import("../app/(account)/billing/page.js")).default,
		BannerPlanEnding: (await import("../components/BannerPlanEnding.jsx")).default,
		ButtonSubmit: (await import("../components/ButtonSubmit.jsx")).default,
		CardSubscription: (await import("../components/CardSubscription.jsx")).default,
		DialogChangePlan: (await import("../components/DialogChangePlan.jsx")).default,
		FormCancelReason: (await import("../components/FormCancelReason.jsx")).default,
		ListPricing: (await import("../components/ListPricing.jsx")).default,
		plans: await import("../lib/plans.js"),
		apiKeys: await import("../app/(app)/api-keys/actions.js"),
		newsletters: await import("../app/(app)/newsletters/actions.js"),
		applySubscription: (await import("../lib/billing.js")).applySubscription,
		cancellation: await import("../lib/plan-cancellation.js"),
		format: await import("../lib/format.js"),
		Account: (await import("../models/Account.js")).default,
		Campaign: (await import("../models/Campaign.js")).default,
		Contact: (await import("../models/Contact.js")).default,
	};
});

beforeEach(() => {
	fake = { calls: [], subscriptions: new Map(), portals: [] };
	mockStripe(stripeApi);
});

after(() => app?.stop());

describe("canceling a plan", () => {
	test("Cancel plan ends it at the period's end with the reason in Stripe, and only its owner hears of it", async () => {
		const user = await customer("cancel-reason@example.com", { plan: "growth" });
		const since = { emails: platformEmails.length, telegram: telegramMessages.length };
		const answer = form({ reason: "too_expensive", comment: "Too much for my list" });
		assert.equal(await as(user, () => catchRedirect(m.billing.cancelPlan(answer))), "/billing/cancel");

		assert.deepEqual(updates(user), [
			{ cancel_at_period_end: "true", "cancellation_details[feedback]": "too_expensive", "cancellation_details[comment]": "Too much for my list" },
		]);
		const canceled = await account(user);
		assert.equal(canceled.cancelAt.getTime(), canceled.currentPeriodEnd.getTime(), "it runs until the end of what was paid for");
		assert.deepEqual([canceled.subscriptionStatus, canceled.cancellation.reason, canceled.cancellation.comment], ["active", "too_expensive", "Too much for my list"]);

		const emails = platformEmails.slice(since.emails);
		assert.deepEqual(
			emails.map(({ subject }) => subject),
			["[MailCheap] Your plan is canceled"],
			"no admin email"
		);
		assert.ok(String(emails[0].to).includes(user.email));
		assert.ok(emails[0].text.includes(`runs until ${m.format.formatDate(canceled.cancelAt)}`), emails[0].text);
		assert.equal(telegramMessages.length, since.telegram, "nothing on Telegram");

		const page = await renderCancelPage(user);
		assert.ok(page.includes(`Your plan ends on ${m.format.formatDate(canceled.cancelAt)}`), "the page now says when it ends");
		assert.ok(page.includes("Keep my plan") && !page.includes("One tap: what made you leave?"), "and doesn't ask a reason it has");
	});

	test("a reason skipped on the page is asked again in one tap, and only recorded", async () => {
		const user = await customer("cancel-later@example.com");
		await as(user, () => catchRedirect(m.billing.cancelPlan(form({}))));
		assert.deepEqual(updates(user), [{ cancel_at_period_end: "true" }], "no reason given, none sent");
		const { cancelAt } = await account(user);
		assert.ok((await renderCancelPage(user)).includes("One tap: what made you leave?"));

		const since = platformEmails.length;
		const answer = form({ reason: "other_tool", tool: "Kit" });
		assert.equal(await as(user, () => catchRedirect(m.billing.giveCancelReason(answer))), "/billing/cancel?reason=thanks");
		assert.deepEqual(updates(user).at(-1), {
			cancel_at_period_end: "true",
			"cancellation_details[feedback]": "switched_service",
			"cancellation_details[comment]": "Moving to Kit.",
		});
		const answered = await account(user);
		assert.deepEqual([answered.cancelAt.getTime(), answered.cancellation.reason, answered.cancellation.tool], [cancelAt.getTime(), "other_tool", "Kit"]);
		assert.equal(emailsTo(user, since).length, 0, "nothing new to confirm");
		assert.ok((await renderCancelPage(user, { reason: "thanks" })).includes("Thanks for telling us"));
	});

	test("once it's canceled, every button waits while Stripe answers, so taps meanwhile don't send it again", async () => {
		const user = await customer("cancel-taps@example.com");
		await as(user, () => catchRedirect(m.billing.cancelPlan(form({}))));
		const page = await as(user, () => m.cancelPage({ searchParams: Promise.resolve({}) }));
		assert.equal(findElement(page, m.FormCancelReason)?.props.action, m.billing.giveCancelReason, "the one-tap reasons");
		const keep = findElement(page, "form");
		assert.equal(keep.props.action, m.billing.keepPlan);
		assert.ok(findElement(keep.props.children, m.ButtonSubmit), "Keep my plan");
		assert.ok(findElement(m.BannerPlanEnding({ account: await account(user) }), m.ButtonSubmit), "in the bar across the dashboard");
		const billing = renderToStaticMarkup(await billingPage(user));
		assert.match(billing, /<button[^>]*aria-busy="false"[^>]*>(?:(?!<\/button>)[\s\S])*Keep my plan/, "beside Manage billing");
	});

	test("a blocked account is offered only what it can do: canceling, and keeping its plan once it's unblocked", async () => {
		const user = await customer("cancel-blocked@example.com", { plan: "growth" });
		await m.Account.updateOne({ _id: user.accountId }, { $set: { status: "paused", pauseReason: "Spam trap" } });
		const { offers } = await m.cancellation.getCancelPreview(await account(user));
		assert.deepEqual(offers, { smallerPlan: null, yearly: null, canRemind: false }, "change_plan and remind_before_renewal would refuse it");
		assert.ok(!(await renderCancelPage(user)).includes("Remind me instead"));

		assert.equal(await as(user, () => catchRedirect(m.billing.cancelPlan(form({})))), "/billing/cancel");
		const ending = await renderCancelPage(user);
		assert.ok(ending.includes("This account is blocked: Spam trap.") && ending.includes("you can keep your plan here before then"), ending);
		assert.ok(!ending.includes("Keep my plan"), "keep_plan would refuse it too");
	});

	test("Keep my plan undoes it, whether the cancel page or Stripe's portal ended it", async () => {
		const user = await customer("keep-page@example.com");
		await as(user, () => catchRedirect(m.billing.cancelPlan(form({ reason: "between_issues" }))));
		assert.equal(await as(user, () => catchRedirect(m.billing.keepPlan())), "/billing?plan=kept");
		assert.deepEqual(updates(user).at(-1), { cancel_at_period_end: "false" });
		const kept = await account(user);
		assert.equal(kept.cancelAt, undefined);
		assert.ok(kept.cancellation.keptAt, "remembered for the reasons' numbers");

		const portalUser = await customer("keep-portal@example.com");
		const id = `sub_${portalUser.accountId}`;
		const ended = { ...fake.subscriptions.get(id), cancel_at: toSeconds(portalUser.account.currentPeriodEnd) };
		fake.subscriptions.set(id, ended);
		await m.applySubscription(await account(portalUser), ended);
		assert.ok((await account(portalUser)).cancelAt, "a cancel made in Stripe shows too");
		assert.equal(await as(portalUser, () => catchRedirect(m.billing.keepPlan())), "/billing?plan=kept");
		assert.deepEqual(updates(portalUser), [{ cancel_at: "" }], "its date is taken off");
		assert.equal((await account(portalUser)).cancelAt, undefined);
	});

	test("the API and MCP cancel and keep it like the page, with a full access key only", async () => {
		const user = await customer("cancel-api@example.com");
		const { key } = await as(user, () => m.apiKeys.createApiKey(null, form({ name: "Agent", level: "full" })));
		const { key: signupsKey } = await as(user, () => m.apiKeys.createApiKey(null, form({ name: "Form", level: "signups" })));

		const refused = await callApi("POST", "/api/v1/billing/cancel", { key: signupsKey, body: {} });
		assert.equal(refused.status, 403);
		const canceled = await callApi("POST", "/api/v1/billing/cancel", { key, body: { reason: "missing_feature", comment: "Paid subscriptions" } });
		assert.equal(canceled.status, 200);
		assert.deepEqual(canceled.body, { endsAt: user.account.currentPeriodEnd.toISOString(), reason: "missing_feature" });
		const preview = await callApi("GET", "/api/v1/billing/cancel", { key });
		assert.deepEqual([preview.body.isEnding, preview.body.reason], [true, "missing_feature"]);
		const kept = await callApi("POST", "/api/v1/billing/keep", { key });
		assert.deepEqual([kept.status, kept.body.renewsAt], [200, user.account.currentPeriodEnd.toISOString()]);
		assert.equal((await account(user)).cancelAt, undefined);
	});

	test("a plan that never started, from when first plans waited for their first issue, or given by MailCheap has nothing to cancel here", async () => {
		const pending = await signIn("cancel-pending@example.com");
		const until = new Date(Date.now() + 20 * DAY_MS);
		await activate(pending, { subscriptionStatus: "trialing", pendingPlan: { since: new Date(), until }, cancelAt: until });
		assert.equal(await as(pending, () => catchRedirect(m.billing.cancelPlan(form({})))), "/billing");
		assert.equal(await as(pending, () => catchRedirect(m.cancelPage({ searchParams: Promise.resolve({}) }))), "/billing");

		const free = await signIn("cancel-free@example.com");
		await m.Account.updateOne({ _id: free.accountId }, { $set: { comp: { plan: "growth", grantedAt: new Date(), by: "admin@example.com" } } });
		assert.equal(await as(free, () => catchRedirect(m.billing.cancelPlan(form({})))), "/billing");
		assert.equal(fake.calls.some(({ method, path }) => method === "POST" && path.startsWith("/v1/subscriptions/")), false, "Stripe untouched");
	});
});

describe("the billing page", () => {
	test("with a plan, it leads with the plan and the month: the plans open from Change plan on its card, and from Upgrade links", async () => {
		const user = await customer("billing-plans@example.com");
		const page = await billingPage(user);
		const dialog = findElement(page, m.CardSubscription).props.action;
		assert.equal(dialog.type, m.DialogChangePlan, "Change plan on the plan's card");
		assert.equal(findElement(dialog.props.children, m.ListPricing)?.props.current.plan, "starter", "the plans inside it, from the account's");
		assert.equal(findElement(page, m.ListPricing), null, "and nowhere across the page");
		const upgrade = new URL(m.plans.CHANGE_PLAN_PATH, "http://localhost:3000");
		assert.equal(upgrade.pathname, "/billing");
		assert.equal(upgrade.searchParams.has(m.plans.CHANGE_PLAN_PARAM), true, "Upgrade links open the dialog");

		const newcomer = await signIn("billing-no-plan@example.com");
		const pricing = await billingPage(newcomer);
		assert.ok(findElement(pricing, m.ListPricing), "without a plan, the plans across the page");
		assert.equal(findElement(pricing, m.CardSubscription), null);
	});
});

describe("the cancel page", () => {
	test("says what stops on the plan's last day with the account's numbers, and offers a smaller plan its list fits", async () => {
		const user = await customer("cancel-numbers@example.com", { plan: "growth" });
		const url = await as(user, () =>
			catchRedirect(m.newsletters.saveNewsletter(null, form({ name: "Numbers weekly", slug: "numbers-weekly", postalAddress: "1 Main St, Paris", archiveEnabled: "on" })))
		);
		const newsletterId = url.split("/").at(-1);
		const scope = { accountId: user.accountId, newsletterId };
		await m.Campaign.create({ ...scope, subject: "Issue one", status: "sent", publishTo: "both", archiveSlug: "numbers-issue-one", webViews: 1240, sentAt: new Date() });
		await m.Campaign.create({ ...scope, subject: "Black Friday picks", status: "scheduled", scheduledAt: new Date(Date.now() + 25 * DAY_MS) });
		const recent = new Date(Date.now() - 2 * DAY_MS);
		await m.Contact.create([
			{ ...scope, email: "reader-1@example.com", source: "website", subscribedAt: recent },
			{ ...scope, email: "reader-2@example.com", source: "embed", subscribedAt: recent },
			{ ...scope, email: "reader-3@example.com", source: "api", subscribedAt: recent },
			{ ...scope, email: "reader-4@example.com", source: "import", subscribedAt: recent },
		]);

		await as(user, () => m.apiKeys.createApiKey(null, form({ name: "Agent", level: "full" })));

		const page = await renderCancelPage(user);
		for (const text of [
			"Your website goes offline",
			"numbers-weekly.mailcheapmail.com and its 1 issue, read 1,240 times",
			"2 people joined through them in the last 30 days",
			"4 subscribers stop hearing from you, and “Black Friday picks”",
			"1 API key stops working. 1 contact came in through the API in the last 30 days",
		]) {
			assert.ok(page.includes(text), text);
		}
		assert.ok(page.includes("Remind me instead"), "with no reason picked, the reminder");
		const { offers } = await m.cancellation.getCancelPreview(await account(user));
		assert.deepEqual(offers.smallerPlan, { id: "starter", name: "Starter", interval: "month", price: 19 }, "4 subscribers fit Starter");
	});

	test("a plan that never sent an issue shows what's left of its month instead", async () => {
		const user = await customer("cancel-unsent@example.com", { plan: "pro" });
		const page = await renderCancelPage(user);
		assert.ok(page.includes("you haven&#x27;t sent your first issue yet"), page);
		assert.ok(page.includes("Bring your list") && page.includes("Put the signup form on your site"));
		const { offers } = await m.cancellation.getCancelPreview(await account(user));
		assert.equal(offers.smallerPlan.id, "starter");
	});
});

describe("what its owner hears", () => {
	test("when it's canceled and when it ends, once each, and nothing in between", async () => {
		const user = await customer("cancel-reminder@example.com", { endsIn: 2 });
		const since = platformEmails.length;
		await as(user, () => catchRedirect(m.billing.cancelPlan(form({}))));
		await m.cancellation.remindRenewals();
		const { cancelAt } = await account(user);

		const id = `sub_${user.accountId}`;
		const ended = { ...fake.subscriptions.get(id), status: "canceled", ended_at: toSeconds(cancelAt), canceled_at: toSeconds(cancelAt) };
		await m.applySubscription(await account(user), ended);
		await m.applySubscription(await account(user), ended);
		assert.deepEqual(
			emailsTo(user, since).map(({ subject }) => subject),
			["[MailCheap] Your plan is canceled", "[MailCheap] Your plan ended"],
			"no reminder 2 days before it ends"
		);
	});

	test("a plan ended sooner for another reason doesn't say it ended as canceled", async () => {
		const user = await customer("cancel-early-end@example.com", { endsIn: 10 });
		await as(user, () => catchRedirect(m.billing.cancelPlan(form({}))));
		const since = platformEmails.length;
		const id = `sub_${user.accountId}`;
		const now = toSeconds(new Date());
		await m.applySubscription(await account(user), { ...fake.subscriptions.get(id), status: "canceled", ended_at: now, canceled_at: now });
		assert.equal(emailsTo(user, since).length, 0);
	});

	test("Remind me instead emails before the renewal, once, and keeps the plan as it is", async () => {
		const user = await customer("renewal-reminder@example.com", { endsIn: 10 });
		assert.equal(await as(user, () => catchRedirect(m.billing.remindBeforeRenewal())), "/billing?reminder=set");
		assert.deepEqual(updates(user), [], "Stripe untouched");
		const since = platformEmails.length;
		await m.cancellation.remindRenewals();
		assert.equal(emailsTo(user, since).length, 0, "not yet");
		const later = new Date(Date.now() + 8 * DAY_MS);
		await m.cancellation.remindRenewals(later);
		await m.cancellation.remindRenewals(later);
		const renews = m.format.formatDate(user.account.currentPeriodEnd);
		const emails = emailsTo(user, since);
		assert.deepEqual(emails.map(({ subject }) => subject), [`[MailCheap] Your plan renews on ${renews}`]);
		assert.ok(emails[0].text.includes("$19") && emails[0].text.includes("Cancel plan"), emails[0].text);
	});
});

describe("Stripe's portal", () => {
	test("no portal cancels a plan: the default one's canceling is turned off once, and a blocked account's has none", async () => {
		fake.portals.push({ id: "bpc_default", object: "billing_portal.configuration", is_default: true, features: { subscription_cancel: { enabled: true } }, metadata: {} });
		const user = await customer("portal-default@example.com");
		await as(user, () => catchRedirect(m.billing.openBillingPortal()));
		await as(user, () => catchRedirect(m.billing.openBillingPortal()));
		const changes = fake.calls.filter(({ method, path }) => method === "POST" && path === "/v1/billing_portal/configurations/bpc_default");
		assert.deepEqual(
			changes.map(({ body }) => body.get("features[subscription_cancel][enabled]")),
			["false"]
		);

		const blocked = await customer("portal-blocked@example.com");
		await m.Account.updateOne({ _id: blocked.accountId }, { $set: { status: "paused", pauseReason: "Spam trap" } });
		await as(blocked, () => catchRedirect(m.billing.openBillingPortal()));
		const created = fake.calls.find(({ method, path }) => method === "POST" && path === "/v1/billing_portal/configurations").body;
		assert.deepEqual([created.get("metadata[purpose]"), created.get("features[subscription_cancel][enabled]")], ["blocked-accounts-v2", "false"]);
		assert.equal(await as(blocked, () => catchRedirect(m.billing.cancelPlan(form({ reason: "other" })))), "/billing/cancel", "it cancels here instead");
	});
});
