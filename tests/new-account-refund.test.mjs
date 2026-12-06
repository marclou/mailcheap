import assert from "node:assert/strict";
import { after, before, beforeEach, describe, test } from "node:test";
import { activate, addSentIssue, as, catchRedirect, form, listPlanPrices, mockStripe, platformEmails, signIn, startTestApp, withEnv } from "./helpers/app.mjs";

// Plans start at checkout. A new account MailCheap can't take on board may get its first payment back
// (lib/new-account-refund.js), but only after Marc approves: a block or rejection records a pending request and alerts
// him. Stripe is a fake that keeps each subscription's invoices, their payments and charges, and records every request.
const CRON_SECRET = "test-cron-secret-0123456789abcdef";
const DAY = 86_400;
let app;
let m;
let admin;
let stripe;

function subscriptionFor(id, { status = "active", metadata = {}, trialEnd = null, latestInvoice = null } = {}) {
	const start = Math.floor(Date.now() / 1000) - DAY;
	return {
		id,
		object: "subscription",
		customer: `cus_${id.slice("sub_".length)}`,
		status,
		metadata,
		latest_invoice: latestInvoice,
		trial_start: trialEnd ? start : null,
		trial_end: trialEnd,
		cancel_at: trialEnd,
		cancel_at_period_end: false,
		pause_collection: null,
		ended_at: status === "canceled" ? Math.floor(Date.now() / 1000) : null,
		items: {
			object: "list",
			data: [
				{
					id: "si_1",
					object: "subscription_item",
					price: { id: "price_1", object: "price", lookup_key: "mailcheap_starter_monthly" },
					current_period_start: start,
					current_period_end: start + 30 * DAY,
				},
			],
		},
	};
}

function fakeStripe() {
	const state = {
		requests: [],
		invoices: new Map(),
		subscriptions: new Map(),
		canceled: new Set(),
		holds: new Map(),
		refunded: new Set(),
		attached: new Set(),
		isDown: false,
		isCancelFailing: false,
	};
	state.handle = (request) => {
		state.requests.push(request);
		const { method, path, query, body } = request;
		if (method === "GET" && path === "/v1/prices") return listPlanPrices(query);
		if (method === "POST" && path === "/v1/checkout/sessions") return { id: "cs_1", object: "checkout.session", url: "https://checkout.stripe.com/c/pay/cs_1" };
		if (state.isDown) return { status: 500, error: { type: "api_error", message: "Stripe is down" } };
		const subscription = /^\/v1\/subscriptions\/(sub_\w+)$/.exec(path)?.[1];
		const shape = state.subscriptions.get(subscription) ?? {};
		if (method === "GET" && subscription) {
			const isPaid = state.attached.has(shape.latestInvoice);
			return subscriptionFor(subscription, state.canceled.has(subscription) ? { status: "canceled" } : isPaid ? { ...shape, status: "active" } : shape);
		}
		if (method === "DELETE" && subscription) {
			if (state.isCancelFailing) return { status: 500, error: { type: "api_error", message: "Stripe didn't cancel it" } };
			state.canceled.add(subscription);
			return subscriptionFor(subscription, { status: "canceled" });
		}
		if (method === "POST" && subscription) return { id: subscription, object: "subscription" };
		if (method === "GET" && path === "/v1/invoices") {
			return { object: "list", data: state.invoices.get(query.get("subscription")) ?? [], has_more: false, url: "/v1/invoices" };
		}
		const [, invoice, attach] = /^\/v1\/invoices\/(in_\w+)(\/attach_payment)?$/.exec(path) ?? [];
		if (method === "POST" && attach) state.attached.add(invoice);
		if (invoice) return { id: invoice, object: "invoice", status: state.attached.has(invoice) ? "paid" : "open" };
		if (method === "GET" && path === "/v1/invoice_payments") {
			const invoice = [...state.invoices.values()].flat().find(({ id }) => id === query.get("invoice"));
			const data = invoice ? [{ id: `inpay_${invoice.id}`, object: "invoice_payment", status: "paid", payment: { type: "payment_intent", payment_intent: `pi_${invoice.id}` } }] : [];
			return { object: "list", data, has_more: false, url: "/v1/invoice_payments" };
		}
		const intent = /^\/v1\/payment_intents\/(pi_\w+)$/.exec(path)?.[1];
		if (method === "GET" && intent && state.holds.has(intent)) return { id: intent, object: "payment_intent", status: state.holds.get(intent) };
		if (method === "GET" && intent) {
			const invoice = [...state.invoices.values()].flat().find(({ id }) => `pi_${id}` === intent);
			const charge = `ch_${invoice.id}`;
			const isRefunded = state.refunded.has(charge);
			return {
				id: intent,
				object: "payment_intent",
				status: "succeeded",
				latest_charge: { id: charge, object: "charge", amount: invoice.amount_paid, amount_refunded: isRefunded ? invoice.amount_paid : 0, currency: "usd", disputed: false },
			};
		}
		const release = /^\/v1\/payment_intents\/(pi_\w+)\/cancel$/.exec(path)?.[1];
		if (method === "POST" && release) {
			state.holds.set(release, "canceled");
			return { id: release, object: "payment_intent", status: "canceled" };
		}
		if (method === "POST" && path === "/v1/refunds") {
			state.refunded.add(body.get("charge"));
			return { id: `re_${body.get("charge")}`, object: "refund", charge: body.get("charge"), status: "succeeded" };
		}
		return { status: 404, error: { type: "invalid_request_error", message: `No mock for ${method} ${path}` } };
	};
	return state;
}

