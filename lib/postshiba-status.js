import "server-only";
import { ERROR_CODES, getUnblockHint, hasActiveSubscription, isBlocked } from "@/lib/account-state";
import { sendAlert } from "@/lib/alerts";
import { getEmailProviderId } from "@/lib/config";
import { formatDate } from "@/lib/format";
import { PROVIDER_HOLD_PAUSE_CODE, alertCustomerBlocked } from "@/lib/customer-blocks";
import { connectDb } from "@/lib/db";
import { isEmailProviderConfigured } from "@/lib/email-provider";
import { canSendFrom, getHeldTenantIds, getTeamStatusAlerts } from "@/lib/email-provider/postshiba-rules";
import { getTeamStatus, listSendingDomains, listTenants } from "@/lib/postshiba";
import { resumeProviderHeld } from "@/lib/sending";
import Account from "@/models/Account";
import Campaign from "@/models/Campaign";
import Newsletter from "@/models/Newsletter";

// The same problem found every hour is emailed once a day; Telegram has its own 6 hours (lib/alerts.js).
const COOLDOWN_MINUTES = 24 * 60;
// A key or team id PostShiba doesn't take. An outage or a slow answer waits for the next hour.
const REFUSALS = new Set([401, 403, 404]);
// A domain's suspended_reason is quoted only when it's a code like paused: free text could name someone.
const REASON_CODE = /^[a-z_]{1,40}$/;
// The held sends one hourly check looks at, and the most it starts again, the longest waiting first: the next hour takes
// the rest.
const MAX_HELD = 500;
const MAX_RESUMES = 20;

function domainOf(email) {
	return String(email ?? "").split("@")[1]?.toLowerCase() ?? "";
}

function quote(text) {
	return `“${String(text ?? "").trim()}”`;
}

async function findHeldAccounts(tenantIds) {
	if (tenantIds.length === 0) return new Map();
	const accounts = await Account.find({ "postshiba.tenantId": { $in: tenantIds } }).select({ "postshiba.tenantId": 1 }).lean();
	return new Map(accounts.map((account) => [account.postshiba.tenantId, String(account._id)]));
}

// A sending domain PostShiba suspended or holds that a newsletter of a customer with a plan sends from: everything it
// sends from there is refused before its owner even tries, so the admins hear of it every day until it's lifted. A
// blocked account is an alert of its own. The keys of the alerts it raised.
async function alertBlockedDomains(domains) {
	const blocked = domains.filter((domain) => domain.suspended || domain.operator_held);
	if (blocked.length === 0) return [];
	const accounts = (await Account.find({ "postshiba.tenantId": { $in: blocked.map((domain) => domain.tenant_id) } }).lean()).filter(
		(account) => !isBlocked(account) && hasActiveSubscription(account)
	);
	const newsletters = await Newsletter.find({ accountId: { $in: accounts.map(({ _id }) => _id) } })
		.select({ accountId: 1, name: 1, fromEmail: 1 })
		.setOptions({ crossAccount: true })
		.lean();
	const keys = [];
	for (const domain of blocked) {
		const account = accounts.find(({ postshiba }) => postshiba?.tenantId === domain.tenant_id);
		const name = String(domain.name ?? "").toLowerCase();
		const reason = REASON_CODE.test(domain.suspended_reason ?? "") ? domain.suspended_reason : null;
		const sending = newsletters.filter((newsletter) => String(newsletter.accountId) === String(account?._id) && newsletter.fromEmail?.endsWith(`@${name}`));
		for (const newsletter of sending) {
			await alertCustomerBlocked({
				account,
				newsletter,
				why: domain.operator_held ? `PostShiba's abuse team holds ${name} (operator_hold)` : `PostShiba suspended ${name}${reason ? ` (${reason})` : ""}`,
				what: "Its campaigns pause and its signup and test emails fail until it's lifted.",
				action: domain.operator_held
					? "Ask PostShiba's support why it's held."
					: "Resume the domain at PostShiba once it's safe to send from, or ask the owner to send from another domain.",
			});
			keys.push(`customer-blocked:${newsletter._id}`);
		}
	}
	return keys;
}

// Its owner hears that what the hold paused goes on, by email and in the dashboard.
function alertResumed(newsletter, campaigns) {
	const [first] = campaigns;
	return sendAlert({
		accountId: newsletter.accountId,
		key: `sending-resumed:${newsletter._id}`,
		title: `Sending from ${domainOf(newsletter.fromEmail)} is ready again`,
		detail: `Thanks for your patience: the review is done, and ${
			campaigns.length === 1 ? `${quote(first.subject)} goes on where it paused` : `${campaigns.length} campaigns go on where they paused`
		}.`,
		path: campaigns.length === 1 ? `/campaigns/${first._id}` : "/campaigns",
		cooldownMinutes: 1,
	});
}

// What its owner can do about a send the hold no longer stops, but that can't go on: why, and the next step.
function describeNextStep({ code, reason, account }) {
	if (code === ERROR_CODES.planLimitEmails) {
		const resetsOn = formatDate(account?.usage?.periodEnd);
		return `this month's emails are used up. Upgrade your plan to send the rest now, or resume it from its page once your emails reset${resetsOn ? ` on ${resetsOn}` : ""}.`;
	}
	if (code === ERROR_CODES.planLimitSubscribers) return "your list is over your plan's subscribers. Upgrade your plan, then resume it from its page.";
	if (code === ERROR_CODES.subscriptionRequired) return "your account has no plan. Pick one, then resume it from its page.";
	if (code === ERROR_CODES.accountBlocked) return `your account is blocked. ${getUnblockHint()}`;
	return `${String(reason ?? "").replace(/\.$/, "")}. Resume it from its page once that's sorted.`;
}

