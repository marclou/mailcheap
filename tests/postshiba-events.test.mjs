import assert from "node:assert/strict";
import crypto from "node:crypto";
import { after, before, describe, test } from "node:test";
import mongoose from "mongoose";
import { getEventPlan, withRefusal } from "../lib/email-event-rules.js";
import { normalizePostshibaEvent, verifyPostshibaSignature } from "../lib/email-provider/postshiba-events.js";
import { activate, catchRedirect, form, as, platformEmails, signIn, startTestApp } from "./helpers/app.mjs";
import { POSTSHIBA, POSTSHIBA_ENV } from "./helpers/postshiba.mjs";

const SECRET = POSTSHIBA.webhookSecret;
const ACCOUNT_ID = "64f1a2b3c4d5e6f7a8b9c0d1";
const MESSAGE_ID = "74f1a2b3c4d5e6f7a8b9c0d2";

function sign(body, { secret = SECRET, timestamp = Math.floor(Date.now() / 1000) } = {}) {
	return { timestamp: String(timestamp), signature: `sha256=${crypto.createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}` };
}

function postshibaEvent(event, fields = {}) {
	return {
		event,
		email: "Reader@Example.org",
		timestamp: 1_790_000_000,
		sg_event_id: `capsule-${crypto.randomUUID()}`,
		sg_message_id: "abc@postshiba.test",
		"smtp-id": "<abc@postshiba.test>",
		tenant_id: `mc-${ACCOUNT_ID}`,
		account_id: ACCOUNT_ID,
		message_id: MESSAGE_ID,
		unique_args: { account_id: ACCOUNT_ID, message_id: MESSAGE_ID, kind: "campaign" },
		...fields,
	};
}

test("a signature is sha256= and the hex HMAC of the timestamp and the exact body, at most 5 minutes old", () => {
	const body = JSON.stringify([postshibaEvent("delivered")]);
	const now = Date.now();
	const { timestamp, signature } = sign(body);
	assert.equal(verifyPostshibaSignature({ body, timestamp, signature, secret: SECRET, now }), true);
	assert.equal(verifyPostshibaSignature({ body: Buffer.from(body), timestamp, signature, secret: SECRET, now }), true, "raw bytes too");

	assert.equal(verifyPostshibaSignature({ body, timestamp, signature, secret: "another-secret", now }), false, "bad secret");
	assert.equal(verifyPostshibaSignature({ body: body.replace("delivered", "bounce"), timestamp, signature, secret: SECRET, now }), false, "changed body");
	assert.equal(verifyPostshibaSignature({ body, timestamp, signature: signature.slice(7), secret: SECRET, now }), false, "no prefix");
	assert.equal(verifyPostshibaSignature({ body, timestamp, signature: "sha256=not-hex", secret: SECRET, now }), false);
	assert.equal(verifyPostshibaSignature({ body, timestamp: String(Number(timestamp) + 1), signature, secret: SECRET, now }), false, "the timestamp is signed");
	assert.equal(verifyPostshibaSignature({ body, timestamp, signature, secret: "", now }), false, "no secret, no trust");
	assert.equal(verifyPostshibaSignature({ body, timestamp: null, signature, secret: SECRET, now }), false);

	const stale = sign(body, { timestamp: Math.floor(now / 1000) - 301 });
	assert.equal(verifyPostshibaSignature({ body, ...stale, secret: SECRET, now }), false, "stale");
	const future = sign(body, { timestamp: Math.floor(now / 1000) + 301 });
	assert.equal(verifyPostshibaSignature({ body, ...future, secret: SECRET, now }), false, "from the future");
	const recent = sign(body, { timestamp: Math.floor(now / 1000) - 299 });
	assert.equal(verifyPostshibaSignature({ body, ...recent, secret: SECRET, now }), true);
});