function paid(user, { renewals = 0, amount = 1900 } = {}) {
	const id = `sub_${user.accountId}`;
	const invoice = (index, reason) => ({ id: `in${index}_${user.accountId}`, object: "invoice", status: "paid", billing_reason: reason, amount_paid: amount, currency: "usd" });
	stripe.invoices.set(id, [
		...Array.from({ length: renewals }, (_, index) => invoice(renewals - index, "subscription_cycle")),
		invoice(0, "subscription_create"),
	]);
}

const requestsTo = (method, path) => stripe.requests.filter((request) => request.method === method && request.path === path);
const loadAccount = (user) => m.Account.findById(user.accountId).lean();
const emailsTo = (since, email) => platformEmails.slice(since).filter(({ to, subject }) => [to].flat().includes(email) && subject.startsWith("[MailCheap]"));

async function customer(email) {
	const user = await signIn(email);
	await activate(user);
	const slug = email.split("@")[0];
	const url = await as(user, () =>
		catchRedirect(m.newsletters.saveNewsletter(null, form({ name: `${slug} news`, slug, fromEmail: `hello@${slug}.mailcheapmail.com`, postalAddress: "1 Main St, Paris" })))
	);
	user.newsletterId = url.split("/").at(-1);
	return user;
}

function runHourly() {
	return withEnv({ CRON_SECRET }, () => m.hourly.GET(new Request("http://localhost:3000/api/cron/hourly", { headers: { authorization: `Bearer ${CRON_SECRET}` } })));
}

async function quietly(run) {
	const error = console.error;
	console.error = () => {};
	try {
		return await run();
	} finally {
		console.error = error;
	}
}

before(async () => {
	app = await startTestApp();
	m = {
		newsletters: await import("../app/(app)/newsletters/actions.js"),
		billingActions: await import("../app/(account)/billing/actions.js"),
		admin: await import("../app/admin/actions.js"),
		hourly: await import("../app/api/cron/hourly/route.js"),
		billing: await import("../lib/billing.js"),
		state: await import("../lib/account-state.js"),
		Account: (await import("../models/Account.js")).default,
		Alert: (await import("../models/Alert.js")).default,
		Newsletter: (await import("../models/Newsletter.js")).default,
	};
	admin = await signIn("admin@example.com");
});

beforeEach(() => {
	stripe = fakeStripe();
	mockStripe(stripe.handle);
});

after(() => app?.stop());

