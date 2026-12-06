import { NextResponse, after } from "next/server";
import { checkAccountHealth } from "@/lib/account-health";
import { exitContactRuns } from "@/lib/automation-state";
import { creditAutomationUnsubscribe } from "@/lib/automations";
import { UNSUBSCRIBABLE_STATUSES } from "@/lib/contact-status";
import { connectDb } from "@/lib/db";
import { getClientIp, isRateLimited } from "@/lib/rate-limit";
import { recheckCampaign } from "@/lib/sending";
import { moveContact } from "@/lib/status-changes";
import { verifyUnsubscribeToken } from "@/lib/unsubscribe";
import Campaign from "@/models/Campaign";
import Message from "@/models/Message";

const NO_STORE = { "Cache-Control": "no-store" };
const RECENT_CAMPAIGNS = 5;
// Gmail and Yahoo send one-click requests from shared mail servers, so keep this generous.
const RATE_LIMIT = { name: "unsubscribe", limit: 60, window: "1 m" };

// Links don't carry the campaign, so the unsubscribe counts for the latest campaign sent to them, whose email keeps when:
// once per email, however many times they come back and leave through it. When an automation's email came after it,
// that email counts instead. Returns the campaign it counted for.
async function creditLatestCampaign({ accountId, contactId, newsletterId, at }) {
	if (await creditAutomationUnsubscribe({ accountId, contactId, newsletterId, at })) return null;
	const campaigns = await Campaign.find({ accountId, newsletterId, startedAt: { $ne: null } })
		.sort({ startedAt: -1 })
		.limit(RECENT_CAMPAIGNS)
		.select({ _id: 1 })
		.lean();
	for (const { _id } of campaigns) {
		const { matchedCount, modifiedCount } = await Message.updateOne(
			{ accountId, kind: "campaign", campaignId: _id, contactId, sentAt: { $ne: null } },
			{ $min: { unsubscribedAt: at } },
			{ timestamps: false }
		);
		if (!matchedCount) continue;
		if (!modifiedCount) return null;
		await Campaign.updateOne({ accountId, _id }, { $inc: { "stats.unsubscribed": 1 } });
		return _id;
	}
	return null;
}

// The token is signed, so the contact it names is found whatever the account. Unsubscribing always works,
// even for an account that canceled. via: link for the page in the email, mail-app for its unsubscribe button.
async function unsubscribe({ contactId, newsletterId }, via) {
	await connectDb();
	const at = new Date();
	const previous = await moveContact(
		{ _id: contactId, newsletterId },
		{
			from: UNSUBSCRIBABLE_STATUSES,
			to: "unsubscribed",
			via,
			at,
			update: { $set: { unsubscribedAt: at } },
			options: { crossAccount: true, projection: { _id: 1, accountId: 1 } },
		}
	);
	if (!previous) return;

	console.log(`[unsubscribe] Contact ${contactId} unsubscribed from newsletter ${newsletterId}`);
	const { accountId } = previous;
	const campaignId = await creditLatestCampaign({ accountId, contactId, newsletterId, at }).catch((error) =>
		console.error("[unsubscribe] Could not credit the campaign:", error.message)
	);
	// A send still going out pauses once too many of its readers leave, and the account's week counts them, after the
	// response: a mail app's one-click request never waits on them.
	after(() =>
		Promise.all([campaignId && recheckCampaign({ accountId, campaignId }), checkAccountHealth(accountId)]).catch((error) =>
			console.error("[unsubscribe] Could not check the rates:", error.message)
		)
	);
	await exitContactRuns({ accountId: previous.accountId, filter: { _id: previous._id }, at }).catch((error) =>
		console.error("[unsubscribe] Their automations stay until their next email:", error.message)
	);
}

function redirectToPage(request, params) {
	const url = new URL("/unsubscribe", request.url);
	for (const [key, value] of Object.entries(params)) {
		if (value) url.searchParams.set(key, value);
	}
	const response = NextResponse.redirect(url, 303);
	response.headers.set("Cache-Control", "no-store");
	return response;
}

// Some mail apps open the List-Unsubscribe URL in a browser: never change anything on GET.
export function GET(request) {
	return redirectToPage(request, { token: new URL(request.url).searchParams.get("token") });
}

// RFC 8058 one-click endpoint. The confirmation page form posts here too, with source=page.
export async function POST(request) {
	const token = new URL(request.url).searchParams.get("token");
	const form = await request.formData().catch(() => null);
	const isPageForm = form?.get("source") === "page";

	function respond(status, pageStatus) {
		if (!isPageForm) return new NextResponse(null, { status, headers: NO_STORE });
		return redirectToPage(request, {
			token: pageStatus === "invalid" ? null : token,
			status: pageStatus,
		});
	}

	if (await isRateLimited({ ...RATE_LIMIT, key: getClientIp(request.headers) })) return respond(429, "error");

	const reference = verifyUnsubscribeToken(token);
	if (!reference) return respond(400, "invalid");

	try {
		await unsubscribe(reference, isPageForm ? "link" : "mail-app");
		return respond(200, "done");
	} catch (error) {
		console.error("[unsubscribe] Failed:", error);
		return respond(500, "error");
	}
}