test("PostShiba's events take the one event shape, with the account and message from unique args", () => {
	const delivered = normalizePostshibaEvent(postshibaEvent("delivered", { response: "250 2.0.0 OK" }));
	assert.equal(delivered.type, "delivered");
	assert.equal(delivered.accountId, ACCOUNT_ID);
	assert.equal(delivered.messageId, MESSAGE_ID);
	assert.equal(delivered.providerMessageId, "abc@postshiba.test");
	const late = normalizePostshibaEvent(postshibaEvent("bounce", { sg_message_id: "C1BEAFF0-CE5C-11F1-8357-D2AEA50A6CD7" }));
	assert.equal(late.providerMessageId, "c1beaff0ce5c11f18357d2aea50a6cd7", "a late event's hyphenated id is the id other events give");
	assert.match(delivered.providerEventId, /^capsule-/);
	assert.equal(delivered.tenant, `mc-${ACCOUNT_ID}`);
	assert.equal(delivered.email, "reader@example.org");
	assert.deepEqual(delivered.occurredAt, new Date(1_790_000_000_000));
	assert.deepEqual(getEventPlan(delivered).status, { to: "delivered", from: ["queued", "sent", "failed"] });

	const hard = getEventPlan(normalizePostshibaEvent(postshibaEvent("bounce", { type: "bounce", status: "5.1.1", reason: "550 5.1.1 user unknown", bounce_classification: "Invalid Address" })));
	assert.equal(hard.error, "Hard bounce: Invalid Address, 550 5.1.1 user unknown");
	assert.deepEqual(hard.suppression, {
		emails: ["reader@example.org"],
		reason: "bounce",
		detail: "bounce/5.1.1",
		contactStatus: "bounced",
		contactStatusFrom: ["active", "dormant", "unsubscribed"],
	});
	const blocked = getEventPlan(normalizePostshibaEvent(postshibaEvent("bounce", { type: "blocked", reason: "550 5.7.1 reputation" })));
	assert.deepEqual([blocked.suppression, blocked.error], [null, "Soft bounce: 550 5.7.1 reputation"]);
	assert.equal(getEventPlan(normalizePostshibaEvent(postshibaEvent("bounce", { type: "bounce", reason: "expired" }))).suppression, null, "expired isn't the address");
	const flushed = getEventPlan(normalizePostshibaEvent(postshibaEvent("bounce", { type: "bounce", reason: "flushed by sender" })));
	assert.deepEqual([flushed.suppression, flushed.status, flushed.error], [null, null, "Soft bounce: flushed by sender"], "a flushed queue isn't the address");
	assert.equal(getEventPlan(normalizePostshibaEvent(postshibaEvent("bounce", {}))).suppression, null, "no type: PostShiba suppresses it if it was hard");

	const complaint = getEventPlan(normalizePostshibaEvent(postshibaEvent("spamreport", { attribution: "verified" })));
	assert.deepEqual([complaint.suppression.reason, complaint.suppression.detail, complaint.status.to], ["complaint", "spamreport (verified)", "complained"]);
	assert.equal(getEventPlan(normalizePostshibaEvent(postshibaEvent("unsubscribe"))).unsubscribe, true);

	const dropped = getEventPlan(normalizePostshibaEvent(postshibaEvent("dropped", { reason: "Bounced Address" })));
	assert.equal(dropped.error, "Dropped by PostShiba: Bounced Address");
	assert.equal(dropped.suppression.reason, "provider");
	assert.equal(getEventPlan(normalizePostshibaEvent(postshibaEvent("dropped", { reason: "Invalid" }))).suppression, null);
	const deferred = getEventPlan(normalizePostshibaEvent(postshibaEvent("deferred", { reason: "421 try later", attempt: "2" })));
	assert.deepEqual([deferred.status, deferred.isRecorded], [null, true]);
	assert.equal(normalizePostshibaEvent(postshibaEvent("processed")).type, "sent");

	for (const value of [null, [], "bounce", { event: "open" }, { event: "click" }, { event: "constructor" }, { event: "__proto__" }]) {
		assert.equal(normalizePostshibaEvent(value), null, JSON.stringify(value));
	}
	const spoofed = normalizePostshibaEvent(postshibaEvent("delivered", { unique_args: { account_id: { $ne: null }, message_id: "../x" }, account_id: undefined, message_id: undefined }));
	assert.deepEqual([spoofed.accountId, spoofed.messageId], [null, null]);
});

test("a mailbox provider refusing an email as spam counts against its send, unless it's over the sending IP, a blocklist or the domain's reputation", () => {
	const plan = (event, fields) =>
		getEventPlan(normalizePostshibaEvent(postshibaEvent(event, { email: "reader@gmail.com", bounce_classification: "Reputation", ...fields })));
	const blocked = (reason, fields) => plan("bounce", { type: "blocked", reason, ...fields });
	const gmailWords =
		"550 5.7.1 [192.0.2.10] Gmail has detected that this message is likely unsolicited mail. To reduce the amount of spam sent to Gmail, this message has been blocked.";

	const unsolicited = blocked(gmailWords);
	assert.deepEqual(withRefusal(unsolicited, "reader@gmail.com").firsts, [{ field: "refusedAt", stat: "refused" }]);
	assert.deepEqual([unsolicited.isRefusal, unsolicited.suppression, unsolicited.status], [true, null, null], "the contact stays as it is, the email sent");
	assert.match(unsolicited.error, /^Soft bounce: Reputation, 550 5\.7\.1/);
	for (const reason of ["spam message rejected. Error code: 0000", "Message rejected due to possible spam content", "This message was classified as SPAM"]) {
		assert.equal(blocked(reason, { email: "reader@mail.ru" }).isRefusal, true, reason);
	}
	const ownServer = blocked(gmailWords, { email: "reader@example.org" });
	assert.deepEqual([ownServer.isRefusal, ownServer.firsts, ownServer.serverRefusal], [false, [], null], "any server can answer with Gmail's words");

	for (const [reason, email] of [
		["550 5.7.1 Service unavailable; client host [192.0.2.10] blocked using Spamhaus. To request removal from this list see the spam FAQ"],
		["550 5.7.1 Your IP is listed on a blocklist for sending spam"],
		["550 5.7.1 This message is likely suspicious due to the very low reputation of the sending domain. To best protect our users from spam, the message has been blocked."],
		["550 5.7.1 Unfortunately, messages from [192.0.2.10] weren't sent. Part of their network is on our block list (S3150).", "reader@hotmail.com"],
	]) {
		const servers = blocked(reason, email && { email });
		assert.deepEqual([servers.isRefusal, servers.firsts], [false, []], reason);
		assert.ok(servers.serverRefusal?.endsWith(reason), `MailCheap's servers, for the admins: ${reason}`);
	}
	assert.equal(blocked("550 5.7.1 Your IP is listed on a blocklist", { email: "reader@example.org" }).serverRefusal, null, "only a mailbox provider's");
	for (const reason of ["Unauthenticated mail not allowed from this range to protected domain, nonspam senders request whitelisting", "550 5.2.2 The recipient's mailbox is full"]) {
		const notCounted = blocked(reason);
		assert.deepEqual([notCounted.isRefusal, notCounted.firsts, notCounted.serverRefusal], [false, [], null], reason);
	}
	const rateLimited = plan("deferred", {
		reason: "421 4.7.28 Gmail has detected an unusual rate of mail originating from your DKIM domain. To protect our users from spam, mail sent from your domain has been temporarily rate limited.",
	});
	assert.deepEqual([rateLimited.isRefusal, rateLimited.firsts], [false, []], "a deferral is Gmail's rate limit (lib/send-backoff.js)");
	const hard = plan("bounce", { type: "bounce", reason: "550 5.7.1 Message rejected as spam" });
	assert.deepEqual([hard.isRefusal, hard.suppression.reason], [false, "bounce"], "a hard bounce is a bounce");
});

