import Link from "next/link";
import ArticleHelp from "@/components/ArticleHelp";
import LinkApp from "@/components/LinkApp";
import { BLOCKED_PLAN_DAYS } from "@/lib/account-state";
import { BLOCK_CLEANUP_LOCK_DAYS, REACTIVATION_REVIEW } from "@/lib/block-cleanup-rules";
import { NEVER_ENGAGED } from "@/lib/cleanup";
import { FULL_MAILBOX, LIMITS, POSTMASTER, getEmailProviderId, isCloud } from "@/lib/config";
import { formatCount, formatPercent } from "@/lib/format";
import { getHelpHref, getHelpPageMetadata } from "@/lib/help";
import { REVIEW_REPLY_HOURS } from "@/lib/review-reply";
import { ACCOUNT_CHECK_DAYS } from "@/lib/sending-rules";

export const metadata = getHelpPageMetadata("deliverability");

export default function DeliverabilityPage() {
	const { pause, hold, block } = LIMITS;

	return (
		<ArticleHelp slug="deliverability">
			<h2 id="bounces">Bounces</h2>
			<p>
				A hard bounce means the address doesn&apos;t exist or can&apos;t receive email. The contact becomes bounced and never gets
				another email, and MailCheap remembers the address for every sender for 180 days. An inbox its provider calls inactive or
				disabled counts as a hard bounce too, and so does an address at a Microsoft 365 domain with no mailboxes left, once its
				retries end. A soft bounce, like a full mailbox, is temporary and changes nothing, unless the
				mailbox stays full: still full {FULL_MAILBOX.days} days after its first full bounce, with no email reaching it in between,
				the contact becomes bounced.
			</p>

			<h2 id="complaints">Spam complaints</h2>
			<p>
				When a reader marks your email as spam, most inboxes report it: the contact becomes complained and never gets another email.
				Gmail only reports a spam rate for each sending domain, without naming anyone. Inboxes count complaints against you: Google asks
				senders to stay under 0.1% and never reach 0.3%.
			</p>
			{isCloud() && (
				<p>
					Gmail reports a spam rate for each day of your emails, and {formatPercent(POSTMASTER.blockRate)} or more blocks your
					account. Under {formatPercent(POSTMASTER.spareUnder)}, when at least {formatPercent(POSTMASTER.spareOpenRate)} of that
					day&apos;s Gmail emails were opened, you get a warning instead, once every {formatCount(POSTMASTER.spareDays, "day")}:
					another day at {formatPercent(POSTMASTER.blockRate)} or more in that time blocks it.
				</p>
			)}

			<h2 id="refusals">Inbox refusals</h2>
			<p>
				Some inboxes, like Gmail and Mail.ru, refuse an email they read as unwanted, which mostly happens when many readers on a
				list never signed up for it: a list whose readers signed up for your newsletter almost never gets one. The contact stays
				as it is, and a refusal from a mailbox provider like these counts toward the levels below, and never blocks your account.
				Refusals about MailCheap&apos;s own sending servers, or that an inbox gives many senders at once, never count against you:
				MailCheap takes care of those.
			</p>

			<h2 id="unsubscribes">Unsubscribes</h2>
			<p>
				A few readers unsubscribe from every issue, but many at once usually mean a list that didn&apos;t expect your emails.
				Unsubscribes count toward a send&apos;s pause below, and more than {formatPercent(pause.unsubscribeRate)} (at least{" "}
				{pause.minUnsubscribes}) over your last {ACCOUNT_CHECK_DAYS} days gets you an email. They never block your account.
			</p>

			<h2 id="pauses">When a send pauses</h2>
			<p>
				A campaign pauses by itself when more than {formatPercent(pause.bounceRate)} of its emails hard bounce (at least{" "}
				{pause.minBounces}), more than {formatPercent(pause.complaintRate)} are marked as spam (at least {pause.minComplaints}),
				more than {formatPercent(pause.refusalRate)} are refused (at least {pause.minRefusals}) or more than{" "}
				{formatPercent(pause.unsubscribeRate)} of its readers unsubscribe (at least {pause.minUnsubscribes}), counted as each one
				comes in, and
				you get an email about it, which the bell in the dashboard shows too, with a link to the campaign. Emails already sent stay
				sent. Look at the campaign&apos;s report: if you know why, resume it from its page to send the rest. Once resumed, only the
				block level below stops it again.{" "}
				<Link href={getHelpHref("notifications")}>Notifications</Link>
			</p>
			<p>
				When more than {formatPercent(hold.refusalRate)} of its emails are refused (at least {hold.minRefusals}),{" "}
				{isCloud()
					? `a person at MailCheap takes a look before the rest goes out instead, even when it paused already, and we typically reply within ${REVIEW_REPLY_HOURS} hours.`
					: "an admin of this server takes a look before the rest goes out instead, even when it paused already, and lets it go on from the admin page."}{" "}
				The campaign&apos;s page says it&apos;s in review, and you get an email.
				{isCloud() && (
					<>
						{" "}
						<Link href={getHelpHref("sending", "in-review")}>A look during a send</Link>
					</>
				)}
			</p>
			<p>
				An automation turns off the same way, counting all of its emails, and you get an email saying why: turn it back on from its
				page once you know. People in it wait where they are meanwhile.{" "}
				<Link href={getHelpHref("automations", "safety")}>Automations</Link>
			</p>
			<p>
				Each step of a first send to contacts you never emailed follows the same rule before the next one goes out, and resuming
				after one sends the rest in steps the size of the second one, each judged the same way on its own emails.{" "}
				<Link href={getHelpHref("sending", "first-send")}>First sends in steps</Link>
			</p>
			<p id="provider-review">
				While the email provider reviews sending from one of your domains, its campaigns wait, their page says so, and you get an
				email.{" "}
				{getEmailProviderId() === "postshiba"
					? "Once the review is done, each one goes on by itself from where it stopped, and you get an email, which the bell shows too. One that can't go on yet, like when the month's emails are used up, says why on its page, and the email says what to do."
					: "Once the review is done, resume each one from its page: it goes on from where it stopped."}
			</p>

			<h2 id="blocks">When an account is blocked</h2>
			<p>
				Past {formatPercent(block.bounceRate)} hard bounces (at least {block.minBounces}) or {formatPercent(block.complaintRate)}{" "}
				complaints (at least {block.minComplaints}), the whole account is blocked. So is an account whose email reaches a spam trap,
				an address that exists only on bought, scraped or old lists. MailCheap also adds up each account&apos;s sends of the last{" "}
				{ACCOUNT_CHECK_DAYS} days, so sends that each stay just under the levels add up too
				{isCloud() && ", as does a high spam rate reported by Gmail"}.
			</p>
			<p>
				A form on a website takes whatever address someone types in, and a script can fill it in with strangers&apos; addresses. So
				complaints and spam traps from people who signed up through your form in the last {formatCount(LIMITS.signupDays, "day")} only
				pause your send, never block your account: check your form&apos;s latest signups, then resume. If many more come after
				that, a person at MailCheap takes a look before the rest of it goes out. Their bounced confirmation and welcome emails never
				block your account either
				{isCloud() && (
					<>
						: past a level, the next ones wait for a person at MailCheap instead (
						<Link href={getHelpHref("website", "bot-signups")}>Signups from bots</Link>)
					</>
				)}
				.
			</p>
			<p>
				A blocked account stops every newsletter&apos;s sends, welcome and confirmation emails, imports, new contacts and its tracked
				links. Your website stays online, and you can still pause and unschedule campaigns, and clean your list: mark contacts
				dormant, unsubscribe or delete them, from the dashboard, the API or an AI assistant. Before you ask to unblock it, take off
				contacts who didn&apos;t agree to get your emails, who bounce or who never open.
			</p>
			<p>
				When bounces, complaints, a spam trap or Gmail&apos;s spam rate blocked it, the top of your{" "}
				<LinkApp href="/contacts">contacts</LinkApp> page counts your active contacts who never opened, clicked or confirmed
				anything and joined over {formatCount(NEVER_ENGAGED.days, "day")} ago. <strong>Mark them dormant</strong> stops issues to
				them all at once. Then <strong>Ask for a review</strong>, with a note on what you changed if you like:{" "}
				{isCloud()
					? "a person at MailCheap looks at what you cleaned and unblocks it when it's safe. Any other block is sorted out in the chat from the dashboard's banner."
					: "an admin of this server looks at what you cleaned. Only an admin unblocks it, from the admin page."}
			</p>
			<p>
				Contacts you take off your list while it&apos;s blocked stay off until {formatCount(BLOCK_CLEANUP_LOCK_DAYS, "day")} after
				it&apos;s unblocked, even if you delete them and add them again. Before then, they only come back by signing up again and
				confirming by email. After that, bring them back one at a time, with their word.{" "}
				{isCloud() &&
					`Within ${formatCount(REACTIVATION_REVIEW.days, "day")} of an unblock, bringing ${REACTIVATION_REVIEW.contacts} or more contacts back to active puts your sends in review before they go out. People who signed up since and confirmed don't count.`}
			</p>
			{isCloud() && (
				<p>
					While your account is blocked, your plan isn&apos;t billed: it stays active, and its renewals are skipped. Plans can&apos;t
					change until it&apos;s unblocked, and the <LinkApp href="/billing">billing page</LinkApp> still opens Stripe for your card,
					invoices and canceling. If it&apos;s still blocked {BLOCKED_PLAN_DAYS} days later, your plan ends: your newsletters,
					contacts and campaigns are kept, and you can pick a plan again once it&apos;s unblocked. A new account, blocked before its
					second issue and before its plan renews, may have its plan canceled and its payment refunded in full once a person at
					MailCheap decides.{" "}
					<Link href={getHelpHref("plans", "first-payment")}>Your first payment</Link>
				</p>
			)}
			<p>
				Once it&apos;s unblocked, you get an email, and the bounces and complaints from before don&apos;t count again: only the
				emails sent from then on count toward these levels. A send the block stopped waits for you to resume it from its page, and
				goes on from where it stopped.
				{isCloud() &&
					" Your plan is billed again from its next renewal, or, when a renewal was skipped, starts a new month or year that day, billed then."}
			</p>

			<h2 id="inbox">Reaching the inbox</h2>
			<p>
				Every email MailCheap sends goes out from a verified domain, signed so inboxes can check it comes from you, and MailCheap
				keeps your list healthy for you: an address that bounces or a reader who marks an email as spam never gets another one, and
				new contacts get your first issue in steps. Your readers&apos; inboxes then learn from how they treat your issues, like the
				ones they open and reply to. A few things help them along:
			</p>
			<ul>
				<li>
					Send from your own domain if you like: it&apos;s optional, and once its records are found on the{" "}
					<LinkApp href="/domains">Domains page</LinkApp>, your issues come from your own address. On Cloudflare, set each record to
					DNS only. <Link href={getHelpHref("sender-addresses", "own-domain")}>Your own domain</Link>
				</li>
				<li>
					To see the checks at work, open a test email in Gmail, click the three dots, then Show original: SPF, DKIM and DMARC each say
					PASS, and one that doesn&apos;t points to the record to fix.
				</li>
				<li>Use a from name your readers know, and link to your own website rather than a link shortener.</li>
				<li>Invite new readers to reply to your welcome email: a reply tells their inbox they want your issues.</li>
			</ul>

			<h2 id="tips">Keeping bounces and complaints low</h2>
			<ul>
				<li>Only email people who signed up for your newsletter, and never a bought or scraped list.</li>
				<li>
					Keep <Link href={getHelpHref("newsletters", "confirm-signups")}>confirmed opt-in</Link> on, so typos and fake signups never
					join.
				</li>
				<li>
					Keep <Link href={getHelpHref("list-cleanup")}>list cleanup</Link> on, so readers who stopped opening stop getting issues.
				</li>
				<li>Before importing an old list, import it as dormant and mark the readers you know as active.</li>
				<li>
					Send from your own domain with a DMARC record. <Link href={getHelpHref("sender-addresses")}>Sender addresses and domains</Link>
				</li>
				<li>Send regularly, so readers remember who you are.</li>
			</ul>
			{isCloud() && (
				<p>
					MailCheap publishes its customers&apos; delivery, bounce and spam rates, every day, on the{" "}
					<Link href="/open">deliverability page</Link>.
				</p>
			)}
		</ArticleHelp>
	);
}
