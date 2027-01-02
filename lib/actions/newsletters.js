import "server-only";
import mongoose from "mongoose";
import * as z from "zod";
import { getTeamAccess, scoped } from "@/lib/account-scope";
import { areWelcomeEmailsPaused } from "@/lib/account-state";
import { defineAction } from "@/lib/actions/define-action";
import { actionError } from "@/lib/actions/errors";
import {
	DnsStepsSchema,
	TEST_RECIPIENTS_RULES,
	assertSendingEnabled,
	dateOutput,
	findNewsletter,
	tagInput,
	testInputs,
	testOutput,
	toDnsSteps,
	toIso,
} from "@/lib/actions/shared";
import { revalidateArchive } from "@/lib/archive-data";
import { getArchiveUrls } from "@/lib/archive-hosts";
import { NEVER_ENGAGED, cleanupTotalsPipeline, getCleanupSettings } from "@/lib/cleanup";
import { LIMITS, getAppUrl, getArchiveCnameTarget, getSharedDomain, isCloud } from "@/lib/config";
import { CONFIRM_URL_PLACEHOLDER, getConfirmationContent, getOwnConfirmation } from "@/lib/confirmation-content";
import { findNewsletterContact, listNewslettersWithActiveCounts } from "@/lib/contacts";
import { formatNumber, formatPercent, formatWindow } from "@/lib/format";
import { KEEP_URL_PLACEHOLDER, getLastChanceContent, getOwnLastChance } from "@/lib/last-chance-content";
import { SAMPLE_FIRST_NAME } from "@/lib/merge-tags";
import { NAME_REFUSED, getSlugRefusedMessage, hasInsult, isSenderNameRefused, isSlugRefused } from "@/lib/name-rules";
import { EMAIL_FORMATS, toDraftEmail, toStoredBody } from "@/lib/newsletter-emails";
import {
	applySharedAddress,
	getNewsletterProblem,
	getSlugFormatProblem,
	mergeNewsletterSettings,
	toNewsletterDocument,
	toNewsletterSettings,
} from "@/lib/newsletter-settings";
import { MAX_NEWSLETTERS_PER_ACCOUNT, NEWSLETTER_LIMIT_MESSAGE, SLUG_CHANGES } from "@/lib/newsletters";
import { findFreeSlug } from "@/lib/onboarding";
import { getPostalAddress, toPostalAddressFields } from "@/lib/postal-address";
import { isRateLimited } from "@/lib/rate-limit";
import { LANGUAGES, LANGUAGE_CODES } from "@/lib/languages";
import { MIN_READERS_SHOWN, READER_TEXT_DEFAULTS, READER_TEXT_KEYS, READER_TEXT_LIMITS, READERS_TAG } from "@/lib/reader-texts";
import { findAccountDomains } from "@/lib/sender";
import { getSenderReviewNotice } from "@/lib/sender-review";
import { REVIEW_REPLY_HOURS } from "@/lib/review-reply";
import { MAX_REVIEW_QUESTIONS } from "@/lib/sender-review-codes";
import { answerSenderQuestions } from "@/lib/sender-review-decisions";
import {
	getFromEmailSaveProblem,
	getNewsletterSharedAddress,
	getSharedLocalPart,
	getSharedLocalPartProblem,
	isOnSharedDomain,
} from "@/lib/sender-rules";
import { readSignupEmailsLeft, sendWelcomeTestEmail } from "@/lib/sending";
import { findSignupHold } from "@/lib/sending-holds";
import { syncSharedSender } from "@/lib/shared-sender";
import { getSignupEmailReviewStatuses, reviewSignupEmails } from "@/lib/signup-email-review";
import {
	SIGNUP_FORM_DEFAULTS,
	SIGNUP_FORM_DISPLAYS,
	SIGNUP_FORM_LAYOUTS,
	SIGNUP_FORM_LIMITS,
	SIGNUP_FORM_TRIGGERS,
	SIGNUP_FORM_TRIGGER_RULES,
	getEmbedCode,
	getSignupForm,
	getSignupFormDesignProblem,
	getSignupFormPaths,
	getSignupForms,
	toSignupFormDesign,
	toSignupFormDocument,
} from "@/lib/signup-form";
import { siteExtensions } from "@/lib/site-extensions";
import { countStoppedContacts } from "@/lib/stopped-contacts";
import { SUMMARY_FREQUENCIES, SUMMARY_HOUR, getSummaryFrequency } from "@/lib/summary";
import { sendToTestRecipients } from "@/lib/test-recipients";
import { FONT_IDS, THEME_FONTS } from "@/lib/theme-fonts";
import {
	APPEARANCE_OPTIONS,
	COLOR_GROUPS,
	EMAIL_ALIGN_OPTIONS,
	HEADING_WEIGHTS,
	PRESET_IDS,
	RADIUS_OPTIONS,
	SHADOW_OPTIONS,
	SPACING_OPTIONS,
	TEXT_DIRECTION_OPTIONS,
	THEME_MODES,
	THEME_PRESETS,
	getPresetMode,
	getThemeOutput,
} from "@/lib/themes";
import { ANALYTICS_INPUT_MAX_LENGTH } from "@/lib/website-analytics";
import { CUSTOM_CODE_MAX_LENGTH } from "@/lib/website-code";
import { getCustomCodeProblem } from "@/lib/website-code-check";
import { getWebsiteDomainSetup } from "@/lib/website-domain-rules";
import { checkWebsiteDomain, removeWebsiteDomain, setWebsiteDomain } from "@/lib/website-domains";
import { WEBSITE_FIRST_NAME_CHOICES } from "@/lib/website-signup";
import Contact from "@/models/Contact";
import Newsletter from "@/models/Newsletter";

