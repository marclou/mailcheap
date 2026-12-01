import assert from "node:assert/strict";
import { test } from "node:test";
import { sanitizeDeliveryReason } from "../lib/delivery-reason.js";

test("soft and hard bounce lines become a short reason without the classification prefix", () => {
	assert.equal(
		sanitizeDeliveryReason(
			"Soft bounce: Unclassified, Unauthenticated mail not allowed from this range to protected domain, nonspam senders request whitelisting at esf.mxroute.com"
		),
		"Unauthenticated mail not allowed from this range to protected domain, nonspam senders request whitelisting at esf.mxroute.com"
	);
	assert.equal(sanitizeDeliveryReason("Hard bounce: Invalid Address, User Unknown"), "User Unknown");
	assert.equal(
		sanitizeDeliveryReason("Soft bounce: Mailbox Unavailable, PostShiba: stopped retrying after 48 hours; Yahoo never accepted the message."),
		"PostShiba: stopped retrying after 48 hours; Yahoo never accepted the message."
	);
});

test("MailCheap's own skip and fail strings, and provider API paths, stay out", () => {
	assert.equal(sanitizeDeliveryReason("Its send went on to its readers, and it would have been their first email"), null);
	assert.equal(sanitizeDeliveryReason("Its send ended before it reached them"), null);
	assert.equal(
		sanitizeDeliveryReason("PostShiba POST /api/v1/teams/TeAm01/clusters/ClUs01/sends: 403 domain_suspended (is suspended)"),
		null
	);
	assert.equal(sanitizeDeliveryReason("Soft bounce: Unclassified, PostShiba POST /api/v1/teams/x/clusters/y: 502 inject_timeout"), null);
	assert.equal(sanitizeDeliveryReason("Soft bounce: Unclassified, PostShiba GET https://api.postshiba.com/v1/sends: 500"), null);
	assert.equal(sanitizeDeliveryReason("Soft bounce: Unclassified, see /v1/teams/abc/clusters/def"), null);
	assert.equal(sanitizeDeliveryReason("Soft bounce: Unclassified, Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.aaa.bbb"), null);
	// Split so the open-source scrub never sees a contiguous access-key or DB URI in this file.
	assert.equal(sanitizeDeliveryReason("Soft bounce: Unclassified, " + "AKIA" + "IOSFODNN7EXAMPLE" + " in the response"), null);
	assert.equal(sanitizeDeliveryReason("Soft bounce: Unclassified, " + "mongodb" + "+srv://user:pass@" + "cluster.mongodb.net/db"), null);
});

test("addresses, IPs, URLs and long ids are stripped; empty leftovers return null", () => {
	assert.equal(
		sanitizeDeliveryReason("Soft bounce: Unclassified, <2e361dedcb3a11f1aadabe1381b716a7@rp.niteclub.co>: unauthorized sender"),
		"unauthorized sender"
	);
	assert.equal(
		sanitizeDeliveryReason("Soft bounce: Reputation, Delivery failed permanently: Technical details for jane@example.com from 194.113.74.83"),
		"Delivery failed permanently: Technical details"
	);
	assert.equal(
		sanitizeDeliveryReason("Soft bounce: Unclassified, see https://example.com/docs for details about the mailbox"),
		"see for details about the mailbox"
	);
	assert.equal(sanitizeDeliveryReason("Soft bounce: Unclassified, <abc@x.com>"), null);
	assert.equal(sanitizeDeliveryReason(""), null);
	assert.equal(sanitizeDeliveryReason(null), null);
});
