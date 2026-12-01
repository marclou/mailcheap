import "server-only";
import { sendAlert } from "@/lib/alerts";
import { getAccountPlan, isPaidStatus } from "@/lib/plans";
import { siteExtensions } from "@/lib/site-extensions";

export const CUSTOMER_BLOCKED_KIND = "customer-blocked";
// A campaign the email provider stopped because it refuses the customer's emails: its owner sees what happens on a card
// (lib/sending-holds.js), never the provider's own words.
export const PROVIDER_HOLD_PAUSE_CODE = "provider_hold";
// Signup and test emails fail again with each one, and the hourly check finds the same block every hour: a newsletter's
// alert is emailed once a day. A campaign pauses once, so each pause is. Telegram has its own 6 hours (lib/alerts.js).
const NEWSLETTER_COOLDOWN_MINUTES = 24 * 60;

function domainOf(email) {
	return String(email ?? "").split("@")[1] ?? "";
}

// What its owner reads first of the provider's hold on a newsletter's address: in the email, and on its card.
export function getProviderHoldTitle(newsletter) {
	return `Sending from ${domainOf(newsletter?.fromEmail) || "this address"} is under review`;
}

// What a campaign's owner reads when the provider stopped it: what happens, without the provider's answer.
export function getProviderHoldReason(newsletter) {
	return `${getProviderHoldTitle(newsletter)}. The campaign goes on once it's done`;
}

// A customer with a plan whose emails the email provider refuses, which nothing on their dashboard lifts: one alert per
// campaign it paused, and one per newsletter whose signup or test emails it refuses, or whose domain it suspended or
// holds. Telegram and the admins' email hear of each, and Needs a look lists them first, in red (lib/admin-stats.js).
// why: what the provider does. what: what it stops. Never a reader's address: the provider's answers can quote one.
// The owner hears of a newsletter's hold too, by email and in the dashboard, with the support chat to reach an admin; a
// paused campaign already tells them, by its own alert.
export async function alertCustomerBlocked({ account, newsletter, campaignId, why, what, action }) {
	const plan = getAccountPlan(account)?.name;
	const domain = domainOf(newsletter.fromEmail);
	await sendAlert({
		accountId: null,
		key: `customer-blocked:${campaignId ?? newsletter._id}`,
		title: `${isPaidStatus(account?.subscriptionStatus) ? "A paying customer" : "A customer"} can't send`,
		detail: `${newsletter.name} (${domain}${plan ? `, ${plan} plan` : ""}): ${why}. ${what}`,
		action,
		path: campaignId ? `/admin/campaigns/${campaignId}` : `/admin/newsletters/${newsletter._id}`,
		...(!campaignId && { cooldownMinutes: NEWSLETTER_COOLDOWN_MINUTES }),
	});
	if (campaignId || !account?._id) return;
	await sendAlert({
		accountId: account._id,
		key: `sending-held:${newsletter._id}`,
		title: getProviderHoldTitle(newsletter),
		detail: `Until it's done, ${newsletter.name}'s campaigns wait and new subscribers don't get their confirmation email.`,
		path: siteExtensions.supportChatPath ?? "/",
		cooldownMinutes: NEWSLETTER_COOLDOWN_MINUTES,
		isUrgent: true,
	});
}