const GROUP = "Newsletters";
const READER_TEXTS_HELP = `What readers read as they sign up, on the website and every signup form, in your words and your readers' language: subscribe, the website's subscribe button; firstName, the website's first name field, when it asks for one (websiteFirstName); join, the reader count, where ${READERS_TAG} is how many readers it has, shown from ${MIN_READERS_SHOWN}; free, the line under the website's form; subscribed and subscribedText, the title and text once someone signed up; pending and pendingText, while their signup waits for them to confirm (requireConfirmation). Send only the ones to change; null or empty goes back to MailCheap's.`;
const text = (max) => z.string().trim().max(max);
const email = z.string().trim().toLowerCase().max(254);
const hexColor = z
	.string()
	.trim()
	.regex(/^#?(?:[0-9a-f]{3}|[0-9a-f]{6})$/i, "Use a hex color, like #1a1a1a");
const headingWeight = z
	.number()
	.int()
	.refine((weight) => HEADING_WEIGHTS.includes(weight), `One of ${HEADING_WEIGHTS.join(", ")}`);

function colorsInput(description) {
	return z
		.object({
			background: hexColor.nullable().optional().describe("The page"),
			text: hexColor.nullable().optional(),
			accent: hexColor.nullable().optional().describe("Buttons and links"),
			heading: hexColor.nullable().optional().describe("Headings. null, as themes start: the text's color, or the other mode's heading color once it has one"),
		})
		.nullable()
		.optional()
		.describe(`${description} Hex colors. null takes one back to the preset's; the other shades derive from the page, the text and the accent.`);
}

const ThemeInput = z
	.object({
		preset: z
			.enum(PRESET_IDS)
			.optional()
			.describe(
				"A preset from list_themes. Another preset starts over from it: the changes made to the one before go, unless this call sends new ones. The appearance stays."
			),
		appearance: z
			.enum(APPEARANCE_OPTIONS)
			.nullable()
			.optional()
			.describe(
				"Who gets which colors. auto: each reader gets lightColors or darkColors, as their device is set, on its website and in mail apps that follow it. light or dark: everyone gets that mode's colors, on its website and in its emails. null is auto."
			),
		lightColors: colorsInput(
			"Its colors in light mode: on its website for readers in light mode, or everyone with appearance light, and in its emails, which are written in them unless appearance is dark."
		),
		darkColors: colorsInput(
			"Its colors in dark mode, for readers in dark mode: on its website, and in its emails in mail apps that follow it, like Apple Mail and Outlook. With appearance dark, everyone gets them, emails included. An accent or a heading color changed in one mode only follows into the other, lighter or darker where its page needs it."
		),
		colors: colorsInput(
			"The colors of its mode, which its signup form and link previews use: appearance's when it's light or dark, else the preset's, lightColors or darkColors for a dark preset like Midnight."
		),
		fonts: z
			.object({ heading: z.enum(FONT_IDS).nullable().optional(), body: z.enum(FONT_IDS).nullable().optional() })
			.nullable()
			.optional()
			.describe("Fonts from list_themes. Mail clients without web fonts, like Gmail, show a close system font."),
		headingWeight: headingWeight.nullable().optional().describe("Fonts with fewer weights use their closest"),
		radius: z.enum(RADIUS_OPTIONS).nullable().optional().describe("Corners of buttons, cards and pictures"),
		shadow: z.enum(SHADOW_OPTIONS).nullable().optional().describe("Cards and forms on the website. Emails have none."),
		spacing: z.enum(SPACING_OPTIONS).nullable().optional().describe("Line height and space between paragraphs"),
		emailAlign: z
			.enum(EMAIL_ALIGN_OPTIONS)
			.nullable()
			.optional()
			.describe(
				"Emails only: where they sit on a screen wider than them, like a computer's. center, or left like a personal email. Phones show them full width either way."
			),
		textDirection: z
			.enum(TEXT_DIRECTION_OPTIONS)
			.nullable()
			.optional()
			.describe(
				"The writing direction of its content: ltr (left to right), or rtl (right to left) for Hebrew, Arabic and Persian. Applies to its emails, its website and the editor."
			),
	})
	.describe(
		"Its look on its website and in its emails: a preset from list_themes and what's changed on top of it. Send only what changes; null takes a choice back to the preset's."
	);

const PresetColorsOutput = z.object({ background: z.string(), text: z.string(), accent: z.string() });
const ColorsOutput = PresetColorsOutput.extend({
	heading: z.string().nullable().describe("Headings. null: the text's color, or the other mode's heading color when it has one"),
});

const ThemeOutput = z.object({
	preset: z.string(),
	name: z.string(),
	customized: z
		.array(z.string())
		.describe(
			"What was changed on top of the preset: lightColors, darkColors, fonts, headingWeight, radius, shadow, spacing, emailAlign or textDirection"
		),
	appearance: z
		.enum(APPEARANCE_OPTIONS)
		.describe("auto: each reader gets the light or dark colors, as their device is set. light or dark: everyone gets that mode's colors"),
	colors: ColorsOutput.describe("The colors of its mode, which its signup form and link previews use: appearance's, else the preset's"),
	lightColors: ColorsOutput.describe("Its colors in light mode, on its website and in its emails"),
	darkColors: ColorsOutput.describe("Its colors in dark mode, on its website and in mail apps that follow it"),
	fonts: z.object({ heading: z.string(), body: z.string() }),
	headingWeight: z.number().int(),
	radius: z.string(),
	shadow: z.string(),
	spacing: z.string(),
	emailAlign: z.string().describe("Where its emails sit on a screen wider than them: left or center"),
	textDirection: z.string().describe("The writing direction of its content: ltr or rtl"),
});

// The body of the newsletter's own emails: welcome, confirmation and lastChance.
const MAX_EMAIL_LENGTH = 100_000;
const EMAIL_BODY_HELP =
	"Merge tags work as in campaigns. rich is an HTML fragment as the dashboard's editor writes it, as update_campaign's format describes, sections aside; markdown is Markdown.";

function emailBodyShape(content) {
	return {
		format: z.enum(EMAIL_FORMATS).optional().describe("With content: rich or markdown, the default"),
		content: z.string().max(MAX_EMAIL_LENGTH).optional().describe(`${content} ${EMAIL_BODY_HELP}`),
		markdown: z.string().max(MAX_EMAIL_LENGTH).optional().describe("Markdown: the same as content with format markdown"),
	};
}

function actionButtonHelp(placeholder) {
	return `It keeps its button, a link to ${placeholder}: <div data-button=""><a href="${placeholder}">Its text</a></div>, or the same <a> in Markdown.`;
}

const EmailOutputShape = {
	subject: z.string(),
	previewText: z.string(),
	format: z.enum(EMAIL_FORMATS).describe("rich, written in the dashboard's editor, or markdown"),
	content: z.string(),
};

// A signup form's own settings, as create_signup_form, update_signup_form and update_newsletter's signupForm take them.
const signupFormDesignShape = {
	name: text(SIGNUP_FORM_LIMITS.name).optional().describe("What the dashboard calls the form, like Blog footer. Readers never see it."),
	display: z
		.enum(SIGNUP_FORM_DISPLAYS)
		.optional()
		.describe("inline, where its code is pasted; popup, over the page; slide-in, in the page's bottom right corner. Popups and slide-ins are cards."),
	trigger: z
		.enum(SIGNUP_FORM_TRIGGERS)
		.optional()
		.describe(
			`When a popup or slide-in opens: delay, after ${SIGNUP_FORM_TRIGGER_RULES.delaySeconds} seconds; scroll, once the reader is halfway down the page; exit, as their pointer leaves the page, or halfway down on phones. Closed, it stays away ${SIGNUP_FORM_TRIGGER_RULES.snoozeDays} days on that browser; after a signup, for good.`
		),
	layout: z
		.enum(SIGNUP_FORM_LAYOUTS)
		.optional()
		.describe("For an inline form: inline, the fields and button alone; card, in a box under a headline and a line of text"),
	headline: text(SIGNUP_FORM_LIMITS.headline)
		.nullable()
		.optional()
		.describe("The card's headline. null: the newsletter's name, as it changes. Empty: no headline."),
	subheadline: text(SIGNUP_FORM_LIMITS.subheadline)
		.nullable()
		.optional()
		.describe("The line under the card's headline. null: the newsletter's description, as it changes. Empty: no line."),
	askFirstName: z.boolean().optional().describe("Asks for a first name above the email, optional for readers. Off by default."),
	buttonText: text(SIGNUP_FORM_LIMITS.buttonText).optional().describe(`Default: ${SIGNUP_FORM_DEFAULTS.buttonText}`),
	placeholder: text(SIGNUP_FORM_LIMITS.placeholder).optional().describe(`Default: ${SIGNUP_FORM_DEFAULTS.placeholder}`),
	tag: tagInput
		.nullable()
		.optional()
		.describe("A tag every contact who signs up with this form gets, lowercase, like blog. null or empty: none."),
};

const SignupFormDesign = z.object({
	name: z.string(),
	display: z.enum(SIGNUP_FORM_DISPLAYS),
	trigger: z.enum(SIGNUP_FORM_TRIGGERS).describe("When it opens, for a popup or slide-in"),
	layout: z.enum(SIGNUP_FORM_LAYOUTS),
	headline: z.string().nullable().describe("The card's headline. null: the newsletter's name. Empty: none."),
	subheadline: z.string().nullable().describe("The line under the card's headline. null: the newsletter's description. Empty: none."),
	askFirstName: z.boolean().describe("Asks for a first name above the email, optional for readers"),
	buttonText: z.string(),
	placeholder: z.string(),
	tag: z.string().nullable().describe("The tag its signups get"),
});

const SignupFormSettings = SignupFormDesign.extend({
	enabled: z.boolean().describe("Whether the newsletter's signup forms take signups"),
	allowedDomains: z.array(z.string()).describe("Empty: any site. With sites listed, only the script form takes signups"),
});

const SIGNUP_FORMS_FIELDS = { _id: 1, name: 1, description: 1, theme: 1, createdAt: 1, signupForm: 1, signupForms: 1 };
const newsletterIdInput = z.string().trim().min(1).max(100).describe("The newsletter's ID or slug");
const formIdInput = z.string().trim().min(1).max(100).describe("The form's ID, from list_signup_forms");

const SignupFormItem = SignupFormDesign.extend({
	id: z.string(),
	first: z.boolean().describe("The newsletter's first form, whose ID is the newsletter's. It can't be deleted."),
	createdAt: dateOutput,
});

const SignupFormWithCode = SignupFormItem.extend({
	enabled: z.boolean().describe("Whether the newsletter's signup forms take signups"),
	allowedDomains: z.array(z.string()).describe("Empty: any site. With sites listed, only the script form takes signups"),
	frameUrl: z.string().describe("The form on its own, as the script frames it"),
	endpoint: z
		.string()
		.describe("Where the form posts: email, first_name when the form asks for it, and the hidden website field left empty"),
	script: z.string().describe("The script tag to paste: where an inline form goes, or anywhere on the page for a popup or slide-in"),
	html: z
		.string()
		.nullable()
		.describe("The plain HTML form, styled with the newsletter's theme. null while sites are listed and for a popup or slide-in: only the script works then"),
});

function findForm(newsletter, formId) {
	const form = getSignupForm(newsletter, formId);
	if (!form) throw actionError("not_found", "Signup form not found");
	return form;
}

// What a change leaves out stays as it was; null takes the card's text back to the newsletter's.
function mergeFormChanges(current, changes) {
	const defined = Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== undefined));
	return toSignupFormDesign({ ...current, ...defined, tag: defined.tag === undefined ? current.tag : defined.tag || null }, current.name);
}

