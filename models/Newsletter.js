import mongoose from "mongoose";
import { accountScoped } from "../lib/account-scope.js";
import { contentReviewSchema } from "../lib/content-review-schema.js";
import { READER_TEXT_KEYS } from "../lib/reader-texts.js";
import { SENDER_REVIEW_STATUSES } from "../lib/sender-review-codes.js";
import { SUMMARY_FREQUENCIES } from "../lib/summary.js";
import { WEBSITE_FIRST_NAME_CHOICES } from "../lib/website-signup.js";

// The review of who sends it (lib/sender-review.js): where it's at, what the admins read of it (summary, reasons and the
// questions it suggests), the questions an admin asked its owner and their answers, and the decision. contacts: the
// people its next issue reached when it was checked. details: what MailCheap Cloud's review keeps for itself
// (siteExtensions.senderReview).
const senderReviewSchema = new mongoose.Schema(
	{
		status: { type: String, enum: SENDER_REVIEW_STATUSES, required: true },
		checkedAt: { type: Date },
		contacts: { type: Number },
		reasons: { type: [String], default: undefined },
		summary: { type: String },
		suggested: { type: [String], default: undefined },
		questions: { type: [{ _id: false, text: String, answer: String }], default: undefined },
		askedAt: { type: Date },
		answeredAt: { type: Date },
		decidedBy: { type: String },
		decidedAt: { type: Date },
		note: { type: String },
		// An admin sent it back to review after it passed or was approved (lib/sender-review-decisions.js).
		revokedBy: { type: String },
		revokedAt: { type: Date },
		details: { type: mongoose.Schema.Types.Mixed },
		// One more at each review kept and each decision, so a review that ran meanwhile never writes over a newer one or a
		// decision (lib/sender-review.js). Unset counts as 0.
		revision: { type: Number },
	},
	{ _id: false }
);

// A signup form's own settings (lib/signup-form.js). display: inline, popup or slide-in; trigger: when a popup or
// slide-in opens. The card's text above the form: unset follows the newsletter's name and description, empty hides it.
// tag: what its signups get.
const signupFormFields = {
	name: { type: String, trim: true },
	display: { type: String },
	trigger: { type: String },
	layout: { type: String },
	headline: { type: String, trim: true },
	subheadline: { type: String, trim: true },
	askFirstName: { type: Boolean },
	buttonText: { type: String, trim: true },
	placeholder: { type: String, trim: true },
	tag: { type: String, trim: true },
};
const signupFormSchema = new mongoose.Schema({ ...signupFormFields, createdAt: { type: Date } });

