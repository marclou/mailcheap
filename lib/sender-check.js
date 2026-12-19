import "server-only";
import { codedError } from "@/lib/account-state";
import { sendAlert } from "@/lib/alerts";
import { getAppUrl } from "@/lib/config";
import { connectDb } from "@/lib/db";
import { wasNewerHoldDiscarded } from "@/lib/sender-review";
import { SENDER_CHECK_PAUSE_CODE, SENDER_PAUSE_REASONS } from "@/lib/sender-review-codes";
import { publishJob, queueCampaign } from "@/lib/sending";
import { isObjectIdString } from "@/lib/validation";
import Campaign from "@/models/Campaign";

const RETRY_MINUTES = 10;

function quote(text) {
	return `“${String(text ?? "").trim() || "Untitled"}”`;
}

// A send whose newsletter's review couldn't run yet ("checking", lib/sender-review.js) waits, paused where it was
// (heldStatuses), and goes on through the review again RETRY_MINUTES later (retrySenderCheck), until the review runs or
// gives up. Without heldStatuses, like sending a sent issue to more contacts, it refuses instead. The job goes first: a
// send never waits with nothing to take it on.
export async function holdForSenderCheck({ campaign, heldStatuses, now = new Date() }) {
	if (!heldStatuses) throw codedError({ code: "conflict", message: SENDER_PAUSE_REASONS.checking });
	await publishJob({
		url: `${getAppUrl()}/api/jobs/resume-send`,
		body: { accountId: String(campaign.accountId), campaignId: String(campaign._id), kind: "sender-check" },
		notBefore: Math.floor((now.getTime() + RETRY_MINUTES * 60 * 1000) / 1000),
	});
	const { modifiedCount } = await Campaign.updateOne(
		{ accountId: campaign.accountId, _id: campaign._id, status: { $in: heldStatuses } },
		{ $set: { status: "paused", pauseCode: SENDER_CHECK_PAUSE_CODE, pauseReason: SENDER_PAUSE_REASONS.checking, heldAt: now } }
	);
	if (!modifiedCount) throw codedError({ code: "conflict", message: "The campaign changed, refresh and try again" });
	return { held: true };
}

// Runs when QStash delivers the job (app/api/jobs/resume-send): the send goes on, through its newsletter's review again,
// unless its owner canceled it since. One that hadn't started is a draft again first, so its audience is picked as it
// goes. One that can't go now, like when the month's emails ran out meanwhile, goes back to its owner, who hears why.
export async function retrySenderCheck({ accountId, campaignId }) {
	if (!isObjectIdString(String(accountId)) || !isObjectIdString(String(campaignId))) return { skipped: "invalid job" };
	await connectDb();
	const held = { accountId, _id: campaignId, status: "paused", pauseCode: SENDER_CHECK_PAUSE_CODE };
	const campaign = await Campaign.findOne(held).select({ accountId: 1, newsletterId: 1, startedAt: 1, subject: 1 }).lean();
	if (!campaign) return { skipped: "not waiting for its check anymore" };
	const status = campaign.startedAt ? "paused" : "draft";
	const update = campaign.startedAt
		? { $unset: { pauseCode: 1, pauseReason: 1 } }
		: { $set: { status }, $unset: { pauseCode: 1, pauseReason: 1, scheduledAt: 1 } };
	const { modifiedCount } = await Campaign.updateOne(held, update);
	if (!modifiedCount) return { skipped: "not waiting for its check anymore" };
	try {
		if (await wasNewerHoldDiscarded(campaign)) return { skipped: "a later issue was discarded during review" };
		return { resumed: true, ...(await queueCampaign({ accountId: String(accountId), campaignId: String(campaignId) })) };
	} catch (error) {
		if (typeof error?.code !== "string") {
			// QStash tries the job again, which only takes on a send that still waits.
			await Campaign.updateOne(
				{ accountId, _id: campaignId, status, pauseCode: null },
				{ $set: { status: "paused", pauseCode: SENDER_CHECK_PAUSE_CODE, pauseReason: SENDER_PAUSE_REASONS.checking } }
			).catch(() => null);
			throw error;
		}
		const why = String(error.message ?? "").replace(/\.$/, "");
		if (campaign.startedAt) {
			await Campaign.updateOne({ accountId, _id: campaignId, status: "paused", pauseCode: null }, { $set: { pauseReason: `it couldn't go on by itself: ${why}` } });
		}
		await sendAlert({
			accountId,
			key: `send-not-started:${campaignId}`,
			title: "Send didn't start",
			detail: `${quote(campaign.subject)} couldn't go out: ${why}. ${campaign.startedAt ? "It's paused, and you can resume it from its page once that's sorted." : "It's a draft again, ready to send once that's sorted."}`,
			path: `/campaigns/${campaignId}`,
			cooldownMinutes: 1,
		});
		return { skipped: why };
	}
}
