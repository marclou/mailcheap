// Admin alerts (sendAlert without an account) by kind: their key up to the first ":". Every kind is written to the
// alerts collection. "telegram": reaches Telegram when TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID are set (something
// broken, or a rare decision outside the support agent's standing rules). "dashboard": only on the admin page, neither
// emailed nor on Telegram — the support agent handles the review queue first, or nothing waits for anyone; a kind
// missing here is treated the same. Email is separate: only CRITICAL_ADMIN_EMAIL_KINDS go to ADMIN_ALERT_EMAILS (or
// else ADMIN_EMAILS). An account's own alerts go to its owner and never to Telegram.
export const ADMIN_ALERTS = {
	"account-blocked": "telegram",
	"account-blocked-by-admin": "dashboard",
	"account-review": "dashboard",
	"account-review-released": "dashboard",
	"account-review-waiting": "dashboard",
	"affiliate-ads": "telegram",
	"affiliate-event-failed": "telegram",
	"affiliate-payouts": "telegram",
	"affiliate-review": "telegram",
	"automation-email-flagged": "dashboard",
	"automation-email-review": "dashboard",
	"billing-pause-failed": "telegram",
	"billing-resume-failed": "telegram",
	"block-review": "telegram",
	"blocked-plan-end-failed": "dashboard",
	"blocked-plan-ended": "dashboard",
	"confirmations-held": "dashboard",
	"content-check-failed": "telegram",
	"content-check-limit": "telegram",
	"content-check-skipped": "dashboard",
	"content-draft-review": "dashboard",
	"content-flagged": "dashboard",
	"content-review": "dashboard",
	"credential-refused": "dashboard",
	"customer-blocked": "telegram",
	"deleted-email-signup": "dashboard",
	"dns-helper-cap": "telegram",
	"dns-helper-down": "telegram",
	"first-send-waiting": "dashboard",
	"fraud-warning": "telegram",
	"gmail-backoff": "dashboard",
	"gmail-last-warning": "dashboard",
	"gmail-refusals": "telegram",
	"gmail-spam-rate": "telegram",
	"gmail-tomorrow": "dashboard",
	"inbound-cap": "telegram",
	"ip-pool-refused": "telegram",
	"job-failing": "telegram",
	"new-account-refund-failed": "telegram",
	"new-account-refunded": "dashboard",
	"refund-decision": "telegram",
	"refund-decision-declined": "dashboard",
	"platform-email-failed": "telegram",
	"postmaster-refused": "telegram",
	"postshiba-cap": "telegram",
	"postshiba-kyc": "telegram",
	"postshiba-status-refused": "telegram",
	"postshiba-suspended": "telegram",
	"purge-postponed": "telegram",
	"qstash-refused": "telegram",
	"rate-limit-unavailable": "telegram",
	"readers-only": "dashboard",
	"refusals-blocklist": "telegram",
	"refusals-servers": "telegram",
	"refusals-shared": "telegram",
	"send-refused": "telegram",
	"send-review": "dashboard",
	"send-review-released": "dashboard",
	"send-review-waiting": "dashboard",
	"sender-answered": "dashboard",
	"sender-review": "dashboard",
	"sender-review-asked": "dashboard",
	"sender-review-failed": "dashboard",
	"shared-sender-failed": "telegram",
	"shared-sender-left": "telegram",
	"shared-sender-waiting": "dashboard",
	"signup-bounces": "dashboard",
	"signup-email-flagged": "dashboard",
	"signup-email-review": "dashboard",
	"signup-trap": "dashboard",
	"stripe-webhook-failed": "telegram",
	"tatami": "telegram",
	"tenant": "dashboard",
	"tenant-failed": "dashboard",
	"tenant-hold": "telegram",
	"tenant-resume-failed": "telegram",
	"tenant-suspend-failed": "telegram",
	"unsubscribe-rate": "dashboard",
	"web-page-flagged": "dashboard",
	"web-page-review": "dashboard",
	"webhook-failing": "telegram",
	"yahoo-backoff": "dashboard",
};

// Admin alert kinds that still email ADMIN_ALERT_EMAILS: only system-wide breakage (app or database failing
// broadly, the email provider down for everyone, Stripe webhooks failing, jobs or the queue not running, security
// incidents). Everything per-customer or routine stays in the alerts collection for the support agent — add or
// remove a kind here when that line moves.
export const CRITICAL_ADMIN_EMAIL_KINDS = [
	"content-check-failed",
	"dns-helper-down",
	"fraud-warning",
	"job-failing",
	"platform-email-failed",
	"postshiba-cap",
	"postshiba-kyc",
	"postshiba-status-refused",
	"postshiba-suspended",
	"qstash-refused",
	"rate-limit-unavailable",
	"refusals-blocklist",
	"refusals-servers",
	"refusals-shared",
	"send-refused",
	"stripe-webhook-failed",
	"webhook-failing",
];

const CRITICAL_ADMIN_EMAIL = new Set(CRITICAL_ADMIN_EMAIL_KINDS);

// How many of an alert's latest occurrences its document keeps (lib/alerts.js).
export const ALERT_OCCURRENCES_KEPT = 20;

export function getAlertKind(key) {
	return String(key ?? "").split(":")[0];
}

// The kind without an id glued to it: campaign-paused-<campaign id> and scheduled-send-<campaign id> are both one
// kind each.
export function getAlertType(key) {
	return getAlertKind(key).replace(/-[a-f0-9]{24}$/, "");
}

// What an alert said, kept for the admins: an address shows its first letter and its domain, j…@example.com.
export function maskEmails(text) {
	return String(text ?? "").replace(/([A-Za-z0-9])[A-Za-z0-9._%+-]*@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g, "$1…@$2");
}

// The first line of an admin alert's email: only critical breakage is emailed, so it says what to do.
export function getAdminEmailLead(action = "") {
	return `Action needed: ${action.trim() || "take a look on the admin page."}`;
}

export function isCriticalAdminEmail({ accountId, key }) {
	return !accountId && CRITICAL_ADMIN_EMAIL.has(getAlertKind(key));
}

export function isTelegramAlert({ accountId, key }) {
	return !accountId && ADMIN_ALERTS[getAlertKind(key)] === "telegram";
}

export function isDashboardAlert({ accountId, key }) {
	return !accountId && ADMIN_ALERTS[getAlertKind(key)] !== "telegram";
}
