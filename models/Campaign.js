import mongoose from "mongoose";
import { accountScoped } from "../lib/account-scope.js";
import { MAX_INTERNAL_NAME_LENGTH } from "../lib/campaign-name.js";
import { contentReviewSchema } from "../lib/content-review-schema.js";
import { PUBLISH_TARGETS } from "../lib/publish-to.js";

export const CAMPAIGN_STATUSES = ["draft", "scheduled", "sending", "paused", "sent", "canceled"];

const counter = { type: Number, default: 0 };

const campaignSchema = new mongoose.Schema(
	{
		newsletterId: { type: mongoose.Schema.Types.ObjectId, ref: "Newsletter", required: true },
		internalName: { type: String, trim: true, maxlength: MAX_INTERNAL_NAME_LENGTH, select: false },
		subject: { type: String, trim: true, default: "" },
		previewText: { type: String, trim: true, default: "" },
		// rich: written in the editor, stored as an HTML fragment in html. html: a designed document sent
		// as is. markdown: older drafts and API campaigns.
		format: { type: String, enum: ["markdown", "html", "rich"], default: "rich" },
		markdown: { type: String, default: "" },
		html: { type: String, default: "" },
		// One more each time its subject, preview text or content changes: a change made from an earlier revision is
		// refused, so two people on a draft never write over each other (lib/draft-merge.js). Unset counts as 0.
		revision: { type: Number },
		status: { type: String, enum: CAMPAIGN_STATUSES, default: "draft" },
		// By email and on the website, by email only, or on the website only (lib/publish-to.js). Web only sends nothing:
		// it goes straight to sent, with no messages.
		publishTo: { type: String, enum: PUBLISH_TARGETS, default: "both" },
		// Why a send paused itself; a code from lib/account-state.js when the account or plan stopped it.
		pauseReason: { type: String },
		pauseCode: { type: String },
		// When the review of who sends its newsletter held it (lib/sender-review.js): an approval sends the latest one held.
		heldAt: { type: Date },
		// Withdrawing a review hold keeps its content, pause code, original hold time and decisions for admins.
		discarded: {
			at: { type: Date },
			via: { type: String },
			userId: { type: mongoose.Schema.Types.ObjectId },
			apiKeyId: { type: mongoose.Schema.Types.ObjectId },
			connectionId: { type: String },
		},
		// The email provider's hold on it lifted and it went on by itself (lib/postshiba-status.js): it doesn't again for a
		// day, so a hold that comes back can't pause and resume it every hour.
		providerResumedAt: { type: Date },
		// Its owner resumed it from a pause for its bounce or complaint rates: from then on, only the block level
		// stops it (lib/rate-levels.js).
		ratesAcceptedAt: { type: Date },
		// Warm-up: send to the most engaged contacts first, capped at audienceLimit.
		audienceLimit: { type: Number, min: 1 },
		// Only this segment's active contacts get it, its conditions read at each send (lib/segments.js). Without one,
		// every active contact does.
		segmentId: { type: mongoose.Schema.Types.ObjectId, ref: "Segment" },
		// The segments whose contacts don't get it, even in its own segment, read at each send like it.
		exceptSegmentIds: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: "Segment" }], default: undefined },
		// Who wrote it (models/Author.js). Issues from before authors have none and go out as they did.
		authorId: { type: mongoose.Schema.Types.ObjectId, ref: "Author" },
		// The author as its send started: every email of the send shows them as the content check read them, whatever
		// changes on the author after. Its page shows the author as they are now.
		sentAuthor: {
			name: { type: String },
			email: { type: String },
			imageUrl: { type: String },
			showInEmails: { type: Boolean },
		},
		// Who it's from as its send started: renaming the newsletter or changing its address mid-send doesn't change who
		// its emails come from.
		sentFrom: {
			name: { type: String },
			fromName: { type: String },
			fromEmail: { type: String },
			replyTo: { type: String },
		},
		// MailCheap Cloud's check during its send (lib/sending.js checkSend): when it reads the send again, why it last held it
		// for an admin (for the admins only), when an admin let it go on, whose numbers until then it doesn't judge again, and
		// when an admin ended it where it stopped instead.
		sendCheck: {
			checkAt: { type: Date },
			holdReason: { type: String, trim: true },
			releasedAt: { type: Date },
			endedAt: { type: Date },
			// When the check sent its Gmail readers to the next day (lib/sending.js deferCampaignGmail).
			gmailPausedAt: { type: Date },
			// When the check had the rest of it go to its readers only (lib/sending.js narrowSend), once a send.
			readersOnlyAt: { type: Date },
		},
		// Contacts never mailed before go out in steps (lib/first-send.js): how many each step sends, the last the rest,
		// the step out so far, the first's size, how many still wait, when the next check is, and when the last one passed.
		// since: when its owner last resumed it after a step over the pause level, the steps after judged on what went out
		// from then. Sends from before had a single slice, and restHours in a spread send.
		firstSend: {
			steps: { type: [Number], default: undefined },
			step: { type: Number },
			slice: { type: Number },
			held: { type: Number },
			checkAt: { type: Date },
			checkedAt: { type: Date },
			since: { type: Date },
			// Its steps count the new contacts the account's other sends emailed since then (lib/sending.js).
			accountSince: { type: Date },
			restHours: { type: Number },
		},
		source: { type: String, default: "dashboard" },
		// A post brought over from another platform (lib/beehiiv-import.js): its id there, the slug its page had, which
		// still leads to it on the newsletter's website, and when it went out, the date its page keeps.
		imported: {
			platform: { type: String },
			postId: { type: String },
			slug: { type: String },
			publishedAt: { type: Date },
		},
		scheduledAt: { type: Date },
		// When a delivery of its scheduled send's job started it (lib/scheduling.js): another one meanwhile waits.
		scheduleClaimedAt: { type: Date },
		// The IANA time zone it was last scheduled in, whose clock the dashboard shows its time on. scheduledAt alone says
		// when it goes out.
		timeZone: { type: String },
		startedAt: { type: Date },
		// A send that doesn't go out at once: about when its last email goes, its first-send steps' checks or a new
		// domain's later day for Gmail included (lib/sending.js). spreadHours: the hours sends from before were spread over.
		sendingUntil: { type: Date },
		spreadHours: { type: Number },
		sentAt: { type: Date },
		// When its latest step finished going out.
		finishedAt: { type: Date },
		testSentAt: { type: Date },
		archiveSlug: { type: String, trim: true, lowercase: true },
		// The first picture its website shows, from the content.
		thumbnailUrl: { type: String, trim: true },
		// Its page on the website where it differs from the email (lib/web-page.js): the title, description and picture shown
		// there, the picture an https:// address or "card" for the card MailCheap draws, and once the page is out, content of
		// its own, which leaves the email as it was sent. editedAt: when a page that was out last changed its words.
		web: {
			title: { type: String, trim: true },
			description: { type: String, trim: true },
			image: { type: String, trim: true },
			format: { type: String, enum: ["markdown", "html", "rich"] },
			markdown: { type: String },
			html: { type: String },
			editedAt: { type: Date },
		},
		// Unlisted issues keep their /p/slug page but stay off the archive index.
		archiveListed: { type: Boolean, default: true },
		// Pinned issues sit in the Featured row at the top of the archive.
		archivePinned: { type: Boolean, default: false },
		// Archive page views, once per browser and day.
		webViews: { type: Number, default: 0 },
		// The content check before a send, of the content it read.
		review: { type: contentReviewSchema, select: false },
		// The same check at the review step, before any send: a send of the content it read uses it as its own.
		draftReview: { type: contentReviewSchema, select: false },
		// The check of its page's latest change once it was out, which went live unless the check would hold it.
		webReview: { type: contentReviewSchema, select: false },
		stats: {
			recipients: counter,
			sent: counter,
			delivered: counter,
			bounced: counter,
			complained: counter,
			// Refused as spam by their inbox (models/Message.js refusedAt), still counted as sent.
			refused: counter,
			// Of the complaints, those from contacts who signed up through a form in the last days, which only pause.
			signupComplained: counter,
			opened: counter,
			clicked: counter,
			unsubscribed: counter,
			failed: counter,
		},
		// Clicks per link (models/CampaignLink.js): contacts who clicked at least one, and when the send started being counted
		// per link. Counted from its start, it has every click; one that started earlier only has the clicks since.
		links: {
			clickers: counter,
			countedAt: { type: Date },
		},
		// The list cleanup at this send: last-chance emails sent instead of the issue, and contacts made dormant.
		lastChance: {
			recipients: counter,
			sent: counter,
			delivered: counter,
			bounced: counter,
			complained: counter,
			signupComplained: counter,
			refused: counter,
			failed: counter,
			dormant: counter,
		},
	},
	{ timestamps: true }
);

campaignSchema.plugin(accountScoped);
campaignSchema.index({ newsletterId: 1, createdAt: -1 });
campaignSchema.index({ accountId: 1, status: 1 });
campaignSchema.index({ newsletterId: 1, startedAt: -1 });
campaignSchema.index({ newsletterId: 1, "imported.slug": 1 }, { partialFilterExpression: { "imported.slug": { $exists: true } } });
campaignSchema.index({ newsletterId: 1, "imported.postId": 1 }, { partialFilterExpression: { "imported.postId": { $exists: true } } });
// Every account's sends paused for one reason, like the ones the email provider holds, without reading every campaign.
campaignSchema.index({ pauseCode: 1 }, { partialFilterExpression: { status: "paused" } });
// Unique across accounts: /p/<slug> on the app's domain finds an issue by its slug alone.
campaignSchema.index(
	{ archiveSlug: 1 },
	{ unique: true, partialFilterExpression: { archiveSlug: { $type: "string" } } }
);

export default mongoose.models.Campaign || mongoose.model("Campaign", campaignSchema);
