import { Fragment } from "react";
import Link from "next/link";
import ArticleHelp from "@/components/ArticleHelp";
import FigureHelp from "@/components/FigureHelp";
import LinkApp from "@/components/LinkApp";
import { BEEHIIV_KEYS_URL, BEEHIIV_POSTS_PER_HOUR } from "@/lib/beehiiv-rules";
import { FIRST_SEND, isCloud } from "@/lib/config";
import { MAX_CONTACT_FIELDS } from "@/lib/contact-fields";
import { MAX_IMPORT_ROWS } from "@/lib/csv-import";
import { isSpamListEnabled } from "@/lib/domain-reputation";
import { formatNumber } from "@/lib/format";
import { getHelpHref, getHelpPageMetadata } from "@/lib/help";
import { CONSENT_TEXT } from "@/lib/import-checks";
import { siteExtensions } from "@/lib/site-extensions";

export const metadata = getHelpPageMetadata("importing-contacts");

export default function ImportingContactsPage() {
	const guides = isCloud() ? siteExtensions.importGuides : [];
	return (
		<ArticleHelp slug="importing-contacts">
			<h2 id="from-beehiiv">Straight from beehiiv</h2>
			<p>
				Your subscribers and your posts can come over from beehiiv with an API key, without exporting anything. Create one in
				beehiiv, in Settings, then{" "}
				<a href={BEEHIIV_KEYS_URL} target="_blank" rel="noopener">
					API
				</a>
				, with read only access. Then, on the <LinkApp href="/contacts">Contacts page</LinkApp>, click Add contacts, pick Import a
				list, then Import from beehiiv, and paste it.{isCloud() && " Importing needs a plan."}
			</p>
			<FigureHelp
				src="/help/importing-contacts/beehiiv.webp"
				alt="Import from beehiiv: the publication, its subscribers and posts ticked, tags for everyone and the consent box."
				caption="Choosing what to bring from beehiiv"
			/>
			<ul>
				<li>
					<strong>Subscribers</strong> come with their status, tags, custom fields, signup date, and opens and clicks, through{" "}
					<Link href="#left-out">the same checks</Link> as a file. People who unsubscribed stay unsubscribed, and nobody gets an email.
				</li>
				<li>
					<strong>Posts</strong> go on your{" "}
					<Link href={getHelpHref("website")}>newsletter&apos;s website</Link>, with their date and pictures, and keep the end of their
					address, like /p/my-post: once your domain points to MailCheap, the links people shared still work. Links between your
					posts lead to the new ones. Posts sent by email only, for paying readers, scheduled or still drafts stay on beehiiv.
				</li>
			</ul>
			<p>
				It all runs in the background, and the Contacts page shows how far it is. Each post goes through the same check as an issue
				before it&apos;s public, up to {BEEHIIV_POSTS_PER_HOUR} an hour{isCloud() && ", once MailCheap has reviewed your newsletter"}.
				Importing again only brings what&apos;s new.
			</p>
			<p>
				MailCheap keeps the key encrypted while the import runs, then deletes it. You can delete it in beehiiv once it&apos;s done.
				On a team, the owner and admins can import from beehiiv. Through the API or an AI assistant, import_from_beehiiv does the same.
			</p>

			<h2 id="export">Export from your current platform</h2>
			<p>
				Substack, beehiiv, Mailchimp, Kit, Buttondown and most other platforms export subscribers as a CSV file. Then, on the{" "}
				<LinkApp href="/contacts">Contacts page</LinkApp>, click Add contacts, pick Import a list and choose the file, or drop it
				anywhere on the page.
				{isCloud() && " Importing needs a plan."}
			</p>
			{guides.length > 0 && (
				<p>
					The import window links a guide to exporting your list from{" "}
					{guides.map(({ brand, name, href }, index) => (
						<Fragment key={brand}>
							{index > 0 && (index === guides.length - 1 ? " and " : ", ")}
							<Link href={href}>{name}</Link>
						</Fragment>
					))}
					.
				</p>
			)}
			<p>
				For a beehiiv file: open Settings, then{" "}
				<a href="https://app.beehiiv.com/settings/publication/export_data" target="_blank" rel="noopener">
					Export data
				</a>
				, and under Export subscribers (full version), click Export all subscribers, so custom fields, tags and stats come along.
				beehiiv emails you the file; it&apos;s also under Historical exports on that page, with a Download link. The quick version
				works too, but only brings email and status.
			</p>

			<h2 id="columns">What the import reads</h2>
			<ul>
				<li>
					<strong>Email</strong>: the only column it needs, under names like email, email address or subscriber.
				</li>
				<li>
					<strong>Status</strong>: subscribed, unsubscribed, bounced or complained in the platform&apos;s own words. A status it
					doesn&apos;t know, like unconfirmed, makes the contact dormant.
				</li>
				<li>
					<strong>Signup date</strong>, so your contacts keep the day they joined.
				</li>
				<li>
					<strong>Open and click rates</strong>, when the platform exports them: your sends reach the most engaged first, so your
					best readers get your first issue first, and people who never opened its emails get your{" "}
					<Link href={getHelpHref("list-cleanup", "how")}>last-chance email</Link> instead.
				</li>
				<li>
					<strong>Opens and clicks</strong>: the last open and click, and how many emails each person opened and clicked, when the
					export has them (beehiiv&apos;s full export does). Segments on opens and clicks work from your first day.
				</li>
			</ul>
			<h2 id="check">Check before you import</h2>
			<p>
				Once you pick the file, MailCheap shows the first contacts as they&apos;ll be in your list (email, first name, status, tags
				and fields), with the number of rows. Below, every column shows a few of its values and where they go, in plain words:
				Email, First name, Status, Signup date, Tags, one of your fields, a new field, or Don&apos;t import.
			</p>
			<FigureHelp
				src="/help/importing-contacts/check.webp"
				alt="The import dialog: a beehiiv file's first contacts as they'll be in the list, then its columns."
				caption="Checking a file before it's imported"
			/>
			<p>
				Columns MailCheap recognized are folded under Recognized, still yours to change. Under Needs a look are the columns going
				into a new field (each custom field, and where readers came from: beehiiv&apos;s acquisition source, channel, campaign and
				referring URL, as text, a number or a date from its values) and the ones left out, like the platform&apos;s ids, plans,
				revenue, counters and devices. The first name comes from First Name, first_name, or the first word of a Name column; tags
				from Tags or Groups.
			</p>
			<p>
				Tags label people, as many as you like each: a tags column can list several, separated by commas. A field keeps one value
				per person, like a company. Tag everyone adds tags to the whole file, to find these contacts later. An account holds up to{" "}
				{MAX_CONTACT_FIELDS} fields: past that, the other columns aren&apos;t imported. The next import puts the same columns into
				your fields on its own.
			</p>
			<p>
				For contacts already in your list, a first name and fields in the file replace theirs, and tags are added to theirs. Instead
				of the file&apos;s statuses, you can import everyone as dormant, for an old list you&apos;d rather wake up slowly: dormant
				contacts get nothing until you mark them active.
			</p>

			<h2 id="background">Big files</h2>
			<p>
				An import runs in the background, up to {MAX_IMPORT_ROWS.toLocaleString("en-US")} rows. Once the file is sent, which takes a
				few seconds, you can close the window and keep working: the <LinkApp href="/contacts">Contacts page</LinkApp> shows how far
				it is, then what it added, what was already there and what it left out, and why. A small file goes in at once.
			</p>
			<p>
				The bell in the dashboard tells you when an import starts, then how it went once it&apos;s done or if it stopped, with a
				link to the Contacts page, even after you&apos;ve left it.{" "}
				<Link href={getHelpHref("notifications")}>Notifications</Link>
			</p>
			<p>
				Through the API or an AI assistant, import_contacts takes 1,000 rows a call and answers right away; get_import shows the
				import&apos;s progress and counts.
			</p>

			<h2 id="consent">Consent</h2>
			<p>
				Before importing, you tick &ldquo;{CONSENT_TEXT}&rdquo;. Only import people who signed up for your newsletter: a bought or
				scraped list brings bounces and spam complaints, which pause your sends and can block your account.
			</p>

			<h2 id="left-out">What it leaves out</h2>
			<p>The import checks each address and leaves out, with a count for each reason:</p>
			<ul>
				<li>invalid addresses, and misspelled domains like gmial.com;</li>
				<li>
					spam traps, role addresses like info@ or support@, and throwaway inboxes, from a list of thousands of throwaway services
					updated every day;
				</li>
				{(isCloud() || isSpamListEnabled()) && <li>known spam domains, from StopForumSpam&apos;s list;</li>}
				<li>duplicates in the file, and addresses on domains that can&apos;t receive email;</li>
				<li>people who unsubscribed, bounced or complained before, even if you deleted them since;</li>
				<li>addresses MailCheap knows can&apos;t receive email, because they bounced or hit a spam trap for any sender.</li>
			</ul>
			<p>
				Contacts already in your list keep their status, unless the file gives a stricter one (unsubscribed, bounced or complained),
				which is final. An import never sends welcome emails.
			</p>

			<h2 id="bring-back">Bringing some back</h2>
			<p>
				On the <LinkApp href="/contacts">Contacts page</LinkApp>, open Left out on the import to see each address it left out and why,
				and search them. Role addresses and throwaway inboxes are left out because they complain and bounce more than personal
				addresses, which hurts your deliverability, but people do sign up with them, like a business with its info@ address. Click
				Bring back next to the ones you know signed up: each is added with what its row had, as the import would have.
			</p>
			<FigureHelp
				src="/help/importing-contacts/left-out.webp"
				alt="An import's Left out on the Contacts page: the count for each reason, then role addresses and throwaway inboxes, each with Bring back."
				caption="What an import left out"
			/>
			<p>
				The others stay out, since your emails wouldn&apos;t reach someone who wants them: misspelled domains, spam traps and spam
				domains, domains that can&apos;t receive email, and people who unsubscribed, bounced or complained before. Invalid addresses,
				duplicates and addresses MailCheap knows can&apos;t receive email are only counted. Bringing one back checks it again as
				adding one contact does, so an address that can&apos;t receive email, or that unsubscribed since, still stays out.
			</p>
			<p>
				The list stays 7 days after the import, and the import shows on the Contacts page for a day: importing the file again shows
				it again, and contacts already in your list keep their status. Through the API or an AI assistant, list_left_out and
				bring_back_contacts do the same.
			</p>

			<h2 id="after">After the import</h2>
			<p>
				The first time you send to more than {formatNumber(FIRST_SEND.steps[0].min)} contacts who never got an email from you,
				they get it in steps, each one once the ones before have their results and bounced little.{" "}
				<Link href={getHelpHref("sending", "first-send")}>First sends in steps</Link>
			</p>
			<p>
				To take the contacts you imported back out, filter the <LinkApp href="/contacts">Contacts page</LinkApp> by Source, Import,
				then tick the box at the top of the list, which selects them all, and Delete.{" "}
				<Link href={getHelpHref("contacts", "select")}>Selecting contacts</Link>
			</p>
			{isCloud() && (
				<p>
					Your active contacts count toward your plan&apos;s subscribers. With more than it allows, sending waits until you upgrade.{" "}
					<Link href={getHelpHref("plans")}>Plans and billing</Link>
				</p>
			)}
		</ArticleHelp>
	);
}
