// Admin alerts (sendAlert without an account) by kind: their key up to the first ":". Only what needs an admin is
// emailed, to ADMIN_ALERT_EMAILS or else ADMIN_EMAILS. "telegram": something waits for an admin's decision or is broken,
// so it's emailed, and reaches Telegram too when TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID are set. "dashboard": nothing
// waits for an admin, like content the check flagged that still went out, what MailCheap handles on its own or what
// whoever needs to know already knows: only on the admin page, neither emailed nor on Telegram, like a kind missing
// here. An account's own alerts go to its owner and never to Telegram.
export const ADMIN_ALERTS = {
	"account-blocked": "telegram",
	"account-blocked-by-admin": "dashboard",
	"account-review": "telegram",
	"account-review-released": "dashboard",
	"account-review-waiting": "dashboard",
	"affiliate-ads": "telegram",
	"affiliate-event-failed": "telegram",
	"affiliate-payouts": "telegram",
	"affiliate-review": "telegram",
	"automation-email-flagged": "dashboard",
	"automation-email-review": "telegram",
	"billing-pause-failed": "telegram",
	"billing-resume-failed": "telegram",
	"blocked-plan-end-failed": "dashboard",
	"blocked-plan-ended": "dashboard",
	"content-check-failed": "telegram",
	"content-check-limit": "telegram",
	"content-check-skipped": "dashboard",
	"content-draft-review": "dashboard",
	"content-flagged": "dashboard",
	"content-review": "telegram",
	"credential-refused": "dashboard",
	"customer-blocked": "telegram",
	"deleted-email-signup": "dashboard",
	"dns-helper-cap": "telegram",
	"dns-helper-down": "telegram",
	"first-send-waiting": "telegram",
	"fraud-warning": "telegram",
	"gmail-backoff": "dashboard",
	"gmail-refusals": "telegram",
	"gmail-spam-rate": "telegram",
	"gmail-tomorrow": "dashboard",
	"inbound-cap": "telegram",
	"ip-pool-refused": "telegram",
	"job-failing": "telegram",
	"new-account-refund-failed": "telegram",
	"new-account-refunded": "dashboard",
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
	"refusals-servers": "telegram",
	"refusals-shared": "telegram",
	"send-refused": "telegram",
	"send-review": "telegram",
	"send-review-released": "dashboard",
	"send-review-waiting": "dashboard",
	"sender-answered": "telegram",
	"sender-review": "telegram",
	"sender-review-asked": "dashboard",
	"sender-review-failed": "dashboard",
	"shared-sender-failed": "telegram",
	"shared-sender-left": "telegram",
	"shared-sender-waiting": "dashboard",
	"signup-email-flagged": "dashboard",
	"signup-email-review": "telegram",
	"signup-trap": "dashboard",
	"stripe-webhook-failed": "telegram",
	"tenant": "dashboard",
	"tenant-failed": "dashboard",
	"tenant-hold": "telegram",
	"tenant-resume-failed": "telegram",
	"tenant-suspend-failed": "telegram",
	"web-page-flagged": "dashboard",
	"web-page-review": "dashboard",
	"webhook-failing": "telegram",
};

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

// The first line of an admin alert's email: only what needs an admin is emailed, so it says what to do.
export function getAdminEmailLead(action = "") {
	return `Action needed: ${action.trim() || "take a look on the admin page."}`;
}

export function isTelegramAlert({ accountId, key }) {
	return !accountId && ADMIN_ALERTS[getAlertKind(key)] === "telegram";
}

export function isDashboardAlert({ accountId, key }) {
	return !accountId && ADMIN_ALERTS[getAlertKind(key)] !== "telegram";
}
