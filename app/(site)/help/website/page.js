import Link from "next/link";
import ArticleHelp from "@/components/ArticleHelp";
import FigureHelp from "@/components/FigureHelp";
import LinkApp from "@/components/LinkApp";
import { RSS_ISSUE_LIMIT } from "@/lib/archive-issues";
import { INDEXED_WEBSITE } from "@/lib/archive-seo";
import { isBotIdEnabled } from "@/lib/bot-check";
import { LIMITS, getArchiveCnameTarget, getSharedDomain, isCloud } from "@/lib/config";
import { formatNumber, formatPercent } from "@/lib/format";
import { getHelpHref, getHelpPageMetadata } from "@/lib/help";
import { getSignupScale } from "@/lib/plans";
import { MIN_READERS_SHOWN, READER_TEXT_DEFAULTS, READERS_TAG } from "@/lib/reader-texts";
import { REVIEW_REPLY_HOURS } from "@/lib/review-reply";
import { SIGNUP_FORM_LIMITS, SIGNUP_FORM_RATE_LIMITS, SIGNUP_FORM_TRIGGER_LABELS, SIGNUP_FORM_TRIGGER_RULES } from "@/lib/signup-form";

export const metadata = getHelpPageMetadata("website");

export default function WebsitePage() {
	const { perIp, perEmail, perNewsletter, perNewsletterPlain } = SIGNUP_FORM_RATE_LIMITS;
	const hasBotCheck = isBotIdEnabled();
	const sharedDomain = getSharedDomain();
	const hasOwnHost = Boolean(getArchiveCnameTarget());
	const signupBounces = LIMITS.signupBounces;
	const confirmationRates = LIMITS.confirmationRates;

	return (
		<ArticleHelp slug="website">
			<h2 id="website">Your newsletter&apos;s website</h2>
			<p>
				Each newsletter has a public website: a home page with your issues and a signup form, a page for each issue, and an author
				page with your bio and photo. It&apos;s on for new newsletters and goes live after your first issue.
				{sharedDomain && (
					<>
						{" "}
						It lives at <code>your-newsletter.{sharedDomain}</code>
						{hasOwnHost && (
							<>
								, or on a subdomain of <a href="#own-domain">your own domain</a>
							</>
						)}
						.
					</>
				)}
				{isCloud() && " It stays online while your account has a plan."}
			</p>
			<p>
				On the <LinkApp href="/newsletters/website">Website page</LinkApp> of your newsletter&apos;s settings, turn it on or off
				{hasOwnHost && ", put it on your own domain"} and add analytics. Its{" "}
				<LinkApp href="/newsletters/website/editor">Edit website</LinkApp> button opens the editor, where you write what readers
				read there beside a live preview of its home page: the publication&apos;s description, its social links and the{" "}
				<a href="#texts">signup texts</a>. Exit brings you back. An author&apos;s bio, photo and their own social links are under
				Author on the <LinkApp href="/newsletters/sender">Sender page</LinkApp>. Each page has its own picture for when it&apos;s
				shared.
			</p>
			<p id="search-engines">
				Search engines index your website, from a sitemap of your issues, once you&apos;ve sent {INDEXED_WEBSITE.issues} issues to{" "}
				{formatNumber(INDEXED_WEBSITE.readers)} people or more{isCloud() && " on a paid plan"}
				{hasOwnHost && ", and from your first issue on your own domain"}. Until then, its pages ask them to stay out.
			</p>
			<p>
				Its fonts, colors and shapes are your newsletter&apos;s theme, as in your emails, on the{" "}
				<LinkApp href="/newsletters/design">Design page</LinkApp>. Readers get its light or dark colors, the ones their device uses,
				and switch between System, Light and Dark at the bottom of every page, unless you give everyone one mode with the
				theme&apos;s appearance.{isCloud() && " The bottom of every page also has a small Made with MailCheap link."}{" "}
				<Link href={getHelpHref("design", "dark-mode")}>Design and themes</Link>
			</p>

			{hasOwnHost && (
				<>
					<h2 id="own-domain">Your own domain</h2>
					<p>
						Your website can live on a subdomain of a domain you own, like <code>news.example.com</code>
						{sharedDomain && (
							<>
								, instead of <code>your-newsletter.{sharedDomain}</code>
							</>
						)}
						. It&apos;s separate from the address you send from: you don&apos;t need to send from that domain.
						{isCloud() && " It needs a plan."}
					</p>
					<p>
						On the <LinkApp href="/newsletters/website">Website page</LinkApp>, type the subdomain under Your own domain and click
						Add domain. The card then lists the DNS records to add where your domain is managed (your registrar or DNS provider):
					</p>
					<ol>
						<li>
							<strong>Points to MailCheap</strong>: a CNAME record that sends your subdomain&apos;s visitors to MailCheap.
						</li>
						<li>
							<strong>Proves it&apos;s yours</strong>: a TXT record only your account gets, so nobody else can claim your subdomain, even
							with the CNAME in place.
						</li>
						{isCloud() && (
							<li>
								<strong>Vercel&apos;s check</strong>: only when your domain is already used with Vercel, where MailCheap runs. It asks for
								one more TXT record.
							</li>
						)}
					</ol>
					<p>
						Copy each host and value with its button. DNS changes can take up to a few hours: click Check now to look again. Once the
						records are found, your website and the tracked and unsubscribe links in your next emails move to your subdomain.
						{sharedDomain && (
							<>
								{" "}
								Your website still opens at <code>your-newsletter.{sharedDomain}</code>
							</>
						)}
						{sharedDomain ? ", and" : " The"} emails you already sent keep their links. If your DNS is on Cloudflare, turn off the
						proxy (the orange cloud) for the CNAME record.
					</p>
					<p>
						Keep the CNAME record: without it, your website and the links in your emails stop working, and the card says so. A newsletter
						has one domain at a time. Removing it puts your website and the links in your next emails back where they were. Links in
						emails you already sent keep working as long as the subdomain points at MailCheap.
					</p>
				</>
			)}

			<h2 id="analytics">Analytics</h2>
			<p>
				Your website can load Google Analytics, Google Tag Manager and the Meta pixel: paste their IDs in the Analytics card of the{" "}
				<LinkApp href="/newsletters/website">Website page</LinkApp>, and each signup on your website reaches them as an event.{" "}
				<Link href={getHelpHref("website-analytics")}>Website analytics</Link>
			</p>

			<h2 id="issue-pages">Issue pages</h2>
			<p>
				Every issue on your website gets a page at <code>/p/</code> followed by its slug, made from the subject. Change the slug in
				the send step&apos;s On your website card before it goes out, or later in the Website tab of the campaign&apos;s page or in
				its web page&apos;s editor. Both pin it too, with Pin to top: pinned issues lead the home page, in its Featured row.
			</p>
			<p>
				The page, its card on your website and its link previews, on X, LinkedIn or in a message, show the issue&apos;s subject,
				its preview text and its first picture. In the send step&apos;s On your website card, pick another of its pictures, upload
				one, or use the card MailCheap draws with the title, and give the page a title and a description of its own: a subject
				written for the inbox can have a title written for the web. Left empty, they stay the subject and the preview text. When
				several issues start with the same picture, like a banner, their cards on your website show the drawn card instead, unless
				you pick that picture for them.
			</p>
			<p>
				Under its title, the page says who wrote it: &ldquo;By&rdquo; and the name of the issue&apos;s{" "}
				<Link href={getHelpHref("writing", "author")}>author</Link>, after their picture, when they show on the web. Otherwise, your
				From name and photo, linked to your author page. An author&apos;s email never shows.
			</p>
			<p>
				The send step decides where each issue goes. An email-only issue never gets a page, and a web-only issue goes on the
				website without an email.{" "}
				<Link href={getHelpHref("sending", "where")}>Email, web or both</Link>
			</p>
			<p>
				An issue&apos;s page has its <Link href={getHelpHref("writing", "sections")}>sections</Link> set to show on the web, for every
				visitor, and none set to email only. Your website doesn&apos;t know who&apos;s reading, so a section for some readers stays in
				their emails unless you put it on the web too. Its share picture comes from the page, never from an email-only section.
			</p>

			<h2 id="rss">RSS feed</h2>
			<p>
				Readers can follow your newsletter in an RSS reader as soon as your website goes live. Paste the website address into the
				reader, or copy the RSS link at the bottom of any page. On a newsletter domain the link ends in <code>/rss.xml</code>.
			</p>
			<p>
				The feed lists the {RSS_ISSUE_LIMIT} most recent issues on your home page, newest first. Each links to the full issue and
				shows its web title, date and description when you have one. Following by RSS leaves the reader off your email list.
			</p>
			<FigureHelp
				src="/help/website/rss.webp"
				alt="The RSS link beside the copyright at the bottom of the Field notes website."
				caption="Copy the RSS link into your feed reader"
			/>

			<h2 id="edit-page">Changing a page after it&apos;s out</h2>
			<p>
				Edit web page, at the top of a sent issue&apos;s page or in its <strong>⋯</strong> menu in your{" "}
				<LinkApp href="/campaigns">campaigns</LinkApp>, opens its page in the editor: its title and description at the top, as the
				page shows them, then its content. Beside them, its card as your website and link previews show it, with its picture to
				pick, its address, and Pin to top. Preview shows the page as your website will, on a desktop or a phone, in your
				website&apos;s theme. Update page puts your changes on your website at once, and the email stays as it was sent, in
				inboxes and in its report. Readers who click Read online in it see the page as it is now.
			</p>
			<FigureHelp
				src="/help/website/web-page.webp"
				alt="A sent issue's web page in the editor: its title and description over its content, and beside them its card as link previews show it, its pictures to pick from, its address, Pin to top and Remove from website."
				caption="Changing an issue's page"
			/>
			<p>
				It&apos;s also how a page can differ from its email: take out what only fits an inbox, like a banner or a line asking to
				reply, add a link, or fix a typo. Restore the email&apos;s content, in the page&apos;s <strong>⋯</strong> menu, brings the
				email&apos;s back.
				{isCloud() &&
					" The content check reads each change before it goes live: one it would hold stays off your website, and the page keeps what it showed."}{" "}
				AI assistants and the API change pages too, with update_campaign_archive.
			</p>

			<h2 id="remove-issue">Removing an issue</h2>
			<p>
				Remove from website, in an issue&apos;s <strong>⋯</strong> menu on the <LinkApp href="/campaigns">Campaigns page</LinkApp>, on
				its own page or in its web page&apos;s editor, takes it off your website: its page stops working, and it leaves the home
				page, the sitemap and the RSS feed. RSS readers may keep copies they already downloaded. This can&apos;t be undone.
			</p>
			<p>
				An issue you also sent by email stays in your campaigns with its report, as email only, and the Read online link in its
				emails stops working. A web-only issue has nothing left, so it leaves your campaigns too. With no issue left on it, your
				website goes offline until the next one, as before your first.
			</p>

			<h2 id="signups">How people sign up</h2>
			<ul>
				<li>
					<strong>On your website</strong>: the signup form on the home page, and a popup on issue pages that opens once the reader is
					into the issue. Closed, it stays away for two weeks.
				</li>
				<li>
					<strong>On your own site</strong>: paste a form from{" "}
					<LinkApp href="/newsletters/form">Signup forms</LinkApp>, in the newsletter&apos;s settings, where it sits or as a popup.{" "}
					<a href="#form-on-your-site">A signup form on your own site</a>
				</li>
				<li>
					<strong>From your own code</strong>: create an API key with the signups only level on the{" "}
					<LinkApp href="/api-keys">API keys page</LinkApp>, then sign people
					up with one request each. A request can tag them too, like <code>blog</code> from your blog&apos;s form, so a{" "}
					<Link href={getHelpHref("contacts", "segments")}>segment</Link> can pick them. That key can only add contacts, so
					it&apos;s safe in your website&apos;s code. See <Link href="/docs/api#add-contact">add a contact</Link> in the API
					reference.
				</li>
				<li>
					<strong>By hand or from a file</strong>: Add contacts, at the top of the{" "}
					<LinkApp href="/contacts">Contacts page</LinkApp>, lists every way to add them.{" "}
					<Link href={getHelpHref("contacts", "add")}>Adding contacts</Link>
				</li>
			</ul>
			<p>
				With <Link href={getHelpHref("newsletters", "confirm-signups")}>confirmed opt-in</Link> on, a new signup gets the confirmation
				email and joins once they click its button. Otherwise they join at once and get your welcome email, if it&apos;s on. Typos like
				gmial.com, spam traps, domains that can&apos;t receive email and addresses known to bounce are refused at the form, with a
				suggestion when the address looks misspelled. So that a script can&apos;t sign up strangers, the form has a field only bots
				fill in, waits a moment after someone starts filling it in and takes signups only from your website&apos;s own pages
				{hasBotCheck && ", sent by a real browser or by Grok Bot, which signs what it sends"}.
			</p>

			<h2 id="texts">Signup texts</h2>
			<p>
				What readers read as they sign up is yours to write, in your words and your readers&apos; language, in the website&apos;s{" "}
				<LinkApp href="/newsletters/website/editor">editor</LinkApp>. Its preview shows each one where readers see it: editing the
				texts after signing up or before they confirm shows the form as it turns out. They show on your website and on every signup
				form on your own site.
			</p>
			<ul>
				<li>
					<strong>Subscribe button</strong>: your website&apos;s, at the top of every page and in its forms. A form on your own site has
					its own, on its page in <LinkApp href="/newsletters/form">Signup forms</LinkApp>.
				</li>
				<li>
					<strong>First name</strong>: the first name field, when your website asks for one.{" "}
					<a href="#first-name">Asking for first names</a>
				</li>
				<li>
					<strong>Reader count</strong>: under the home page&apos;s form and at the top of the popup, once you have{" "}
					{formatNumber(MIN_READERS_SHOWN)} readers. <code>{READERS_TAG}</code> becomes their number, as in &ldquo;
					{READER_TEXT_DEFAULTS.join}&rdquo;.
				</li>
				<li>
					<strong>Under the form</strong> appears even before your first reader signs up. It says &ldquo;{READER_TEXT_DEFAULTS.free}&rdquo;
					until you write your own line.
				</li>
				<li>
					<strong>After signing up</strong>: the title and text readers see once they&apos;re in.
				</li>
				<li>
					<strong>Before they confirm</strong>: with confirmed opt-in on, the title and text that send them to the confirmation email,
					with the address it went to.
				</li>
			</ul>
			<FigureHelp
				src="/help/website/texts.webp"
				alt="The website editor with its texts written in Spanish: the fields for the line under the form and the texts after signing up and before confirming, beside the preview of the home page showing the confirmation notice in Spanish."
				caption="Signup texts in your readers' language"
			/>
			<p>
				An empty field keeps MailCheap&apos;s text, which it shows in grey. The confirmation and welcome emails are yours to write
				too, in <LinkApp href="/newsletters/signups">Confirm signups</LinkApp> and{" "}
				<LinkApp href="/newsletters/welcome">Welcome email</LinkApp>. AI assistants and the API set the texts with update_newsletter.
			</p>

			<h2 id="first-name">Asking for first names</h2>
			<p>
				Your website asks for an email address alone. To get names too, open its{" "}
				<LinkApp href="/newsletters/website/editor">editor</LinkApp> and set First name to Optional, which readers can leave empty,
				or Required. The field shows above the email on your home page, at the end of your issues and in the popup, and what it
				says is yours to write.
			</p>
			<FigureHelp
				src="/help/website/first-name.webp"
				alt="The website editor with First name set to Required, and the field above the email in the preview of the home page."
				caption="A first name field on your website"
			/>
			<p>
				Each name is saved on the contact, for <code>{"{{first_name|there}}"}</code> to greet them by. A contact who already has one
				keeps it when they sign up again. Forms on your own site have their own First name switch.{" "}
				<Link href={getHelpHref("writing", "first-name")}>Names and fields in your emails</Link>
			</p>

			<h2 id="form-on-your-site">A signup form on your own site</h2>
			<p>
				Turn on Take signups on your site on the <LinkApp href="/newsletters/form">Signup forms page</LinkApp>, in the{" "}
				<Link href={getHelpHref("newsletters")}>newsletter&apos;s settings</Link>, and save. Your newsletter starts with one form;
				New form adds another, up to {SIGNUP_FORM_LIMITS.forms}, for another place or another offer, like a popup on your blog
				and a card at the end of your posts. Every form&apos;s signups join the same list, and the switch and Your sites apply
				to all of them. Each form shows how many people signed up with it, leaving out those who haven&apos;t confirmed yet.
				Open a form, then copy one of the three tabs under Code to paste:
			</p>
			<FigureHelp
				src="/help/website/code-to-paste.webp"
				alt="Code to paste on the AI agent tab, next to the Script and HTML tabs: the prompt's first lines, which ask the agent to add the newsletter's signup form, between Copy and Show more."
				caption="The prompt for your AI agent"
			/>
			<ul>
				<li>
					<strong>AI agent</strong>: a prompt for the AI agent that builds your site, like Cursor, Claude Code, Codex or Lovable. It
					tells your agent what MailCheap is and gives it the script and the HTML form, with when each fits, so it picks the one
					that fits your site and adds the form there. Once it&apos;s done, it reminds you of what&apos;s left: turning the form on,
					if it&apos;s off, and listing your site under Your sites.
				</li>
				<li>
					<strong>Script</strong>: the form in your newsletter&apos;s theme. It says what happened without leaving the page, and what
					you change in its settings reaches your site on its own.
				</li>
				<li>
					<strong>HTML</strong>: a plain form that works without JavaScript and takes your site&apos;s font. It lands on a page that
					says what happened, with a link back to your site. Copy it again after you change its text or layout. It&apos;s off while
					your sites are listed.
				</li>
			</ul>
			<p>Shows picks where the form appears:</p>
			<ul>
				<li>
					<strong>Inline</strong>: where you paste its code, like your footer or the end of a post. Plain is the email field and
					its button alone; Card puts them in a box under a headline and a line of text.
				</li>
				<li>
					<strong>Popup</strong>: a card over the page, which dims behind it.
				</li>
				<li>
					<strong>Slide-in</strong>: a card in the bottom right corner, which leaves the page as it is.
				</li>
			</ul>
			<p>
				A popup or slide-in opens {SIGNUP_FORM_TRIGGER_LABELS.delay.toLowerCase()} on the page, once the reader is halfway down it,
				or as their pointer leaves the page, which phones take as halfway down. Closed, it stays away for{" "}
				{SIGNUP_FORM_TRIGGER_RULES.snoozeDays} days on that browser, and never comes back after a signup. Paste its script once on
				each page it should open on, like in your site&apos;s footer: popups and slide-ins only work with the script.
			</p>
			<p>
				In <strong>Tag</strong>, start typing to find a tag your contacts already have, or type a new one and click Save.
				Everyone who signs up with this form gets the tag, so you can group them in a{" "}
				<Link href={getHelpHref("contacts", "segments")}>segment</Link>. Leave it empty to skip tagging. Readers never see the form&apos;s name.
			</p>
			<FigureHelp
				src="/help/website/form-tag.webp"
				alt="The Tag field on a signup form shows matching tags under Your tags, with the number of contacts who have each one."
				caption="Finding a tag for new signups"
			/>
			<p>
				The card&apos;s headline and line of text start as
				your newsletter&apos;s name and description, and follow them until you write your own. Clear one to hide it. Turn on First
				name to ask for it above the email, so <code>{"{{first_name|there}}"}</code> can greet new readers by it; they can leave it
				empty. <Link href={getHelpHref("writing", "first-name")}>Names and fields in your emails</Link>
			</p>
			<p>
				What a form says once someone signed up, or while they confirm, is your website&apos;s:{" "}
				<a href="#texts">signup texts</a>.
			</p>
			<p>Where to paste it:</p>
			<ul>
				<li>
					<strong>WordPress</strong>: a Custom HTML block.
				</li>
				<li>
					<strong>Webflow</strong>: an Embed element.
				</li>
				<li>
					<strong>Framer</strong>: an Embed component with HTML.
				</li>
				<li>
					<strong>Squarespace</strong>: a Code block.
				</li>
				<li>
					<strong>Wix</strong>: Embed code, then Embed HTML.
				</li>
				<li>
					<strong>Ghost</strong>: an HTML card.
				</li>
				<li>
					<strong>Carrd</strong>: an Embed element set to Code.
				</li>
				<li>
					<strong>Any other site</strong>: wherever it lets you add HTML.
				</li>
				<li>
					<strong>React, Next.js, Vue or Svelte</strong>: a script tag in a component doesn&apos;t stay where it sits, so give your
					AI agent the prompt, which says how to add the form there.
				</li>
			</ul>
			<p>
				Signups there follow the newsletter&apos;s confirmed opt-in and welcome email, like your website&apos;s form. In your contacts,
				their source is Form on your site, with the site&apos;s address, so a segment can pick them.
			</p>
			<p>
				So that a script can&apos;t sign up strangers, the form has a field only bots fill in, waits a moment after the page loads
				{hasBotCheck && ", checks that a real browser sent the script form"}, signs up one address each time it loads and takes{" "}
				{perIp.limit} signups per visitor every 10 minutes. One inbox can sign up {perEmail.limit} times in 24 hours across all
				newsletter websites and embedded forms, including signups with different aliases for that inbox. Past{" "}
				{formatNumber(perNewsletter.limit * getSignupScale(null))} signups in 10 minutes
				{isCloud() && (
					<>
						{" "}
						on Starter (<Link href={getHelpHref("plans", "signup-limits")}>more on bigger plans</Link>)
					</>
				)}
				, or {perNewsletterPlain.limit} from the HTML form, it refuses new ones until they slow down, and you get an alert. Someone who
				unsubscribed confirms their address before they&apos;re back, even with confirmed opt-in off.
			</p>
			<p>
				Your forms work on any site until you list yours. To keep them on your own, click Your sites, under your forms, and type one
				and press Enter, or click one of your domains under it: browsers then only show your forms there. Only the script works then, since a plain form can&apos;t prove which site it&apos;s
				on.{" "}
				{hasBotCheck
					? "The list keeps the form off other sites; the checks above stop scripts."
					: "On this server, nothing checks for a real browser, so the list only keeps the form off other sites' pages: a script can still name one of yours. The limits above still apply, and confirmed opt-in keeps a script's addresses out of your list."}
			</p>

			{isCloud() && (
				<>
					<h2 id="bot-signups">Signups from bots</h2>
					<p>
						Bots sometimes type made-up addresses into signup forms, and their confirmation and welcome emails bounce. Since you
						can&apos;t stop strangers typing, those bounces never get your account blocked. When more than{" "}
						{formatPercent(signupBounces.rate)} of the last day&apos;s confirmation and welcome emails to people who signed up on your
						forms bounce, {signupBounces.minBounces} at least, the next ones wait for a person at MailCheap, who sends them if people
						signed up, or takes those addresses off your list if a bot typed them. So do they when bots type real people&apos;s
						addresses, who never confirm: fewer than {formatPercent(confirmationRates.minRate)} of the last{" "}
						{formatNumber(confirmationRates.minSent)} or more people who signed up on your forms confirming, overall or at one inbox
						provider like Gmail. New signups are still added meanwhile, your{" "}
						<LinkApp href="/">overview</LinkApp> says so and you get an email. We typically reply within {REVIEW_REPLY_HOURS} hours,
						and your issues aren&apos;t affected.
					</p>
				</>
			)}

			<h2 id="unsubscribe">Unsubscribing</h2>
			<p>
				Every email has an unsubscribe link in its footer and the one-click unsubscribe Gmail and Yahoo show next to the sender. Either
				one unsubscribes the reader at once, one who hasn&apos;t confirmed yet included: only signing up again, or a resubscribe they
				ask you for, brings them back.
			</p>
		</ArticleHelp>
	);
}
