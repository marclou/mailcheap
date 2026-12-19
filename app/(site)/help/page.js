import Link from "next/link";
import { ArrowRight } from "lucide-react";
import ScriptJsonLd from "@/components/ScriptJsonLd";
import { LAST_CHANCE_DAYS, NEVER_ENGAGED, getCleanupDefaults } from "@/lib/cleanup";
import { APP_NAME, FIRST_SEND, GMAIL_WARMUP, LIMITS, getSharedDomain, isCloud } from "@/lib/config";
import { formatNumber, formatPercent } from "@/lib/format";
import { HELP_PATH, getHelpGroups, getHelpHref } from "@/lib/help";
import { getPageMetadata } from "@/lib/site";

export const metadata = getPageMetadata({
	title: { absolute: `Help · ${APP_NAME}` },
	description:
		"How MailCheap works, in plain words: setting up your newsletter, contacts and imports, writing and sending issues, bounces and complaints, plans and your account.",
	path: HELP_PATH,
});

export default function HelpPage() {
	const groups = getHelpGroups();
	const questions = getQuestions();

	return (
		<>
			<header className="mb-12 max-w-2xl animate-enter">
				<h1 className="text-3xl font-semibold tracking-tight text-balance sm:text-4xl">How MailCheap works</h1>
				<p className="mt-4 text-[17px] leading-8 text-pretty text-muted-foreground">
					Plain answers about your newsletter, your contacts, writing and sending issues, and your account. Building with the REST API or
					MCP? See the{" "}
					<Link href="/docs" className={LINK_CLASS}>
						API and MCP docs
					</Link>
					.
				</p>
			</header>

			<div className="flex flex-col gap-12">
				{groups.map(({ group, articles }, index) => (
					<section key={group} style={{ "--stagger": index + 1 }} className="animate-enter">
						<h2 className="font-semibold tracking-tight">{group}</h2>
						<div className="mt-4 grid gap-3 sm:grid-cols-2">
							{articles.map(({ slug, title, summary }) => (
								<Link
									key={slug}
									href={getHelpHref(slug)}
									className="group flex flex-col gap-1.5 rounded-xl bg-card p-4 shadow-border transition-shadow duration-150 hover:shadow-border-hover"
								>
									<span className="flex items-center justify-between gap-3 font-medium">
										{title}
										<ArrowRight className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5" />
									</span>
									<span className="text-sm text-pretty text-muted-foreground">{summary}</span>
								</Link>
							))}
						</div>
					</section>
				))}
			</div>

			<section id="questions" style={{ "--stagger": groups.length + 1 }} className="mt-16 max-w-2xl scroll-mt-24 animate-enter">
				<h2 className="text-xl font-semibold tracking-tight">Common questions</h2>
				<dl className="mt-6 flex flex-col divide-y divide-border/60">
					{questions.map(({ question, answer, href }) => (
						<div key={question} className="py-5 first:pt-0">
							<dt className="font-medium">{question}</dt>
							<dd className="mt-2 text-[15px] leading-7 text-pretty text-foreground/80">
								{answer}{" "}
								<Link href={href} className={LINK_CLASS}>
									Read more
								</Link>
							</dd>
						</div>
					))}
				</dl>
			</section>

			<ScriptJsonLd
				data={{
					"@context": "https://schema.org",
					"@type": "FAQPage",
					mainEntity: questions.map(({ question, answer }) => ({
						"@type": "Question",
						name: question,
						acceptedAnswer: { "@type": "Answer", text: answer },
					})),
				}}
			/>
		</>
	);
}

const LINK_CLASS = "font-medium text-foreground underline decoration-foreground/30 underline-offset-4 hover:decoration-foreground";

// Plain text: the structured data repeats them for search results.
function getQuestions() {
	const sharedDomain = getSharedDomain();
	const cleanup = getCleanupDefaults();
	const { pause, hold, block } = LIMITS;
	return [
		isCloud() && {
			question: "Why do some Gmail readers get my issue the next day?",
			answer: `Gmail trusts a domain more as its volume grows steadily. So a domain's first day sends an issue to up to ${formatNumber(GMAIL_WARMUP.firstDay)} Gmail readers, and each day after to twice as many as its best day, at the time the send started, until everyone has it. Readers on other inboxes get it right away, and a domain that already sends its volume goes on at it.`,
			href: getHelpHref("warm-up", "gmail-pace"),
		},
		{
			question: "Why did my campaign pause?",
			answer: `Too many of its emails bounced, were marked as spam or were refused by inboxes, or too many readers unsubscribed: more than ${formatPercent(pause.bounceRate)} hard bounces (at least ${pause.minBounces}), ${formatPercent(pause.complaintRate)} complaints (at least ${pause.minComplaints}), ${formatPercent(pause.refusalRate)} refusals (at least ${pause.minRefusals}) or ${formatPercent(pause.unsubscribeRate)} unsubscribes (at least ${pause.minUnsubscribes}). Emails already sent stay sent, and you can resume the rest from the campaign's page. Past ${formatPercent(hold.refusalRate)} refusals (at least ${hold.minRefusals}), a person takes a look before the rest goes out instead. Past ${formatPercent(block.bounceRate)} bounces or ${formatPercent(block.complaintRate)} complaints, the whole account is blocked.`,
			href: getHelpHref("deliverability", "pauses"),
		},
		{
			question: "Why do new contacts get my issue in steps?",
			answer: `The first time you email more than ${formatNumber(FIRST_SEND.steps[0].min)} contacts who never got an email from you, ${formatNumber(FIRST_SEND.steps[0].min)} of them go first, then ${formatPercent(FIRST_SEND.steps[1].share)} more once their results are in, then the rest, each step only if bounces, complaints, refusals and unsubscribes stay low. A list with problems stops after its first ${formatNumber(FIRST_SEND.steps[0].min)} emails, before it reaches everyone, and resuming sends the rest in steps, each checked the same way.`,
			href: getHelpHref("sending", "first-send"),
		},
		sharedDomain && {
			question: "Do I need my own domain?",
			answer: `No. Each newsletter can send from hello@your-newsletter.${sharedDomain}, with its website at your-newsletter.${sharedDomain}. Add your own domain anytime on the Domains page, and your emails move to it.`,
			href: getHelpHref("sender-addresses"),
		},
		{
			question: "What happens to subscribers who stop opening?",
			answer: `With list cleanup on, a contact who ignored ${cleanup.issues} issues in a row and showed no sign of life for ${cleanup.days} days gets one last-chance email instead of your issue, and a contact who never opened one gets it after ${NEVER_ENGAGED.issues} issues over ${NEVER_ENGAGED.days} days. If they don't click it, they become dormant at your first send ${LAST_CHANCE_DAYS} days or more after it: they stay in your list, but stop getting issues and stop counting as subscribers.`,
			href: getHelpHref("list-cleanup"),
		},
		{
			question: "Can I unsend an email?",
			answer: "No. Emails can't be recalled once they go out. While a send is still going out, you can pause it: what's sent stays sent, and the rest waits until you resume.",
			href: getHelpHref("sending", "pause"),
		},
		isCloud() && {
			question: "What counts as an email?",
			answer: "Every email MailCheap sends for you: issues, test emails, and welcome and confirmation emails. The count starts over every month, on the day your plan started.",
			href: getHelpHref("plans"),
		},
	].filter(Boolean);
}
