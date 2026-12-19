import "server-only";
import { maskEmails } from "@/lib/alert-rules";
import { sendAlert } from "@/lib/alerts";
import { BLOCKLIST_REFUSALS, SERVER_REFUSALS } from "@/lib/config";
import { isRateLimited } from "@/lib/rate-limit";
import { siteExtensions } from "@/lib/site-extensions";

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

const MAX_REASON_LENGTH = 200;

// Any receiving server refusing or deferring an email because the sending IP is on a blocklist (lib/email-event-rules.js
// readBlocklistRefusal). Every sender shares that IP, so nothing stops over it, and the admins hear once servers of
// several recipient domains do within the hour, each domain counted once: a listing shows at many servers at once,
// where one server's mistake shows at one. Counted by the first list it names, as the provider doesn't always say which
// IP sent it, and each list once a day: a listing goes on for days, and one list's alert doesn't hide another's. What
// MailCheap Cloud adds about who sent before it (siteExtensions.getBlocklistSuspects), read once per alert, leads what
// to do.
export async function noteBlocklistRefusal({ accountId, email, blocklist }) {
	const domain = String(email ?? "").split("@")[1]?.toLowerCase();
	if (!domain) return;
	const list = blocklist.lists[0]?.toLowerCase() ?? "unnamed";
	if (await isRateLimited({ name: "blocklist-refusal-domains", limit: 1, window: "1 h", key: `${list} ${domain}` })) return;
	if (!(await isRateLimited({ name: "blocklist-refusals", limit: BLOCKLIST_REFUSALS.domains - 1, window: "1 h", key: list }))) return;
	if (await isRateLimited({ name: "blocklist-alerts", limit: 1, window: `${BLOCKLIST_REFUSALS.hours} h`, key: list })) return;
	const lists = blocklist.lists.length > 0 ? blocklist.lists.join(", ") : "its own blocklist";
	const suspects = await readSuspects();
	await sendAlert({
		accountId: null,
		key: `refusals-blocklist:${list}`,
		title: "A sending IP is on a blocklist",
		detail: `Servers of ${BLOCKLIST_REFUSALS.domains} recipient domains or more refused or deferred emails from ${blocklist.ip ?? "a sending IP"} within the hour over ${lists}, the last one ${domain}, for account ${accountId}: "${maskEmails(blocklist.reason).slice(0, MAX_REASON_LENGTH)}". They count against no sender.`,
		action: `${suspects ? `${suspects} ` : ""}Look the IP up on the list's site, stop whoever got it listed, then ask the email provider to request its delisting.`,
		path: "/admin",
		cooldownMinutes: BLOCKLIST_REFUSALS.hours * 60,
	});
}

async function readSuspects() {
	try {
		return await siteExtensions.getBlocklistSuspects({ now: new Date() });
	} catch (error) {
		console.error("[inbox-refusals] Could not read who sent before a blocklisting:", error.message);
		return "";
	}
}
