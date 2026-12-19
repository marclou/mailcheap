import assert from "node:assert/strict";
import { test } from "node:test";
import { LIMITS } from "../lib/config.js";
import { getFirstSendProblem } from "../lib/first-send.js";
import { judgeRates } from "../lib/rate-levels.js";
import { getAccountCheckWindow, getAccountRateProblem, getCampaignRateProblem } from "../lib/sending-rules.js";

const level = (counts) => judgeRates(counts)?.level ?? null;

test("the levels live in one place", () => {
	assert.deepEqual(LIMITS.pause, {
		bounceRate: 0.025,
		minBounces: 5,
		complaintRate: 0.0008,
		minComplaints: 2,
		refusalRate: 0.02,
		minRefusals: 10,
		unsubscribeRate: 0.02,
		minUnsubscribes: 20,
	});
	assert.deepEqual(LIMITS.hold, { refusalRate: 0.05, minRefusals: 25 });
	assert.deepEqual(LIMITS.block, { bounceRate: 0.05, minBounces: 10, complaintRate: 0.003, minComplaints: 3 });
});

test("inbox refusals: 10 at least to pause over 2%, 25 at least to wait for an admin over 5%, and never a block", () => {
	assert.equal(level({ sent: 100, refused: 9 }), null, "9 refusals, at 9%");
	assert.equal(level({ sent: 400, refused: 10 }), "pause", "10 refusals at 2.5%");
	assert.equal(level({ sent: 500, refused: 10 }), null, "10 refusals at exactly 2%");
	assert.equal(level({ sent: 50, refused: 24 }), "pause", "24 refusals only pause, even at 48%");
	assert.equal(level({ sent: 499, refused: 25 }), "hold", "25 refusals just over 5%");
	assert.equal(level({ sent: 500, refused: 25 }), "pause", "25 refusals at exactly 5%");
	assert.equal(level({ sent: 735, refused: 225 }), "hold", "a list inboxes don't want: 31% refused");
	assert.equal(level({ sent: 100, refused: 100 }), "hold", "every email refused waits for an admin, and never blocks");
	assert.deepEqual(judgeRates({ sent: 3503, refused: 2140 }), { level: "hold", metric: "refusal", rate: 2140 / 3503, limit: 0.05 });
	assert.equal(level({ sent: 100_000, refused: 50 }), null, "a good list's few refusals");
	assert.deepEqual(judgeRates({ sent: 1000, bounced: 30, refused: 40 }), { level: "pause", metric: "bounce", rate: 0.03, limit: 0.025 }, "bounces first");
	assert.deepEqual(judgeRates({ sent: 1000, bounced: 30, refused: 600 }), { level: "hold", metric: "refusal", rate: 0.6, limit: 0.05 }, "a hold before a pause");
	assert.deepEqual(judgeRates({ sent: 1000, bounced: 60, refused: 600 }), { level: "block", metric: "bounce", rate: 0.06, limit: 0.05 }, "a block before a hold");
});

test("complaints: one never counts, two pause over 0.08%, three block over 0.3%", () => {
	assert.equal(level({ sent: 100, complained: 1 }), null, "1 complaint, at 1%");
	assert.equal(level({ sent: 10, complained: 1 }), null, "1 complaint, at 10%");
	assert.equal(level({ sent: 1000, complained: 2 }), "pause", "2 complaints at 0.20%");
	assert.equal(level({ sent: 100, complained: 2 }), "pause", "2 complaints never block, even at 2%");
	assert.equal(level({ sent: 2500, complained: 2 }), null, "exactly 0.08% is under");
	assert.equal(level({ sent: 999, complained: 3 }), "block", "3 complaints just over 0.3%");
	assert.equal(level({ sent: 1000, complained: 3 }), "pause", "3 complaints at exactly 0.3%");
	assert.equal(level({ sent: 1001, complained: 3 }), "pause", "3 complaints just under 0.3%");
	assert.equal(level({ sent: 3750, complained: 3 }), null, "3 complaints at 0.08%");
});

test("complaints from new form signups only pause, past the block level too, and the place says so", () => {
	assert.equal(level({ sent: 100, complained: 4, signupComplained: 1 }), "block", "3 from older contacts");
	assert.deepEqual(judgeRates({ sent: 100, complained: 4, signupComplained: 2 }), { level: "pause", metric: "complaint", rate: 0.04, limit: 0.003, isFromSignups: true });
	assert.equal(judgeRates({ sent: 100, complained: 2, signupComplained: 2 }).isFromSignups, undefined, "under the block level, a pause like any");
	assert.equal(level({ sent: 100, complained: 4, signupComplained: 4, refused: 30 }), "hold", "refusals far over the pause level still wait for an admin");
	assert.equal(level({ sent: 100, complained: 4, signupComplained: 4, refused: 20 }), "pause", "under the hold level, the complaints' pause");
	assert.deepEqual(getCampaignRateProblem({ sent: 100, complained: 4, signupComplained: 4 }), {
		level: "pause",
		metric: "complaint",
		isFromSignups: true,
		reason: "Complaint rate of 4.00% on this campaign (limit 0.30%), from contacts who signed up through your form in the last 3 days. Check where your latest signups come from before you resume",
	});
	assert.match(getAccountRateProblem({ sent: 100, complained: 4, signupComplained: 4 }).reason, /, from contacts who signed up through your form in the last 3 days\. Nothing is paused/);
});