function toSignupFormItem({ id, isMain, createdAt, ...design }) {
	return { id, first: isMain, ...design, createdAt: toIso(createdAt) };
}

function toSignupFormWithCode(newsletter, form) {
	const appUrl = getAppUrl();
	const paths = getSignupFormPaths(form.id);
	const settings = getSignupForm(newsletter, form.id);
	return {
		...toSignupFormItem(form),
		enabled: settings.enabled,
		allowedDomains: settings.allowedDomains,
		frameUrl: `${appUrl}${paths.frame}`,
		endpoint: `${appUrl}${paths.endpoint}`,
		...getEmbedCode({ appUrl, formId: form.id, settings, theme: newsletter.theme, newsletter }),
	};
}

const RTL_LANGUAGES = LANGUAGES.filter(({ dir }) => dir === "rtl")
	.map(({ code, name }) => `${name} (${code})`)
	.join(", ");

const settingsShape = {
	name: text(100).describe("The newsletter's name, shown in emails and on the archive"),
	slug: z
		.string()
		.trim()
		.toLowerCase()
		.max(40)
		.describe(
			"Lowercase letters, digits and dashes, not a name MailCheap keeps like www, api or mail. On MailCheap Cloud, not an insult or a slug that passes for a brand's account or support team, like paypal-support. The shared from address (<name>@<slug>.<shared domain>) and the website's address on the shared domain follow it."
		),
	imageUrl: text(500).describe("Square logo, 128×128 or larger: an https:// link"),
	fromName: text(100).describe("Name in the From field"),
	fromEmail: email.describe(
		"The shared address, <name>@<slug>.<shared domain>, or an address on a domain added to this account. On the shared address the name before the @ is yours to pick (hello unless changed): lowercase letters, numbers, dots, dashes and underscores, without a word that passes for a mailbox of the domain or an account, billing or support team, like postmaster, billing or support (on MailCheap Cloud, no insult or brand either). A different slug in it is replaced with the newsletter's."
	),
	replyTo: email.describe(
		"Where replies go while the newsletter has no author: an issue's replies go to its author, and the newsletter's own emails' to its default author (list_authors). Empty: replies to the shared address go to the account owner."
	),
	postalAddress: text(500).describe(
		"Printed in the footer of every email. Never set, it's the server's default (MailCheap's address on MailCheap Cloud, none on a self-hosted server); saved empty, there's none and sending waits for one."
	),
	language: z
		.enum(LANGUAGE_CODES)
		.describe(
			`The language of MailCheap's own words in its emails and the pages their links open: the footer, Read online, the byline, the built-in confirmation and last-chance emails, and the unsubscribe, confirm and keep pages. Its own words stay as written. ${RTL_LANGUAGES} run right to left: changing the language sets theme.textDirection to the new language's, unless the same request sends one. New newsletters made in the dashboard start in the browser's language, else English; through the API, English unless set.`
		),
	archiveEnabled: z
		.boolean()
		.describe("A public page for each sent issue, with a signup form. On for new newsletters: the website goes live after the first issue."),
	description: text(1000).describe("One sentence under the name on the archive, 200 characters at most"),
	author: z
		.object({
			bio: text(1000).optional().describe("Kept for older clients: prefer create_author / update_author's bio. Under the author's name on the archive, 160 characters at most"),
			imageUrl: text(500).optional().describe("Kept for older clients: prefer create_author / update_author's imageUrl. Author photo: an https:// link. The newsletter image otherwise."),
		})
		.describe("Legacy archive author bio and photo. Prefer an author's bio, imageUrl and socialLinks (list_authors). The author's name is their name, else fromName."),
	socialLinks: z.array(text(300)).max(20).describe("The publication's https:// links on the website and in email footers, 8 at most. An author's own profiles are on create_author / update_author."),
	analytics: z
		.object({
			googleAnalytics: text(ANALYTICS_INPUT_MAX_LENGTH)
				.optional()
				.describe("Google Analytics 4's measurement ID, like G-XXXXXXXXXX, or the code Google gives to paste. Empty removes it."),
			googleTagManager: text(ANALYTICS_INPUT_MAX_LENGTH)
				.optional()
				.describe(
					"Google Tag Manager's container ID, like GTM-XXXXXXX, or its code. On the shared domain, only Google's own tags in the container run; on the newsletter's own domain (set_website_domain), all of them."
				),
			metaPixel: text(ANALYTICS_INPUT_MAX_LENGTH)
				.optional()
				.describe("The Meta pixel's ID, the digits under its name in Meta Events Manager, or its code."),
		})
		.describe(
			"Analytics tools on the newsletter's website: each loads on every page of it, never in emails, and hears of each signup there (sign_up for Google Analytics and in Tag Manager's data layer, CompleteRegistration for the Meta pixel). Pasted code keeps only its ID."
		),
	customCode: text(CUSTOM_CODE_MAX_LENGTH).describe(
		"HTML for the head of every page of the newsletter's website, like another tool's code: <script>, <style>, <link> and <noscript> tags, with https:// addresses. It runs on the newsletter's own domain only (set_website_domain), never on its address on the shared domain, which other newsletters share. Code that wouldn't work is refused with the line to fix: a tag that isn't closed, text outside a tag, a JavaScript error, a meta tag, an event handler attribute, or Google Analytics, Tag Manager or Meta pixel code, which goes in analytics. Empty removes it."
	),
	texts: z
		.object(
			Object.fromEntries(
				READER_TEXT_KEYS.map((key) => [
					key,
					text(READER_TEXT_LIMITS[key]).nullable().optional().describe(`Default: ${READER_TEXT_DEFAULTS[key]}`),
				])
			)
		)
		.describe(READER_TEXTS_HELP),
	websiteFirstName: z
		.enum(WEBSITE_FIRST_NAME_CHOICES)
		.describe(
			"Whether the signup forms on the newsletter's website ask for a first name above the email, which {{first_name}} prints in emails: off, the default; optional, readers can leave it empty; or required. A signup form for another site has its own askFirstName."
		),
	requireConfirmation: z
		.boolean()
		.describe(
			"Confirmed opt-in: new signups get an email with a button and only join once they click it. On for new newsletters. New subscribers get the confirmation email or the welcome email: turning it on while the welcome email is on needs welcome.enabled false in the same request."
		),
	cleanup: z
		.object({
			enabled: z.boolean().optional().describe("On for new newsletters. Always on MailCheap Cloud, where false changes nothing."),
			issues: z.number().nullable().optional().describe("Ignored issues in a row before the last-chance email, 2 to 100. Default 6."),
			days: z.number().nullable().optional().describe("Days without an open, click or signup, 30 to 3650. Default 180."),
		})
		.describe(
			`List cleanup at each send: contacts who ignored several issues, or never opened one after ${NEVER_ENGAGED.issues} issues over ${NEVER_ENGAGED.days} days, get a last-chance email instead (lastChance), and become dormant if they don't answer`
		),
	welcome: z
		.object({
			enabled: z.boolean().optional(),
			subject: text(200).optional(),
			previewText: text(300).optional(),
			...emailBodyShape("The email's body."),
		})
		.describe(
			"Email sent to each new subscriber, while signups don't need confirming: turning it on while requireConfirmation is on needs requireConfirmation false in the same request. MailCheap's content check reads it when it's saved: see welcome.review in the answer."
		),
	confirmation: z
		.object({
			subject: text(200).optional(),
			previewText: text(300).optional(),
			...emailBodyShape(`The email's body. ${actionButtonHelp(CONFIRM_URL_PLACEHOLDER)}`),
		})
		.describe(
			"The confirmation email for confirmed opt-in. Sent back unchanged, the built-in one stays built-in and follows the name and description. MailCheap's content check reads your own when it's saved: see confirmation.review in the answer."
		),
	lastChance: z
		.object({
			subject: text(200).optional(),
			previewText: text(300).optional(),
			...emailBodyShape(`The email's body. ${actionButtonHelp(KEEP_URL_PLACEHOLDER)}`),
		})
		.describe(
			"The list cleanup's last-chance email, which contacts who stopped opening get instead of an issue: a click on its button keeps them. Write your own to say it in your words or your readers' language. Sent back unchanged, the built-in one stays built-in and follows the name. MailCheap's content check reads your own when it's saved: see lastChance.review in the answer."
		),
	signupForm: z
		.object({
			enabled: z.boolean().optional().describe("Off for new newsletters. Turns every signup form of the newsletter on or off."),
			...signupFormDesignShape,
			allowedDomains: z
				.array(text(253))
				.max(SIGNUP_FORM_LIMITS.domains)
				.optional()
				.describe(
					"Sites where browsers show the newsletter's signup forms, like example.com, which covers its subdomains. Empty: any site. With sites listed, only the script takes signups: the plain HTML form can't prove which site it's on."
				),
		})
		.describe(
			"The switch and sites of the newsletter's signup forms for its own sites, and the settings of its first form, whose ID is the newsletter's. update_signup_form changes any form; get_signup_form gives the code to paste."
		),
	theme: ThemeInput,
	notifications: z
		.object({
			summary: z
				.enum(SUMMARY_FREQUENCIES)
				.optional()
				.describe(
					`How often the account owner gets an email of the newsletter's numbers: weekly, every Monday at ${SUMMARY_HOUR} AM in their time zone, the default; daily, every morning with the day before, skipping days with no news; or off. On MailCheap Cloud, with a paid plan. preview_summary_email shows it.`
				),
		})
		.describe("What MailCheap emails the account owner about this newsletter, each newsletter on its own. Send only what changes."),
};