// Its owner hears that the hold is over but the send waits for them, by email and in the dashboard.
function alertNotResumed({ account, newsletter, campaign, result }) {
	return sendAlert({
		accountId: newsletter.accountId,
		key: `send-not-resumed:${campaign._id}`,
		title: "Campaign still paused",
		detail: `Sending from ${domainOf(newsletter.fromEmail)} is ready again, but ${quote(campaign.subject)} can't go on yet: ${describeNextStep({ ...result, account })}`,
		path: `/campaigns/${campaign._id}`,
		cooldownMinutes: 1,
		isUrgent: true,
	});
}

// The sends a refusal of PostShiba's paused (PROVIDER_HOLD_PAUSE_CODE) go on by themselves once it lets their account's
// tenant send from their newsletter's domain again, and their owners hear of it, once per newsletter. Never one its owner
// or an admin paused, which has no such code, nor a blocked account's: an admin unblocks it, then its owner resumes. The
// ids of the campaigns that went on.
async function resumeLiftedHolds({ status, domains }) {
	const held = await Campaign.find({ status: "paused", pauseCode: PROVIDER_HOLD_PAUSE_CODE })
		.select({ accountId: 1, newsletterId: 1, subject: 1 })
		.sort({ updatedAt: 1 })
		.limit(MAX_HELD)
		.setOptions({ crossAccount: true })
		.lean();
	if (held.length === 0) return [];
	const [accounts, newsletters, tenants] = await Promise.all([
		Account.find({ _id: { $in: held.map(({ accountId }) => accountId) } })
			.select({ status: 1, "postshiba.tenantId": 1, "usage.periodEnd": 1 })
			.lean(),
		Newsletter.find({ _id: { $in: held.map(({ newsletterId }) => newsletterId) } })
			.select({ accountId: 1, name: 1, fromEmail: 1 })
			.setOptions({ crossAccount: true })
			.lean(),
		listTenants(),
	]);
	const resumed = new Map();
	let count = 0;
	for (const campaign of held) {
		if (count >= MAX_RESUMES) break;
		const account = accounts.find(({ _id }) => String(_id) === String(campaign.accountId));
		const newsletter = newsletters.find(({ _id, accountId }) => String(_id) === String(campaign.newsletterId) && String(accountId) === String(campaign.accountId));
		if (!account || isBlocked(account) || !newsletter) continue;
		const tenant = (Array.isArray(tenants) ? tenants : []).find(({ id }) => id && id === account.postshiba?.tenantId) ?? null;
		const domain = domains.find(({ name }) => String(name ?? "").toLowerCase() === domainOf(newsletter.fromEmail)) ?? null;
		if (!canSendFrom({ status, tenant, domain })) continue;
		try {
			const result = await resumeProviderHeld({ accountId: campaign.accountId, campaignId: campaign._id });
			if (result.code) await alertNotResumed({ account, newsletter, campaign, result: { code: result.code, reason: result.skipped } });
			if (result.resumed) count += 1;
			if (!result.resumed || result.held) continue;
		} catch (error) {
			console.error(`[postshiba] Campaign ${campaign._id} didn't go on after its hold: ${error.message}`);
			continue;
		}
		const key = String(newsletter._id);
		resumed.set(key, { newsletter, campaigns: [...(resumed.get(key)?.campaigns ?? []), campaign] });
	}
	for (const { newsletter, campaigns } of resumed.values()) await alertResumed(newsletter, campaigns);
	return [...resumed.values()].flatMap(({ campaigns }) => campaigns.map(({ _id }) => String(_id)));
}

// Hourly (app/api/cron/hourly): what PostShiba says stops MailCheap's sends right now, as alerts for the admins, and the
// sends it held that can go on again.
export async function checkPostshibaStatus() {
	if (getEmailProviderId() !== "postshiba" || !isEmailProviderConfigured()) return { skipped: "PostShiba isn't the email provider" };
	let status;
	try {
		status = await getTeamStatus();
	} catch (error) {
		if (REFUSALS.has(error.status)) {
			await sendAlert({
				accountId: null,
				key: "postshiba-status-refused",
				title: "PostShiba refused the status check",
				detail: `${error.message}.`,
				action: "Check POSTSHIBA_API_KEY and POSTSHIBA_TEAM_ID: every send needs them too.",
				link: "https://app.postshiba.com",
				cooldownMinutes: COOLDOWN_MINUTES,
			});
		}
		return { failed: error.message };
	}
	await connectDb();
	const alerts = getTeamStatusAlerts(status, await findHeldAccounts(getHeldTenantIds(status)));
	for (const alert of alerts) await sendAlert({ accountId: null, cooldownMinutes: COOLDOWN_MINUTES, ...alert });
	const domains = await listSendingDomains().catch((error) => {
		console.error("[postshiba] The sending domains' check failed:", error.message);
		return null;
	});
	const blockedDomains = domains
		? await alertBlockedDomains(domains).catch((error) => {
				console.error("[postshiba] The sending domains' check failed:", error.message);
				return [];
			})
		: [];
	const resumed = domains
		? await resumeLiftedHolds({ status, domains }).catch((error) => {
				console.error("[postshiba] The held sends' check failed:", error.message);
				return [];
			})
		: [];
	return { alerts: [...alerts.map(({ key }) => key), ...blockedDomains], ...(resumed.length > 0 && { resumed }) };
}
