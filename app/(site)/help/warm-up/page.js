import Link from "next/link";
import ArticleHelp from "@/components/ArticleHelp";
import LinkApp from "@/components/LinkApp";
import { BACKOFF, FIRST_SEND, GMAIL_WARMUP, getSharedDomain } from "@/lib/config";
import { getFirstSendSteps } from "@/lib/first-send";
import { formatCount, formatNumber, formatPercent } from "@/lib/format";
import { getHelpHref, getHelpPageMetadata } from "@/lib/help";

export const metadata = getHelpPageMetadata("warm-up");

// New contacts of a few list sizes, and the steps they go in.
const EXAMPLE_LISTS = [5_000, 10_000, 50_000];
// A domain's first days at full pace, as a table.
const EXAMPLE_DAYS = 5;

function getExampleDays() {
	const days = [];
	let cap = GMAIL_WARMUP.firstDay;
	for (let index = 0; index < EXAMPLE_DAYS; index++) {
		days.push(cap);
		cap = Math.floor(cap * (cap < GMAIL_WARMUP.fastUntil ? GMAIL_WARMUP.growth : GMAIL_WARMUP.slowGrowth));
	}
	return days;
}

export default function WarmupPage() {
	const sharedDomain = getSharedDomain();
	const [firstStep, secondStep] = FIRST_SEND.steps;
	const wait = formatCount(FIRST_SEND.waitMinutes, "minute");

	return (
		<ArticleHelp slug="warm-up">
			<h2 id="why">Why a send doesn&apos;t always go out at once</h2>
			<p>
				Gmail, Yahoo and Outlook decide what lands in the inbox from what they&apos;ve seen of a sender: how many of its emails
				bounce, how many people mark them as spam, and how fast its volume grows. MailCheap sends in a way that keeps your newsletter
				on their good side, so your emails reach the inbox.
			</p>
			<p>
				Most issues go out at once. Two kinds go a little slower, and the send step tells you before you send: new contacts, and
				Gmail readers past what your domain sends them in a day.
			</p>

			<h2 id="steps">New contacts in steps</h2>
			<p>
				The first time you send an issue to contacts who never got one from you, like a list you just imported, they get it in
				steps: {formatNumber(firstStep.min)} of them first, picked at random, then {formatPercent(secondStep.share)} more, then the
				rest. Each step goes at least {wait} after the one before, once all its emails are out and nearly all of them have been
				delivered, bounced or refused, or {formatPercent(FIRST_SEND.minResultsShare)} of them{" "}
				{formatCount(FIRST_SEND.resultsWaitMinutes, "minute")} after they went out, and only if they have few bounces, complaints and
				refusals. Most bounces come back within minutes, so a list with bad addresses stops after its first{" "}
				{formatNumber(firstStep.min)} emails, before it hurts your sending reputation.
			</p>
			<table>
				<thead>
					<tr>
						<th>New contacts</th>
						<th>Steps</th>
					</tr>
				</thead>
				<tbody>
					{EXAMPLE_LISTS.map((contacts) => (
						<tr key={contacts}>
							<td>{formatNumber(contacts)}</td>
							<td>{getFirstSendSteps(contacts).map(formatNumber).join(", then ")}</td>
						</tr>
					))}
				</tbody>
			</table>
			<p>
				New contacts count across your account too: the ones your other sends reached in the last{" "}
				{formatCount(FIRST_SEND.accountDays, "day")} come first, whatever their newsletter or segment, and each step goes at the
				slower of your send&apos;s own pace and your account&apos;s. So sending a list a part at a time goes in the same steps, and
				each send still starts with a step of its own. A welcome or confirmation email doesn&apos;t make someone a contact you already emailed: only an
				issue does. With no more than {formatNumber(firstStep.min)} new contacts in all, they get it at once.{" "}
				<Link href={getHelpHref("sending", "first-send")}>First sends in steps</Link>
			</p>
			<p>
				<Link href={getHelpHref("automations", "safety")}>Automations</Link> send to new contacts in steps too, counted with your
				issues&apos; new contacts: past your first {formatNumber(firstStep.min)}, each next step waits for the results of the one
				before.
			</p>

			<h2 id="gmail-pace">Your domain&apos;s pace with Gmail</h2>
			<p>
				Gmail trusts a domain more as its volume grows steadily, so MailCheap paces each domain&apos;s Gmail readers. On its first
				day, a domain sends to up to {formatNumber(GMAIL_WARMUP.firstDay)} Gmail readers. Each day after, it sends to twice as many as
				its best day of the last {formatCount(GMAIL_WARMUP.lookbackDays, "day")}, and {GMAIL_WARMUP.slowGrowth} times as many once it
				sends {formatNumber(GMAIL_WARMUP.fastUntil)} a day. An hour takes at most an eighth of the day, and never fewer than{" "}
				{formatNumber(GMAIL_WARMUP.minHourly)}, so Gmail sees a steady flow instead of a burst.
			</p>
			<p>
				Your domain&apos;s days start at the time its send started, the time you scheduled or sent it, so the Gmail readers who get
				an issue on a later day get it at that time too. A send that starts while another one&apos;s Gmail readers still wait goes
				by that one&apos;s days.
			</p>
			<table>
				<thead>
					<tr>
						<th>Day</th>
						<th>Gmail readers, at most</th>
					</tr>
				</thead>
				<tbody>
					{getExampleDays().map((cap, index) => (
						<tr key={cap}>
							<td>{index + 1}</td>
							<td>{formatNumber(cap)}</td>
						</tr>
					))}
				</tbody>
			</table>
			<p>
				Your domain&apos;s history with MailCheap counts, so a domain that already sends its volume goes on at it: only what grows
				faster than before waits for the next day. Readers on other inboxes get it right away. Each domain has its own pace
				{sharedDomain && (
					<>
						, the address MailCheap gives your newsletter, like <code>your-newsletter.{sharedDomain}</code>, included
					</>
				)}
				, shared by the newsletters of your account that send from it. Sends from the same domain share its days in one line, your
				readers first: when two go out at once, the Gmail readers who open your emails get either issue before the others, and
				contacts you&apos;ve never emailed come last. A paused send never holds the others back: its Gmail readers take their turn
				again when it goes on.
			</p>
			<p>
				A day Gmail answered with many refusals or spam reports doesn&apos;t count as a best day: the next one starts again from half
				of what it sent, and grows from there.
			</p>

			<h2 id="moving">Moving a domain that already sends</h2>
			<p>
				Bringing a domain that already sends newsletters on another platform? <LinkApp href="/domains">Add your domain</LinkApp>, then
				chat with us: we can start it at the pace it already has with Gmail, so your first issue reaches everyone as it did before.
			</p>

			<h2 id="gmail">When Gmail or Yahoo asks to slow down</h2>
			<p>
				Sometimes Gmail still finds a domain&apos;s emails unusual. It then holds many of them back and asks the sender to slow down.
				Sending on would make it worse, so MailCheap pauses the sends from that domain for {formatCount(BACKOFF.hours, "hour")} and
				emails you. Then they go on by themselves: the domain&apos;s Gmail day starts again from half the emails it sent Gmail the day
				before, and grows from there as any day does. When those hours end more than{" "}
				{formatCount(GMAIL_WARMUP.restartHours, "hour")} into the domain&apos;s day, its Gmail readers wait for the next day&apos;s
				start. Resuming earlier, or moving to another domain, still waits for those hours.
			</p>
			<p>
				Yahoo and AOL ask the same when a domain sends them more than usual or their readers complain. The sends from it pause for{" "}
				{formatCount(BACKOFF.hours, "hour")} too, you get an email, and then they go on by themselves.
			</p>
			<p>
				If it keeps happening, the contacts probably didn&apos;t expect your emails: check where they came from before you send
				again. <Link href={getHelpHref("deliverability")}>Bounces, complaints and pauses</Link>
			</p>

			<h2 id="dashboard">Where you see it</h2>
			<p>
				Only when a send won&apos;t go out at once, the dashboard shows a box with a part for each reason: the steps with their
				numbers, how many Gmail readers get it today and on the days after, and why.
			</p>
			<ul>
				<li>The send step shows it before you send or schedule an issue.</li>
				<li>
					A <LinkApp href="/campaigns">campaign</LinkApp>&apos;s page shows it while the issue goes out: the step it&apos;s on and when
					the next one goes, and when Gmail&apos;s readers get it. A campaign Gmail paused says when it starts again.
				</li>
			</ul>
		</ArticleHelp>
	);
}
