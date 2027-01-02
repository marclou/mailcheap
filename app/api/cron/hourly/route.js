import { announceTelegram } from "@/lib/alerts";
import { sweepAutomations } from "@/lib/automations";
import { mendBeehiivImports } from "@/lib/beehiiv-import";
import { reconcileBillingPauses } from "@/lib/billing-pause";
import { withCronSecret } from "@/lib/cron";
import { recheckDomains } from "@/lib/domains";
import { mendStalledImports } from "@/lib/import-jobs";
import { endLegacyPendingPlans } from "@/lib/legacy-pending-plans";
import { retryNewAccountRefunds } from "@/lib/new-account-refund";
import { remindRenewals } from "@/lib/plan-cancellation";
import { checkPostshibaStatus } from "@/lib/postshiba-status";
import { queueDueSummaries } from "@/lib/summary-send";
import { relayTatamiAlerts } from "@/lib/tatami";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Every hour: PostShiba's word on whether MailCheap can send, Telegram's first message once it's set up, the summary
// emails due this hour in their owners' timezones, the daily look at verified sending domains' DNS records, the
// imports nobody looked at since they stalled, those from beehiiv too, blocked accounts' billing, plans blocked too long included, the
// new-account refunds Marc approved that Stripe didn't finish, the plans that never started, ended without a charge,
// the reminders before a renewal owners asked for, the automations whose job didn't come, and Tatami's new alerts.
export const GET = withCronSecret(async () => {
	const [postshiba, telegram, summaries, domains, imports, beehiiv, billing, refunds, legacyPlans, renewals, automations, tatami] = await Promise.all([
		checkPostshibaStatus(),
		announceTelegram(),
		queueDueSummaries(),
		recheckDomains(),
		mendStalledImports(),
		mendBeehiivImports(),
		reconcileBillingPauses(),
		retryNewAccountRefunds(),
		endLegacyPendingPlans(),
		remindRenewals(),
		sweepAutomations(),
		relayTatamiAlerts(),
	]);
	console.info(`[hourly] ${JSON.stringify({ postshiba, telegram, summaries, domains, imports, beehiiv, billing, refunds, legacyPlans, renewals, automations, tatami })}`);
	return { postshiba, telegram, summaries, domains, imports, beehiiv, billing, refunds, legacyPlans, renewals, automations, tatami };
});