const WebsiteDomainSchema = z.object({
	host: z.string(),
	live: z.boolean().describe("The website and the links in the newsletter's next emails are on this host"),
	pointed: z.boolean().describe("Its CNAME points at MailCheap, as last checked"),
	status: z.string().describe("In words: Waiting for DNS, Live, Not pointing at MailCheap"),
	setup: DnsStepsSchema.describe(
		"The DNS records to add where the domain's DNS is managed, step by step: a CNAME to MailCheap, a TXT record that proves it's yours, and Vercel's own TXT record when the domain is used on Vercel. Once it's live, only the CNAME stays."
	),
	checkedAt: dateOutput,
});

const SignupEmailReview = z
	.object({
		status: z.enum(["in_review", "rejected"]),
		note: z.string().nullable().describe("MailCheap's message when it rejected it"),
	})
	.nullable();
const REVIEW_HELP =
	`MailCheap's content check holds an email that looks clearly harmful: in_review while a person checks it, typically replying within ${REVIEW_REPLY_HOURS} hours, rejected when it can't be sent. Changing it has it checked again. null: it goes out.`;

const SenderReviewSchema = z
	.object({
		status: z.enum(["in_review", "questions", "rejected"]),
		questions: z.array(z.string()).describe("What MailCheap asks while status is questions: answer_review_questions answers them"),
		note: z.string().nullable().describe("MailCheap's message when it rejected it"),
	})
	.nullable()
	.describe(
		`MailCheap looks at who sends a newsletter before its first issues go out, as one is sent or scheduled: in_review while a person does, typically replying within ${REVIEW_REPLY_HOURS} hours, questions when it asks the sender a few, rejected when it can't send for now. Meanwhile its issues wait, paused with pauseCode sender_review, a scheduled one keeping its time and pausing then if it still waits; welcome and confirmation emails go on for people who sign up on its forms, and wait for contacts added through the API, MCP or by hand. Once it's approved, the signup emails that waited go out, the latest issue held goes out unless discarded with delete_campaign, and older ones go back to drafts (or stay paused, if they had started going out). null: nothing waits.`
	);

const NewsletterSchema = z.object({
	id: z.string(),
	name: z.string(),
	slug: z.string(),
	imageUrl: z.string(),
	fromName: z.string(),
	fromEmail: z.string(),
	replyTo: z.string(),
	postalAddress: z.string().describe("What its emails print: its own address, else the server's default"),
	language: z.enum(LANGUAGE_CODES),
	sharedAddress: z.string().nullable().describe("The newsletter's shared from address, or the one it would get, when the server has a shared domain"),
	archiveEnabled: z.boolean(),
	archiveUrl: z.string().nullable().describe("The website's address while it's on. It goes live after the first issue."),
	websiteDomain: WebsiteDomainSchema.nullable().describe(
		"The newsletter's own domain for its website and the links in its emails, being set up or live (set_website_domain). null without one, or on a server that doesn't put websites on customers' domains."
	),
	description: z.string(),
	senderReview: SenderReviewSchema,
	author: z.object({ bio: z.string(), imageUrl: z.string() }),
	socialLinks: z.array(z.string()),
	analytics: z
		.object({ googleAnalytics: z.string(), googleTagManager: z.string(), metaPixel: z.string() })
		.describe("The IDs of the analytics tools its website loads, empty for a tool it doesn't"),
	customCode: z.string().describe("Its own HTML for the head of its website's pages, run on its own domain only"),
	texts: z
		.object(Object.fromEntries(READER_TEXT_KEYS.map((key) => [key, z.string().nullable()])))
		.describe(`Its own texts readers read as they sign up, null where MailCheap's show. ${READER_TEXTS_HELP}`),
	websiteFirstName: z.enum(WEBSITE_FIRST_NAME_CHOICES).describe("Whether the website's signup forms ask for a first name"),
	requireConfirmation: z.boolean(),
	welcome: z.object({
		enabled: z.boolean(),
		...EmailOutputShape,
		paused: z
			.boolean()
			.describe("The account used up this month's emails: no welcome email goes out until the count starts over or the plan grows"),
		review: SignupEmailReview.describe(`${REVIEW_HELP} Meanwhile, new subscribers get no welcome email.`),
	}),
	confirmation: z.object({
		...EmailOutputShape,
		isCustom: z.boolean().describe("False while the built-in confirmation email goes out"),
		review: SignupEmailReview.describe(`${REVIEW_HELP} Meanwhile, new subscribers get the built-in confirmation email.`),
	}),
	lastChance: z.object({
		...EmailOutputShape,
		isCustom: z.boolean().describe("False while the built-in last-chance email goes out"),
		review: SignupEmailReview.describe(`${REVIEW_HELP} Meanwhile, contacts who stopped opening get the built-in last-chance email.`),
	}),
	signupEmails: z
		.object({
			limit: z.number().int().describe("Welcome and confirmation emails it sends in 10 minutes at most"),
			left: z.number().int().describe("How many of those it can send now, counted over the last 10 minutes"),
			confirmationsPerDay: z.number().int().describe("Confirmation emails it sends in 24 hours at most"),
			confirmationsLeft: z
				.number()
				.int()
				.describe("How many of those it can send now, counted over the last 24 hours: there's no reset at midnight"),
			held: z
				.object({
					since: z.string().describe("ISO 8601"),
					reason: z
						.enum(["bounces", "confirmations"])
						.describe("bounces: emails to form signups bounced. confirmations: few people confirmed their subscription."),
					from: z.enum(["api", "form"]).describe("Whose emails: contacts added through the API or MCP, or people who signed up on a form"),
					sent: z.number().int().describe("The last emails counted for bounces, the last people a confirmation email went to for confirmations"),
					bounced: z.number().int().describe("How many of those bounced"),
					confirmed: z.number().int().describe("How many of those people confirmed"),
					provider: z.string().nullable().describe("The inbox provider they went to, like gmail, when only its confirmations were too few"),
					waiting: z.number().int().describe("Signups whose email waits"),
				})
				.nullable()
				.describe(
					`After many welcome and confirmation emails to its form signups bounced, as when a bot types made-up addresses into a form, or after fewer than ${formatPercent(LIMITS.confirmationRates.minRate)} of the last ${formatNumber(LIMITS.confirmationRates.minSent)} or more people its confirmation emails went to confirmed, among contacts added through the API or form signups, overall or at one inbox provider, the next ones wait until a person at MailCheap takes a look, typically within ${REVIEW_REPLY_HOURS} hours. New signups still join. Null when nothing waits.`
				),
		})
		.describe("Its plan's limits on signup emails, which bigger plans raise. Past one, new signups still join, without that email."),
	cleanup: z.object({
		enabled: z.boolean(),
		issues: z.number().int(),
		days: z.number().int(),
		waiting: z.number().int().describe("Got the last-chance email and haven't answered yet"),
		kept: z.number().int().describe("Answered the last-chance email"),
		dormant: z.number().int(),
		noMailServer: z.number().int().describe("Stopped by the list hygiene: their domain can't receive email"),
		spamDomain: z.number().int().describe("Stopped by the list hygiene: their domain is a known spam domain"),
	}),
	signupForm: SignupFormSettings,
	theme: ThemeOutput,
	notifications: z.object({ summary: z.enum(SUMMARY_FREQUENCIES).describe("How often the owner gets its summary email") }),
	timeZone: z
		.string()
		.nullable()
		.describe("The IANA time zone its last issue was scheduled in, which the dashboard schedules the next one in and schedule_campaign takes, or null before"),
	activeContacts: z.number().int(),
	createdAt: dateOutput,
	updatedAt: dateOutput,
});