describe("picking a plan", () => {
	test("Checkout charges the plan's first month and starts it: no trial, and nothing waits for a first issue", async () => {
		const user = await signIn("checkout-now@example.com");
		assert.equal(await as(user, () => catchRedirect(m.billingActions.choosePlan(form({ plan: "growth", interval: "month" })))), "https://checkout.stripe.com/c/pay/cs_1");
		const [session] = requestsTo("POST", "/v1/checkout/sessions");
		const fields = Object.fromEntries(session.body);
		assert.equal(fields["subscription_data[metadata][accountId]"], String(user.accountId));
		for (const name of Object.keys(fields)) assert.doesNotMatch(name, /trial|payment_method_collection|custom_text|startsOn/, name);
	});
});

describe("a new account MailCheap can't take on board", () => {
	test("blocked before its second issue and its plan's renewal: a refund waits for Marc, billing is paused, and approving cancels and refunds once", async () => {
		const user = await customer("refund-block@example.com");
		await addSentIssue(user);
		paid(user);
		const since = platformEmails.length;
		assert.deepEqual(await as(admin, () => m.admin.blockAccountAction(String(user.accountId), "Cold emails to bought addresses")), { ok: true });

		assert.equal(requestsTo("DELETE", `/v1/subscriptions/sub_${user.accountId}`).length, 0, "not canceled yet");
		assert.equal(requestsTo("POST", "/v1/refunds").length, 0, "not refunded yet");
		const pending = await loadAccount(user);
		assert.ok(pending.newAccountRefund.pendingAt);
		assert.equal(pending.newAccountRefund.reason, "blocked");
		assert.ok(pending.billingPausedAt, "nothing renews while Marc decides");
		assert.equal(pending.subscriptionStatus, "active");
		const [email] = emailsTo(since, user.email);
		assert.doesNotMatch(email.text ?? email.html, /refunded your payment in full/);
		assert.match(email.text ?? email.html, /person at MailCheap is reviewing your account/);
		assert.ok(await m.Alert.exists({ key: `refund-decision:${user.accountId}` }), "Marc is told");

		assert.deepEqual(await as(admin, () => m.admin.approveRefundAction(String(user.accountId))), { ok: true, refunded: true });
		assert.equal(requestsTo("DELETE", `/v1/subscriptions/sub_${user.accountId}`).length, 1);
		const [refund] = requestsTo("POST", "/v1/refunds");
		assert.equal(refund.body.get("charge"), `ch_in0_${user.accountId}`);
		assert.equal(refund.headers.get("idempotency-key"), `new-account-refund-ch_in0_${user.accountId}`);
		const account = await loadAccount(user);
		assert.equal(account.subscriptionStatus, "canceled");
		assert.equal(m.state.hasActiveSubscription(account), false);
		assert.deepEqual([account.newAccountRefund.reason, account.newAccountRefund.amount, account.newAccountRefund.currency], ["blocked", 1900, "usd"]);
		assert.ok(account.newAccountRefund.refundedAt);
		assert.ok(account.newAccountRefund.approvedAt);
		const { occurrences } = await m.Alert.findOne({ key: `new-account-refunded:${user.accountId}` }).lean();
		assert.match(occurrences.at(-1).detail, /refunded \$19\.00 in full/);

		assert.deepEqual(await as(admin, () => m.admin.unblockAccountAction(String(user.accountId))), { ok: true });
		await activate(user, { subscriptionStatus: "active" });
		const requests = stripe.requests.length;
		await as(admin, () => m.admin.blockAccountAction(String(user.accountId), "Again"));
		assert.equal(stripe.requests.slice(requests).some(({ path }) => path === "/v1/refunds"), false, "never refunded twice");
		assert.ok((await loadAccount(user)).newAccountRefund.refundedAt, "once per account: the first refund still stands");
	});

	test("its only newsletter rejected after its review: a refund waits for Marc, and the rejection doesn't promise one", async () => {
		const user = await customer("refund-reject@example.com");
		paid(user);
		await m.Newsletter.updateOne({ accountId: user.accountId, _id: user.newsletterId }, { $set: { senderReview: { status: "review", checkedAt: new Date() } } });
		const since = platformEmails.length;
		assert.deepEqual(await as(admin, () => m.admin.rejectSenderReviewAction(user.newsletterId, { note: "We don't send cold emails" })), { ok: true });
		assert.equal(requestsTo("POST", "/v1/refunds").length, 0);
		const account = await loadAccount(user);
		assert.equal(account.newAccountRefund.reason, "rejected");
		assert.ok(account.newAccountRefund.pendingAt);
		assert.ok(account.billingPausedAt);
		const [email] = emailsTo(since, user.email);
		assert.match(email.subject, /Your newsletter can't send for now|We can't take your newsletter on board/);
		assert.doesNotMatch(email.text ?? email.html, /refunded your payment in full/);
		assert.match(email.text ?? email.html, /person at MailCheap is reviewing your account|We don.t send cold emails/);

		assert.deepEqual(await as(admin, () => m.admin.approveRefundAction(String(user.accountId))), { ok: true, refunded: true });
		assert.equal(requestsTo("POST", "/v1/refunds").length, 1);
	});

	test("another of its newsletters approved keeps the plan: the rejection requests nothing", async () => {
		const user = await customer("refund-kept@example.com");
		paid(user);
		await m.Newsletter.updateOne({ accountId: user.accountId, _id: user.newsletterId }, { $set: { senderReview: { status: "review", checkedAt: new Date() } } });
		await m.Newsletter.create({
			accountId: user.accountId,
			name: "Approved news",
			slug: "refund-kept-approved",
			fromEmail: "hello@refund-kept-approved.mailcheapmail.com",
			senderReview: { status: "approved", checkedAt: new Date() },
		});
		const since = platformEmails.length;
		assert.deepEqual(await as(admin, () => m.admin.rejectSenderReviewAction(user.newsletterId, {})), { ok: true });
		assert.equal((await loadAccount(user)).newAccountRefund?.pendingAt, undefined);
		assert.equal((await loadAccount(user)).subscriptionStatus, "active");
		assert.match(emailsTo(since, user.email)[0].subject, /Your newsletter can't send for now/);
	});

	test("declining a pending refund leaves billing paused for a blocked account", async () => {
		const user = await customer("refund-decline@example.com");
		paid(user);
		await as(admin, () => m.admin.blockAccountAction(String(user.accountId), "Phishing"));
		assert.ok((await loadAccount(user)).newAccountRefund.pendingAt);
		const declined = await as(admin, () => m.admin.declineRefundAction(String(user.accountId)));
		assert.equal(declined.ok, true);
		assert.equal(declined.declined, true);
		assert.equal(declined.wasBlocked, true);
		const account = await loadAccount(user);
		assert.ok(account.newAccountRefund.declinedAt);
		assert.ok(account.billingPausedAt);
		assert.equal(account.subscriptionStatus, "active");
		assert.equal(requestsTo("POST", "/v1/refunds").length, 0);
		assert.ok(await m.Alert.exists({ key: `refund-decision-declined:${user.accountId}` }));
	});

	test("Stripe down as it's blocked: nothing decided yet; the hourly check records the pending request and pauses billing, without refunding", async () => {
		const user = await customer("refund-later@example.com");
		paid(user);
		stripe.isDown = true;
		await quietly(() => as(admin, () => m.admin.blockAccountAction(String(user.accountId), "Phishing")));
		const blocked = await loadAccount(user);
		assert.deepEqual([blocked.newAccountRefund, blocked.billingPausedAt], [undefined, undefined], "nothing decided without Stripe");
		assert.ok(await m.Alert.exists({ key: `billing-pause-failed:${user.accountId}` }), "the admins hear of it");

		stripe.isDown = false;
		const { billing } = await (await runHourly()).json();
		assert.ok(billing.requested >= 1, "hourly creates the pending request");
		const account = await loadAccount(user);
		assert.ok(account.newAccountRefund.pendingAt);
		assert.ok(account.billingPausedAt, "and pauses billing");
		assert.equal(account.newAccountRefund.refundedAt, undefined, "never refunds on its own");
		assert.equal(requestsTo("POST", "/v1/refunds").length, 0);
		assert.ok(await m.Alert.exists({ key: `refund-decision:${user.accountId}` }));
	});

	test("approved, Stripe failing: the hourly check finishes the refund, never twice", async () => {
		const user = await customer("refund-retried@example.com");
		paid(user);
		await as(admin, () => m.admin.blockAccountAction(String(user.accountId), "Phishing"));
		stripe.isCancelFailing = true;
		await quietly(() => as(admin, () => m.admin.approveRefundAction(String(user.accountId))));
		const claimed = await loadAccount(user);
		assert.ok(claimed.newAccountRefund.approvedAt);
		assert.equal(claimed.newAccountRefund.refundedAt, undefined);
		assert.ok(await m.Alert.exists({ key: `new-account-refund-failed:${user.accountId}` }), "the admins hear of it");

		stripe.isCancelFailing = false;
		const since = platformEmails.length;
		const { refunds } = await (await runHourly()).json();
		assert.equal(refunds.refunded, 1);
		assert.ok((await loadAccount(user)).newAccountRefund.refundedAt);
		assert.equal(emailsTo(since, user.email).filter(({ subject }) => subject.includes("Your payment is refunded")).length, 1);
		await runHourly();
		assert.equal(requestsTo("POST", "/v1/refunds").length, 1, "never twice");
	});

	test("unblocked before Marc decides: the account keeps its plan, billed again", async () => {
		const user = await customer("refund-unblocked@example.com");
		paid(user);
		await as(admin, () => m.admin.blockAccountAction(String(user.accountId), "Phishing"));
		assert.deepEqual(await as(admin, () => m.admin.unblockAccountAction(String(user.accountId))), { ok: true });
		const account = await loadAccount(user);
		assert.deepEqual([account.newAccountRefund, account.billingPausedAt, account.subscriptionStatus], [undefined, undefined, "active"]);
		await runHourly();
		assert.deepEqual([requestsTo("POST", "/v1/refunds").length, (await loadAccount(user)).subscriptionStatus], [0, "active"]);
	});
});

describe("an account that isn't new anymore", () => {
	test("past its plan's first renewal, a block pauses its billing and refunds nothing", async () => {
		const user = await customer("renewed@example.com");
		paid(user, { renewals: 1 });
		await as(admin, () => m.admin.blockAccountAction(String(user.accountId), "Spam"));
		assert.equal(requestsTo("POST", "/v1/refunds").length, 0);
		assert.equal(requestsTo("DELETE", `/v1/subscriptions/sub_${user.accountId}`).length, 0);
		assert.equal((await loadAccount(user)).newAccountRefund?.pendingAt, undefined);
		assert.ok((await loadAccount(user)).billingPausedAt, "billing paused instead");
	});

	test("with a second issue out, a block never asks Stripe for its payments", async () => {
		const user = await customer("second-issue@example.com");
		await addSentIssue(user);
		await addSentIssue(user);
		paid(user);
		await as(admin, () => m.admin.blockAccountAction(String(user.accountId), "Spam"));
		assert.equal(requestsTo("GET", "/v1/invoices").filter(({ query }) => query.get("status") === "paid").length, 0);
		assert.equal(requestsTo("POST", "/v1/refunds").length, 0);
		assert.ok((await loadAccount(user)).billingPausedAt);
	});
});

describe("plans picked while first plans waited for their first issue", () => {
	const LEGACY = { status: "trialing", metadata: { startsOn: "first-issue" } };

	async function legacy(email) {
		const user = await customer(email);
		const until = new Date(Date.now() + 20 * DAY * 1000);
		await activate(user, {
			subscriptionStatus: "trialing",
			cancelAt: until,
			pendingPlan: { since: new Date(Date.now() - DAY * 1000), until, hold: { id: `pi_hold${user.accountId}`, amount: 1900, currency: "usd" } },
		});
		stripe.subscriptions.set(`sub_${user.accountId}`, { ...LEGACY, trialEnd: Math.floor(until.getTime() / 1000) });
		stripe.holds.set(`pi_hold${user.accountId}`, "requires_capture");
		return user;
	}

	test("one never counts as a plan, and the hourly check ends it without a charge, what its bank set aside released, its owner told once", async () => {
		const user = await legacy("legacy-trial@example.com");
		assert.equal(m.state.hasActiveSubscription(await loadAccount(user)), false, "nothing goes out on it meanwhile");
		const since = platformEmails.length;
		const { legacyPlans } = await (await runHourly()).json();
		assert.equal(legacyPlans.ended, 1);
		assert.equal(requestsTo("DELETE", `/v1/subscriptions/sub_${user.accountId}`).length, 1);
		assert.equal(stripe.holds.get(`pi_hold${user.accountId}`), "canceled", "released");
		assert.equal(requestsTo("POST", "/v1/refunds").length, 0, "nothing to refund");
		const account = await loadAccount(user);
		assert.deepEqual([account.pendingPlan, account.subscriptionStatus], [undefined, "canceled"]);
		const told = emailsTo(since, user.email).filter(({ subject }) => subject.includes("Pick your plan to start sending"));
		assert.equal(told.length, 1);
		assert.match(told[0].text ?? told[0].html, /ended before it started and your card was never charged/);

		await runHourly();
		assert.equal(emailsTo(since, user.email).filter(({ subject }) => subject.includes("Pick your plan")).length, 1, "once");
	});

	test("one whose hold had just paid for it starts: that payment pays the invoice ending its trial, and the card is charged once", async () => {
		const user = await legacy("legacy-captured@example.com");
		const hold = `pi_hold${user.accountId}`;
		const invoice = `in_trialend${user.accountId}`;
		await m.Account.updateOne({ _id: user.accountId }, { $set: { "pendingPlan.hold.capturedAt": new Date() } });
		stripe.holds.set(hold, "succeeded");
		stripe.subscriptions.set(`sub_${user.accountId}`, { status: "past_due", latestInvoice: invoice });
		const since = platformEmails.length;
		await runHourly();
		const [attached] = requestsTo("POST", `/v1/invoices/${invoice}/attach_payment`);
		assert.equal(attached.body.get("payment_intent"), hold);
		assert.equal(attached.headers.get("idempotency-key"), `first-payment-attach-${hold}`);
		assert.deepEqual([requestsTo("POST", "/v1/refunds").length, requestsTo("DELETE", `/v1/subscriptions/sub_${user.accountId}`).length], [0, 0]);
		const account = await loadAccount(user);
		assert.deepEqual([account.pendingPlan, account.subscriptionStatus], [undefined, "active"]);
		assert.equal(m.state.hasActiveSubscription(account), true);
		assert.equal(emailsTo(since, user.email).filter(({ subject }) => subject.includes("Pick your plan")).length, 0);
	});

	test("a checkout from before the change completed after it ends on the spot", async () => {
		const user = await signIn("legacy-checkout@example.com");
		const id = `sub_${user.accountId}`;
		stripe.subscriptions.set(id, { ...LEGACY, trialEnd: Math.floor(Date.now() / 1000) + 30 * DAY });
		const session = { id: "cs_old", object: "checkout.session", mode: "subscription", status: "complete", client_reference_id: String(user.accountId), customer: `cus_${user.accountId}`, subscription: id };
		await m.billing.handleStripeEvent({ type: "checkout.session.completed", data: { object: session } });
		assert.equal(requestsTo("DELETE", `/v1/subscriptions/${id}`).length, 1);
		assert.equal(m.state.hasActiveSubscription(await loadAccount(user)), false);
	});

	test("a plan picked at checkout takes over at once: the trial ends quietly and its owner, who just paid, can send", async () => {
		const user = await legacy("legacy-replaced@example.com");
		const since = platformEmails.length;
		const fresh = { ...subscriptionFor(`sub_new${user.accountId}`), customer: `cus_${user.accountId}`, metadata: { accountId: String(user.accountId) } };
		await m.billing.applySubscription(await loadAccount(user), fresh);
		const account = await loadAccount(user);
		assert.deepEqual([account.pendingPlan, account.stripeSubscriptionId, account.subscriptionStatus], [undefined, `sub_new${user.accountId}`, "active"]);
		assert.equal(m.state.hasActiveSubscription(account), true);
		assert.equal(requestsTo("DELETE", `/v1/subscriptions/sub_${user.accountId}`).length, 1, "the trial ended");
		assert.equal(stripe.holds.get(`pi_hold${user.accountId}`), "canceled");
		assert.equal(emailsTo(since, user.email).filter(({ subject }) => subject.includes("Pick your plan")).length, 0);
	});
});