test("bounced signup emails to new form signups only pause, past the block level too; other bounces still block", () => {
	assert.deepEqual(judgeRates({ sent: 20, bounced: 12, signupBounced: 12 }), { level: "pause", metric: "bounce", rate: 0.6, limit: 0.05, isFromSignups: true });
	assert.equal(level({ sent: 100, bounced: 12, signupBounced: 2 }), "block", "10 from anyone else");
	assert.equal(level({ sent: 100, bounced: 12, signupBounced: 3, complained: 4, signupComplained: 4 }), "pause", "neither blocks");
	assert.equal(level({ sent: 100, bounced: 12, signupBounced: 12, complained: 4 }), "block", "the complaints still do");
	assert.match(getAccountRateProblem({ sent: 20, bounced: 12, signupBounced: 12 }).reason, /^Bounce rate of 60\.00% .*, from contacts who signed up through your form in the last 3 days\. Nothing is paused/);
});

test("unsubscribes: 20 at least to pause over 2%, and never more than a pause", () => {
	assert.equal(level({ sent: 500, unsubscribed: 19 }), null, "19 unsubscribes, at 3.8%");
	assert.equal(level({ sent: 900, unsubscribed: 20 }), "pause", "20 unsubscribes at 2.22%");
	assert.equal(level({ sent: 1000, unsubscribed: 20 }), null, "20 unsubscribes at exactly 2%");
	assert.equal(level({ sent: 100, unsubscribed: 90 }), "pause", "90% only pauses");
	assert.equal(level({ sent: 10_000, unsubscribed: 60 }), null, "a list readers asked for: 0.6%");
	assert.deepEqual(judgeRates({ sent: 1000, bounced: 30, unsubscribed: 50 }), { level: "pause", metric: "bounce", rate: 0.03, limit: 0.025 }, "the others first");
	assert.equal(level({ sent: 1000, complained: 4, unsubscribed: 50 }), "block", "a block before an unsubscribe pause");

	assert.deepEqual(
		getCampaignRateProblem({ sent: 1000, unsubscribed: 30 }, { sent: 100, unsubscribed: 40 }),
		{ level: "pause", metric: "unsubscribe", reason: "Unsubscribe rate of 2.73% on this campaign (limit 2.00%). Check that these contacts expect your emails before you resume." },
		"last-chance emails count as sent, and the readers they let go don't count"
	);
	assert.deepEqual(getFirstSendProblem({ sent: 1000, unsubscribed: 25 }), {
		level: "pause",
		metric: "unsubscribe",
		reason: "The first 1000 new contacts had an unsubscribe rate of 2.50% (limit 2.00%)",
	});
	assert.deepEqual(getAccountRateProblem({ sent: 2000, unsubscribed: 60 }), {
		level: "pause",
		metric: "unsubscribe",
		reason: "Unsubscribe rate of 3.00% over the last 7 days (limit 2.00%). Nothing is paused: check that your contacts expect your emails.",
	});
});

test("hard bounces: 5 at least to pause over 2.5%, 10 at least to block over 5%", () => {
	assert.equal(level({ sent: 100, bounced: 4 }), null, "4 bounces, at 4%");
	assert.equal(level({ sent: 100, bounced: 5 }), "pause", "5 bounces at 5%");
	assert.equal(level({ sent: 200, bounced: 5 }), null, "5 bounces at exactly 2.5%");
	assert.equal(level({ sent: 20, bounced: 9 }), "pause", "9 bounces never block, even at 45%");
	assert.equal(level({ sent: 199, bounced: 10 }), "block", "10 bounces just over 5%");
	assert.equal(level({ sent: 200, bounced: 10 }), "pause", "10 bounces at exactly 5%");
	assert.equal(level({ sent: 0, bounced: 10 }), null);
});