test("any receiving server refusing or deferring an email over a blocklist of the sending IP is for the admins, with the lists it names and the IP", () => {
	const plan = (event, fields) =>
		getEventPlan(normalizePostshibaEvent(postshibaEvent(event, { email: "reader@example.org", ip: "192.0.2.10", bounce_classification: "Reputation", ...fields })));
	for (const [reason, lists] of [
		[
			"sip.invaluement.mimecast.org Blocked by ivmSIP and/or ivmSIP/24 - see https://www.invaluement.com/lookup/?item=192.0.2.10. - https://community.mimecast.com/docs/DOC-1369#550",
			["Invaluement"],
		],
		[
			"email sent from 192.0.2.10 found on industry IP blocklists (Spamhaus/Invaluement/ReturnPath) on 2026/12/08 00:34:12 GMT",
			["Invaluement", "Spamhaus", "Validity"],
		],
		["your IP (192.0.2.10) is on our block list. Visit http://www.linuxmagic.com/power_of_ip_reputation.html for more information", ["LinuxMagic"]],
		["JunkMail rejected - mta.example.net [192.0.2.10]:41933 is in an RBL: SPAMRATS IP Addresses See: http://www.spamrats.com/bl?192.0.2.10", ["SpamRATS"]],
		["550 5.7.1 Service unavailable; client host [192.0.2.10] blocked using zen.spamhaus.org", ["Spamhaus"]],
		["550 5.7.1 Unfortunately, messages from [192.0.2.10] weren't sent. Part of their network is on our block list (S3150).", ["Microsoft"]],
		["554 5.7.1 Your IP is listed on a blocklist for sending spam", []],
	]) {
		const refused = plan("bounce", { type: "blocked", reason });
		assert.deepEqual(refused.blocklist, { lists, ip: "192.0.2.10", reason: `Reputation, ${reason}` }, reason);
		assert.deepEqual([refused.isRefusal, refused.firsts, refused.suppression], [false, [], null], `counted against no one: ${reason}`);
	}
	assert.deepEqual(plan("deferred", { reason: "451 4.7.1 Client host [192.0.2.10] blocked using b.barracudacentral.org" }).blocklist?.lists, ["Barracuda"], "a deferral too");
	assert.equal(plan("bounce", { type: "blocked", reason: "blocked using Spamhaus", ip: "not an ip" }).blocklist.ip, null);
	for (const reason of [
		"Recipient server: mx.a.ess.example.barracudanetworks.com stopped responding after the message body. Retrying.",
		"554 5.7.1 URL in the message listed on dbl.spamhaus.org",
		"550 5.7.1 Message contains a URL on ivmURI",
		"550 5.1.1 Recipient not listed in public directory",
		"550 5.2.2 The recipient's mailbox is full",
		"550 5.7.1 Gmail has detected that this message is likely unsolicited mail.",
	]) {
		assert.equal(plan("bounce", { type: "blocked", reason }).blocklist, null, reason);
	}
	assert.equal(plan("delivered").blocklist, null);
});

