import mongoose from "mongoose";
import { accountScoped } from "../lib/account-scope.js";
import { AUDIENCE_SORT } from "../lib/audience.js";

// pending: signed up to a newsletter that asks new subscribers to confirm, and hasn't yet.
export const CONTACT_STATUSES = ["active", "pending", "unsubscribed", "bounced", "complained", "dormant"];

const contactSchema = new mongoose.Schema(
	{
		newsletterId: { type: mongoose.Schema.Types.ObjectId, ref: "Newsletter", required: true },
		email: { type: String, required: true, lowercase: true, trim: true },
		status: { type: String, enum: CONTACT_STATUSES, default: "active" },
		source: { type: String, trim: true },
		// Signed up with the form on the owner's site (source "embed"): that site's host, as the browser named it.
		sourceDomain: { type: String, trim: true },
		// And the form they used: the newsletter's ID for its first form (lib/signup-form.js getSignupForms).
		sourceFormId: { type: mongoose.Schema.Types.ObjectId },
		// Where the person was, as a two-letter code (lib/countries.js): from the signup that added them, their confirmation, or
		// else their first click in an email.
		country: { type: String },
		// What {{first_name}} prints in its emails (lib/merge-tags.js).
		firstName: { type: String, trim: true },
		// Values for the account's own fields (Account.contactFields), by key: text, a number or a date (lib/contact-fields.js).
		fields: { type: mongoose.Schema.Types.Mixed },
		// Lowercase labels, many per contact, for segments and the contacts list.
		tags: { type: [String], default: undefined },
		importId: { type: mongoose.Schema.Types.ObjectId, ref: "ContactImport" },
		// Added by hand on the dashboard: the user who said this person agreed to get the newsletter, and when.
		consent: {
			userId: { type: mongoose.Schema.Types.ObjectId },
			at: { type: Date },
		},
		subscribedAt: { type: Date, default: Date.now },
		// Signed up through a form (lib/signups.js), whose source the API can't set: its complaints and spam traps in the next
		// days only pause (LIMITS.signupDays).
		formSignupAt: { type: Date },
		confirmedAt: { type: Date },
		unsubscribedAt: { type: Date },
		// Any email, and an issue (a campaign or last-chance email): only an issue makes a contact one the account already
		// emailed (lib/first-send.js).
		lastSentAt: { type: Date },
		lastIssueAt: { type: Date },
		lastOpenAt: { type: Date },
		lastClickAt: { type: Date },
		// List cleanup (lib/cleanup.js): issues received since the last sign of life (open, click,
		// confirmation, signup, "keep sending it" click), when that was, and when the last-chance email went out.
		ignoredIssues: { type: Number },
		lastEngagedAt: { type: Date },
		lastChanceAt: { type: Date },
		// When a send that reached them went on to its readers only (lib/sending.js narrowSend): not a reader by their next
		// issue, they get the last-chance email instead.
		readersOnlyAt: { type: Date },
		// Its welcome or confirmation email waits for the review of who sends its newsletter (lib/signup-holds.js): since
		// when. It goes out once the newsletter passes.
		signupHeldAt: { type: Date },
		// Bounced without a send of this account: a send skipped it, on the never-email list (lib/global-suppressions.js),
		// or the list hygiene stopped it (lib/list-hygiene.js), which sets undeliverableReason and the status it had.
		undeliverableAt: { type: Date },
		undeliverableReason: { type: String, enum: ["no-mail-server", "spam-domain"] },
		undeliverableFrom: { type: String },
		// Its first full-mailbox bounce since an email last reached it: still full FULL_MAILBOX.days later, it becomes bounced
		// (lib/email-events.js).
		mailboxFullAt: { type: Date },
		// Made dormant by its newsletter's team (the dashboard, the API or MCP) outside a block: only those come back to active
		// many at once, and without the person's word (lib/contact-status.js). Any other change of status clears it.
		ownerDormantAt: { type: Date },
		// Made dormant or unsubscribed while its account was blocked, or deleted then and added again: it can't come back
		// until BLOCK_CLEANUP_LOCK_DAYS after the unblock, unless the person confirms by email or an admin lets it
		// (lib/block-cleanup.js). Becoming active clears it.
		blockCleanupAt: { type: Date },
		// Every change of its status, whatever made it (lib/status-changes.js), oldest first. Changes by hand or through the
		// API and MCP keep who made them and whether they came with the person's consent; a signup again keeps its source,
		// and the list hygiene its reason. blockCleanup: made active after a block took it off, since that clears blockCleanupAt.
		statusChanges: {
			type: [
				{
					_id: false,
					from: { type: String },
					to: { type: String },
					at: { type: Date },
					via: { type: String },
					userId: { type: mongoose.Schema.Types.ObjectId },
					apiKeyId: { type: mongoose.Schema.Types.ObjectId },
					connectionId: { type: String },
					consent: { type: Boolean },
					source: { type: String },
					reason: { type: String },
					blockCleanup: { type: Boolean },
				},
			],
			default: undefined,
		},
		stats: {
			sent: { type: Number, default: 0 },
			opens: { type: Number, default: 0 },
			clicks: { type: Number, default: 0 },
		},
		// From a CSV import: engagement on the previous platform, so sends reach the most engaged first.
		imported: {
			emailsReceived: { type: Number },
			openRate: { type: Number },
			clickRate: { type: Number },
		},
	},
	{ timestamps: true }
);

