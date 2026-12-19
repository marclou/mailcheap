import { BLOCKED_PLAN_DAYS } from "@/lib/account-state";
import { getAlertType } from "@/lib/alert-rules";
import { READERS_ONLY_DAYS } from "@/lib/cleanup";
import { LIMITS, POSTMASTER } from "@/lib/config";
import { formatPercent } from "@/lib/format";

// What each kind of alert (lib/alert-rules.js getAlertType) means on the admin page: what happened, and what MailCheap
// did on its own. Alerts from before Oct 20, 2026 kept no details, so this is all an older one has. Never names the
// email provider.
export const ALERT_TYPES = {
	"account-blocked": {
		what: "MailCheap blocked an account on its own after spam signals.",
		done: `Every send from it stopped, its plan isn't billed until it's unblocked and ends if it's still blocked ${BLOCKED_PLAN_DAYS} days later, or a new account's refund waits for your decision, and its owner was told.`,
	},
	"account-blocked-by-admin": {
		what: "An admin blocked an account.",
		done: `Every send from it stopped, its plan isn't billed until it's unblocked and ends if it's still blocked ${BLOCKED_PLAN_DAYS} days later, or a new account's refund waits for your decision, and its owner was told.`,
	},
	"account-unblocked": {
		what: "An admin unblocked an account.",
		done: "It can send again, its plan is billed again, and its owner got an email.",
	},
	"account-review": {
		what: "A check during a send held every send of an account for you.",
		done: "Its sends paused where they were and the ones it starts wait, while welcome and confirmation emails go on. Its owner read that a person takes a look. Let them go on from a campaign's or a newsletter's admin page, or block the account.",
	},
	"account-review-released": {
		what: "An account a check held went on by itself: read again six hours later, its Gmail readers had opened enough.",
		done: "Its sends went on where they stopped, as after your release, and its owner got an email.",
	},
	"account-review-waiting": {
		what: "A check during a send held every send of an account, and reads it again six hours later.",
		done: "Its sends wait, and its owner read that a person takes a look. If its Gmail readers opened enough by then, they go on by themselves; otherwise you hear of it. You can decide before.",
	},
	"account-signup-flood": {
		what: "An account's API keys, apps and dashboard added more contacts in an hour than its limit.",
		done: "New signups are refused until it slows down. The owner got an email.",
	},
	"affiliate-ads": {
		what: "Someone came through an affiliate's link from an ad, which the program doesn't allow.",
		done: "The click didn't count. Ads from a few networks ban the affiliate two days later, unless you keep them.",
	},
	"affiliate-event-failed": {
		what: "A Stripe payment, refund or dispute of a referred customer couldn't be recorded for their affiliate.",
		done: "Billing handled it as usual. The daily affiliates job tries it again.",
	},
	"affiliate-payouts": {
		what: "Affiliate payouts are ready to send.",
		done: "Nothing goes out on its own: send each one in Wise, then mark it paid on its page.",
	},
	"affiliate-review": {
		what: "An affiliate's referral looks like the affiliate's own, or its customer disputed a payment or got blocked.",
		done: "Its commissions wait for your approval or rejection. One paid with the affiliate's own card is rejected on its own.",
	},
	"api-signup-flood": {
		what: "One API key added more contacts in an hour than its limit.",
		done: "New signups from that key are refused until it slows down. The owner got an email.",
	},
	"automation-email-flagged": {
		what: "The content check wasn't sure about an automation's email.",
		done: "It goes out as usual. Look at it on its automation's admin page when you can.",
	},
	"automation-email-rejected": {
		what: "An admin rejected an automation's email the content check held.",
		done: "The people who reach it wait until its owner changes it, and its owner got an email.",
	},
	"automation-email-review": {
		what: "The content check held an automation's email for you.",
		done: "The people who reach it wait for it. Approve or reject it on the automation's admin page.",
	},
	"automation-paused": {
		what: "An automation turned itself off.",
		done: "Nobody new enters it and its people wait where they are. The owner got the reason by email.",
	},
	"automations-waiting": {
		what: "An account's automations used up its month's emails.",
		done: "Their emails wait until it upgrades or its emails reset. The owner got an email.",
	},
	"billing-pause-failed": {
		what: "An account is blocked, but Stripe didn't pause its plan's billing.",
		done: "Stripe can still renew it. The hourly check tries again.",
	},
	"billing-resume-failed": {
		what: "An account was unblocked, but Stripe didn't bill its plan again.",
		done: "Its renewals are voided until the hourly check resumes it.",
	},
	"block-review": {
		what: "The owner of an account blocked for spam signals cleaned its list and asks for a review.",
		done: "Nothing changed: it stays blocked. Its newsletter's admin page shows what it took off its list and its note. Unblock it, or tell its owner what's left.",
	},
	"blocked-plan-end-failed": {
		what: `An account was blocked for ${BLOCKED_PLAN_DAYS} days, but Stripe didn't cancel its plan.`,
		done: "Its plan stays active without being billed. The hourly check tries again.",
	},
	"blocked-plan-ended": {
		what: `An account was still blocked ${BLOCKED_PLAN_DAYS} days after its plan's billing paused.`,
		done: "Its plan was canceled, without a refund, and its owner got an email. Its data is kept.",
	},
	"campaign-paused": { what: "A campaign paused itself.", done: "Sending stopped where it was, and the owner got the reason by email." },
	complaints: { what: "A subscriber marked an email as spam.", done: "The address is suppressed for that account, and the owner got an email." },
	"confirmation-cap": {
		what: "A newsletter sent its plan's most confirmation emails in a day.",
		done: "Until the next day, new signups join without one. The owner got an email.",
	},
	"confirmations-held": {
		what: "Few of the people a newsletter's last confirmation emails went to confirmed, among its contacts added through the API or its form signups, overall or at one inbox provider: a list that didn't sign up, like an app's users or a bought list, or strangers' addresses a bot typed into a form.",
		done: "Its next confirmation emails to that group, and its form signups', wait for you on the newsletter's admin page: send them if people asked, or don't, and contacts added through the API stay pending while form signups are deleted. Its owner sees In review.",
	},
	"content-approved": {
		what: "An admin approved an issue the content check held, but its send couldn't start.",
		done: "It's a draft again, and its owner got the reason by email.",
	},
	"content-check-failed": {
		what: "OpenAI refuses the content check, like a revoked key or a used-up quota, or the check didn't finish again and again within 24 hours.",
		done: "Issues and welcome and confirmation emails go out without the check until it works again.",
	},
	"content-check-limit": {
		what: "An account sent more new content in an hour than the content check's budget.",
		done: "Its new issues, and new versions of its welcome and confirmation emails, wait for you to approve or reject them. Content already checked still goes out.",
	},
	"content-check-skipped": {
		what: "The content check didn't finish once: OpenAI didn't answer in time, or had an error on its side.",
		done: "What it was checking went out without it. Failing again and again within 24 hours alerts you.",
	},
	"content-draft-review": {
		what: "The content check found something clearly harmful in a draft, at its review step: phishing, malware, a scam or explicit content.",
		done: "Nothing is held yet, and its owner sees nothing. A send of it as it is waits for you, like any issue the check holds.",
	},
	"content-flagged": { what: "The content check wasn't sure about an issue.", done: "It went out as usual. Look at it on its campaign page when you can." },
	"content-rejected": { what: "An admin rejected an issue the content check held.", done: "It stays paused for good, and its owner got an email." },
	"content-review": {
		what: "The content check found something clearly harmful in an issue: phishing, malware, a scam or explicit content.",
		done: "Its send waits, paused, until you approve or reject it on the campaign's admin page. Its owner sees In review.",
	},
	"credential-refused": {
		what: "The email provider refused one account's own login, maybe only for a moment.",
		done: "Its campaign tries again 10 minutes later and pauses on a third refusal within the hour. A second account refused within the hour alerts you.",
	},
	"customer-blocked": {
		what: "The email provider refuses a customer's emails: it suspended or holds the domain they send from, or their sending space. Nothing on their dashboard lifts it.",
		done: "Their campaigns pause and their signup and test emails fail until it's lifted at the provider. The owner reads that sending is under review, by email and on the dashboard, with the support chat to reach you, never the provider's own words.",
	},
	"deleted-email-signup": { what: "Someone whose account was deleted signed up again with the same email.", done: "Nothing: it's a record for the admins." },
	"dns-helper-cap": { what: "The DNS helper that sets up shared addresses reached its cap.", done: "New shared addresses wait until it's back." },
	"dns-helper-down": { what: "The DNS helper that sets up shared addresses is down.", done: "New shared addresses wait until it's back." },
	"domain-dns": {
		what: "A verified sending domain's DNS records changed: one is gone, doesn't match or is behind a proxy like Cloudflare's.",
		done: "Nothing goes out from the domain until its owner fixes the record and checks it again, and a campaign sending from it pauses. The owner got an email.",
	},
	"embed-flood": { what: "A signup form on another site took more signups than its limit.", done: "The form refuses new signups until they slow down. The owner got an email." },
	"embed-flood-plain": {
		what: "A newsletter's HTML signup form took more signups than its limit.",
		done: "The form refuses new signups until they slow down. The owner got an email.",
	},
	"embed-plain-off": {
		what: "A signup came from a newsletter's HTML form while its form only takes signups from listed sites.",
		done: "The signup was refused. The owner hears about it once a day.",
	},
	"first-send-waiting": {
		what: "Over half of a first send's emails still have no delivery, bounce or refusal an hour after they went out: the email provider, or its events, are late.",
		done: "Its next step waits and goes on by itself once half of them have one: a step is judged on what came back.",
	},
	"fraud-warning": {
		what: "A card's bank reported a payment as fraud: an early fraud warning, which usually turns into a chargeback.",
		done: "The payment was refunded before the chargeback, and the plan it paid for ended at once. Its owner was told.",
	},
	"gmail-backoff": {
		what: "Gmail is rate limiting a newsletter's domain: it holds its emails back and asks it to slow down.",
		done: "The sends from that domain paused for 6 hours, then go on by themselves, Gmail getting half its day's emails, twice as many each day. The owner got an email.",
	},
	"gmail-refusals": {
		what: `Inboxes like Gmail refused over ${formatPercent(LIMITS.pause.refusalRate)} of a campaign's emails as unsolicited, which usually means its contacts never asked for them.`,
		done: "The send paused and its owner got the reason by email. Refusals never block an account, so if they resume it, it goes on.",
	},
	"gmail-last-warning": {
		what: `Gmail's spam rate for an account reached the block level, under ${formatPercent(POSTMASTER.spareUnder)}, on a day most of its Gmail emails were opened.`,
		done: `Its first in ${POSTMASTER.spareDays} days, so it wasn't blocked: its sends paused as at the pause level, and its owner read that another day over the block level in that time blocks it.`,
	},
	"gmail-tomorrow": {
		what: "Gmail took a send's latest emails badly.",
		done: "Its other Gmail readers wait for the next day, when its domain's Gmail day starts again from half of what it sent. Its other inboxes go on.",
	},
	"gmail-spam-rate": { what: "Gmail's spam rate for MailCheap's mail is high.", done: "Accounts Gmail flags pause or block on their own." },
	"gmail-warning": { what: "Gmail reports spam complaints for an account.", done: "Nothing is paused yet. The owner was warned." },
	"inbound-cap": { what: "MailCheap's own inboxes got too many emails in a day.", done: "Forwards paused. The emails stay in storage for 30 days." },
	"ip-pool-refused": {
		what: "The email provider refused an account's emails for its IP pool.",
		done: "They went out from the cluster's own IPs instead, and the account is off the pool.",
	},
	"issue-review": {
		what: "The content check held a customer's issue for your review, or you approved one it held.",
		done: "Its owner got an email and a dashboard notification: that a person checks it, with the support chat, or that it's on its way.",
	},
	"job-failing": {
		what: "A background job failed three times in a row, or one waiting for the email provider failed its last try.",
		done: "After its last try, the queue keeps it in its dead letter queue.",
	},
	"new-account-refund-failed": {
		what: "You approved a new-account refund, but Stripe didn't cancel its plan and refund it.",
		done: "The hourly check tries again, and its owner hears once it's refunded. The block or the rejection already stands.",
	},
	"new-account-refunded": {
		what: "A new account's refund you approved went through.",
		done: "Its plan was canceled and what it paid refunded in full. Its owner was told.",
	},
	"refund-decision": {
		what: "A new account was rejected or blocked before its second issue and its plan's first renewal.",
		done: "Nothing was refunded yet. Its plan's billing is paused so nothing renews. Approve or decline the refund from its menu on the admin page.",
	},
	"refund-decision-declined": {
		what: "An admin declined a new-account refund.",
		done: "Nothing was refunded. When the account is blocked, its plan stays paused like any other block.",
	},
	"newsletter-review": {
		what: "A newsletter went into review before its first issues, you asked its owner questions, its owner answered them, or you approved or rejected it.",
		done: "Its owner got an email and a dashboard notification saying where it's at, with the support chat, never the review's reasons.",
	},
	"payment-refunded": {
		what: "An account's card's bank reported one of its payments as fraud.",
		done: "The payment was refunded, the plan it paid for ended, and the owner got an email.",
	},
	"plan-canceled": {
		what: "An owner canceled a plan that started, on the cancel page, through the API or in Stripe.",
		done: "It runs until the end of what was paid for, and its owner got an email saying so, with Keep my plan.",
	},
	"plan-ended": {
		what: "A canceled plan reached the date it was canceled for.",
		done: "Sending stopped and its websites and forms went offline. Its owner got an email: everything is kept until they pick a plan again.",
	},
	"plan-not-started": {
		what: "A plan picked while first plans waited for their first issue never started.",
		done: "It ended without a charge, what its bank set aside was released, and its owner was asked to pick a plan, which starts that day.",
	},
	"plan-refunded": {
		what: "A new-account refund you approved, that Stripe didn't finish at first, went through.",
		done: "Its plan is canceled and what it paid refunded in full. Its owner got an email.",
	},
	"plan-renews": {
		what: "A plan whose owner asked to hear before it renews renews in a few days.",
		done: "Its owner got an email with the date, the price and how to cancel.",
	},
	"platform-email-failed": { what: "Sign-in codes stopped going out.", done: "Nobody can sign in with a code until it's fixed." },
	"postmaster-refused": { what: "Google Postmaster Tools refused MailCheap.", done: "Gmail's spam rates go unchecked until it's connected again." },
	"postshiba-cap": { what: "A sending cluster at the email provider reached its cap.", done: "Sends on it wait until there's room." },
	"postshiba-kyc": { what: "The email provider's verification of MailCheap changed.", done: "Nothing on MailCheap's side." },
	"postshiba-status-refused": { what: "The email provider refused MailCheap's status check.", done: "Sends need the same keys, so check them." },
	"postshiba-suspended": { what: "The email provider suspended MailCheap's team.", done: "Nothing goes out until it's lifted." },
	"purge-postponed": { what: "A deleted account's data couldn't be purged yet.", done: "The purge tries again tomorrow." },
	"qstash-refused": { what: "The job queue refused a job.", done: "Sends, schedules and purges wait until it's fixed." },
	"rate-limit-unavailable": { what: "The rate limiter's database failed.", done: "Limits are counted in each server's memory until it's back." },
	"rates-warning": {
		what: "An account's bounces, complaints or refusals are close to the level that pauses sends.",
		done: "Sends go on. The owner was warned.",
	},
	"readers-only": {
		what: "A check during a send found its first readers barely opening, and the send went on to its readers instead of waiting for you.",
		done: `Who never opened anything got the last-chance email instead, those it already reached get it at their next issue, and contacts it never emailed were left out of it, still active. The rest of the list keeps the usual cleanup. Once a send, and once a newsletter in ${READERS_ONLY_DAYS} days: the next time, it waits for you. Block the account if it's cold outreach.`,
	},
	"refusals-blocklist": {
		what: "Receiving servers of several domains refuse or defer emails within the hour because a sending IP is on a blocklist: MailCheap's servers, not one sender. On MailCheap Cloud, with who sent before it.",
		done: "They count against no sender.",
	},
	"refusals-servers": {
		what: "An inbox refuses many emails within the hour over the sending IP, a blocklist or the sending domain's reputation: MailCheap's servers, not one sender.",
		done: "They count against no sender.",
	},
	"refusals-shared": {
		what: "An inbox refuses several accounts' emails as spam at once: likely MailCheap's sending IPs or shared domain, not one sender.",
		done: "Its refusals pause and block no one; bounces and complaints still count.",
	},
	"review-not-resumed": {
		what: "A send you let go on after a check couldn't go on, like when the month's emails are used up.",
		done: "It stays paused, and its owner got an email to resume it from its page.",
	},
	"review-released": {
		what: "You let an account's sends go on after a check during a send.",
		done: "Its sends went on where they stopped, and its owner got an email.",
	},
	"scheduled-send": { what: "A scheduled campaign couldn't start.", done: "It's a draft again, and the owner got an email." },
	"send-ended": {
		what: "You ended a send a check held where it stopped, before the readers who open its newsletter least.",
		done: "It counts as sent, the emails still waiting were left out, and its owner got an email that it finished.",
	},
	"send-refused": { what: "The email provider refused MailCheap's sends.", done: "Sends stop until it's sorted out." },
	"send-review": {
		what: "A check during a send held the rest of it for you.",
		done: "It paused where it was, and its owner read that a person takes a look. Let it go on or end it from its admin page, or block the account.",
	},
	"send-review-released": {
		what: "A send a check held went on by itself: read again six hours later, its Gmail readers had opened enough.",
		done: "It went on where it stopped, as after your release.",
	},
	"send-review-waiting": {
		what: "A check during a send held the rest of it, and reads it again six hours later.",
		done: "It waits, and its owner read that a person takes a look. If its Gmail readers opened enough by then, it goes on by itself; otherwise you hear of it. You can decide before.",
	},
	"sender-answered": {
		what: "The owner of a newsletter in review answered your questions.",
		done: "The check read it again with the answers. Its issues keep waiting until you approve or reject it on its admin page.",
	},
	"sender-review": {
		what: "The review of who sends a newsletter found something a person should look at, as its first issue was sent or scheduled.",
		done: "Its issues wait, paused, while welcome and confirmation emails go on: a scheduled one keeps its time, and goes out then if you approve it before. Its owner reads that it's in review, with the chat. Approve it, ask a few questions or reject it on its admin page.",
	},
	"sender-review-asked": {
		what: "The review of who sends a newsletter was unsure whether its list signed up, and nothing else held it.",
		done: "Its owner got the questions the review drafted, and its issues wait: a scheduled one keeps its time, and goes out then if you approve it before. You hear of the answers, then approve or reject it on its admin page.",
	},
	"sender-review-failed": {
		what: "The review of who sends a newsletter couldn't run, like when OpenAI is down, and it was tried again for an hour.",
		done: "Its issue went out as usual after waiting, with the first-send steps and the numbers watching, and the review runs again at its next send.",
	},
	"send-not-resumed": {
		what: "The email provider lifted a hold, but a campaign it paused can't go on yet, like when the month's emails are used up.",
		done: "It stays paused with why on its page, and its owner got an email with what to do: upgrade, wait for the reset or chat with you.",
	},
	"send-not-started": {
		what: "A send that waited for its newsletter's review to run couldn't go on after it, like when the month's emails ran out meanwhile.",
		done: "One that hadn't started is a draft again, one that had stays paused with why on its page, and its owner got an email.",
	},
	"sending-held": {
		what: "The email provider refuses a newsletter's signup or test emails: it holds the domain it sends from, or its sending space.",
		done: "Its owner read that sending from it is under review, by email and on the dashboard, with the support chat to reach you.",
	},
	"sending-resumed": {
		what: "The email provider lets a newsletter send from its domain again, after a hold that paused its campaigns.",
		done: "Its paused campaigns went on by themselves from where they stopped, and its owner got an email.",
	},
	"sending-review": {
		what: "An account's sends wait for you after a check during a send.",
		done: "Its owner got an email and a notification that a person takes a look.",
	},
	"shared-sender-failed": {
		what: "A newsletter's shared sending address couldn't be set up at the email provider.",
		done: "The newsletter's next save or send tries again.",
	},
	"shared-sender-left": { what: "An old sending subdomain is still set up at the email provider.", done: "Nothing: remove it there by hand." },
	"shared-sender-waiting": {
		what: "A newsletter's shared sending address waits for the DNS helper, or for the email provider to answer again.",
		done: "The newsletter's next save or send tries again.",
	},
	"signup-trap": {
		what: "A spam trap that signed up through a newsletter's form in the last days got one of its emails.",
		done: "Its send paused for its owner instead of the account's block. Many signups from one place at once are a script's.",
	},
	"signup-bounces": {
		what: "Many of a newsletter's last welcome and confirmation emails to its form signups bounced, as when a bot types made-up addresses into a form.",
		done: "Its next form signups still join, but their emails wait for you on the newsletter's admin page: send them, or delete those signups if a script typed them. Those bounces don't count toward the account's block. Its owner sees In review.",
	},
	"signup-email-flagged": {
		what: "The content check wasn't sure about a newsletter's own welcome, confirmation or last-chance email.",
		done: "It goes out as usual. Look at it on the newsletter's admin page when you can.",
	},
	"signup-email-rejected": {
		what: "An admin rejected a newsletter's own welcome, confirmation or last-chance email the content check held.",
		done: "The built-in confirmation or last-chance email goes out instead, or no welcome email, until its owner changes it. Its owner got an email.",
	},
	"signup-email-review": {
		what: "The content check found something clearly harmful in a newsletter's own welcome, confirmation or last-chance email.",
		done: "The built-in confirmation or last-chance email goes out instead, or no welcome email, until you approve or reject it on the newsletter's admin page. Its owner sees In review.",
	},
	"signup-emails-held": {
		what: "A newsletter's owner heard that its signup emails wait for a person, after many of the last ones to its form signups bounced or few of its contacts added through the API confirmed.",
		done: "Its overview says so until you send them or delete those signups on the newsletter's admin page.",
	},
	"signup-emails-released": {
		what: "An admin sent a newsletter's held signup emails, or decided they don't go out: form signups a bot typed are deleted, contacts added through the API stay pending.",
		done: "The next signups get theirs as usual, and the owner got an email.",
	},
	"signup-flood": { what: "A newsletter's website took a burst of signups.", done: "They still go through, within each visitor's limit. The owner got an email." },
	"stripe-webhook-failed": { what: "MailCheap couldn't handle a Stripe event.", done: "Stripe retries it for 3 days. Until then, a plan can be out of date." },
	tatami: {
		what: "Tatami, which watches the email provider's delivery events, opened an alert: a rule it has matched, like a spike in refusals or deferrals, or a sending IP on a blocklist.",
		done: "Nothing on its own. Look at it in Tatami, and dismiss it there once it's handled.",
	},
	tenant: { what: "The email provider changed an account's sending space.", done: "Nothing: it's a record for the admins." },
	"tenant-failed": { what: "An account's sending space at the email provider wasn't created.", done: "The account's first send tries again." },
	"tenant-hold": { what: "The email provider holds an account's sending space.", done: "Its sends are refused until the provider lifts the hold." },
	"tenant-resume-failed": { what: "A restored account's sending space wasn't resumed at the email provider.", done: "It can't send until it's resumed by hand." },
	"tenant-suspend-failed": {
		what: "An account is stopped in MailCheap, but its sending space at the email provider wasn't suspended.",
		done: "Not retried: suspend it at the provider by hand.",
	},
	"unsubscribe-rate": {
		what: `Over ${formatPercent(LIMITS.pause.unsubscribeRate)} of a campaign's readers, or of an account's over 7 days, unsubscribed: usually a list that didn't expect these emails.`,
		done: "A send still going out paused and its owner got the reason, or over 7 days its owner was warned. Unsubscribes never block an account, so a send its owner resumes goes on.",
	},
	"web-page-flagged": {
		what: "The content check wasn't sure about a change to an issue's page, after the issue went out.",
		done: "It went live as usual. Look at the page when you can.",
	},
	"web-page-review": {
		what: "The content check found something clearly harmful in a change to an issue's page, after the issue went out: phishing, malware, a scam or explicit content.",
		done: "The change didn't go live: the page keeps what it showed, and its owner was told the change can't go on the website.",
	},
	"webhook-failing": { what: "A webhook kept failing for over 5 minutes.", done: "Its sender retries for a while, then drops the events." },
	"welcome-cap": {
		what: "A newsletter sent more welcome and confirmation emails in 10 minutes than its cap.",
		done: "New signups get no email until it slows down. The owner got an email.",
	},
	"welcome-paused": { what: "An account used its plan's emails for the month, so welcome emails paused.", done: "Confirmation emails still go out. The owner got an email." },
	"yahoo-backoff": {
		what: "Yahoo is rate limiting a newsletter's domain: it defers its emails over their volume or readers' complaints.",
		done: "The sends from that domain paused for 6 hours, then go on by themselves. The owner got an email.",
	},
};

export function describeAlertType(key) {
	return ALERT_TYPES[getAlertType(key)] ?? null;
}