test("an inbox its provider calls abandoned stops like a hard bounce, for every account; a full one is only noted", () => {
	const plan = (reason, event = "bounce") =>
		getEventPlan(normalizePostshibaEvent(postshibaEvent(event, { type: "blocked", bounce_classification: "Mailbox Unavailable", reason })));
	const abandoned = [
		"The email account that you tried to reach is inactive. For more information, go to https://support.google.com/mail/?p=DisabledUser",
		"The recipient's inbox is out of storage space and inactive. Please direct the recipient to https://support.google.com/mail/?p=OverQuotaPerm",
		"554 30 Sorry, your message to reader@example.org cannot be delivered. This mailbox is disabled (554.30).",
		"Mail received as unauthenticated, incoming to a recipient domain configured in a hosted tenant which has no mail-enabled subscriptions.",
	];
	for (const reason of abandoned) {
		const result = plan(reason);
		assert.match(result.error, /^Hard bounce/, reason);
		assert.deepEqual(result.status, { to: "bounced", from: ["queued", "sent", "failed", "delivered"] });
		assert.equal(result.suppression.contactStatus, "bounced");
		assert.equal(result.globalSuppression.reason, "bounce", "every account skips it");
		assert.equal(result.isMailboxFull, false);
	}
	const full = [
		"Mailbox full. Gave up after 12 hours of retries.",
		"This message could not be delivered because the recipient's mailbox is full.",
		"Remote server returned '554 5.2.2 mailbox full; STOREDRV.Deliver.Exception:QuotaExceededException.MapiExceptionShutoffQuotaExceeded'",
		"The email account that you tried to reach is over quota.",
		"<reader@example.org> user over quota",
		"The recipient's inbox is out of storage space. Please direct the recipient to https://support.google.com/mail/?p=OverQuotaTemp",
	];
	for (const reason of full) {
		const result = plan(reason);
		assert.match(result.error, /^Soft bounce/, reason);
		assert.equal(result.status, null);
		assert.equal(result.suppression, null);
		assert.equal(result.isMailboxFull, true, reason);
	}
	assert.equal(plan("421 4.7.0 [TSS04] Messages from 203.0.113.9 temporarily deferred").isMailboxFull, false);
	assert.equal(plan("The recipient's inbox is out of storage space.", "deferred").isMailboxFull, false, "a deferral is tried again");
	assert.equal(plan("The email account that you tried to reach is inactive.", "deferred").suppression, null);
});