const newsletterSchema = new mongoose.Schema(
	{
		name: { type: String, required: true, trim: true },
		// Unique across accounts: the archive lives at /archive/<slug>.
		slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
		imageUrl: { type: String, trim: true },
		fromName: { type: String, trim: true },
		fromEmail: { type: String, required: true, lowercase: true, trim: true },
		// Where replies to its emails go while it has no author (lib/sender-rules.js resolveFrom), as set before authors.
		replyTo: { type: String, lowercase: true, trim: true },
		// The author its new issues start with, whose address gets the replies to its own emails (lib/authors.js): its
		// first author until another is picked on its Sender page.
		defaultAuthorId: { type: mongoose.Schema.Types.ObjectId, ref: "Author" },
		// Without one, emails print the server's default (lib/postal-address.js), unless the owner saved it empty.
		postalAddress: { type: String, trim: true },
		postalAddressCleared: { type: Boolean },
		// The language of MailCheap's own words in its emails and the pages their links open (lib/languages.js). Without
		// one, English.
		language: { type: String },
		archiveEnabled: { type: Boolean, default: false },
		// Its website domain's host once it's live (lib/website-domains.js). Without one, the archive and the links in its
		// emails use <slug>.<shared domain>.
		archiveHost: { type: String, lowercase: true, trim: true },
		// Its own domain for its website and the links in its emails, as last checked.
		websiteDomain: {
			host: { type: String, lowercase: true, trim: true },
			cnameFound: { type: Boolean },
			// The TXT record that proves the account controls the host (lib/website-domain-rules.js).
			txtFound: { type: Boolean },
			// The TXT records Vercel asks for when the domain is verified for another Vercel team.
			verification: { type: [{ _id: false, type: { type: String }, name: String, value: String }], default: undefined },
			// On the app's Vercel project, through the DNS helper.
			attachedAt: { type: Date },
			checkedAt: { type: Date },
			liveAt: { type: Date },
		},
		// Hosts its website was live on before. They stay on the app's Vercel project, so the links in the emails sent
		// then keep working, until the account is purged.
		pastHosts: { type: [String], default: undefined },
		// The shared address's sending domain, <slug>.<shared domain>, in the account's tenant at the email
		// provider, with the DNS records MailCheap published for it on the shared domain (lib/shared-sender.js).
		sharedSender: {
			domain: { type: String, lowercase: true, trim: true },
			provider: { type: String },
			providerDomainId: { type: String },
			verified: { type: Boolean },
			dnsRecordIds: { type: [String], default: undefined },
			createdAt: { type: Date },
			checkedAt: { type: Date },
			verifiedAt: { type: Date },
		},
		// The domain it last sent a campaign from, whose warm-up its sends follow (models/SenderDomain.js).
		sendingDomain: { type: String, lowercase: true, trim: true },
		// The IANA time zone its last issue was scheduled in, which the dashboard schedules its next one in.
		timeZone: { type: String },
		description: { type: String, trim: true },
		// https:// links on the website and in email footers (the publication's), not an author's own (models/Author.js).
		socialLinks: [{ type: String, trim: true }],
		// Kept for newsletters that set a bio or photo before authors had them (lib/authors.js migrateNewsletterAuthor):
		// the archive still reads them until the default author has its own.
		author: {
			bio: { type: String, trim: true },
			imageUrl: { type: String, trim: true },
		},
		// The analytics tools its website loads, each by its ID alone (lib/website-analytics.js).
		analytics: {
			googleAnalytics: { type: String, trim: true },
			googleTagManager: { type: String, trim: true },
			metaPixel: { type: String, trim: true },
		},
		// Its own HTML for the head of its website's pages, only ever sent on its own domain (lib/website-code.js).
		customCode: { type: String },
		// What readers read as they sign up, in its owner's words; null is MailCheap's (lib/reader-texts.js).
		texts: Object.fromEntries(READER_TEXT_KEYS.map((key) => [key, { type: String, trim: true }])),
		// Whether its website's signup forms ask for a first name (lib/website-signup.js), off while unset.
		websiteFirstName: { type: String, enum: WEBSITE_FIRST_NAME_CHOICES },
		// New signups get an email with a link and only join once they click it (confirmed opt-in).
		requireConfirmation: { type: Boolean, default: false },
		// Its form signups' welcome and confirmation emails wait for an admin since at, after bounced of the last sent did
		// (lib/signup-bounces.js), or, for reason "confirmations", after only confirmed of the last sent people from the API or
		// forms (from) confirmed, at provider when it's one inbox provider's, its confirmation emails to that group too
		// (lib/confirmation-rates.js). signupHoldEndedAt: an admin's last decision on them, before which nothing counts again.
		signupHold: {
			at: { type: Date },
			reason: { type: String, enum: ["confirmations"] },
			from: { type: String, enum: ["api", "form"] },
			sent: { type: Number },
			bounced: { type: Number },
			confirmed: { type: Number },
			provider: { type: String },
		},
		signupHoldEndedAt: { type: Date },
		// The people its last confirmation emails went to and how many confirmed, from the API and forms, counted at `at`
		// (lib/confirmation-rates.js).
		confirmationRates: {
			at: { type: Date },
			...Object.fromEntries(
				["api", "form"].map((from) => [
					from,
					{
						sent: { type: Number },
						confirmed: { type: Number },
						providers: { type: [{ _id: false, provider: String, sent: Number, confirmed: Number }], default: undefined },
					},
				])
			),
		},
		// Checked when an issue is sent (lib/cleanup.js). Empty numbers use the newsletter's defaults.
		cleanup: {
			enabled: { type: Boolean, default: false },
			issues: { type: Number, min: 1 },
			days: { type: Number, min: 1 },
		},
		// When a send last went on to its readers only (lib/sending.js narrowSend), which happens once in READERS_ONLY_DAYS (lib/cleanup.js).
		// Out of cleanup, which its settings replace.
		readersOnlyAt: { type: Date },
		// Its own emails (lib/newsletter-emails.js), each written in the editor (format rich, in html) or in Markdown, as
		// they were before it and as the API takes them.
		welcome: {
			enabled: { type: Boolean, default: false },
			subject: { type: String, trim: true },
			previewText: { type: String, trim: true },
			format: { type: String, enum: ["markdown", "rich"] },
			markdown: { type: String },
			html: { type: String },
		},
		// The newsletter's own confirmation email; the built-in one goes out until it has one.
		confirmation: {
			subject: { type: String, trim: true },
			previewText: { type: String, trim: true },
			format: { type: String, enum: ["markdown", "rich"] },
			markdown: { type: String },
			html: { type: String },
		},
		// The newsletter's own last-chance email for its list cleanup (lib/last-chance-content.js); the built-in one goes out
		// until it has one.
		lastChance: {
			subject: { type: String, trim: true },
			previewText: { type: String, trim: true },
			format: { type: String, enum: ["markdown", "rich"] },
			markdown: { type: String },
			html: { type: String },
		},
		// The content check of its own welcome, confirmation and last-chance emails (lib/signup-email-review.js), each of the
		// content it read. Apart from the emails, which a save replaces whole.
		reviews: {
			type: new mongoose.Schema(
				{ welcome: contentReviewSchema, confirmation: contentReviewSchema, lastChance: contentReviewSchema },
				{ _id: false }
			),
			select: false,
		},
		senderReview: { type: senderReviewSchema, select: false },
		// The signup forms its owner pastes on their own sites (lib/signup-form.js), off until they turn them on: the switch
		// and the sites for all of them, and its first form, whose ID is the newsletter's. No domains: any site can hold them.
		signupForm: {
			enabled: { type: Boolean, default: false },
			...signupFormFields,
			allowedDomains: { type: [String], default: undefined },
		},
		// Its other forms, each with an ID of its own.
		signupForms: { type: [signupFormSchema], default: undefined },
		// Dashboard helpers its owner closed: ownDomain, the step the own-domain helper suggested (lib/sender-rules.js), and
		// inboxCheck, when the settings card about getting MailCheap's emails in their inbox went (lib/inbox-check.js).
		dismissedNudges: {
			ownDomain: { type: String },
			inboxCheck: { type: Date },
		},
		// What MailCheap emails its owner about it, a choice for each kind: summary, how often its summary email comes
		// (lib/summary.js), weekly while unset.
		notifications: {
			summary: { type: String, enum: SUMMARY_FREQUENCIES },
		},
		// The last summary email claimed, which a second delivery of its job doesn't send again (lib/summary-send.js).
		// Apart from notifications, which a save of the settings replaces whole.
		summarySent: {
			key: { type: String },
			at: { type: Date },
		},
		// Its get-started panel (lib/get-started.js), closed by its owner or finished: either hides it for good, on every
		// device. The account's other newsletters keep theirs. themeChosenAt: a theme preset picked, MailCheap's own
		// included, which does the panel's design step.
		getStarted: {
			dismissedAt: { type: Date },
			finishedAt: { type: Date },
			themeChosenAt: { type: Date },
		},
		// Its look on its website and in its emails (lib/themes.js): a preset, and only what was changed on top of it.
		// lightColors and darkColors: each mode's palette changes. colors: the mode the preset is made for's, as themes
		// were saved before they had two; the next save of the theme moves them. appearance: light or dark for everyone,
		// unset for each reader's own.
		theme: {
			preset: { type: String, trim: true },
			appearance: { type: String },
			colors: { background: { type: String }, text: { type: String }, accent: { type: String } },
			lightColors: { background: { type: String }, text: { type: String }, accent: { type: String }, heading: { type: String } },
			darkColors: { background: { type: String }, text: { type: String }, accent: { type: String }, heading: { type: String } },
			fonts: { heading: { type: String }, body: { type: String } },
			headingWeight: { type: Number },
			radius: { type: String },
			shadow: { type: String },
			spacing: { type: String },
			emailAlign: { type: String },
			textDirection: { type: String },
		},
	},
	{ timestamps: true }
);

newsletterSchema.plugin(accountScoped);
newsletterSchema.index({ accountId: 1, createdAt: 1 });
// A signup form's frame and endpoint find its newsletter by the form's ID.
newsletterSchema.index({ "signupForms._id": 1 }, { partialFilterExpression: { "signupForms._id": { $exists: true } } });
newsletterSchema.index({ archiveHost: 1 }, { unique: true, partialFilterExpression: { archiveHost: { $type: "string" } } });

export default mongoose.models.Newsletter || mongoose.model("Newsletter", newsletterSchema);
