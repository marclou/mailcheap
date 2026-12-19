import Link from "next/link";
import ArticleHelp from "@/components/ArticleHelp";
import FigureHelp from "@/components/FigureHelp";
import LinkApp from "@/components/LinkApp";
import {
	AUTOMATION_LIMITS,
	AUTOMATION_TEMPLATES,
	EMAILS_PER_PERSON_PER_DAY,
	MAX_CONDITION_DEPTH,
	MIN_GAP_HOURS,
	READERS_FROM_EMAIL,
	READER_WAIT_DAYS,
	getLiveAutomationsLimit,
} from "@/lib/automation-rules";
import { FIRST_SEND, LIMITS, isCloud } from "@/lib/config";
import { formatCount, formatNumber } from "@/lib/format";
import { getHelpHref, getHelpPageMetadata } from "@/lib/help";
import { PLANS } from "@/lib/plans";

export const metadata = getHelpPageMetadata("automations");

export default function AutomationsPage() {
	const [firstStep, secondStep] = FIRST_SEND.steps;
	return (
		<ArticleHelp slug="automations">
			<p>
				An automation sends a series of emails on its own: when someone joins your newsletter, gets a tag or clicks a link in an
				issue, they get its first email, then the next ones, with the waits you choose between them. Conditions can send each
				person down a path of their own, and actions tag them or update their fields on the way. Each newsletter has its own, on
				the <LinkApp href="/automations">Automations page</LinkApp>,
				and each one is a path you draw: who enters at the top, then its steps, one under the other.
			</p>

			<h2 id="templates">Starting one</h2>
			<p>
				New automation starts a blank one, with one email to everyone who joins, ready for your words. Or use a template, already
				filled in with your newsletter&apos;s name and its best issues:
			</p>
			<ul>
				{AUTOMATION_TEMPLATES.map(({ id, name, description }) => (
					<li key={id}>
						<strong>{name}.</strong> {description}
					</li>
				))}
			</ul>
			<p>
				The welcome series starts from your <Link href={getHelpHref("newsletters", "welcome-email")}>welcome email</Link> when you
				have one. Everything in a template can change, and nothing goes out until you turn it on.
			</p>

			<h2 id="building">Building the path</h2>
			<p>
				The automation&apos;s page is a canvas, with the path in the middle, and the{" "}
				<Link href={getHelpHref("getting-started", "sidebar")}>sidebar</Link> folds down to its icons to leave it more room:
			</p>
			<ul>
				<li>
					<strong>Add a step</strong> by dragging Email, Wait, Condition or Action from the panel on the left onto the path: a space opens
					where it lands. Clicking one adds it after the step you selected, or at the end, and the + between two steps adds one
					right there.
				</li>
				<li>
					<strong>Move an email, a wait or an action</strong> by dragging it along the path, into either branch of a condition too.
				</li>
				<li>
					<strong>Edit a step</strong> by clicking it: its settings open on the right, and an email opens in the same{" "}
					<Link href={getHelpHref("writing", "editor")}>editor</Link> as your issues, with Preview and Send test. Delete or
					Backspace deletes the step you selected, and Escape closes it.
				</li>
				<li>
					<strong>Undo and redo</strong> with the arrows at the bottom left, or <kbd>⌘ Z</kbd> and <kbd>⌘ Shift Z</kbd>{" "}
					(<kbd>Ctrl Z</kbd> and <kbd>Ctrl Y</kbd> on Windows): they take back your last changes, one after the other, and bring
					them back. A step you bring back keeps its numbers. While you type in a field or an email, they undo your
					typing there.
				</li>
				<li>
					<strong>Move around</strong> by scrolling or dragging the background. The buttons in the corner zoom in and out, and fit the
					whole path on screen.
				</li>
			</ul>
			<p>
				Everything saves as you go. A step with something to fix, like an email without a subject, says what under it, and the
				panel on the left counts them.
			</p>

			<h2 id="triggers">Who enters it</h2>
			<p>Click the top of the path to choose when someone enters:</p>
			<ul>
				<li>
					<strong>Joins the newsletter:</strong> as soon as they sign up on your website, your form or through the API. With{" "}
					<Link href={getHelpHref("newsletters", "confirm-signups")}>double opt-in</Link> on, when they confirm.
				</li>
				<li>
					<strong>Gets a tag:</strong> when one contact gets the tag you pick: type part of its name to find it among the tags your
					contacts have, or type a new one. It starts as you add them or tag them on their page, or through the API. Imports and tagging many contacts at once never start it, so an
					automation never emails a whole list in one go.
				</li>
				<li>
					<strong>Clicks a link in an issue:</strong> any link, or only links that start with the one you give, like a guide or a
					product page. Clicks from link checkers that open every link don&apos;t count.
				</li>
				<li>
					<strong>Is added to it:</strong> you add someone from their page on <LinkApp href="/contacts">Contacts</LinkApp>, in About,
					or an app adds them through the API, one contact at a time.
				</li>
			</ul>
			<p>
				Who gets it can be everyone the trigger picks, or only the people of one of your{" "}
				<Link href={getHelpHref("contacts", "segments")}>segments</Link>. Only people whose trigger happens while the automation is on
				enter it, and each of them once: people already on your list don&apos;t get it when you turn it on.
			</p>

			<h2 id="conditions">Conditions</h2>
			<p>
				A condition splits the path in two: each person who reaches it goes down Yes when its check is true for them, and down No
				otherwise. It checks one of these, as each person is when they reach it:
			</p>
			<ul>
				<li>
					<strong>Opened the email before</strong>, or <strong>clicked in the email before</strong>: the email right before it on
					their path. Put a wait between them, like 2 days, to give people time to read it.
				</li>
				<li>
					<strong>Has a tag</strong>, found by typing part of its name.
				</li>
				<li>
					<strong>Is in a segment</strong>, one of yours.
				</li>
			</ul>
			<p>
				Each branch goes on with its own emails, waits and conditions, {MAX_CONDITION_DEPTH} conditions deep at most, and the two
				never meet again. An empty branch ends the path of the people who go down it. Dropping a condition in the middle of a path
				moves the steps after it into its Yes branch. Each condition shows how many people went down each branch. Deleting one
				deletes the steps in its branches too, after asking.
			</p>

			<h2 id="actions">Actions</h2>
			<p>An action changes the contact of each person who reaches it, then they go on to the next step. It does one of these:</p>
			<ul>
				<li>
					<strong>Add a tag</strong>, found by typing part of its name, or a new one. It starts the automations that start when someone gets
					that tag: at the end of an onboarding series, a tag like &ldquo;onboarded&rdquo; can move people on to the next one.
				</li>
				<li>
					<strong>Remove a tag</strong>, like the &ldquo;not-onboarded&rdquo; they had on the way.
				</li>
				<li>
					<strong>Update a field</strong>: one of your <Link href={getHelpHref("contacts", "fields")}>fields</Link> gets the value you
					give it, or nothing when you leave it empty.
				</li>
			</ul>
			<p>
				The conditions after an action see what it changed, and each action shows how many people went past it. An automation can
				be only actions, like one that tags the people who click a link. A field an action updates can&apos;t be deleted until you
				change the action.
			</p>
			<FigureHelp
				src="/help/automations/actions.webp"
				alt="An automation's canvas with an onboarding series: two emails, then actions that remove the tag not-onboarded, add the tag onboarded and set the Plan field, the selected action open on the right."
				caption="Actions at the end of an onboarding series"
			/>

			<h2 id="timing">Emails and waits</h2>
			<p>
				A wait counts from the step before it, an email, an action or the condition its branch starts from, in hours or days, up to{" "}
				{AUTOMATION_LIMITS.maxWait.days} days. An automation has {AUTOMATION_LIMITS.emails} emails at most, {AUTOMATION_LIMITS.contentTotal / 1000}{" "}
				KB in all. On every path, its emails
				go at least {MIN_GAP_HOURS} hour apart, and each person gets {EMAILS_PER_PERSON_PER_DAY} automation emails a day at most,
				whatever they&apos;re in: the next one waits for the day after.
			</p>
			<p>
				From email {READERS_FROM_EMAIL} on, the next emails go to readers: people who confirmed their address, were added with their
				consent, or opened or clicked one of your emails since they entered. The others wait up to {READER_WAIT_DAYS} days for a sign
				of life, then leave the automation, so it keeps writing to the people who read it.
			</p>

			<h2 id="turning-on">Turning it on and off</h2>
			<p>
				Turn on starts it. If something needs fixing first, it says what and opens the step.
				{isCloud() && " Automations need a plan to turn on: you can build one without."} When a &ldquo;joins the newsletter&rdquo;
				automation&apos;s first email goes right away, it replaces your welcome email, so turning it on turns the welcome email off,
				and it says so.
			</p>
			<p>
				Turn off stops it: nobody new enters, and the people in it wait where they are until it&apos;s on again. You can change it
				while it&apos;s on: people keep their place, those waiting for a step you delete go on to the next one in their branch, and
				the people in a branch you delete reach the end of their path.
			</p>
			{isCloud() && (
				<p>
					Like issues, its emails go through the <Link href={getHelpHref("sending", "content-check")}>content check</Link> when you
					turn it on, and when you change them while it&apos;s on. While one is in review, the people who reach it wait for it.
				</p>
			)}

			<h2 id="people">People and numbers</h2>
			<p>
				Each email shows how many got it, opened it and clicked it, and how many are on their way to it. People, at the top, lists
				who&apos;s in progress, who reached the end of their path and who left, with why. Remove takes someone out, and each
				contact&apos;s page shows the automations they&apos;re in and the emails they got from each.
			</p>
			<p>
				People who unsubscribe, bounce, complain or become dormant leave every automation they&apos;re in, and unsubscribing from an
				automation email unsubscribes them from your newsletter.
			</p>

			<h2 id="safety">Keeping it healthy</h2>
			<p>
				MailCheap watches each automation&apos;s bounces and complaints as it sends, with the same{" "}
				<Link href={getHelpHref("deliverability")}>rates</Link> as your issues. If they climb, it turns the automation off and you
				get an email saying why, so one automation never holds up your issues. Its emails also go out at a steady pace: when many
				people reach the same email at once, they get it over a few minutes rather than all together.
			</p>
			<p>
				Its emails to people you never emailed go out in steps, like an issue&apos;s{" "}
				<Link href={getHelpHref("sending", "first-send")}>first send</Link>. Your account&apos;s first{" "}
				{formatNumber(firstStep.max)} new contacts in {formatCount(FIRST_SEND.accountDays, "day")}, issues and automations
				together, get them as they come. Past that, each next step, of {formatNumber(secondStep.min)} to{" "}
				{formatNumber(secondStep.max)} people, waits until the emails before it have their results and few of them bounced, were
				marked as spam or were refused. People who got an issue or an automation email from you aren&apos;t new, and people who
				signed up on your forms in the last {formatCount(LIMITS.signupDays, "day")} get theirs at once, like a welcome email.
			</p>
			<p>
				If the new contacts so far bounce or complain too much, the automation turns itself off and you get an email saying
				why. Take out the contacts you can&apos;t vouch for, then turn it back on: the next step goes, checked the same way. While{" "}
				{isCloud() ? "a person at MailCheap takes" : "an admin of this server takes"} a look at your account&apos;s sending, your
				automations wait with your issues, except for people who just signed up on your forms, who get theirs like a welcome email.
			</p>

			{isCloud() && (
				<>
					<h2 id="plans">Plans</h2>
					<p>
						Automation emails count toward your plan&apos;s <Link href={getHelpHref("plans", "emails")}>emails</Link>, like
						issues. Once the month&apos;s emails are used up, they wait until you upgrade or your emails reset, and you get an
						email: nobody misses one. Each newsletter can have this many automations on at once:
					</p>
					<table>
						<thead>
							<tr>
								<th>Plan</th>
								<th>Automations on</th>
							</tr>
						</thead>
						<tbody>
							{PLANS.map(({ id, name, signupScale }) => (
								<tr key={id}>
									<td>{name}</td>
									<td>{formatNumber(getLiveAutomationsLimit(signupScale))}</td>
								</tr>
							))}
						</tbody>
					</table>
				</>
			)}

			<h2 id="api">From the API or an AI assistant</h2>
			<p>
				Everything here works from the <Link href={getHelpHref("api-and-ai")}>API and AI assistants</Link> too: create_automation
				from a template or your own steps, conditions with their branches and actions included, update_automation, turn_on_automation and
				turn_off_automation, list_automation_people, add_to_automation and remove_from_automation. An assistant shows you who
				enters it and what it sends, and asks you to confirm, before it turns one on.
			</p>
			<p>
				An email made this way can be a whole HTML document, like a{" "}
				<Link href={getHelpHref("writing", "other")}>campaign&apos;s</Link>: it goes out as it is, with the footer at the bottom, and
				the automation shows its HTML to edit.
			</p>
		</ArticleHelp>
	);
}