describe("the PostShiba webhook", () => {
	let app;
	let m;
	let alice;
	let bob;

	async function customer(email, slug) {
		const user = await signIn(email);
		await activate(user);
		const url = await as(user, () => catchRedirect(m.newsletters.saveNewsletter(null, form({ name: slug, slug, postalAddress: "1 Main St" }))));
		user.newsletterId = url.split("/").at(-1);
		user.tenantSlug = `mc-${user.accountId}`;
		await m.Account.updateOne({ _id: user.accountId }, { $set: { postshiba: { tenantId: `Tn-${slug}`, tenantSlug: user.tenantSlug, tenantStatus: "active" } } });
		return user;
	}

	async function sentMessage(user, email, fields = {}) {
		const contact = await m.Contact.create({ accountId: user.accountId, newsletterId: user.newsletterId, email, status: "active" });
		const campaignId = new mongoose.Types.ObjectId();
		await m.Campaign.create({ _id: campaignId, accountId: user.accountId, newsletterId: user.newsletterId, subject: "Issue", status: "sent", startedAt: new Date() });
		const message = await m.Message.create({
			kind: "campaign",
			accountId: user.accountId,
			newsletterId: user.newsletterId,
			campaignId,
			contactId: contact._id,
			email,
			status: "sent",
			sentAt: new Date(),
			...fields,
		});
		return { message, contact, campaignId };
	}

	function eventFor(user, message, event, fields = {}) {
		const args = message ? { account_id: String(user.accountId), message_id: String(message._id), kind: "campaign" } : {};
		return {
			event,
			email: message?.email ?? fields.email,
			timestamp: Math.floor(Date.now() / 1000),
			sg_event_id: `capsule-${crypto.randomUUID()}`,
			sg_message_id: `${crypto.randomUUID()}@postshiba.test`,
			tenant_id: user.tenantSlug,
			...args,
			unique_args: args,
			...fields,
		};
	}

	function post(events, { secret = SECRET, timestamp, body = JSON.stringify(events), headers } = {}) {
		const signed = sign(body, { secret, ...(timestamp && { timestamp }) });
		return m.route.POST(
			new Request("http://localhost:3000/api/webhooks/postshiba", {
				method: "POST",
				headers: headers ?? { "content-type": "application/json", "x-capsule-timestamp": signed.timestamp, "x-capsule-signature": signed.signature },
				body,
			})
		);
	}

	before(async () => {
		app = await startTestApp(POSTSHIBA_ENV);
		m = {
			newsletters: await import("../app/(app)/newsletters/actions.js"),
			route: await import("../app/api/webhooks/postshiba/route.js"),
			Account: (await import("../models/Account.js")).default,
			Alert: (await import("../models/Alert.js")).default,
			Campaign: (await import("../models/Campaign.js")).default,
			Contact: (await import("../models/Contact.js")).default,
			Event: (await import("../models/Event.js")).default,
			globalSuppressions: await import("../lib/global-suppressions.js"),
			deadMailboxes: await import("../lib/dead-mailboxes.js"),
			Message: (await import("../models/Message.js")).default,
			Suppression: (await import("../models/Suppression.js")).default,
		};
		alice = await customer("alice-ps@example.com", "alice-ps");
		bob = await customer("bob-ps@example.com", "bob-ps");
	});

	after(() => app?.stop());

	test("only signed, fresh requests are read", async () => {
		const { message } = await sentMessage(alice, "signed@example.org");
		const events = [eventFor(alice, message, "delivered")];
		assert.equal((await post(events, { secret: "forged" })).status, 401);
		assert.equal((await post(events, { timestamp: Math.floor(Date.now() / 1000) - 600 })).status, 401, "stale");
		assert.equal((await post(events, { headers: { "content-type": "application/json" } })).status, 401, "unsigned");
		assert.equal((await m.Message.findOne({ accountId: alice.accountId, _id: message._id }).lean()).status, "sent", "nothing changed");
		assert.equal((await post({ event: "delivered" })).status, 400, "an array of events");

		const response = await post(events);
		assert.equal(response.status, 200);
		assert.deepEqual(await response.json(), { ok: true, handled: 1 });
		const delivered = await m.Message.findOne({ accountId: alice.accountId, _id: message._id }).lean();
		assert.equal(delivered.status, "delivered");
		assert.equal(delivered.providerMessageId, events[0].sg_message_id, "matched from then on by PostShiba's id");

		const secret = process.env.POSTSHIBA_WEBHOOK_SECRET;
		delete process.env.POSTSHIBA_WEBHOOK_SECRET;
		try {
			assert.equal((await post(events)).status, 503);
		} finally {
			process.env.POSTSHIBA_WEBHOOK_SECRET = secret;
		}
	});

	test("servers of 3 recipient domains refusing emails over a blocklist of the sending IP within the hour tell the admins once, and count against no one", async () => {
		const ip = "192.0.2.77";
		const reason = "sip.invaluement.mimecast.org Blocked by ivmSIP and/or ivmSIP/24 - see https://www.invaluement.com/lookup/?item=192.0.2.77";
		const key = "refusals-blocklist:invaluement";
		const refuse = async (user, email) => {
			const sent = await sentMessage(user, email);
			const blocked = eventFor(user, sent.message, "bounce", { type: "blocked", bounce_classification: "Unclassified", reason, ip });
			assert.equal((await post([blocked])).status, 200);
			return sent;
		};
		const refused = [
			await refuse(alice, "first@one.example"),
			await refuse(alice, "second@one.example"),
			await refuse(alice, "third@one.example"),
			await refuse(alice, "first@two.example"),
		];
		assert.equal(await m.Alert.exists({ accountId: null, key }), null, "2 domains, however many emails");
		refused.push(await refuse(alice, "first@three.example"));
		const alert = await m.Alert.findOne({ accountId: null, key }).lean();
		assert.equal(alert?.title, "A sending IP is on a blocklist", "the 3rd domain tells the admins");
		const [occurrence] = alert.occurrences;
		assert.match(occurrence.detail, /^Servers of 3 recipient domains or more refused or deferred emails from 192\.0\.2\.77 within the hour over Invaluement, the last one three\.example/);
		assert.ok(occurrence.detail.includes("Blocked by ivmSIP"), "with the server's words");
		assert.ok(!JSON.stringify(alert).includes("first@three.example"), "without the reader's address");
		assert.match(occurrence.action, /stop whoever got it listed, then ask the email provider to request its delisting\.$/);

		await refuse(alice, "first@four.example");
		assert.equal((await m.Alert.findOne({ accountId: null, key }).lean()).count, 1, "once while the listing goes on");
		const linuxMagic = "your IP (192.0.2.77) is on our block list. Visit http://www.linuxmagic.com/power_of_ip_reputation.html for more information";
		for (const email of ["a@five.example", "b@six.example", "c@seven.example"]) {
			const sent = await sentMessage(alice, email);
			await post([eventFor(alice, sent.message, "deferred", { reason: linuxMagic, ip })]);
		}
		assert.ok(await m.Alert.exists({ accountId: null, key: "refusals-blocklist:linuxmagic" }), "another list's servers, deferring, tell the admins too");
		for (const { message, contact, campaignId } of refused) {
			const after = await m.Message.findOne({ accountId: message.accountId, _id: message._id }).lean();
			assert.deepEqual([after.status, after.refusedAt], ["sent", undefined], "the email stays sent, not refused by its reader");
			assert.equal((await m.Contact.findOne({ accountId: message.accountId, _id: contact._id }).lean()).status, "active");
			assert.equal((await m.Campaign.findOne({ accountId: message.accountId, _id: campaignId }).lean()).stats?.refused ?? 0, 0);
		}
		assert.equal((await m.Account.findById(alice.accountId).lean()).status, "active");
	});

	test("a hard bounce lands in its account only: message, contact, suppression and the account check", async () => {
		const { message, contact } = await sentMessage(alice, "shared-reader@example.org");
		const bobContact = await m.Contact.create({ accountId: bob.accountId, newsletterId: bob.newsletterId, email: "shared-reader@example.org", status: "active" });
		const bounce = eventFor(alice, message, "bounce", { type: "bounce", status: "5.1.1", reason: "550 5.1.1 unknown user" });
		assert.equal((await post([bounce])).status, 200);
		assert.equal((await post([bounce])).status, 200, "redelivered");

		assert.equal((await m.Message.findOne({ accountId: alice.accountId, _id: message._id }).lean()).status, "bounced");
		assert.equal((await m.Contact.findOne({ accountId: alice.accountId, _id: contact._id }).lean()).status, "bounced");
		assert.ok(await m.Suppression.exists({ accountId: alice.accountId, email: "shared-reader@example.org", reason: "bounce" }));
		assert.equal(await m.Event.countDocuments({ accountId: alice.accountId, providerEventId: bounce.sg_event_id }), 1, "recorded once");
		assert.ok((await m.Account.findById(alice.accountId).lean()).health.checkedAt, "the 7-day check ran");

		assert.equal((await m.Contact.findOne({ accountId: bob.accountId, _id: bobContact._id }).lean()).status, "active", "Bob's contact with the same address stays");
		assert.equal(await m.Suppression.countDocuments({ accountId: bob.accountId }), 0);
		assert.equal(await m.Event.countDocuments({ accountId: bob.accountId }), 0);
	});

	test("an abandoned inbox stops its contact for every account; a mailbox still full a week on, with nothing delivered since, stops too", async () => {
		const { message, contact } = await sentMessage(alice, "gone-reader@example.org");
		const inactive = { type: "blocked", bounce_classification: "Mailbox Unavailable", status: "5.2.1", reason: "The email account that you tried to reach is inactive." };
		assert.equal((await post([eventFor(alice, message, "bounce", inactive)])).status, 200);
		assert.equal((await m.Message.findOne({ accountId: alice.accountId, _id: message._id }).lean()).status, "bounced");
		assert.equal((await m.Contact.findOne({ accountId: alice.accountId, _id: contact._id }).lean()).status, "bounced");
		const isListed = async (email) => (await m.globalSuppressions.findGloballySuppressed([email])).has(email);
		assert.equal(await isListed("gone-reader@example.org"), true, "every account skips it");

		const DAY = 24 * 3_600_000;
		const now = Date.now();
		const first = await sentMessage(alice, "full-reader@example.org", { sentAt: new Date(now - 30 * DAY) });
		const contactId = first.contact._id;
		// Each one from an issue of its own.
		const another = (fields) =>
			m.Message.create({ kind: "campaign", accountId: alice.accountId, newsletterId: alice.newsletterId, campaignId: new mongoose.Types.ObjectId(), contactId, email: "full-reader@example.org", status: "sent", ...fields });
		const fullAt = (msg, at) =>
			eventFor(alice, msg, "bounce", { type: "blocked", bounce_classification: "Mailbox Unavailable", status: "4.2.2", reason: "Mailbox full. Gave up after 12 hours of retries.", timestamp: Math.floor(at / 1000) });
		const stored = () => m.Contact.findOne({ accountId: alice.accountId, _id: contactId }).lean();

		await post([fullAt(first.message, now - 30 * DAY)]);
		assert.deepEqual([(await stored()).status, (await stored()).mailboxFullAt.getTime()], ["active", Math.floor((now - 30 * DAY) / 1000) * 1000]);
		// An email reached it in between: its next full bounce starts the count again.
		await another({ status: "delivered", sentAt: new Date(now - 29 * DAY), deliveredAt: new Date(now - 29 * DAY) });
		await post([fullAt(await another({ sentAt: new Date(now - 20 * DAY) }), now - 20 * DAY)]);
		assert.equal((await stored()).mailboxFullAt.getTime(), Math.floor((now - 20 * DAY) / 1000) * 1000);
		await post([fullAt(await another({ sentAt: new Date(now - 15 * DAY) }), now - 15 * DAY)]);
		assert.equal((await stored()).status, "active", "full for 5 days");

		await post([fullAt(await another({ sentAt: new Date(now - 10 * DAY) }), now - 10 * DAY)]);
		const stopped = await stored();
		assert.deepEqual([stopped.status, stopped.mailboxFullAt], ["bounced", undefined]);
		assert.ok(await m.Suppression.exists({ accountId: alice.accountId, email: "full-reader@example.org", reason: "bounce", detail: "mailbox full" }));
		assert.equal(await isListed("full-reader@example.org"), false, "for its account only");
	});

	test("a contact whose mailbox came back abandoned in a soft bounce of the last 60 days stops once, for every account, unless an email reached it since", async () => {
		const DAY = 24 * 3_600_000;
		const now = Date.now();
		const isListed = async (email) => (await m.globalSuppressions.findGloballySuppressed([email])).has(email);
		const inactive = "Soft bounce: The email account that you tried to reach is inactive. For more information, go to https://support.google.com/mail/?p=DisabledUser";
		// An email of a past send, soft bounced daysAgo with error, as such bounces were kept before they stopped contacts.
		async function bouncedBefore(email, error, daysAgo) {
			const sent = await sentMessage(alice, email, { error, sentAt: new Date(now - daysAgo * DAY) });
			await m.Event.create({ accountId: alice.accountId, type: "bounce", messageId: sent.message._id, email, occurredAt: new Date(now - daysAgo * DAY) });
			return sent;
		}
		const dead = await bouncedBefore("dead-mailbox@example.org", inactive, 10);
		const back = await bouncedBefore("back-mailbox@example.org", inactive, 20);
		await m.Message.create({ kind: "campaign", accountId: alice.accountId, newsletterId: alice.newsletterId, campaignId: new mongoose.Types.ObjectId(), contactId: back.contact._id, email: "back-mailbox@example.org", status: "delivered", sentAt: new Date(now - 5 * DAY), deliveredAt: new Date(now - 5 * DAY) });
		const full = await bouncedBefore("full-mailbox@example.org", "Soft bounce: Mailbox full. Gave up after 12 hours of retries.", 10);
		const old = await bouncedBefore("old-dead-mailbox@example.org", inactive, 70);
		const statusOf = async ({ contact }) => (await m.Contact.findOne({ accountId: alice.accountId, _id: contact._id }).lean()).status;

		const first = await m.deadMailboxes.settleDeadMailboxes();
		assert.equal(first.settled, 1);
		assert.deepEqual(await Promise.all([dead, back, full, old].map(statusOf)), ["bounced", "active", "active", "active"]);
		assert.ok(await m.Suppression.exists({ accountId: alice.accountId, email: "dead-mailbox@example.org", reason: "bounce", detail: "mailbox inactive" }));
		assert.equal(await isListed("dead-mailbox@example.org"), true, "every account skips it");
		assert.equal(await isListed("back-mailbox@example.org"), false);
		assert.equal((await m.Message.findOne({ accountId: alice.accountId, _id: dead.message._id }).lean()).status, "sent", "its send keeps the counts it had");

		assert.equal((await m.deadMailboxes.settleDeadMailboxes()).settled, 0, "once");
	});

	test("an email Microsoft deferred because its domain has no mailboxes left stops its contact once it gives up, not while it may still go through", async () => {
		const now = Date.now();
		const noMailboxes =
			"Mail received as unauthenticated, incoming to a recipient domain configured in a hosted tenant which has no mail-enabled subscriptions. ATTR5";
		const gaveUp = "Soft bounce: Mailbox Unavailable, PostShiba: stopped retrying after 48 hours";
		// Deferred every few hours for two days with Microsoft's words, then given up, or taken after all.
		async function deferred(email, { gives = true } = {}) {
			const sent = await sentMessage(alice, email, { sentAt: new Date(now - 3 * 24 * 3_600_000) });
			for (const hoursAgo of [70, 60, 50]) {
				await m.Event.create({ accountId: alice.accountId, type: "deferred", messageId: sent.message._id, email, occurredAt: new Date(now - hoursAgo * 3_600_000), data: { event: "deferred", reason: noMailboxes } });
			}
			if (gives) {
				await m.Message.updateOne({ accountId: alice.accountId, _id: sent.message._id }, { $set: { error: gaveUp } });
				await m.Event.create({ accountId: alice.accountId, type: "bounce", messageId: sent.message._id, email, occurredAt: new Date(now - 24 * 3_600_000), data: { event: "bounce", reason: "Mailbox Unavailable" } });
			} else {
				await m.Message.updateOne({ accountId: alice.accountId, _id: sent.message._id }, { $set: { status: "delivered", deliveredAt: new Date(now - 40 * 3_600_000) } });
			}
			return sent;
		}
		const gone = await deferred("gone@tenant.example");
		const through = await deferred("through@tenant.example", { gives: false });
		const statusOf = async ({ contact }) => (await m.Contact.findOne({ accountId: alice.accountId, _id: contact._id }).lean()).status;
		const stillTrying = await sentMessage(alice, "still-trying@tenant.example", { sentAt: new Date(now - 3_600_000) });
		await m.Event.create({ accountId: alice.accountId, type: "deferred", messageId: stillTrying.message._id, email: "still-trying@tenant.example", occurredAt: new Date(now - 1_800_000), data: { event: "deferred", reason: noMailboxes } });

		assert.equal((await m.deadMailboxes.settleDeadMailboxes()).settled, 1);
		assert.deepEqual(await Promise.all([gone, through, stillTrying].map(statusOf)), ["bounced", "active", "active"]);
		assert.ok(await m.Suppression.exists({ accountId: alice.accountId, email: "gone@tenant.example", reason: "bounce", detail: "mailbox inactive" }));
	});

	test("an event whose tenant isn't the account its unique args name is ignored", async () => {
		const { message } = await sentMessage(alice, "spoof@example.org");
		const spoofed = eventFor(alice, message, "bounce", { type: "bounce", tenant_id: bob.tenantSlug });
		assert.equal((await post([spoofed])).status, 200);
		assert.equal((await m.Message.findOne({ accountId: alice.accountId, _id: message._id }).lean()).status, "sent");
		assert.equal(await m.Suppression.countDocuments({ email: "spoof@example.org" }).setOptions({ crossAccount: true }), 0);

		const { message: bobMessage } = await sentMessage(bob, "bob-only@example.org");
		const crossed = eventFor(alice, bobMessage, "spamreport");
		assert.equal((await post([crossed])).status, 200);
		assert.equal((await m.Message.findOne({ accountId: bob.accountId, _id: bobMessage._id }).lean()).status, "sent", "Bob's message isn't in Alice's account");
		assert.equal(await m.Suppression.countDocuments({ accountId: bob.accountId }), 0);
	});

	test("without unique args the tenant names the account, and suppressions still apply there", async () => {
		await m.Contact.create({ accountId: bob.accountId, newsletterId: bob.newsletterId, email: "no-args@example.org", status: "active" });
		const aliceContact = await m.Contact.create({ accountId: alice.accountId, newsletterId: alice.newsletterId, email: "no-args@example.org", status: "active" });
		const spam = eventFor(bob, null, "spamreport", { email: "no-args@example.org" });
		assert.equal((await post([spam])).status, 200);
		assert.ok(await m.Suppression.exists({ accountId: bob.accountId, email: "no-args@example.org", reason: "complaint" }));
		assert.equal((await m.Contact.findOne({ accountId: bob.accountId, email: "no-args@example.org" }).lean()).status, "complained");
		assert.equal((await m.Contact.findOne({ accountId: alice.accountId, _id: aliceContact._id }).lean()).status, "active");

		assert.equal((await post([eventFor({ tenantSlug: "mc-000000000000000000000000" }, null, "bounce", { email: "x@example.org", type: "bounce" })])).status, 200);
		assert.equal((await post([{ event: "delivered", email: "test@example.com", timestamp: 1, test: true }])).status, 200, "PostShiba's test event");
	});

	test("a late bounce or spam report, without unique args and with its id hyphenated, still lands on its email", async () => {
		const bounceId = "c1beaff0-ce5c-11f1-8357-d2aea50a6cd7";
		const { message, contact, campaignId } = await sentMessage(alice, "late-bounce@example.org");
		assert.equal((await post([eventFor(alice, message, "delivered", { sg_message_id: bounceId.replace(/-/g, "") })])).status, 200);
		const lateBounce = eventFor(alice, null, "bounce", {
			email: "late-bounce@example.org",
			type: "bounce",
			status: "5.1.1",
			reason: "550 5.1.1 user unknown",
			bounce_classification: "Invalid Address",
			sg_message_id: bounceId,
		});
		assert.equal((await post([lateBounce])).status, 200);
		const bounced = await m.Message.findOne({ accountId: alice.accountId, _id: message._id }).lean();
		assert.equal(bounced.status, "bounced");
		assert.ok(bounced.bouncedAt);
		assert.equal((await m.Campaign.findOne({ accountId: alice.accountId, _id: campaignId }).lean()).stats.bounced, 1);
		assert.equal((await m.Contact.findOne({ accountId: alice.accountId, _id: contact._id }).lean()).status, "bounced");

		const complaintId = "d072fe85-cdf3-11f1-8111-d688540e9bd3";
		const { message: read, campaignId: readCampaignId } = await sentMessage(alice, "late-complaint@example.org");
		assert.equal((await post([eventFor(alice, read, "delivered", { sg_message_id: complaintId.replace(/-/g, "") })])).status, 200);
		const lateComplaint = eventFor(alice, null, "spamreport", { email: "late-complaint@example.org", sg_message_id: complaintId.toUpperCase() });
		assert.equal((await post([lateComplaint])).status, 200);
		assert.equal((await m.Message.findOne({ accountId: alice.accountId, _id: read._id }).lean()).status, "complained");
		assert.equal((await m.Campaign.findOne({ accountId: alice.accountId, _id: readCampaignId }).lean()).stats.complained, 1);
	});

	test("PostShiba's own unsubscribe link unsubscribes the address across the account, and a drop of a suppressed address suppresses it", async () => {
		const { message, contact, campaignId } = await sentMessage(alice, "leaving@example.org");
		assert.equal((await post([eventFor(alice, message, "unsubscribe")])).status, 200);
		const left = await m.Contact.findOne({ accountId: alice.accountId, _id: contact._id }).lean();
		assert.equal(left.status, "unsubscribed");
		assert.ok(left.unsubscribedAt);
		assert.equal((await m.Campaign.findOne({ accountId: alice.accountId, _id: campaignId }).lean()).stats.unsubscribed, 1);

		const { message: dropped } = await sentMessage(alice, "dropped@example.org");
		assert.equal((await post([eventFor(alice, dropped, "dropped", { reason: "Bounced Address" })])).status, 200);
		const failed = await m.Message.findOne({ accountId: alice.accountId, _id: dropped._id }).lean();
		assert.deepEqual([failed.status, failed.error], ["failed", "Dropped by PostShiba: Bounced Address"]);
		assert.equal((await m.Suppression.findOne({ accountId: alice.accountId, email: "dropped@example.org" }).lean()).reason, "provider");
	});

	test("events the database fails on answer 500, so PostShiba retries them, and alert the admins only once it kept failing for over 5 minutes", async (t) => {
		const { message } = await sentMessage(alice, "failover@example.org");
		const deliver = () => post([eventFor(alice, message, "delivered")]).then(({ status }) => status);
		const alerts = () => platformEmails.filter(({ subject }) => subject === "[MailCheap] Action needed: Webhook failing");
		const realNow = Date.now;
		const { error, warn } = console;
		let offset = 0;
		Date.now = () => realNow() + offset;
		console.error = console.warn = () => {};
		try {
			const failover = t.mock.method(m.Account, "findById", () => {
				throw new Error("connect ECONNREFUSED 192.0.2.10:27017");
			});
			assert.deepEqual(await Promise.all(Array.from({ length: 14 }, deliver)), Array(14).fill(500));
			offset += 6 * 60_000;
			assert.equal(await deliver(), 500);
			assert.deepEqual(alerts(), [], "a blip, however many events it fails at once, needs no one");

			offset += 6 * 60_000;
			assert.equal(await deliver(), 500);
			const [alert, ...more] = alerts();
			assert.equal(more.length, 0);
			assert.match(
				alert?.text ?? "",
				/^Action needed: Check the logs\. PostShiba retries each event 6 times over about a day, and bounces and complaints go uncounted meanwhile\.\n\nWebhook failing\npostshiba-webhook kept failing for over 5 minutes: connect ECONNREFUSED 192\.0\.2\.10:27017\.\n/
			);

			failover.mock.restore();
			assert.equal(await deliver(), 200, "PostShiba's next try goes through");
		} finally {
			Date.now = realNow;
			Object.assign(console, { error, warn });
		}
		assert.equal((await m.Message.findOne({ accountId: alice.accountId, _id: message._id }).lean()).status, "delivered");
	});
});