test("each place words its level: a campaign, a first send's slice, the last 7 days", () => {
	assert.deepEqual(getCampaignRateProblem({ sent: 900, bounced: 22 }, { sent: 100, bounced: 4 }), {
		level: "pause",
		metric: "bounce",
		reason:
			"Bounce rate of 2.60% on this campaign (limit 2.50%). Check where these contacts came from before you resume: at 5.00% with 10 bounces, the account is blocked.",
	});
	assert.equal(getCampaignRateProblem({ sent: 900, bounced: 6 }, { sent: 100, bounced: 4 }), null, "last-chance emails count too: 1.00% in all");
	assert.deepEqual(getCampaignRateProblem({ sent: 900, complained: 1 }, { sent: 100, complained: 3 }), {
		level: "block",
		metric: "complaint",
		reason: "Complaint rate of 0.40% on a campaign (limit 0.30%)",
	});
	assert.match(getCampaignRateProblem({ sent: 1000, complained: 2 }).reason, /^Complaint rate of 0.20% on this campaign \(limit 0.08%\)\. Check that these contacts asked/);
	assert.deepEqual(getCampaignRateProblem({ sent: 900, refused: 20 }, { sent: 100, refused: 5 }), {
		level: "pause",
		metric: "refusal",
		reason:
			"Refusal rate of 2.50% on this campaign (limit 2.00%). Inboxes like Gmail refuse emails they read as unsolicited: check that these contacts asked for your emails before you resume: at 5.00% with 25 refusals, a person at MailCheap takes a look before the rest goes out.",
	});
	assert.deepEqual(
		getCampaignRateProblem({ sent: 400, refused: 30 }),
		{ level: "hold", metric: "refusal", reason: "Refusal rate of 7.50% on this campaign (limit 5.00%)" },
		"7.50% refused waits for an admin, and never blocks: what the admins read, its owner reads that a person takes a look"
	);

	assert.deepEqual(getFirstSendProblem({ sent: 200, bounced: 6 }), {
		level: "pause",
		metric: "bounce",
		reason: "The first 200 new contacts had a bounce rate of 3.00% (limit 2.50%)",
	});
	assert.deepEqual(getFirstSendProblem({ sent: 200, bounced: 12 }), {
		level: "block",
		metric: "bounce",
		reason: "The first 200 new contacts had a bounce rate of 6.00% (limit 5.00%)",
	});
	assert.equal(getFirstSendProblem({ sent: 200, complained: 1 }), null);
	assert.deepEqual(getFirstSendProblem({ sent: 1000, refused: 24 }), {
		level: "pause",
		metric: "refusal",
		reason: "The first 1000 new contacts had a refusal rate of 2.40% (limit 2.00%)",
	});
	assert.deepEqual(getFirstSendProblem({ sent: 200, refused: 61 }), {
		level: "hold",
		metric: "refusal",
		reason: "The first 200 new contacts had a refusal rate of 30.50% (limit 5.00%)",
	});

	assert.deepEqual(getAccountRateProblem({ sent: 600, delivered: 580, bounced: 36 }), {
		level: "block",
		reason: "Bounce rate of 6.00% over the last 7 days (limit 5.00%)",
	});
	assert.match(getAccountRateProblem({ sent: 600, bounced: 16 }).reason, /^Bounce rate of 2.67% over the last 7 days \(limit 2.50%\)\. Nothing is paused/);
	assert.equal(getAccountRateProblem({ sent: 600, bounced: 16 }).level, "pause");
	assert.equal(
		getAccountRateProblem({ sent: 600, refused: 15 }).reason,
		"Refusal rate of 2.50% over the last 7 days (limit 2.00%). Nothing is paused: check where your recent contacts came from."
	);
	assert.deepEqual(
		getAccountRateProblem({ sent: 400, refused: 30 }),
		{
			level: "pause",
			metric: "refusal",
			reason: "Refusal rate of 7.50% over the last 7 days (limit 5.00%). Nothing is paused: check where your recent contacts came from.",
		},
		"the account's last days only warn: what's held is a send"
	);
});

test("the account check adds up the last 7 days, or the days since an admin unblocked it", () => {
	const now = new Date("2026-11-02T16:00:00Z");
	const weekAgo = new Date("2026-10-26T16:00:00Z");
	assert.deepEqual(getAccountCheckWindow(now, undefined), { since: weekAgo, where: "over the last 7 days" });
	assert.deepEqual(getAccountCheckWindow(now, new Date("2026-10-20T09:00:00Z")), { since: weekAgo, where: "over the last 7 days" }, "an older unblock");
	const unblockedAt = new Date("2026-11-02T15:27:00Z");
	const window = getAccountCheckWindow(now, unblockedAt);
	assert.deepEqual(window, { since: unblockedAt, where: "since the account was unblocked" });
	assert.equal(getAccountRateProblem({ sent: 120, bounced: 11 }, window.where).reason, "Bounce rate of 9.17% since the account was unblocked (limit 5.00%)");
});