function toWebsiteDomain(account, newsletter) {
	const setup = getWebsiteDomainSetup(newsletter, { accountId: account._id, cnameTarget: getArchiveCnameTarget() });
	if (!setup) return null;
	return {
		host: setup.host,
		live: setup.isLive,
		pointed: setup.isPointed,
		status: setup.status.label,
		setup: toDnsSteps(setup.steps),
		checkedAt: toIso(setup.checkedAt),
	};
}

async function toNewsletter(account, newsletter, activeContacts) {
	const [[totals], stopped, reviews, senderReview, signupEmails, signupHold] = await Promise.all([
		Contact.aggregate(cleanupTotalsPipeline({ accountId: newsletter.accountId, newsletterId: newsletter._id })),
		countStoppedContacts({ accountId: newsletter.accountId, newsletterId: newsletter._id }),
		getSignupEmailReviewStatuses(newsletter),
		getSenderReviewNotice(account, newsletter),
		readSignupEmailsLeft(account, newsletter),
		findSignupHold(account, newsletter),
	]);
	const { postalAddressCleared, ...settings } = toNewsletterSettings(newsletter);
	return {
		id: String(newsletter._id),
		...settings,
		senderReview: senderReview && {
			status: senderReview.status === "questions" || senderReview.status === "rejected" ? senderReview.status : "in_review",
			questions: senderReview.questions,
			note: senderReview.note,
		},
		postalAddress: getPostalAddress(newsletter, siteExtensions.defaultPostalAddress),
		welcome: {
			enabled: settings.welcome.enabled,
			...toDraftEmail(settings.welcome),
			paused: areWelcomeEmailsPaused(account),
			review: reviews.welcome,
		},
		sharedAddress: getNewsletterSharedAddress(newsletter),
		archiveUrl: newsletter.archiveEnabled ? getArchiveUrls(newsletter).siteIndex : null,
		websiteDomain: toWebsiteDomain(account, newsletter),
		confirmation: {
			...toDraftEmail(getConfirmationContent(newsletter)),
			isCustom: Boolean(getOwnConfirmation(newsletter)),
			review: reviews.confirmation,
		},
		lastChance: {
			...toDraftEmail(getLastChanceContent(newsletter)),
			isCustom: Boolean(getOwnLastChance(newsletter)),
			review: reviews.lastChance,
		},
		signupEmails: { ...signupEmails, held: signupHold && { ...signupHold, since: toIso(signupHold.since) } },
		cleanup: {
			...getCleanupSettings(newsletter, { isAlwaysOn: isCloud() }),
			waiting: totals?.waiting ?? 0,
			kept: totals?.kept ?? 0,
			dormant: totals?.dormant ?? 0,
			...stopped,
		},
		theme: getThemeOutput(newsletter.theme),
		notifications: { summary: getSummaryFrequency(newsletter) },
		timeZone: newsletter.timeZone ?? null,
		activeContacts:
			activeContacts ?? (await Contact.countDocuments({ accountId: newsletter.accountId, newsletterId: newsletter._id, status: "active" })),
		createdAt: toIso(newsletter.createdAt),
		updatedAt: toIso(newsletter.updatedAt),
	};
}

const SLUG_TAKEN = "This slug is already used";

// Slugs are unique across accounts (the index on Newsletter.slug); a newsletter's own slug isn't taken for it.
function isSlugTaken(slug, newsletterId = null) {
	return Newsletter.exists({ slug, ...(newsletterId && { _id: { $ne: newsletterId } }) }).setOptions({ crossAccount: true });
}

// On MailCheap Cloud, what lib/name-rules.js refuses, checked as it changes: a name or slug saved before stays.
function getNameRulesProblem(settings, existing) {
	if (!isCloud()) return null;
	const isNamed = (field) => !existing || settings[field] !== existing[field];
	if ((isNamed("name") && hasInsult(settings.name)) || (isNamed("fromName") && hasInsult(settings.fromName))) return NAME_REFUSED;
	if (isNamed("slug") && isSlugRefused(settings.slug)) return getSlugRefusedMessage(settings.slug);
	return null;
}

// The name before the @ on the shared address, checked as it changes; on MailCheap Cloud, by lib/name-rules.js too.
function getSharedNameProblem(settings, existing) {
	const sharedDomain = getSharedDomain();
	if (!isOnSharedDomain(settings.fromEmail, sharedDomain)) return null;
	const name = getSharedLocalPart(settings.fromEmail, sharedDomain);
	if (name === getSharedLocalPart(existing?.fromEmail, sharedDomain)) return null;
	return getSharedLocalPartProblem(name) ?? (isCloud() && isSenderNameRefused(name) ? `${name}@ isn't available, pick another name` : null);
}

// A slug another newsletter has is refused before it counts.
async function countSlugChange(account, slug) {
	if (await isSlugTaken(slug)) throw actionError("conflict", SLUG_TAKEN);
	if (await isRateLimited({ ...SLUG_CHANGES, key: String(account._id) })) {
		throw actionError("rate_limited", `You can change slugs ${SLUG_CHANGES.limit} times ${formatWindow(SLUG_CHANGES.window)}. Try again later.`);
	}
}

// New subscribers get the confirmation email or the welcome email, never both: a change that turns one on turns the other
// off in the same request, as the dashboard does once its owner has seen the warning. Newsletters saved before the rule
// can have both on; other changes still save, and the welcome email doesn't go out (lib/sending-rules.js).
function getSignupEmailsProblem(changes, settings) {
	if (!settings.requireConfirmation || !settings.welcome.enabled) return null;
	if (changes.welcome?.enabled === true) {
		return "Double opt-in is on, and new subscribers get the confirmation email instead of the welcome email. Send requireConfirmation: false with welcome.enabled: true to switch to the welcome email.";
	}
	if (changes.requireConfirmation === true) {
		return "The welcome email is on. With double opt-in, new subscribers get the confirmation email instead: send welcome.enabled: false with requireConfirmation: true to switch.";
	}
	return null;
}

// The newsletter's own emails as they're stored: content in its format, or the older markdown.
function readEmailChanges(changes) {
	const read = {};
	for (const name of ["welcome", "confirmation", "lastChance"]) {
		if (!changes[name]) continue;
		const { format, content, markdown, ...fields } = changes[name];
		if (format !== undefined && content === undefined) throw actionError("validation_failed", `${name}.format: send content with it`);
		const body = content !== undefined ? { format: format ?? "markdown", content } : markdown !== undefined ? { format: "markdown", content: markdown } : null;
		read[name] = { ...fields, ...(body && toStoredBody(body)) };
	}
	return { ...changes, ...read };
}