contactSchema.plugin(accountScoped);
contactSchema.index({ newsletterId: 1, email: 1 }, { unique: true });
// The account too, as every query of a customer's contacts names it: the list's count per status then reads only the
// index, not every contact of the newsletter.
contactSchema.index({ newsletterId: 1, status: 1, accountId: 1, createdAt: -1 });
// Bounces and complaints change every contact with the address in the account.
contactSchema.index({ accountId: 1, email: 1 });
// The contacts list shows the newest subscribers first, with or without newsletter and status filters.
// It breaks ties by _id, which the index needs too: without it MongoDB sorts the whole list on every page.
contactSchema.index({ accountId: 1, subscribedAt: -1, _id: -1 });
contactSchema.index({ accountId: 1, status: 1, subscribedAt: -1, _id: -1 });
contactSchema.index({ newsletterId: 1, subscribedAt: -1, _id: -1 });
contactSchema.index({ newsletterId: 1, status: 1, subscribedAt: -1, _id: -1 });
// Segments on opens (lib/segments.js) read a range of it instead of every active contact of a large list.
contactSchema.index({ newsletterId: 1, status: 1, lastOpenAt: -1 });
// A send reads its audience in this order, most engaged first (lib/audience.js). Without it MongoDB sorts the whole list
// in memory, and a send to a list past its 32 MB limit fails.
contactSchema.index({ newsletterId: 1, status: 1, ...AUDIENCE_SORT });
// A tag's contacts, newest first, for the list's tag filter and segments on tags, and the newsletter's tags.
contactSchema.index({ newsletterId: 1, tags: 1, subscribedAt: -1, _id: -1 });
// The same for a source, and the newsletter's sources, which it counts from the index alone, the account in it too.
contactSchema.index({ newsletterId: 1, source: 1, accountId: 1, subscribedAt: -1, _id: -1 });
// The list cleanup totals in newsletter settings.
contactSchema.index({ newsletterId: 1, lastChanceAt: 1 }, { partialFilterExpression: { lastChanceAt: { $exists: true } } });
// The signup emails waiting for a newsletter's review, the oldest first (lib/signup-holds.js): few contacts have one.
contactSchema.index({ newsletterId: 1, signupHeldAt: 1 }, { partialFilterExpression: { signupHeldAt: { $exists: true } } });
// An admin taking an address off the never-email list finds the contacts it stopped, in every account.
contactSchema.index({ email: 1 }, { partialFilterExpression: { undeliverableAt: { $exists: true } } });

export default mongoose.models.Contact || mongoose.model("Contact", contactSchema);
