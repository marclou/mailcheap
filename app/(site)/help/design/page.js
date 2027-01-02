import Link from "next/link";
import ArticleHelp from "@/components/ArticleHelp";
import FigureHelp from "@/components/FigureHelp";
import LinkApp from "@/components/LinkApp";
import { getHelpHref, getHelpPageMetadata } from "@/lib/help";
import { THEME_FONTS } from "@/lib/theme-fonts";
import { THEME_PRESETS } from "@/lib/themes";

export const metadata = getHelpPageMetadata("design");

export default function DesignPage() {
	const [mailcheap, ...presets] = THEME_PRESETS;

	return (
		<ArticleHelp slug="design">
			<h2 id="themes">Themes</h2>
			<p>
				A theme is your newsletter&apos;s look: its fonts, colors, corners, shadows and spacing, on your website and in your emails.
				Pick one in <LinkApp href="/newsletters/design">Settings, then Design</LinkApp>: each theme shows your website and one of
				your emails in it, and a click applies it. A message lets you undo it.
			</p>
			<p>
				A new newsletter&apos;s get-started list, at the bottom right of the <LinkApp href="/">dashboard</LinkApp>, starts with
				the same choice: each theme is a tile in its colors and heading font, in a row that scrolls sideways, and a click on one
				applies it. Customize, in the message that follows, opens its customizer here, and the list moves on to its next step.{" "}
				<Link href={getHelpHref("getting-started", "first-issue")}>Getting started</Link>
			</p>
			<p>
				There are {THEME_PRESETS.length}: {mailcheap.name}, the black and white look newsletters start with, then{" "}
				{presets.map(({ name }) => name).join(", ")}.
			</p>
			<FigureHelp
				src="/help/design/themes.webp"
				alt="The Design page's themes, each showing the newsletter's website and an email in it, with MailCheap in use."
				caption="Themes on the Design page"
			/>

			<h2 id="customize">Changing a theme</h2>
			<p>Customize, on the theme you use, changes it with your website and an email shown as you go:</p>
			<ul>
				<li>
					<strong>Appearance</strong>: who sees which colors. Auto shows each reader the light or the dark ones, as their device
					is set. Light or Dark shows everyone those, on your website and in your emails.{" "}
					<Link href={getHelpHref("design", "dark-mode")}>Dark mode</Link>
				</li>
				<li>
					<strong>Colors</strong>: the page, the text, the headings and the accent, for buttons and links, in light and in dark. On
					Auto, the light and the dark ones show together, and the website and the email show the mode of the ones you change. The
					sun and the moon above them switch it too, without changing anything. Every other shade comes from the page, the text and
					the accent. An accent or a headings&apos; color changed in one mode only, like your brand&apos;s, follows into the other,
					a little lighter or darker where its page needs it. When the accent is too light to read as text, links keep the text
					color and the accent underlines them.
				</li>
				<li>
					<strong>Headings</strong>, in Colors: the headings in your emails, on your website and on your signup forms. They keep
					the text&apos;s color until you pick one. To take it back, delete the code under the color and press <kbd>Enter</kbd>.
				</li>
				<li>
					<strong>Fonts</strong>: one for headings and one for text, out of {THEME_FONTS.length}:{" "}
					{THEME_FONTS.map(({ name }) => name).join(", ")}.
				</li>
				<li>
					<strong>Heading weight</strong>: from regular to black, as far as the heading font goes.
				</li>
				<li>
					<strong>Corners</strong>: square to round, for buttons, cards and pictures.
				</li>
				<li>
					<strong>Shadow</strong>: none, soft, lifted or hard, for cards and the signup form on your website.
				</li>
				<li>
					<strong>Spacing</strong>: the line height and the space between paragraphs.
				</li>
				<li>
					<strong>Text direction</strong>: left to right, or right to left for Hebrew, Arabic and Persian. It applies to your
					emails, your website and the editor, so you write as readers will see it. Picking a newsletter&apos;s{" "}
					<Link href={getHelpHref("newsletters", "general")}>language</Link> sets it to that language&apos;s.
				</li>
				<li>
					<strong>Alignment</strong>, for emails only: where they sit on a screen wider than them, like a computer&apos;s. In the
					middle, or on the left like a personal email. Picking one shows the email as a computer does. Phones show emails full
					width either way, and your website stays as it is.
				</li>
			</ul>
			<FigureHelp
				src="/help/design/customize.webp"
				alt="A theme's customizer, with a green headings color in its light and dark colors, and an email beside it with its headings in that green."
				caption="Headings in a brand's color"
			/>
			<p>
				Save with the bar at the bottom, or discard. Reset takes the theme back to how it comes. Applying another theme starts from
				that one: your changes to the one before go. Both keep your appearance.
			</p>

			<h2 id="where">Where it shows</h2>
			<ul>
				<li>
					<strong>Your website</strong>: the home page, issue pages, the author page, the signup popup and the pictures cards show
					for issues without one. <Link href={getHelpHref("website")}>Website and signups</Link>
				</li>
				<li>
					<strong>The pages your emails link to</strong>: confirming a signup, unsubscribing and the last-chance email&apos;s page.
				</li>
				<li>
					<strong>Your emails</strong>: issues written in the editor or in Markdown, the welcome email, the confirmation email and
					the last-chance email, with the previews and test emails. An issue sent as HTML designed elsewhere keeps its own look.
				</li>
			</ul>

			<h2 id="emails">In emails</h2>
			<p>
				Apple Mail and other apps that load fonts show your theme&apos;s. Gmail, Outlook and a few others don&apos;t load fonts:
				they show the closest system font, a sans-serif, a serif or a monospace like your theme&apos;s. Emails have no shadows, and
				Outlook on Windows draws buttons with square corners.
			</p>

			<h2 id="dark-mode">Dark mode</h2>
			<p>Every theme comes in light and dark, and its appearance, in Customize, says who sees which:</p>
			<ul>
				<li>
					<strong>Auto</strong>, where themes start: your website shows each reader the colors of the mode their device uses, and
					the buttons at the bottom of every page switch it between System, Light and Dark. Their browser remembers the choice.
				</li>
				<li>
					<strong>Light</strong> or <strong>Dark</strong>: everyone sees those colors, on your website and in your emails, and your
					website has no buttons to switch.
				</li>
			</ul>
			<p>
				The Design page shows each theme as readers who can&apos;t pick get it: in your appearance&apos;s mode, or on Auto in the mode
				it&apos;s made for, light, and dark for {presets.find(({ mode }) => mode === "dark")?.name}. In Customize, the sun and the
				moon show the other.
			</p>
			<p>
				On Auto, your emails follow your readers&apos; devices too. Apple Mail and Outlook show your theme&apos;s light colors in light
				mode and its dark colors in dark mode. Gmail&apos;s apps show the light colors and darken them on their own when the phone is
				in dark mode, and Gmail on a computer shows the light colors. With Light or Dark, your emails are written in those colors
				for everyone, which Gmail&apos;s apps can still adjust in dark mode. An HTML block keeps the colors written in it. The
				previews show your emails as a mail app in light mode does, and the customizer in the mode it shows.
			</p>
			<p>
				Your signup forms and the pictures link previews show take the colors of your appearance&apos;s mode, or on Auto of
				the mode a theme is made for.
			</p>

			<h2 id="api">From the API and AI assistants</h2>
			<p>
				<Link href="/docs/api#list-themes">List themes</Link> gives the themes, fonts and choices, and{" "}
				<Link href="/docs/api#update-newsletter">update a newsletter</Link> sets the theme and what&apos;s changed on top of it. Your
				AI assistant does the same through MCP. <Link href={getHelpHref("api-and-ai")}>API and AI assistants</Link>
			</p>
		</ArticleHelp>
	);
}