// The same checks as the settings form: the shared address follows the slug, and a from address is the
// shared one or on a domain the account added.
async function saveNewsletter({ account, existing, changes: input }) {
	const changes = readEmailChanges(input);
	const merged = mergeNewsletterSettings(toNewsletterSettings(existing), changes);
	const address = "postalAddress" in changes ? toPostalAddressFields(changes.postalAddress, siteExtensions.defaultPostalAddress) : {};
	const settings = applySharedAddress({ ...merged, ...address }, getSharedDomain());
	const problem =
		getNewsletterProblem(settings) ??
		getNameRulesProblem(settings, existing) ??
		getSharedNameProblem(settings, existing) ??
		getSignupEmailsProblem(changes, settings);
	if (problem) throw actionError("validation_failed", problem);
	// Checked as it changes, so code saved before a check existed never holds up the other settings.
	const isCodeChanged = changes.customCode !== undefined && changes.customCode !== (existing?.customCode ?? "");
	const codeProblem = isCodeChanged && getCustomCodeProblem(changes.customCode);
	if (codeProblem) throw actionError("validation_failed", codeProblem);
	const fromProblem = getFromEmailSaveProblem({ ...settings, domains: await findAccountDomains(account._id) });
	if (fromProblem) throw actionError("sender_not_allowed", fromProblem);
	if (existing && settings.slug !== existing.slug) await countSlugChange(account, settings.slug);

	// On MailCheap Cloud the list cleanup is always on: its owner picks the numbers.
	const document = toNewsletterDocument(isCloud() ? { ...settings, cleanup: { ...settings.cleanup, enabled: true } } : settings);
	// A preset picked does the get-started panel's design step (lib/get-started.js), even MailCheap's as it was.
	const themeChosenAt = changes.theme?.preset ? new Date() : null;
	let id = existing?._id;
	try {
		if (existing) {
			const update = { ...document, ...(themeChosenAt && { "getStarted.themeChosenAt": themeChosenAt }) };
			const { matchedCount } = await Newsletter.updateOne(scoped(account, { _id: id }), { $set: update }, { runValidators: true });
			if (!matchedCount) throw actionError("not_found", "Newsletter not found");
		} else {
			if ((await Newsletter.countDocuments(scoped(account))) >= MAX_NEWSLETTERS_PER_ACCOUNT) {
				throw actionError("conflict", NEWSLETTER_LIMIT_MESSAGE);
			}
			id = (await Newsletter.create({ ...document, accountId: account._id, ...(themeChosenAt && { getStarted: { themeChosenAt } }) }))._id;
		}
	} catch (error) {
		if (error?.code === 11000) throw actionError("conflict", SLUG_TAKEN);
		throw error;
	}

	await syncSharedSender({ account, newsletter: await Newsletter.findOne(scoped(account, { _id: id })).lean() });
	await reviewSignupEmails({ account, newsletterId: id });
	revalidateArchive();
	return toNewsletter(account, await Newsletter.findOne(scoped(account, { _id: id })).lean());
}

