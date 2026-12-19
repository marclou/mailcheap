import Link from "next/link";
import ArticleHelp from "@/components/ArticleHelp";
import FigureHelp from "@/components/FigureHelp";
import LinkApp from "@/components/LinkApp";
import { NEVER_ENGAGED, READERS_ONLY_DAYS } from "@/lib/cleanup";
import { FIRST_SEND, LIMITS, isCloud } from "@/lib/config";
import { CLASSIFIER_CHECKS } from "@/lib/content-review-codes";
import { getFirstSendSteps } from "@/lib/first-send";
import { formatCount, formatNumber, formatPercent } from "@/lib/format";
import { getHelpHref, getHelpPageMetadata } from "@/lib/help";
import { COMPARED_ISSUES, MAX_VIEW_DAYS, REFRESH_HOURS, REFRESH_SECONDS, TIMELINE_HOURS } from "@/lib/report-stats";
import { REVIEW_REPLY_HOURS } from "@/lib/review-reply";
import { MAX_EXCEPT_SEGMENTS } from "@/lib/segments";

export const metadata = getHelpPageMetadata("sending");

// A list imported from another platform, for the steps' example.
const EXAMPLE_LIST = 9_335;

export default function SendingPage() {
	const { pause } = LIMITS;
	const [firstStep, secondStep] = FIRST_SEND.steps;
	const exampleSteps = getFirstSendSteps(EXAMPLE_LIST);

	return (
		<ArticleHelp slug="sending">
			<h2 id="review">The review step</h2>
			<p>Before a campaign can go out, the review step checks it:</p>
			<ul>
				<li>a subject, and content, with each button&apos;s text and link;</li>
				<li>
					an <Link href={getHelpHref("writing", "author")}>author</Link>, who gets the replies;
				</li>
				<li>
					readers for each <Link href={getHelpHref("writing", "sections")}>section</Link>: one whose segment was deleted waits until
					you pick who sees it;
				</li>
				<li>the unsubscribe link, which MailCheap adds to every issue written in the editor;</li>
				<li>a size under 100 KB, since Gmail cuts off longer emails;</li>
				<li>
					a postal address, set in the <LinkApp href="/newsletters/sender">newsletter&apos;s settings</LinkApp>;
				</li>
				<li>
					a from address the newsletter is allowed to send from, at a domain whose DNS records are all in place.{" "}
					<Link href={getHelpHref("sender-addresses", "dns-checks")}>When a record changes</Link>
				</li>
			</ul>
			<FigureHelp
				src="/help/sending/review.webp"
				alt="The review step's checklist, every check passed, then sending a test email and the preview."
				caption="The review step"
			/>
			<p>
				It also warns about a subject over 70 characters, which inboxes cut off, a missing preview text and a missing test email,
				and about what may look broken to your readers:
			</p>
			<ul>
				<li>
					a <Link href={getHelpHref("writing", "first-name")}>merge tag</Link> MailCheap doesn&apos;t fill in, like one from another
					platform, which goes out as written;
				</li>
				<li>
					a <Link href={getHelpHref("writing", "first-name")}>name or field</Link> without a fallback after its bar, which leaves a gap
					for readers without a value;
				</li>
				<li>
					a link with no address, one that isn&apos;t a working address or needs the full one, starting with https://, one to a
					placeholder like example.com or to your own computer, and one whose text shows a website it doesn&apos;t open, which
					inboxes are wary of;
				</li>
				<li>
					an <Link href={getHelpHref("writing", "html")}>HTML block</Link> whose tags don&apos;t match up, like one never closed,
					which can take in the rest of the issue, or with parts emails remove, like a style sheet;
				</li>
				<li>text left from a template, like Lorem ipsum, TODO or [insert link];</li>
				<li>HTML or Markdown pasted as text, like **bold**, which readers would see as it is.</li>
			</ul>
			<p>
				Edit content takes you to each one in the issue, lit for a moment, where a{" "}
				<Link href={getHelpHref("writing", "problems")}>dot beside it</Link> says what&apos;s wrong. Warnings don&apos;t stop you.
				The size check counts the biggest email, with every section in.
				{isCloud() &&
					" Problems with your account show in red above the steps: your plan's limits, and on the send step a send bigger than what your plan has left this month."}{" "}
				A web-only issue sends no email, so it only needs a subject, content, an author and the website on.
			</p>

			{isCloud() && (
				<>
					<h2 id="tips">Tips for more opens</h2>
					<p>
						Inboxes deliver email best without a few habits: a subject in capital letters, a row of exclamation marks, phrases like
						&ldquo;100% free&rdquo; or &ldquo;act now&rdquo;, a subject starting with Re: when it isn&apos;t a reply, or a link
						shortener like bit.ly. When you send or schedule an issue that has one, MailCheap shows you the tips first: the words
						they&apos;re about, highlighted, what to change, and a button to edit them. Change them, or send or schedule it as it
						is. Most issues get none and go straight out. A web-only issue goes to no inbox, so it gets none either.
					</p>
					<p>
						Tips come from the <Link href={getHelpHref("sending", "content-check")}>content check</Link>, which reads each version
						of an issue once, as you send or schedule it: a scheduled issue you didn&apos;t change isn&apos;t read again when it
						goes out. Until you change the issue, the review step shows its tips under the checklist too.
					</p>
				</>
			)}

			<h2 id="where">Email, web or both</h2>
			<p>
				The send step starts with where the issue goes. Email and web, the default, sends it to your contacts and puts it on your
				newsletter&apos;s <LinkApp href="/newsletters/website">website</LinkApp>. Email only sends it but keeps it off the website: it
				never shows there, in its sitemap or in search engines, and its emails have no Read online link. Web only puts it on the
				website without sending any email, so it uses none of your plan&apos;s emails, and its button says Publish now.
			</p>
			<FigureHelp
				src="/help/sending/where.webp"
				alt="The send step's Where it goes card, with Email and web, Email only and Web only."
				caption="Email, web or both"
			/>
			<p>
				Web only needs the website on. A web-only issue can be scheduled like any other
				{isCloud() ? ", and the content check reads it before it goes live" : ""}. Its page counts views instead of opens and clicks.
			</p>

			<h2 id="who">Who gets it</h2>
			<p>
				By default, every active contact of the newsletter gets the issue, most engaged first: those who open and click the most get
				it before the others. To send to only some of them, pick one of your segments in To, which shows how many contacts it reaches
				out of all of them. New segment makes one without leaving the step, like your most engaged contacts.{" "}
				<Link href={getHelpHref("contacts", "segments")}>Segments</Link>
			</p>
			<p id="leave-out">
				To keep some people out of an issue, like your customers for an offer they already took, tick up to{" "}
				{MAX_EXCEPT_SEGMENTS} segments in To&apos;s <strong>Leave out</strong>. Their contacts don&apos;t get it, even those in the
				segment it goes to, and To reads like Everyone except Customers. Like the segment it goes to, they&apos;re read when it goes
				out, so someone who joins one before then is left out too.
			</p>
			<FigureHelp
				src="/help/sending/who.webp"
				alt="The send step's To menu, with everyone, two segments to pick from and Leave out open on a segment ticked."
				caption="Picking who gets it"
			/>
			<p>
				A draft whose segment, or a segment it leaves out, was deleted waits until you pick again.
				{isCloud() && " A send can't go over what your plan has left this month: pick a smaller segment, or upgrade."} Who gets
				the issue is one thing; who sees a part of it is a{" "}
				<Link href={getHelpHref("writing", "sections")}>section</Link>&apos;s, which never changes who gets it.
			</p>
			<p>
				The same step shows what the <Link href={getHelpHref("list-cleanup")}>list cleanup</Link> will do at this send, and for an
				issue that goes on your website, its page there: the picture, title and description of its card on your website and in
				link previews, and its address, which you can change.{" "}
				<Link href={getHelpHref("website", "issue-pages")}>Issue pages</Link>
			</p>

			<h2 id="when">Send now or schedule</h2>
			<p>
				Send now asks you to confirm, then the issue starts going out, with a few seconds of confetti. Schedule opens a calendar, with
				today marked, and times every 15 minutes. Once you&apos;ve sent an issue before, it tells you when a time matches your last
				one. A scheduled issue goes out by itself, up to a year ahead; the checks and{isCloud() ? " your plan's limits" : " limits"} run
				when you schedule it and again when it goes out. Unschedule turns it back into a draft.
			</p>
			<p>
				Times are in your time zone, shown after the time it goes out with its offset, like GMT-6. To schedule in another one, like
				your readers&apos;, click it and search for a city, a country or an offset: the day and time you picked stay the same on the
				new time zone&apos;s clock, and the send step also shows the time where you are. The newsletter&apos;s next issues start in
				the time zone you picked, and <LinkApp href="/campaigns">Campaigns</LinkApp> lists each scheduled issue at its time there.
				When the clocks change for daylight saving time, 9:00 AM stays 9:00 AM, for the time you pick and for the time of your last
				issue. AI assistants and the API schedule in a time zone too.
			</p>
			<FigureHelp
				src="/help/sending/schedule.webp"
				alt="The send step's calendar and times under Schedule, starting at the time of the last issue, with the time zone it goes out in."
				caption="Scheduling an issue"
			/>
			{isCloud() && (
				<p>
					Most issues go out at once. Gmail&apos;s readers go at their domain&apos;s pace, so on a domain&apos;s first days some get the issue a day or two later.{" "}
					<Link href={getHelpHref("warm-up")}>Sending pace</Link>
				</p>
			)}

			<h2 id="first-send">First sends in steps</h2>
			<p>
				The first time an issue goes to contacts who never got one from you, usually right after an import, it goes to them in
				steps. Up to {formatNumber(firstStep.min)} of them get it at once. With more:
			</p>
			<ol>
				<li>
					<strong>{formatNumber(firstStep.min)} of them go first</strong>, picked at random.
				</li>
				<li>
					<strong>{formatPercent(secondStep.share)} more go once the first ones&apos; results are in</strong>, between{" "}
					{formatNumber(secondStep.min)} and {formatNumber(secondStep.max)}, if their bounces, complaints and refusals are low.
				</li>
				<li>
					<strong>The rest go once those results are in too</strong>, if they still are.
				</li>
			</ol>
			<p>
				It keeps your delivery strong: inboxes like Gmail trust senders whose emails rarely bounce or get marked as spam, and sending
				to a part first checks that the addresses work and the readers want your emails. Each step waits at least{" "}
				{formatCount(FIRST_SEND.waitMinutes, "minute")}, and until nearly all the emails before it have been delivered, bounced or refused,
				usually within that time. {formatCount(FIRST_SEND.resultsWaitMinutes, "minute")} after they went out,{" "}
				{formatPercent(FIRST_SEND.minResultsShare)} of them is enough. For {formatNumber(EXAMPLE_LIST)} new
				contacts, that&apos;s {exampleSteps.map(formatNumber).join(", then ")}, about an hour from the first email to the last step.
			</p>
			<p>
				It&apos;s only the first time: once contacts got an issue from you, your next ones go to them at once. Contacts you emailed
				before go out with the first step. New contacts count across your account too: the ones your other sends reached in the
				last {formatCount(FIRST_SEND.accountDays, "day")} come first, whatever their newsletter or segment, and each step goes at
				the slower of your send&apos;s own pace and your account&apos;s. So a list sent a part at a time goes in the same steps, and
				each send still starts with a step of its own. A welcome or confirmation email alone doesn&apos;t make someone a contact you
				emailed. When
				several of your campaigns go to new contacts at once, they take their steps one after the other. The send step shows the
				steps, with their numbers, and the campaign&apos;s page shows which one is going out.{" "}
				<Link href={getHelpHref("automations", "safety")}>Automations</Link> send to new contacts in steps too, counted with your
				issues&apos;.
			</p>
			<p>
				If the new contacts so far get more than {formatPercent(pause.bounceRate)} hard bounces (at least {pause.minBounces}),{" "}
				{formatPercent(pause.complaintRate)} complaints (at least {pause.minComplaints}), {formatPercent(pause.refusalRate)}{" "}
				refusals (at least {pause.minRefusals}) or {formatPercent(pause.unsubscribeRate)} unsubscribes (at least{" "}
				{pause.minUnsubscribes}), the rest waits for you. Resuming sends it in steps the size of the second one,
				each checked the same way on its own emails before the next goes out, so a list you cleaned goes on step by step and
				never all at once. Far over the refusal rate, a person takes a look before the rest goes out instead, and far over the
				bounce or complaint rates, your account is blocked.{" "}
				<Link href={getHelpHref("deliverability", "pauses")}>When a send pauses</Link>
			</p>

			<h2 id="pause">Pausing a send</h2>
			<p>
				Emails can&apos;t be recalled once they go out. While an issue is still going out, Pause on its page stops the rest: what&apos;s
				sent stays sent. Resume sends the rest, after checking your account again.
			</p>
			<p>
				MailCheap pauses a send by itself when too many of its emails bounce, get marked as spam or are refused by inboxes.{" "}
				<Link href={getHelpHref("deliverability", "pauses")}>Bounces, complaints and pauses</Link>
			</p>

			{isCloud() && (
				<>
					<h2 id="content-check">The content check</h2>
					<p>
						Before an issue goes out, an automated check reads its subject, its author&apos;s name, the author bio on your website and
						its content, who it&apos;s from and what MailCheap knows of your list, never your contacts&apos; addresses or your authors&apos;
						emails: as you send or schedule it, and again as it goes out if it changed since. It reads all of it, however long,
						as a mail app shows it. It looks for what MailCheap doesn&apos;t
						send, like phishing, scams, explicit content, banned products, casino and betting promotions or email to people who never
						signed up. Almost every issue
						goes straight out.
					</p>
					<p>
						When an issue needs a second look, its send waits and its page says In review: a person at MailCheap looks at it,
						then sends it as you wrote it or tells you why it can&apos;t go out. We typically reply within {REVIEW_REPLY_HOURS} hours. You get an email
						when it&apos;s in review and when it&apos;s on its way, the bell in the dashboard says so too, and a card on your{" "}
						<LinkApp href="/">overview</LinkApp>, the <LinkApp href="/campaigns">campaigns page</LinkApp> and the issue&apos;s page
						shows what waits, with Chat with us if you have a question. <Link href="/acceptable-use">Acceptable use policy</Link>
					</p>
					<p>
						The same happens when an issue&apos;s text speaks to the check itself, when it&apos;s longer or has more links than
						the check reads, when the check can&apos;t finish on one of your first issues, and to new content past{" "}
						{formatNumber(CLASSIFIER_CHECKS.limit)} checks an hour from one account. An issue whose content was already checked
						still goes straight out.
					</p>
					<p>
						The check also reads your own welcome, confirmation and last-chance emails when you save them. If one looks clearly
						harmful, the <LinkApp href="/newsletters/welcome">Welcome email</LinkApp>,{" "}
						<LinkApp href="/newsletters/signups">Confirm signups</LinkApp> or <LinkApp href="/newsletters/cleanup">List cleanup</LinkApp>{" "}
						page says In review until a person at MailCheap looks at it. Meanwhile, MailCheap&apos;s own confirmation and last-chance
						emails go out instead, and new subscribers get no welcome email. If it can&apos;t go out, you get an email saying why, and
						changing it has it checked again.
					</p>
					<p>
						It reads each <Link href={getHelpHref("automations")}>automation</Link> email too, when the automation turns on and
						after you change one while it&apos;s on. While one is in review, its step on the automation&apos;s page says so, and
						the people who reach it wait for it.
					</p>
					<h3 id="newsletter-review">Before a newsletter&apos;s first issues</h3>
					<p>
						Before a newsletter&apos;s first issues go out, MailCheap also looks at who sends it, as you send or schedule one: the
						newsletter, its author, its addresses and website, your list, and your account&apos;s sign-up and payment details. It
						never reads your contacts&apos; addresses, and only MailCheap&apos;s team sees your payment details. Almost every
						newsletter goes straight out. When the
						look takes a little longer, its issue waits and its card says it&apos;s being checked, usually for a few minutes, then it
						goes out on its own. Once it has sent a few issues to its readers with good numbers, or a person approved it, it&apos;s
						only looked at again when who sends it changes, like a new from address or website, or when its list grows a lot. A
						person at MailCheap can also take another look at any time, and you get an email when they do.
					</p>
					<p>
						When a person takes a look, its issues wait and you know right away, even for an issue scheduled days ahead: you get an
						email, the bell says so, and a card on
						your <LinkApp href="/">overview</LinkApp>, the <LinkApp href="/campaigns">campaigns page</LinkApp> and each waiting issue&apos;s
						page says it&apos;s in review, with Chat with us. We typically reply within {REVIEW_REPLY_HOURS} hours. Meanwhile, people who
						sign up on your forms still get their welcome and confirmation emails, and contacts you add by hand, through the API or
						with an AI assistant get theirs once it&apos;s approved. When we have a few questions, like how your contacts signed up,
						you often get them right away by email, and answer them on the card. Once
						it&apos;s approved, you get an email and the latest issue held goes out unless you discarded it.
						Older issues go back to your drafts or stay paused if they had already started. A scheduled issue keeps its
						time: approved by then, it goes out on time.
					</p>
					<p>
						If we can&apos;t take your newsletter on board, its issues stay unsent. While your account is new, before your second issue
						and before your plan renews, a person at MailCheap reviews whether to cancel your plan and refund your payment in full,
						unless another of your newsletters was approved. Chat with us anytime.{" "}
						<Link href={getHelpHref("plans", "first-payment")}>Your first payment</Link>
					</p>
					<p>
						If your newsletter hasn&apos;t sent yet, adding contacts by hand or through the API starts its review too, and their welcome
						or confirmation emails go out once it&apos;s done. While a newsletter can&apos;t send, its signup emails wait as well.
					</p>
					<FigureHelp
						src="/help/sending/newsletter-review.webp"
						alt="The overview with the card for a newsletter in review on top: why we look at new newsletters, when we typically reply, the issue that waits and Chat with us."
						caption="A newsletter in review"
					/>
					<h3 id="discard">Discard an issue on hold</h3>
					<p>
						If you change your mind while MailCheap checks your newsletter or an issue, open the <strong>⋯</strong> menu
						on <LinkApp href="/campaigns">Campaigns</LinkApp> or on the issue itself and choose <strong>Discard</strong>.
						The owner or a newsletter admin can do this even after a rejection, as long as the send never started. Test emails are fine.
					</p>
					<p>
						The issue leaves your campaigns and won&apos;t go out. Your newsletter&apos;s review continues or its decision stays in place.
						If you discard the latest issue held for your newsletter&apos;s review, approval won&apos;t send an older issue in its place.
					</p>
					<FigureHelp
						src="/help/sending/discard.webp"
						alt="Discard in the actions menu of an issue waiting for review on the Campaigns page."
						caption="Discard an issue before it goes out"
					/>
					<h3 id="readers-only">When an issue goes on to your readers</h3>
					<p>
						As an issue goes out, MailCheap sees how its first Gmail readers open it. When they barely do, the rest of it goes on to
						your readers: people who opened, clicked or confirmed, signed up on your forms in the last {NEVER_ENGAGED.days} days, or
						opened on the platform you imported them from. Everyone else gets your{" "}
						<Link href={getHelpHref("list-cleanup", "last-chance-email")}>last-chance email</Link> instead, where a click keeps them,
						and so do the people it already reached who haven&apos;t opened, at their next issue. The rest of your list isn&apos;t
						affected: a segment it didn&apos;t go to keeps getting your issues as usual. Contacts you&apos;ve never emailed
						are left out of that issue and stay active: your next issues reach them <a href="#first-send">in steps</a>, like
						everyone you&apos;ve never emailed. The bell tells you how many it asked and left out, and Gmail readers get the rest
						from the next day. There&apos;s nothing to do: your issues keep going out to the people who read them.
					</p>
					<p>
						When even your readers barely open an issue, or a newsletter&apos;s first readers barely open another one within{" "}
						{READERS_ONLY_DAYS} days, a person at MailCheap takes a look instead.
					</p>
					<h3 id="in-review">A look during a send</h3>
					<p>
						Now and then, a person at MailCheap takes a look at an issue while it goes out, before the rest of it goes. Its page and
						a card on your <LinkApp href="/">overview</LinkApp> say it&apos;s in review, with Chat with us, you get an email, and we
						typically reply within {REVIEW_REPLY_HOURS} hours. Once it&apos;s approved, it goes on where it stopped. A look about how
						Gmail readers opened it is read again six hours later, and it goes on by itself if enough of them opened it by then. An
						issue goes to your most engaged readers first, so when the ones left rarely open your emails, it can end there instead:
						it counts as sent, and you get an email. When we take a look at your account&apos;s sending as a whole, your next
						issues and your automations wait the same way. Welcome and confirmation emails keep going out meanwhile, and so do
						automation emails to people who just signed up on your forms.
					</p>
					<p>
						When the look is about how Gmail took the issue, readers on other inboxes get the rest as soon as it&apos;s approved, and
						Gmail readers from the next day: your domain&apos;s Gmail day starts again from half of what it sent that day, and grows
						from there. <Link href={getHelpHref("warm-up", "gmail-pace")}>Your domain&apos;s pace with Gmail</Link>
					</p>
					<h3 id="review-why">Why we take a look</h3>
					<p>
						We look at new newsletters before they send because we care about your deliverability: inboxes like Gmail and Outlook
						get to know a newsletter by its first issues. When something could be better, we hold its issues and take a look first,
						and tell you if we&apos;d change anything. It&apos;s part of how MailCheap keeps deliverability high for every newsletter.
					</p>
				</>
			)}

			<h2 id="send-to-more">Sending to more</h2>
			<p>
				A send capped at a number of contacts, which the API can set, goes to the most engaged first. Send to more on the
				campaign&apos;s page then sends it to the next most engaged contacts who haven&apos;t got it yet. You pick how many, and each
				time starts a new step, so you can check the report in between.
			</p>

			<h2 id="report">The report</h2>
			<p>
				Under its subject, a sent campaign&apos;s page says when it went out and, once it&apos;s on your website, links to its page
				there. Each sent campaign&apos;s page shows at the top how many emails were delivered, opened and clicked, and how many bounced or
				led to an unsubscribe. It counts the list cleanup&apos;s last-chance emails apart. Bounced only counts hard bounces, like an
				address that doesn&apos;t exist: an email still on its way, or that an inbox refused for another reason, like a full
				mailbox, shows under Delivered as not delivered. An open counts when an email&apos;s images load, which some inboxes, like
				Gmail, do as it arrives.
			</p>
			<p>
				As an issue goes out, and for {formatCount(REFRESH_HOURS, "hour")} after, its page updates its numbers on its own every{" "}
				{REFRESH_SECONDS} seconds while you&apos;re on it.
			</p>
			<p>
				Under those numbers, tabs break the send down: Timeline, its opens and clicks hour by hour; Links, what readers clicked,
				with the click map; Recipients, who it went to and what each did; Inboxes, its results by inbox provider, like Gmail or
				Outlook, where you also see how many were marked as spam; and Website, for an issue on your website, its page and its
				views. Edit web page, at the top, changes the page itself, its title, picture and content, while the email stays as it was
				sent.{" "}
				<Link href={getHelpHref("website", "edit-page")}>Changing a page after it&apos;s out</Link>
			</p>
			<FigureHelp
				src="/help/sending/report.webp"
				alt="A sent issue's report: delivered, opened and clicked with their difference from the average, then opens and clicks hour by hour."
				caption="A sent issue's report"
			/>
			<p>
				Preview, in the <strong>⋯</strong> menu at the top of the page, shows the email as it went out, in a mail app or in Gmail
				on a phone, as a sample reader or as one of your contacts.
			</p>
			<p>
				Opened and clicked compare with the newsletter&apos;s last {COMPARED_ISSUES} issues: &ldquo;+4.2% vs avg&rdquo; when an
				issue opened at 46.2% and they averaged 42%. Their average is all their opens or clicks over all the contacts they
				reached, so a small send barely counts. The comparison shows once a send is {TIMELINE_HOURS / 24} days old, since its
				opens keep coming until then.
			</p>
			<p>
				Timeline shows the opens and clicks hour by hour for the first {TIMELINE_HOURS / 24} days after sending, in your timezone:
				when most opens came, and how fast half of them did. Each contact counts once, at their first open and first click. The
				opens after those {TIMELINE_HOURS / 24} days are counted under the chart.
			</p>
			<p>
				Links lists the links readers clicked, each with its website&apos;s icon, most clicked first: how many contacts clicked
				each one, every click, and each link&apos;s share of the contacts who clicked a link. A link counts once
				whatever its tracking parameters, like utm_source. The unsubscribe link doesn&apos;t count, and neither do link scanners,
				the security checks that open every link as an email arrives. An issue
				sent before clicks were counted per link only has the clicks since then. The API and AI assistants get the same numbers,
				the comparison, the hours and the page&apos;s views day by day included, in the campaign&apos;s report.
			</p>
			<p>
				Each link in your emails says where its visits come from, so Google Analytics, Shopify and other analytics tools show
				the visits and sales each issue brings: utm_source is your newsletter&apos;s slug, utm_medium is email, and utm_campaign
				is the issue&apos;s slug, the end of its web page&apos;s address, or an automated email&apos;s subject. A link with
				parameters of its own, like ?ref= or your own utm_campaign, goes out as you wrote it, and MailCheap&apos;s links, like
				the one to unsubscribe, get none.
			</p>
			<p>
				Click map, in Links, shows the email as it went out, in a mail app or in Gmail on a phone, as a sample reader or as one
				of your contacts, with those clicks on it, so you see where in the issue people clicked: by each link that got some, how
				many contacts clicked it and its share. Point at one to outline its link. A link the email has twice shows its clicks on
				both, counted together. Clicks, at its top, hides them.
			</p>
			<FigureHelp
				src="/help/sending/click-map.webp"
				alt="An issue in the click map, with how many contacts clicked each link and its share next to it."
				caption="The click map"
			/>
			<p>
				Website shows the page as your website and link previews show it, with Edit web page, View and Pin to top, and its
				address, which you can change there. Beside it are its views, each reader counted once a day: in all, today, over the
				last 7 days and on its best day, then day by day since it went on your website, its first month and the days still to
				come at least, its last {MAX_VIEW_DAYS} days at most. A page that had views before they were counted day by day shows its
				days from then, and those views count in its total.
			</p>
			<FigureHelp
				src="/help/sending/website-tab.webp"
				alt="A sent issue's Website tab: its card with its picture, title and description, Edit web page, View and Pin to top, its address, and beside it its page views, day by day."
				caption="An issue's page and its views"
			/>
			<p>
				A web-only issue&apos;s report shows the same, in place of the email&apos;s numbers. Web-only issues don&apos;t count in the
				comparison with your last issues.
			</p>

			<h2 id="recipients">Who opened and clicked</h2>
			<p>
				Recipients lists everyone an issue went to and what each did with it: when it reached them, when they
				first opened and clicked it, the links they clicked, and whether it bounced, they marked it as spam or they unsubscribed
				through it. Not delivered and Bounced show a short line from their inbox when MailCheap has one, the same line on that
				contact&apos;s page. Pick Opened, Clicked or Didn&apos;t open to see only them, and Not delivered, Bounced or Unsubscribed once
				someone is there. People come in the order they joined your list, and each one opens their contact&apos;s page. An
				unsubscribe counts for the latest issue they got, and a contact you deleted shows without their address.
			</p>
			<FigureHelp
				src="/help/sending/recipients.webp"
				alt="A sent issue's recipients under filters with their counts, each with what they did, when, and the links they clicked."
				caption="Who opened and clicked"
			/>
			<p>
				Opens there count the same way, when an email&apos;s images load, which Gmail and some other inboxes do as it arrives. Link
				scanners&apos; visits don&apos;t count as clicks. The API and AI assistants list recipients the same way.
			</p>
		</ArticleHelp>
	);
}
