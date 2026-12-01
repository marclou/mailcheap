import "server-only";
import { maskEmails } from "@/lib/alert-rules";
import { sendAlert } from "@/lib/alerts";
import { SERVER_REFUSALS } from "@/lib/config";
import { isRateLimited } from "@/lib/rate-limit";

// A mailbox provider refusing MailCheap's sending servers rather than one sender (lib/email-event-rules.js), again and
// again within the hour: nothing stops over it, so the admins hear of it. reason: the inbox's words.
export async function noteServerRefusal({ accountId, email, reason }) {
	const domain = String(email ?? "").split("@")[1]?.toLowerCase();
	if (!domain) return;
	if (!(await isRateLimited({ name: "server-refusals", limit: SERVER_REFUSALS.perHour - 1, window: "1 h", key: domain }))) return;
	await sendAlert({
		accountId: null,
		key: `refusals-servers:${domain}`,
		title: "An inbox refuses MailCheap's sending servers",
		detail: `${domain} refused ${SERVER_REFUSALS.perHour} emails or more within the hour over the sending IP, a blocklist or the sending domain's reputation, the last one of account ${accountId}: "${maskEmails(reason)}". They count against no sender.`,
		action: "Look up what it names: the sending IPs on its blocklist, or the sending domain in its tools, like Google Postmaster Tools for Gmail.",
		path: "/admin",
		cooldownMinutes: 6 * 60,
	});
}