export const newsletterActions = [
	defineAction({
		name: "list_newsletters",
		role: "admin",
		tryWithoutPlan: true,
		title: "List newsletters",
		group: GROUP,
		description: `Lists the account's newsletters, ${MAX_NEWSLETTERS_PER_ACCOUNT} at most, first created first, with their settings and active contacts. Actions that take a newsletter use the first one when it's left out.`,
		http: { method: "GET", path: "/newsletters" },
		readOnly: true,
		output: z.object({ newsletters: z.array(NewsletterSchema) }),
		handler: async ({ account }) => {
			const newsletters = await listNewslettersWithActiveCounts(account);
			return { newsletters: await Promise.all(newsletters.map((newsletter) => toNewsletter(account, newsletter, newsletter.activeCount))) };
		},
	}),
	defineAction({
		name: "get_newsletter",
		role: "admin",
		tryWithoutPlan: true,
		title: "Get a newsletter",
		group: GROUP,
		description:
			"Gets a newsletter's settings: sender, postal address, welcome, confirmation and last-chance emails, list cleanup, archive and its analytics, signup texts, theme and notifications, and what's left of its signup email limits.",
		http: { method: "GET", path: "/newsletters/{id}" },
		readOnly: true,
		input: z.object({ id: z.string().trim().min(1).max(100).describe("The newsletter's ID or slug") }),
		output: NewsletterSchema,
		handler: async ({ account, input }) => toNewsletter(account, await findNewsletter(account, input.id)),
	}),
	defineAction({
		name: "create_newsletter",
		tryWithoutPlan: true,
		title: "Create a newsletter",
		group: GROUP,
		description:
			`Creates a newsletter. An account has up to ${MAX_NEWSLETTERS_PER_ACCOUNT}, sharing its plan's emails and subscribers; one more answers conflict. Without a fromEmail it sends from the shared address hello@<slug>.<shared domain>, which MailCheap sets up in a few minutes. List cleanup is on unless cleanup.enabled is false, and always on MailCheap Cloud. Without a postalAddress, its emails print the server's default if it has one: MailCheap's address on MailCheap Cloud.`,
		http: { method: "POST", path: "/newsletters", status: 201 },
		additive: true,
		example: { name: "Field notes", postalAddress: "Field Notes Ltd, 1 Main St, Paris, France" },
		input: z.object({
			...Object.fromEntries(Object.entries(settingsShape).map(([key, schema]) => [key, schema.optional()])),
			name: settingsShape.name.min(1),
			slug: settingsShape.slug
				.optional()
				.describe("Lowercase letters, digits and dashes. Default: made from the name, numbered when another newsletter has it."),
		}),
		output: NewsletterSchema,
		handler: async ({ account, input }) =>
			saveNewsletter({ account, existing: null, changes: { ...input, slug: input.slug || (await findFreeSlug(input.name)) } }),
	}),
	defineAction({
		name: "update_newsletter",
		role: "admin",
		tryWithoutPlan: true,
		title: "Update a newsletter",
		group: GROUP,
		description: `Changes a newsletter's settings. Send only the fields to change; nested groups (welcome, confirmation, lastChance, cleanup, author, analytics, texts) keep the fields you leave out. An account changes slugs ${SLUG_CHANGES.limit} times ${formatWindow(SLUG_CHANGES.window)} at most: one more answers rate_limited.`,
		http: { method: "PATCH", path: "/newsletters/{id}" },
		idempotent: true,
		openWorld: true,
		example: { replyTo: "jane@example.com", requireConfirmation: true },
		input: z.object({
			id: z.string().trim().min(1).max(100).describe("The newsletter's ID or slug"),
			...Object.fromEntries(Object.entries(settingsShape).map(([key, schema]) => [key, schema.optional()])),
		}),
		output: NewsletterSchema,
		handler: async ({ account, input: { id, ...changes } }) => {
			// The summary email goes to the account's owner, who picks how often.
			if (getTeamAccess(account) && changes.notifications) throw actionError("forbidden", "Only the account's owner can change the newsletter's notifications");
			return saveNewsletter({ account, existing: await findNewsletter(account, id), changes });
		},
	}),
	defineAction({
		name: "answer_review_questions",
		tryWithoutPlan: true,
		title: "Answer a newsletter's review questions",
		group: GROUP,
		description:
			`Answers the questions MailCheap asked about a newsletter in review (senderReview.questions on get_newsletter), one answer per question, in the same order. A person at MailCheap reads them, typically replying within ${REVIEW_REPLY_HOURS} hours, while its issues wait. Answer with what's true of how the list was built: the answers are the sender's own words, and MailCheap decides with them. A newsletter with no questions waiting answers conflict.`,
		http: { method: "POST", path: "/newsletters/{id}/review-answers" },
		// Each call reads the answers again and alerts the admins, and an owner answers once a round of questions.
		rateLimit: { limit: 5, window: "1 h" },
		limitDashboard: true,
		example: { answers: ["They signed up on our website's form over the last two years, and we moved them from Mailchimp."] },
		input: z.object({
			id: z.string().trim().min(1).max(100).describe("The newsletter's ID or slug"),
			answers: z
				.array(z.string().trim().min(1).max(1000))
				.min(1)
				.max(MAX_REVIEW_QUESTIONS)
				.describe("One answer per question, in the order of senderReview.questions"),
		}),
		output: NewsletterSchema,
		handler: async ({ account, input }) => {
			const newsletter = await findNewsletter(account, input.id);
			const result = await answerSenderQuestions({ account, newsletter, answers: input.answers });
			if (result.error) throw actionError("conflict", result.error);
			return toNewsletter(account, await findNewsletter(account, input.id));
		},
	}),
	defineAction({
		name: "list_themes",
		role: "member",
		tryWithoutPlan: true,
		title: "List themes",
		group: GROUP,
		description:
			"Lists the theme presets a newsletter can take, with their light and dark colors, fonts and choices, and the options to change them with: who gets which colors, fonts, heading weights, radius, shadow, spacing and where emails sit. update_newsletter's theme sets them.",
		http: { method: "GET", path: "/themes" },
		readOnly: true,
		output: z.object({
			presets: z.array(
				z.object({
					id: z.string(),
					name: z.string(),
					mode: z
						.enum(THEME_MODES)
						.describe("The mode it's made for, whose colors its signup form and link previews use while the appearance is auto"),
					colors: PresetColorsOutput.describe("The colors of that mode"),
					lightColors: PresetColorsOutput,
					darkColors: PresetColorsOutput,
					fonts: z.object({ heading: z.string(), body: z.string() }),
					headingWeight: z.number().int(),
					radius: z.string(),
					shadow: z.string(),
					spacing: z.string(),
					emailAlign: z.string(),
					textDirection: z.string(),
				})
			),
			fonts: z.array(
				z.object({
					id: z.string(),
					name: z.string(),
					category: z.enum(["sans", "serif", "mono"]),
					weights: z.array(z.number().int()).describe("The lightest and boldest weights it has"),
				})
			),
			appearance: z.array(z.string()).describe("Who gets which colors: each reader the mode their device uses, or everyone one mode"),
			headingWeights: z.array(z.number().int()),
			radius: z.array(z.string()),
			shadow: z.array(z.string()),
			spacing: z.array(z.string()),
			emailAlign: z.array(z.string()),
			textDirection: z.array(z.string()),
		}),
		handler: async () => ({
			presets: THEME_PRESETS.map(({ tracking, ...preset }) => {
				const mode = getPresetMode(preset);
				return { ...preset, mode, colors: preset[COLOR_GROUPS[mode]] };
			}),
			fonts: THEME_FONTS.map(({ id, name, category, weights }) => ({ id, name, category, weights })),
			appearance: APPEARANCE_OPTIONS,
			headingWeights: HEADING_WEIGHTS,
			radius: RADIUS_OPTIONS,
			shadow: SHADOW_OPTIONS,
			spacing: SPACING_OPTIONS,
			emailAlign: EMAIL_ALIGN_OPTIONS,
			textDirection: TEXT_DIRECTION_OPTIONS,
		}),
	}),
	defineAction({
		name: "list_signup_forms",
		role: "admin",
		tryWithoutPlan: true,
		title: "List signup forms",
		group: GROUP,
		description:
			"Lists a newsletter's signup forms for its own sites, its first one first, with the switch and the sites they all follow. Its first form's ID is the newsletter's: code pasted before it had several keeps working. get_signup_form gives a form's code.",
		http: { method: "GET", path: "/newsletters/{id}/signup-forms" },
		readOnly: true,
		input: z.object({ id: newsletterIdInput }),
		output: z.object({
			enabled: z.boolean().describe("Whether they take signups: update_newsletter's signupForm.enabled"),
			allowedDomains: z.array(z.string()).describe("Where they work. Empty: any site"),
			forms: z.array(SignupFormItem),
		}),
		handler: async ({ account, input }) => {
			const newsletter = await findNewsletter(account, input.id, SIGNUP_FORMS_FIELDS);
			const { enabled, allowedDomains } = toNewsletterSettings(newsletter).signupForm;
			return { enabled, allowedDomains, forms: getSignupForms(newsletter).map(toSignupFormItem) };
		},
	}),
	defineAction({
		name: "get_signup_form",
		role: "admin",
		tryWithoutPlan: true,
		title: "Get a signup form",
		group: GROUP,
		description:
			"Gets a signup form for a newsletter's own site: its settings and the code to paste there. script adds it in the newsletter's theme, in a frame: an inline form right after its own tag, in a frame that fits its content (in React, Next.js, Vue or Svelte, where a script tag in a component doesn't stay where it sits, frame frameUrl instead and set its height from the { type: \"mailcheap:height\", height } messages it posts); a popup or slide-in over the page, once its trigger fires, from a tag anywhere on it. html is a plain inline form that works without JavaScript and lands on a page that says what happened, null while sites are listed and for a popup or slide-in. Both post to endpoint, which takes an email from a browser on any site (CORS, JSON or form fields) while the forms are on and follows the newsletter's confirmed opt-in and welcome email; from your own code, use add_contact with a signups-only key instead. update_newsletter's signupForm turns the forms on and sets their sites; update_signup_form changes a form.",
		http: { method: "GET", path: "/newsletters/{id}/signup-form" },
		readOnly: true,
		input: z.object({
			id: newsletterIdInput,
			form: z.string().trim().max(100).optional().describe("The form's ID, from list_signup_forms. Default: the newsletter's first form."),
		}),
		output: SignupFormWithCode,
		handler: async ({ account, input }) => {
			const newsletter = await findNewsletter(account, input.id, SIGNUP_FORMS_FIELDS);
			return toSignupFormWithCode(newsletter, findForm(newsletter, input.form ?? String(newsletter._id)));
		},
	}),
	defineAction({
		name: "create_signup_form",
		role: "admin",
		tryWithoutPlan: true,
		title: "Create a signup form",
		group: GROUP,
		description: `Adds a signup form to a newsletter, for another place on its sites, like a popup on the blog or a form for a guide, each with its own text and tag. Its signups join the same list. Up to ${SIGNUP_FORM_LIMITS.forms} forms. It takes signups while the newsletter's forms are on (update_newsletter's signupForm.enabled). The answer has the code to paste.`,
		http: { method: "POST", path: "/newsletters/{id}/signup-forms" },
		additive: true,
		example: { name: "Blog popup", display: "popup", trigger: "scroll", tag: "blog" },
		input: z.object({ id: newsletterIdInput, ...signupFormDesignShape }),
		output: SignupFormWithCode,
		handler: async ({ account, input }) => {
			const { id, ...changes } = input;
			const newsletter = await findNewsletter(account, id, SIGNUP_FORMS_FIELDS);
			const count = getSignupForms(newsletter).length;
			if (count >= SIGNUP_FORM_LIMITS.forms) throw actionError("conflict", `A newsletter has ${SIGNUP_FORM_LIMITS.forms} signup forms at most`);
			const form = toSignupFormDocument(mergeFormChanges(toSignupFormDesign({ name: `Form ${count + 1}` }), changes));
			const problem = getSignupFormDesignProblem(form);
			if (problem) throw actionError("validation_failed", problem);
			const _id = new mongoose.Types.ObjectId();
			const { matchedCount } = await Newsletter.updateOne(
				scoped(account, { _id: newsletter._id, [`signupForms.${SIGNUP_FORM_LIMITS.forms - 2}`]: { $exists: false } }),
				{ $push: { signupForms: { _id, ...form, createdAt: new Date() } } }
			);
			if (!matchedCount) throw actionError("conflict", `A newsletter has ${SIGNUP_FORM_LIMITS.forms} signup forms at most`);
			const saved = await Newsletter.findOne(scoped(account, { _id: newsletter._id })).select(SIGNUP_FORMS_FIELDS).lean();
			return toSignupFormWithCode(saved, findForm(saved, String(_id)));
		},
	}),
	defineAction({
		name: "update_signup_form",
		role: "admin",
		tryWithoutPlan: true,
		title: "Update a signup form",
		group: GROUP,
		description:
			"Changes a signup form's name, where and when it shows, its text and its tag. Send only what changes. What the script shows on sites follows at once; a pasted HTML form needs its new code. The switch and the sites are update_newsletter's signupForm, for all of a newsletter's forms.",
		http: { method: "PATCH", path: "/newsletters/{id}/signup-forms/{form}" },
		idempotent: true,
		openWorld: true,
		example: { display: "slide-in", trigger: "delay" },
		input: z.object({ id: newsletterIdInput, form: formIdInput, ...signupFormDesignShape }),
		output: SignupFormWithCode,
		handler: async ({ account, input }) => {
			const { id, form: formId, ...changes } = input;
			const newsletter = await findNewsletter(account, id, SIGNUP_FORMS_FIELDS);
			const current = findForm(newsletter, formId);
			const form = toSignupFormDocument(mergeFormChanges(current, changes));
			const problem = getSignupFormDesignProblem(form);
			if (problem) throw actionError("validation_failed", problem);
			const prefix = current.isMain ? "signupForm." : "signupForms.$.";
			const filter = current.isMain ? { _id: newsletter._id } : { _id: newsletter._id, "signupForms._id": current.id };
			const set = Object.fromEntries(Object.entries(form).map(([key, value]) => [`${prefix}${key}`, value]));
			const { matchedCount } = await Newsletter.updateOne(scoped(account, filter), { $set: set });
			if (!matchedCount) throw actionError("not_found", "Signup form not found");
			const saved = await Newsletter.findOne(scoped(account, { _id: newsletter._id })).select(SIGNUP_FORMS_FIELDS).lean();
			return toSignupFormWithCode(saved, findForm(saved, current.id));
		},
	}),
	defineAction({
		name: "delete_signup_form",
		role: "admin",
		tryWithoutPlan: true,
		title: "Delete a signup form",
		group: GROUP,
		description:
			"Deletes one of a newsletter's signup forms: where its code is pasted, it says signups are closed. The contacts who signed up with it stay, with its tag. A newsletter's first form, whose ID is the newsletter's, stays: turn the forms off with update_newsletter's signupForm.enabled instead.",
		http: { method: "DELETE", path: "/newsletters/{id}/signup-forms/{form}" },
		destructive: true,
		idempotent: true,
		openWorld: true,
		input: z.object({ id: newsletterIdInput, form: formIdInput }),
		output: z.object({ id: z.string(), deleted: z.literal(true) }),
		handler: async ({ account, input }) => {
			const newsletter = await findNewsletter(account, input.id, SIGNUP_FORMS_FIELDS);
			const form = findForm(newsletter, input.form);
			if (form.isMain) throw actionError("conflict", "A newsletter's first signup form stays. Turn the forms off instead.");
			const { modifiedCount } = await Newsletter.updateOne(scoped(account, { _id: newsletter._id }), { $pull: { signupForms: { _id: form.id } } });
			if (!modifiedCount) throw actionError("not_found", "Signup form not found");
			return { id: form.id, deleted: true };
		},
	}),
	defineAction({
		name: "check_newsletter_slug",
		role: "admin",
		tryWithoutPlan: true,
		title: "Check a slug",
		group: GROUP,
		description: `Says whether a newsletter can take a slug: available, or taken by another newsletter, reserved by MailCheap (on MailCheap Cloud, an insult or a slug that passes for a brand's support team too, like paypal-support) or invalid, with the message saving it would answer. Checking doesn't count toward the ${SLUG_CHANGES.limit} slug changes ${formatWindow(SLUG_CHANGES.window)}.`,
		http: { method: "GET", path: "/newsletters/slugs/{slug}" },
		readOnly: true,
		rateLimit: { limit: 300, window: "1 h" },
		limitDashboard: true,
		example: { slug: "field-notes" },
		input: z.object({
			slug: z.string().trim().toLowerCase().max(100).describe("The slug to check"),
			id: z.string().trim().max(100).optional().describe("The newsletter that would take it, by ID or slug: its own slug is available to it"),
		}),
		output: z.object({
			slug: z.string(),
			available: z.boolean(),
			reason: z.enum(["taken", "reserved", "invalid"]).nullable().describe("Why it isn't available"),
			message: z.string().nullable(),
		}),
		handler: async ({ account, input }) => {
			const newsletter = input.id ? await findNewsletter(account, input.id, { _id: 1 }) : null;
			const refused = isCloud() && isSlugRefused(input.slug) ? { reason: "reserved", message: getSlugRefusedMessage(input.slug) } : null;
			const problem =
				getSlugFormatProblem(input.slug) ??
				refused ??
				((await isSlugTaken(input.slug, newsletter?._id)) ? { reason: "taken", message: SLUG_TAKEN } : null);
			return { slug: input.slug, available: !problem, reason: problem?.reason ?? null, message: problem?.message ?? null };
		},
	}),
	defineAction({
		name: "send_welcome_test_email",
		role: "admin",
		title: "Send a test of the welcome email",
		group: GROUP,
		description: `Sends the saved welcome email, switched on or not, subject prefixed with [Test], to to's addresses, or to the default ones: those saved with saveAsDefault, else the account owner's, or a team member's own. With a plan, each counts toward the plan's emails. With contact, it reads as that contact would get it. ${TEST_RECIPIENTS_RULES}`,
		http: { method: "POST", path: "/newsletters/{id}/welcome-test" },
		openWorld: true,
		requiresPlan: false,
		rateLimit: { limit: 20, window: "1 h" },
		input: z.object({
			id: z.string().trim().min(1).max(100).describe("The newsletter's ID or slug"),
			...testInputs,
			contact: z
				.string()
				.trim()
				.min(1)
				.max(320)
				.optional()
				.describe(
					`A contact of the newsletter, by ID or email address, the test reads as. It doesn't get the test. Default: each address as the newsletter's contact it is, or as a sample reader called ${SAMPLE_FIRST_NAME}.`
				),
		}),
		output: testOutput,
		handler: async ({ account, user, input }) => {
			assertSendingEnabled();
			const newsletter = await findNewsletter(account, input.id, { _id: 1 });
			const contact = input.contact ? await findNewsletterContact(account, newsletter._id, input.contact) : null;
			if (input.contact && !contact) throw actionError("not_found", "Contact not found");
			return sendToTestRecipients({ account, user, newsletterId: newsletter._id, input }, (to) =>
				sendWelcomeTestEmail({ accountId: account._id, newsletterId: newsletter._id, to, contact })
			);
		},
	}),
	defineAction({
		name: "set_website_domain",
		role: "admin",
		title: "Set the website's domain",
		group: GROUP,
		description:
			"Puts a newsletter's website, and the tracked and unsubscribe links in its next emails, on a subdomain of your own, like news.example.com. The answer lists the DNS records to add: a CNAME that points the subdomain at MailCheap, a TXT record that proves it's yours, and Vercel's own TXT record when the domain is used on Vercel. It goes live once check_website_domain finds them, and right away when they're already in. A newsletter has one domain at a time: remove a live one first.",
		http: { method: "POST", path: "/newsletters/{id}/website-domain" },
		idempotent: true,
		openWorld: true,
		rateLimit: { limit: 10, window: "1 h" },
		example: { host: "news.example.com" },
		input: z.object({
			id: z.string().trim().min(1).max(100).describe("The newsletter's ID or slug"),
			host: z.string().trim().max(253).describe("A subdomain of a domain you manage, like news.example.com. A link works too."),
		}),
		output: WebsiteDomainSchema,
		handler: async ({ account, input }) => {
			const newsletter = await setWebsiteDomain({ account, newsletter: await findNewsletter(account, input.id), host: input.host });
			return toWebsiteDomain(account, newsletter);
		},
	}),
	defineAction({
		name: "check_website_domain",
		role: "admin",
		title: "Check the website's domain",
		group: GROUP,
		description:
			"Looks up the DNS records of a newsletter's website domain again. One being set up goes live once they're all in: the website and the links in its next emails move there, and its address on the shared domain keeps working. For a live one, says whether its CNAME still points at MailCheap.",
		http: { method: "POST", path: "/newsletters/{id}/website-domain/check" },
		additive: true,
		idempotent: true,
		openWorld: true,
		rateLimit: { limit: 60, window: "1 h" },
		input: z.object({ id: z.string().trim().min(1).max(100).describe("The newsletter's ID or slug") }),
		output: WebsiteDomainSchema,
		handler: async ({ account, input }) => {
			const newsletter = await checkWebsiteDomain({ account, newsletter: await findNewsletter(account, input.id) });
			return toWebsiteDomain(account, newsletter);
		},
	}),
	defineAction({
		name: "remove_website_domain",
		role: "admin",
		tryWithoutPlan: true,
		title: "Remove the website's domain",
		group: GROUP,
		description:
			"Takes a newsletter's website off its own domain: the website and the links in its next emails go back to its address on the shared domain. Links in the emails already sent on the domain keep working while it points at MailCheap.",
		http: { method: "DELETE", path: "/newsletters/{id}/website-domain" },
		destructive: true,
		idempotent: true,
		openWorld: true,
		input: z.object({ id: z.string().trim().min(1).max(100).describe("The newsletter's ID or slug") }),
		output: z.object({ removed: z.string().describe("The host the website was on") }),
		handler: async ({ account, input }) => removeWebsiteDomain({ account, newsletter: await findNewsletter(account, input.id) }),
	}),
];
