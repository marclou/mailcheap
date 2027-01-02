import Link from "next/link";
import ArticleHelp from "@/components/ArticleHelp";
import FigureHelp from "@/components/FigureHelp";
import LinkApp from "@/components/LinkApp";
import { isCloud } from "@/lib/config";
import { MAX_AUTHORS } from "@/lib/author-rules";
import { formatNumber } from "@/lib/format";
import { getHelpHref, getHelpPageMetadata } from "@/lib/help";
import { MAX_PRINTED_TEXT } from "@/lib/plain-values";
import { getSignupScale } from "@/lib/plans";
import { UNSUBSCRIBE_PLACEHOLDER } from "@/lib/render-email";
import { MAX_SECTION_GROUPS, MAX_SECTIONS } from "@/lib/sections";
import {
	MAX_TEST_RECIPIENTS,
	OUTSIDE_TEST_ADDRESSES_PER_DAY,
	TESTS_PER_FREE_ACCOUNT_PER_DAY,
	TESTS_PER_OUTSIDE_ADDRESS_PER_DAY,
	TESTS_PER_PAID_ACCOUNT_PER_DAY,
} from "@/lib/test-email-rules";

export const metadata = getHelpPageMetadata("writing");

export default function WritingPage() {
	return (
		<ArticleHelp slug="writing">
			<h2 id="steps">Write, review, send</h2>
			<p>
				Start a draft with New, on the <LinkApp href="/campaigns">Campaigns page</LinkApp>. A campaign goes through three steps, shown at the
				top: Write, where you type the
				subject, the preview text and the issue, and pick its <Link href={getHelpHref("writing", "author")}>author</Link>; Review,
				its author and a checklist of what to fix before it can go out and of what may look broken;
				and Send, where you pick
				who gets it and when
				{isCloud() && (
					<>
						, with <Link href={getHelpHref("sending", "tips")}>tips for more opens</Link> before it goes out when your issue has
						some
					</>
				)}
				. Everything saves as you type, and a check shows each time it&apos;s saved. While you edit, the{" "}
				<Link href={getHelpHref("getting-started", "sidebar")}>sidebar</Link> folds down to its icons to leave the issue more room.
			</p>
			<p>
				Once you have a campaign, New asks how to start: Blank, or Copy a campaign, which lists your campaigns, sent or not. The one
				you pick opens as a new draft with the same subject, preview text, content and author. The campaign you copied stays as it is.
			</p>
			<p>
				The preview text is what inboxes show after the subject. Without one, they show your issue&apos;s first words.
			</p>

			<h2 id="author">The author</h2>
			<p>
				Author, under the preview text, says who wrote the issue: their name, their email and, if you like, their picture, a bio and
				their own social links. Readers see &ldquo;By&rdquo; and their name, after their picture when they have one, at the top of the
				email and under the title of the issue&apos;s page on your{" "}
				<Link href={getHelpHref("website", "issue-pages")}>website</Link>. Replies to the issue go to their email, which never shows
				on the issue or its page. Their bio and social links show on their author page; the publication&apos;s social links stay on
				the <LinkApp href="/newsletters/website">Website page</LinkApp>.
			</p>
			<p>
				An issue needs an author before it goes out: the{" "}
				<Link href={getHelpHref("sending", "review")}>review step</Link>&apos;s checklist asks for one when it has none. On your newsletter&apos;s
				first issue, Add an author starts with your name and email, or the reply-to address you had set, which you can change. Your
				first author is your newsletter&apos;s default author: each new issue starts with them, and replies to your welcome,
				confirmation and last-chance emails go to them. Pick another default under Author on the{" "}
				<LinkApp href="/newsletters/sender">Sender page</LinkApp>. Click an issue&apos;s author to pick another for that issue, add
				one, up to {MAX_AUTHORS} for each newsletter, or edit the one you picked. A picture that isn&apos;t square opens in a crop:
				drag it into place and zoom until it fits. For each author, choose where they show:
			</p>
			<ul>
				<li>
					<strong>Show on the web</strong>: their name under the title of their issues&apos; pages. Off, the page shows your
					newsletter&apos;s name, as for issues without an author.
				</li>
				<li>
					<strong>Show in emails</strong>: their name at the top of their issues&apos; emails, next to Read online.
				</li>
			</ul>
			<p>
				With both off, readers don&apos;t see who wrote it, and replies still go to the author. A change to an author shows at once on
				their issues&apos; pages and in the issues you haven&apos;t sent: emails already on their way keep the author they went out
				with. Everyone on your <Link href={getHelpHref("team")}>team</Link> can add an author and pick one; your newsletter&apos;s
				admins also edit and remove them, and pick the default one. Removing an author takes their name off their issues&apos;
				pages, and removing the default one makes the first of the others the default. Issues you sent or scheduled before authors
				stay as they are: they go out with no name, and their replies go to your default author.
			</p>

			<h2 id="editor">The editor</h2>
			<ul>
				<li>
					<strong>Formatting</strong>: select text to get bold, italic, strikethrough, a link, two heading sizes and a quote.
				</li>
				<li>
					<strong>Slash commands</strong>: type <kbd>/</kbd> on an empty line for text, three heading sizes, bulleted and numbered
					lists, a quote, a divider, a picture, a <Link href={getHelpHref("writing", "videos")}>video</Link>, a{" "}
					<Link href={getHelpHref("writing", "buttons")}>button</Link>, a{" "}
					<Link href={getHelpHref("writing", "boxes")}>box</Link>, which sets blocks apart on a background, or <Link href={getHelpHref("writing", "html")}>your own HTML</Link>. Under them,
					Personalize has a <Link href={getHelpHref("writing", "sections")}>section for some readers</Link>, then the{" "}
					<Link href={getHelpHref("writing", "first-name")}>first name and your own fields</Link>, and Add a field to make a new one
					without leaving the issue. The arrow keys move through the menu. Keep typing after the slash to find any of them, like{" "}
					<kbd>/quote</kbd> or a field&apos;s name.
				</li>
				<li>
					<strong>Links</strong>: select text, press <kbd>⌘ K</kbd> (<kbd>Ctrl K</kbd> on Windows) and paste the address. An email
					address becomes a link that opens an email to it.
				</li>
				<li>
					<strong>Markdown</strong>: shortcuts work as you type, like <code>#</code> and a space for a heading, <code>-</code> for a
					list or <code>&gt;</code> for a quote.
				</li>
			</ul>
			<FigureHelp
				src="/help/writing/slash-menu.webp"
				alt="The slash menu under a paragraph, five blocks a row: text, three headings and a quote, then bullets, numbers, a divider, an image and a video, then a button, a box and HTML, and under them a section and the contact fields, with Add a field."
				caption="The slash menu"
			/>

			<h2 id="pictures">Pictures</h2>
			<p>
				Paste a picture, drop it in the editor, or type <kbd>/</kbd> and pick Image to upload one or use one you uploaded before. PNG,
				JPEG, GIF and WebP work, under 4 MB. Wider pictures are resized to 1,200 pixels. A picture shows at once and uploads in the
				background, and its address never changes, so sent emails keep showing it.
			</p>
			<p>
				Drag the handles on a picture&apos;s sides to resize it. Point at it to show its toolbar, inside its top edge (on a touch
				screen, tap the picture): place it on the left, in the center or on the right, add its alt text, or delete it. Emails and your
				website keep it where you put it.
			</p>
			<FigureHelp
				src="/help/writing/picture-toolbar.webp"
				alt="A picture in the editor with its toolbar: align left, center and right, Alt and delete."
				caption="A picture and its toolbar"
			/>
			<p>
				Alt text describes the picture in a few words, for readers who can&apos;t see it, inboxes that block images and search
				engines reading your website. Click Alt and type it: it saves as you type, and <kbd>Enter</kbd> closes it. The Alt button
				stays highlighted once a picture has one.
			</p>

			<h2 id="videos">Videos</h2>
			<p>
				Type <kbd>/</kbd> and pick Video, paste a YouTube or Vimeo link and press <kbd>Enter</kbd>: the video&apos;s picture comes in
				with a play button on it, the way inboxes show videos, and its title as its alt text. Readers click it to watch the video on
				YouTube or Vimeo, in your emails and on your website, and the click counts in the issue&apos;s report like any link. The video
				needs to be public or unlisted. Point at it or click it for Change link and Delete; its size stays the one emails use.
			</p>
			<FigureHelp
				src="/help/writing/video.webp"
				alt="A video in the editor between two paragraphs: its picture with a round play button in the middle."
				caption="A video in an issue"
			/>

			<h2 id="buttons">Buttons</h2>
			<p>
				Type <kbd>/</kbd> and pick Button to add a link readers can&apos;t miss, like Read the full story or Join the waitlist. Type
				its text right on the button, press <kbd>Enter</kbd> and paste the link it opens: a web address, or an email address, which
				opens an email to it. <kbd>Enter</kbd> again goes on below it. While you write on a button, a bar above it shows where it
				goes, places it on the left, in the center or on the right, and deletes it, which you can{" "}
				<Link href={getHelpHref("writing", "deleting-blocks")}>undo</Link>. Click its link, or press <kbd>⌘ K</kbd>, to change it.
				Names and fields work in its text and its link.
			</p>
			<FigureHelp
				src="/help/writing/button.webp"
				alt="A button in the editor in the newsletter's green, its text written on it, with the bar above it that places it, shows its link and deletes it."
				caption="A button and the bar above it"
			/>
			<p>
				Buttons take your newsletter&apos;s <Link href={getHelpHref("design", "customize")}>theme</Link>: its accent color, with text
				that reads on it, and its corners, in your emails and on your website. Change them in{" "}
				<LinkApp href="/newsletters/design">Design</LinkApp>, and every button follows. A button needs its text and its link before the
				issue can go out: a <Link href={getHelpHref("writing", "problems")}>red dot</Link> beside it says which is missing once
				you move on, and so does the review step.
			</p>

			<h2 id="boxes">Boxes</h2>
			<p>
				Type <kbd>/</kbd> and pick Box to set part of an issue apart, like a deal, a sponsor or a tip: what you write in it sits on
				a background, gray at first. Point at a box and click the color in its corner to pick another: your theme&apos;s color, for
				what readers shouldn&apos;t miss, Soft, a light tint of it, or yellow, green, blue or pink. The text in it changes to stay easy to read, and Remove
				the box, in the same menu, keeps what&apos;s in it.
			</p>
			<FigureHelp
				src="/help/writing/box.webp"
				alt="A box in the newsletter's own color with a deal in it, its color menu open on seven colors, and a box in a soft tint of it with a tip under it."
				caption="A box and its colors"
			/>
			<p>
				A box keeps its color&apos;s name, so it follows your newsletter&apos;s{" "}
				<Link href={getHelpHref("design", "customize")}>theme</Link>: change it in{" "}
				<LinkApp href="/newsletters/design">Design</LinkApp> and every box takes its colors, readers in dark mode get them darker,
				and an issue you duplicate keeps its boxes as they are.
			</p>

			<h2 id="html">HTML blocks</h2>
			<p>
				Type <kbd>/</kbd> and pick HTML to add your own HTML to an issue, like a table, a sponsor&apos;s banner or a signature. Paste or type it, and its tags, attributes and styles show in color. Click Done or press <kbd>Esc</kbd> when
				you&apos;re finished: the block then shows what readers get, in your newsletter&apos;s email design. Click it to change it
				again, and <Link href={getHelpHref("writing", "preview")}>Preview</Link> shows it in the whole email.
			</p>
			<FigureHelp
				src="/help/writing/html-block.webp"
				alt="Two HTML blocks in the editor: a sponsor's card as readers get it, and a sign-off open with its code in color."
				caption="Two HTML blocks, the second one open"
			/>
			<p>
				To delete a block, click it, then the bin next to Done. It goes at once, and{" "}
				<Link href={getHelpHref("writing", "deleting-blocks")}>Undo</Link> brings it back.
			</p>
			<p>
				Your emails and your website get the same block, cleaned first. Scripts, forms, frames, <code>&lt;style&gt;</code> tags,
				classes and ids are removed, and so are styles that could move the block over the rest of the issue, like{" "}
				<code>position</code> or a negative margin. Style each element inline instead, with <code>style=&quot;…&quot;</code>.
				Tables, colors, fonts, borders, spacing and sizes stay, and so does <code>object-fit</code>: a picture with{" "}
				<code>object-fit: cover</code> fills the size you give it, cropped to fit rather than stretched. Links and pictures need their
				full address, starting with <code>https://</code>. Names and fields work in its text, and in an attribute between quotes, like{" "}
				<code>{'alt="Hi {{first_name|there}}"'}</code>.
			</p>
			<p>
				While you edit a block, the line under its HTML points out tags that don&apos;t match up, like a <code>&lt;table&gt;</code>{" "}
				never closed, which can take in everything after it, and what the cleaning removes. Once you click Done, an{" "}
				<Link href={getHelpHref("writing", "problems")}>amber dot</Link> beside the block does, and so does the{" "}
				<Link href={getHelpHref("sending", "review")}>review step</Link>.
			</p>
			<p>
				Embeds that need a script, like a video player or a signup form from another site, can&apos;t work in an email: link to
				them instead. Where the HTML sets no font or color, your website shows the block in its own.
			</p>

			<h2 id="moving-blocks">Moving blocks</h2>
			<p>
				With a mouse, a grip appears to the left of the paragraph, heading, list, picture, box, button, HTML block or section under the pointer. Drag
				it to move the block: it lifts from its place, and a box its size shows where it lands, the blocks around gliding aside to
				make room. Near
				the top or the bottom of the screen the page scrolls, and so does your trackpad or mouse wheel, so a block can go anywhere in
				the issue. It lands between blocks, never inside a section, which moves as one block. Escape puts it back. Click the grip to
				select the block. From the keyboard,{" "}
				<kbd>⌘ Shift ↑</kbd> and{" "}
				<kbd>⌘ Shift ↓</kbd> (<kbd>Ctrl</kbd> instead of <kbd>⌘</kbd> on Windows) move the block the cursor is in. Moves undo like any
				other change.
			</p>
			<FigureHelp
				src="/help/writing/moving-blocks.webp"
				alt="A heading dragged by its grip, over a box its size where it will land, the blocks under it making room."
				caption="Dragging a block by its grip"
			/>

			<h2 id="deleting-blocks">Deleting blocks</h2>
			<p>
				Pictures, buttons and HTML blocks go as soon as you delete them, from their bin or with the keyboard. A message at the top of
				the page says so for a few seconds: click Undo in it to bring the block back, or press <kbd>⌘ Z</kbd> (<kbd>Ctrl Z</kbd> on
				Windows), as its button shows. The message goes once you change something else, since undo would take that back first.
			</p>

			<h2 id="problems">What may look broken</h2>
			<p>
				A dot to the left of a block marks something in it that may look broken to your readers. Amber is something to check, like a
				link with no address or to a placeholder like example.com, a <Link href={getHelpHref("writing", "first-name")}>name or field</Link>{" "}
				that leaves a gap for readers without one, an HTML block whose tags don&apos;t match up, or text left from a template, like
				Lorem ipsum. Red is something to fix before the issue can go out, like a button without its link.
			</p>
			<FigureHelp
				src="/help/writing/problems.webp"
				alt="A draft with amber and red dots beside its blocks, one saying its link goes to example.com, a placeholder address."
				caption="Dots beside what may look broken"
			/>
			<p>
				Point at a dot to read what&apos;s wrong, or click it to go there: the words in question are selected, a button opens its link
				and an HTML block its HTML, with what&apos;s wrong under it. The{" "}
				<Link href={getHelpHref("sending", "review")}>review step</Link> lists them all, and its Edit content brings you back to each,
				lit for a moment.
			</p>

			<h2 id="first-name">Names and fields in your emails</h2>
			<p>
				<code>{"{{first_name}}"}</code> shows each reader&apos;s first name. Type <kbd>/</kbd> and pick First name under
				Personalize, or click the person icon at the end of the subject. Both add <code>{"{{first_name|there}}"}</code>: the word
				after the bar is what readers without a first name see, so &ldquo;Hi {"{{first_name|there}}"}&rdquo; reads &ldquo;Hi
				Jane&rdquo; or &ldquo;Hi there&rdquo;. Change the word, or delete it and keep the bar, <code>{"{{first_name|}}"}</code>, to show
				nothing. A name or field without a bar gets an <Link href={getHelpHref("writing", "problems")}>amber dot</Link> beside its line,
				since readers without a value would see a gap. In the editor, names and fields show on a gray background: point at one to see
				its sentence as Jane reads it, and as a reader without a value does.
			</p>
			<p>
				<code>{"{{email}}"}</code> shows each reader&apos;s email address, in your text or in a link, like a form that fills it in for
				them: <code>{"https://forms.example.com/r/abc?email={{email}}"}</code>. Your website shows its fallback, never an address.
			</p>
			<p>
				You can also type them. After <kbd>{"{{"}</kbd>, the editor suggests the first name and your fields, narrowing them as you
				type: press <kbd>Enter</kbd> or click one to finish its tag, or keep typing to ignore them. <kbd>Esc</kbd> hides them.
			</p>
			<FigureHelp
				src="/help/writing/fields.webp"
				alt="The editor suggesting the first name and the account's fields as a tag is typed: company, plan, points and birthday."
				caption="Fields suggested as you type"
			/>
			<p>
				Your own <Link href={getHelpHref("contacts", "fields")}>contact fields</Link> work the same way, by their key:{" "}
				<code>{"{{birthday}}"}</code>, <code>{"{{plan|free}}"}</code>. The slash menu shows them after the first name, and typing a
				field&apos;s name after the slash, like <kbd>/birthday</kbd>, finds it right away. Add a field, at their end, opens your
				fields: name a new one and press <kbd>Enter</kbd>, and it goes where you typed the slash. The person icon in the subject
				lists them too, once you have some, and ends on How to add names and fields to contacts, which opens{" "}
				<Link href={getHelpHref("contacts", "fields")}>Adding fields, step by step</Link>. Text shows as it is, a number with its
				thousands separated (1,250), and a date written out (April 12, 1991). A reader without a value sees the fallback, or
				nothing. A text field holds a few words, like a name, a company or a plan, up to {MAX_PRINTED_TEXT} characters: a longer
				value, or one with a web or an email address in it, shows the fallback too, so the links in your emails are always the
				ones you wrote. To send each reader to a page of their own, put the field in a link&apos;s address, where it
				changes, like <code>{"https://example.com/invite/{{code}}"}</code>: in a link you add in the editor, or in an HTML link when
				you write in Markdown, like <code>{'<a href="https://example.com/invite/{{code}}">Your invite</a>'}</code>. Tags never show in emails: they&apos;re for picking who gets an issue, with{" "}
				<Link href={getHelpHref("contacts", "segments")}>segments</Link>, and who sees a{" "}
				<Link href={getHelpHref("writing", "sections")}>section</Link> of it.
			</p>
			<p>
				Names and fields work in the subject, the preview text and the content, and in your welcome, confirmation and last-chance
				emails. Your
				website and its issue pages always show the fallback, so no reader&apos;s details are ever public. The preview shows the
				name Jane, with no field values, or the details of a contact you{" "}
				<Link href={getHelpHref("writing", "preview")}>pick in it</Link>. A test email shows the contact you send it as, or Jane, or
				your own first name and fields if you&apos;re one of your contacts. The review step flags any other <code>{"{{...}}"}</code>, like a tag from another
				platform or a field you deleted, since it would go out as written.
			</p>

			<h2 id="sections">Sections for some readers</h2>
			<p>
				A section shows part of an issue to some of your readers only, or only in your emails or only on your website. Everyone you
				send the issue to still gets it: a reader a section isn&apos;t for gets the same email without it.
			</p>
			<p>
				Select the text of the blocks you want in it, then click Who sees this, the dashed square at the end of the bar above them.
				Or type <kbd>/</kbd>, pick Section and write in it. A dashed outline shows where the section starts and ends, and its label
				says who sees it and where, like <strong>Only readers tagged “vip” · Email only</strong>, the tag or the segment in quotes.
				Click the label to change them:
			</p>
			<ul>
				<li>
					<strong>Who sees this section</strong>: everyone, readers with a <Link href={getHelpHref("contacts", "tags")}>tag</Link>,
					or readers in a <Link href={getHelpHref("contacts", "segments")}>segment</Link>, like your newest subscribers or those who
					opened lately. Each one in the list shows how many of the readers you send the issue to it has, and the one you picked
					shows it in parentheses, like Readers tagged “vip” (12). Everyone except them turns it around, for readers without the tag
					or outside the segment. New segment, at the bottom of the list, or Add segments while you have none, makes one without
					leaving the issue.
				</li>
				<li>
					<strong>Show it in</strong>: email and web, email only or web only. Your website doesn&apos;t know who&apos;s reading, so
					a section becomes email only once you pick its readers. Put it back on the web, and every visitor of your website sees it.
				</li>
			</ul>
			<p>
				Add a version for everyone else puts the opposite section right under it, for the readers this one leaves out, like a thank
				you for your VIPs and an invitation for everyone else. Remove the section, keep its content puts its blocks back in the issue
				for everyone.
			</p>
			<FigureHelp
				src="/help/writing/section.webp"
				alt="A section in the editor with its settings open: only readers tagged member, 12 of the issue's readers, in emails only."
				caption="A section and who sees it"
			/>
			<p>
				Each reader&apos;s sections are decided as their email goes out, with their tags and segments then. A section can hold{" "}
				<Link href={getHelpHref("writing", "html")}>HTML blocks</Link> but not another section, and an HTML block&apos;s HTML
				can&apos;t make one: put the section around the block. An issue holds {MAX_SECTIONS} sections naming {MAX_SECTION_GROUPS}{" "}
				tags or segments at most. A segment
				can&apos;t be deleted while a scheduled or sending issue has a section for it. In a draft, a section whose segment was
				deleted gets a <Link href={getHelpHref("writing", "problems")}>red dot</Link> and holds the issue until you pick who sees it.
			</p>
			<p>
				The <Link href={getHelpHref("writing", "preview")}>preview</Link> shows the issue as each reader gets it. A test email has every
				section an email can have, to check them all in your inbox, or those of the contact you send it as. Sections are for what
				matters to each reader, not for secrets: a reader can forward their email.
			</p>

			<h2 id="footer">The footer</h2>
			<p>
				Every email ends with its footer, which the editor shows under your issue: why readers get it, with your newsletter&apos;s
				name, the link to unsubscribe and your postal address, which anti-spam laws ask for. It goes in every email and can&apos;t be
				removed.
				{isCloud() && " Until you set your own address, it's MailCheap's business address."}
			</p>
			<p>
				Edit name and Edit address, under it, open your newsletter&apos;s settings in a new tab: its name on the{" "}
				<LinkApp href="/newsletters/general">General page</LinkApp>, its address on the{" "}
				<LinkApp href="/newsletters/sender">Sender page</LinkApp>. Save there and come back to the issue: the footer shows the change,
				and so does the <Link href={getHelpHref("sending", "review")}>review step</Link>. Without an address, Add a postal address
				takes you there, since an issue can&apos;t go out without one. The links show for your newsletter&apos;s admins, who change
				its settings. A web-only issue sends no email, so it has no footer. A{" "}
				<Link href={getHelpHref("writing", "other")}>whole HTML email</Link> can have its own.
			</p>

			<h2 id="preview">Preview and test emails</h2>
			<p>
				Preview, in the write step and in the <strong>⋯</strong> menu at any step, shows the email in a mail app&apos;s window on a
				desktop, or in Gmail on a phone: the inbox first, with a fingertip tapping the issue&apos;s row until you open it, then the
				email.
				On your own phone, Mobile shows the email itself, edge to edge. A link you click in it opens in a new tab, and the preview
				stays on the email. Press <kbd>Esc</kbd> to close it. Once the campaign is sent, Preview stays in the <strong>⋯</strong>{" "}
				menu at the top of its <Link href={getHelpHref("sending", "report")}>report</Link>.
			</p>
			<p>
				Sample reader, at the top left, shows the email as a reader called Jane gets it. Click it to pick one of your active
				contacts instead, the newest first, each with their picture as on the <LinkApp href="/contacts">Contacts page</LinkApp>, or
				find one by typing any part of their email address or first name. The subject, the preview text and the email then read as
				that person gets them, with their first name and field values, or the fallbacks where they have none, and the{" "}
				<Link href={getHelpHref("writing", "sections")}>sections</Link> their tags and segments get them. They stay picked while the
				campaign is open. An issue with sections also lists the readers they name, like readers tagged “vip”, each called Jane: Jane
				has no tags and is in no segment. How to add names and fields to contacts, at the bottom of the list, opens{" "}
				<Link href={getHelpHref("contacts", "fields")}>Adding fields, step by step</Link>.
			</p>
			<FigureHelp
				src="/help/writing/preview.webp"
				alt="The email preview as Lena gets an issue: her Pro plan, the 1,250 trees she planted and the day she joined, filled in from her fields."
				caption="The preview as one of your contacts"
			/>
			<p>
				Send a test email, in the same menu and in the review step, sends the draft as it is, with [Test] before the subject. Pick
				where it goes and who it reads as:
			</p>
			<ul>
				<li>
					<strong>To</strong>: your own address to start with. Type up to {MAX_TEST_RECIPIENTS} addresses, separated by commas, like
					a colleague who reads every issue before it goes out: each gets their own email. Save as my default test address keeps
					them for your next tests, here and on the <LinkApp href="/newsletters/welcome">Welcome email page</LinkApp>.
				</li>
				<li>
					<strong>Preview as</strong>, optional: start typing to find one of your active contacts, the newest first, each with their
					picture. The test then reads as that person gets it, with their first name, field values and{" "}
					<Link href={getHelpHref("writing", "sections")}>sections</Link>. They don&apos;t get it. Without one, it has every section
					an email of it can have, and each address reads as Jane, or as itself when it&apos;s one of your contacts.
				</li>
			</ul>
			<FigureHelp
				src="/help/writing/test-email.webp"
				alt="The test email form: To with two addresses, Save as my default test addresses, and Preview as with Lena picked."
				caption="A test email, sent as one of your contacts"
			/>
			<p>
				Nobody else gets it, and its unsubscribe link unsubscribes nobody. Its Read online link opens the issue&apos;s page once
				the issue is on your website; until then, it says the page isn&apos;t online yet. Every test is checked like a send: content that can&apos;t go
				out is refused. Until MailCheap has <Link href={getHelpHref("sending", "newsletter-review")}>approved who sends your newsletter</Link>,
				tests go only to your own email and to people who joined its <Link href={getHelpHref("team")}>team</Link>. Without a plan you can
				send {TESTS_PER_FREE_ACCOUNT_PER_DAY} a day
				{isCloud() && (
					<>
						{" "}
						(
						<LinkApp href="/billing?plans=open">pick a plan</LinkApp> to send more)
					</>
				)}
				; with a plan, {TESTS_PER_PAID_ACCOUNT_PER_DAY} a day
				{isCloud() && ", and each address counts toward the plan's emails"}. Once the newsletter is approved, your team&apos;s addresses
				get tests whenever you want within that cap. Members send tests to them, and admins to anyone else too, up to{" "}
				{formatNumber(OUTSIDE_TEST_ADDRESSES_PER_DAY * getSignupScale(null))} addresses outside the team a day
				{isCloud() && " on Starter, more on bigger plans"}, each getting {TESTS_PER_OUTSIDE_ADDRESS_PER_DAY} a day at most.
				Campaign, welcome and automation tests share that limit over the last 24 hours. An address
				that unsubscribed from your newsletter, bounced or complained doesn&apos;t get tests. The review step reminds you when you
				haven&apos;t sent one.{" "}
				<Link href={getHelpHref("deliverability", "inbox")}>Reaching the inbox</Link>
			</p>

			<h2 id="internal-name">Internal campaign names</h2>
			<p>
				To tell campaigns with the same subject apart, open the editor&apos;s <strong>⋯</strong> menu and choose <strong>Set internal name</strong>.
				You and your team see this name in <LinkApp href="/campaigns">Campaigns</LinkApp> and on the <LinkApp href="/">overview</LinkApp>.
				Readers never see it in their inbox or on your website. Clear the name and save to show the subject again.
			</p>
			<FigureHelp
				src="/help/writing/internal-name.webp"
				alt="The Set internal name dialog in the campaign editor."
				caption="Give a draft a name your team recognizes while keeping the subject for readers."
			/>

			<h2 id="other">Duplicate, discard and HTML</h2>
			<p>
				The <strong>⋯</strong> menu also duplicates a campaign into a new draft or discards a draft. A copy keeps the original
				subject and adds (copy) to its internal name. Owners and newsletter admins
				can also discard a scheduled issue{isCloud() && <> or <Link href={getHelpHref("sending", "discard")}>an issue held for review before sending</Link></>}. A sent campaign can&apos;t be
				changed, but it can come off your website.{" "}
				<Link href={getHelpHref("website", "remove-issue")}>Removing an issue</Link>
			</p>
			<p>
				To start every issue from the same layout, keep a draft with its sections and your sign-off, and copy it each time: New, then
				Copy a campaign.
			</p>
			<p>
				A campaign made with the API or an AI assistant can be a whole HTML document. The dashboard then shows its HTML to edit, and the{" "}
				<Link href={getHelpHref("writing", "footer")}>footer</Link> goes at the bottom. To place your own unsubscribe link instead, put{" "}
				<code>{UNSUBSCRIBE_PLACEHOLDER}</code> in its link, quotes around it or not: the footer is then left out, so add your postal
				address to the HTML too.
				Names and fields go in its text, or in an attribute between quotes: one anywhere else in its code, like a comment, a style
				sheet or an attribute without quotes, has a person at MailCheap{" "}
				<Link href={getHelpHref("sending", "content-check")}>look at the issue</Link> before it goes out.{" "}
				<Link href={getHelpHref("api-and-ai")}>API and AI assistants</Link>
			</p>
			<p>
				To add HTML to an issue you write in the editor, use an <Link href={getHelpHref("writing", "html")}>HTML block</Link>.
			</p>
			<p>
				When you&apos;re done, <Link href={getHelpHref("sending")}>send or schedule it</Link>.
			</p>
		</ArticleHelp>
	);
}
