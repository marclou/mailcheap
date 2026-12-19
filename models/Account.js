import mongoose from "mongoose";
import { FIELD_TYPE_IDS } from "../lib/contact-fields.js";
import { INTERVALS, PLAN_IDS } from "../lib/plans.js";

export const ACCOUNT_STATUSES = ["active", "paused"];
export const BLOCK_SOURCES = ["admin", "rates", "campaign", "automation", "slice", "trap", "ses", "postshiba", "gmail"];

const accountSchema = new mongoose.Schema(
	{
		// The Better Auth user who signed up. One user per account at launch.
		ownerId: { type: mongoose.Schema.Types.ObjectId, required: true, unique: true },
		// Written by the Stripe webhook (lib/billing.js) and the checkout return, never from a form.
		plan: { type: String, enum: PLAN_IDS },
		interval: { type: String, enum: INTERVALS },
		stripeCustomerId: { type: String },
		stripeSubscriptionId: { type: String },
		subscriptionStatus: { type: String },
		currentPeriodStart: { type: Date },
		currentPeriodEnd: { type: Date },
		cancelAt: { type: Date },
		// When MailCheap paused the plan's billing because the account is blocked (lib/billing-pause.js): Stripe keeps the
		// subscription active and voids its renewals until unblocking resumes it. A pause set by hand in Stripe isn't here.
		billingPausedAt: { type: Date },
		// While the hourly check ends the plan of an account blocked too long (lib/billing-pause.js): unblocking waits
		// for it, so a plan never ends on an unblocked account.
		planEndingAt: { type: Date },
		// A plan picked while first plans started with their first issue, in a Stripe trial that charged nothing (since,
		// until, a hold set aside on the card, endedBy). lib/legacy-pending-plans.js ends the ones left without a charge
		// and unsets it.
		pendingPlan: { type: mongoose.Schema.Types.Mixed },
		// A new account MailCheap couldn't take on board (lib/new-account-refund.js): its newsletter rejected or the account
		// blocked before a second issue went out and before its plan renewed. Refunds are never automatic: pendingAt records
		// the request for Marc, who approves (cancel + refund) or declines (billing stays paused). approvedAt: he approved,
		// and the hourly check finishes Stripe until refundedAt. declinedAt: no refund. amount/currency: what was paid, then
		// what was refunded, in the smallest unit of currency. Once per account.
		newAccountRefund: {
			pendingAt: { type: Date },
			reason: { type: String },
			requestedBy: { type: String },
			detail: { type: String },
			newsletterId: { type: mongoose.Schema.Types.ObjectId },
			approvedAt: { type: Date },
			approvedBy: { type: String },
			declinedAt: { type: Date },
			declinedBy: { type: String },
			refundedAt: { type: Date },
			amount: { type: Number },
			currency: { type: String },
		},
		// Its owner's cancellation of a plan that started (lib/plan-cancellation.js), which Stripe keeps too: why, from the
		// cancel page or cancel_plan, and when they kept the plan after all.
		cancellation: {
			requestedAt: { type: Date },
			reason: { type: String },
			tool: { type: String, trim: true },
			comment: { type: String, trim: true },
			keptAt: { type: Date },
		},
		// "Remind me instead" on the cancel page: the renewal its owner hears about a few days before.
		renewalReminder: {
			for: { type: Date },
			requestedAt: { type: Date },
		},
		// Emails sent this month of the paid period (lib/usage-period.js): every kind counts. welcomePausedAt: when the
		// month's first welcome email was skipped for want of emails left, which told the owner; a new month clears it.
		usage: {
			emailsSent: { type: Number, default: 0 },
			periodStart: { type: Date },
			periodEnd: { type: Date },
			anchor: { type: Date },
			paidThrough: { type: Date },
			welcomePausedAt: { type: Date },
		},
		// "paused" is a blocked account (lib/account-blocks.js): it sends nothing, welcome and confirmation emails
		// included, and refuses every change but stopping things and cleaning its list (removing, unsubscribing or making
		// contacts dormant), until an admin unblocks it. pauseReason is what its owner sees.
		status: { type: String, enum: ACCOUNT_STATUSES, default: "active" },
		pausedAt: { type: Date },
		pauseReason: { type: String, trim: true },
		// admin: by hand. rates: the 7-day check (lib/account-health.js). campaign: a send's own rates. automation: an
		// automation's own (lib/automations.js). slice: a first send's slice (lib/first-send.js). trap: a bounce from a spam trap. ses, postshiba: the provider stopped the
		// account's tenant. gmail: Gmail's spam rate in Google Postmaster Tools (lib/postmaster.js).
		pausedBy: { type: String, enum: BLOCK_SOURCES },
		// The last time an admin unblocked it: the bounces and complaints of the emails sent before, and Gmail's data on the
		// days up to then, don't block it again.
		unblockedAt: { type: Date },
		// The last day Gmail's spam rate reached the block level and spared it instead (lib/postmaster-rules.js canSpare):
		// another day at it within POSTMASTER.spareDays blocks it, unblocked since or not.
		gmailWarning: {
			day: { type: String },
			rate: { type: Number },
			feedbackId: { type: String },
			at: { type: Date },
		},
		// Its owner cleaned the list and asked for a review of the block (lib/block-cleanup.js requestBlockReview). note: their
		// own words, for the admins. Each block starts without one.
		blockReview: {
			requestedAt: { type: Date },
			note: { type: String, trim: true },
		},
		// What its owner and the admins took off the list during its blocks, newest last (lib/block-cleanup.js): for the
		// review of the block, with the contacts' own status changes.
		blockCleanups: {
			type: [
				{
					_id: false,
					at: { type: Date },
					action: { type: String, enum: ["dormant", "unsubscribed", "deleted"] },
					count: { type: Number },
					via: { type: String },
					by: { type: String },
				},
			],
			default: undefined,
		},
		// An admin let the contacts taken off the list during its blocks up to then come back before their wait ended.
		blockCleanupReleasedAt: { type: Date },
		// Its sends wait for an admin (lib/sending-checks.js): the campaigns going out pause, new ones wait, and only an
		// admin's release lets them go on. reason is for the admins only; campaignId: the send that led to it.
		sendingHold: {
			at: { type: Date },
			reason: { type: String, trim: true },
			campaignId: { type: mongoose.Schema.Types.ObjectId },
			// Which of a check's floors held it, the account's or its send's: what a recheck reads again (lib/sending.js).
			check: { type: String, enum: ["account", "send"] },
		},
		// When an admin last released a hold: what the sends did until then isn't judged again.
		holdReleasedAt: { type: Date },
		// An admin trusts its sends (lib/sending-checks.js trustAccount): neither the checks during a send nor the review of who
		// sends holds them for an admin anymore. by: that admin's email.
		sendingTrust: {
			at: { type: Date },
			by: { type: String, trim: true },
		},
		// The account's SES tenant and configuration set, created when its plan starts (lib/email-provider/ses.js).
		ses: {
			tenantName: { type: String },
			tenantArn: { type: String },
			configurationSet: { type: String },
			provisionedAt: { type: Date },
			// Last status SES reported through EventBridge: ENABLED, DISABLED or REINSTATED.
			tenantStatus: { type: String },
			tenantStatusAt: { type: Date },
			lastFinding: { type: String },
		},
		// The account's PostShiba tenant (slug mc-<accountId>) and SMTP credentials, created when its plan starts
		// (lib/email-provider/postshiba.js).
		postshiba: {
			tenantId: { type: String },
			tenantSlug: { type: String },
			// active, suspended (with the account's pause) or operator_hold (PostShiba's abuse team paused it).
			tenantStatus: { type: String },
			tenantStatusAt: { type: Date },
			provisionedAt: { type: Date },
			// Campaigns go out over HTTP inject with this login. PostShiba shows the password once; it's stored
			// AES-256-GCM encrypted (lib/credentials.js) and only read where a send needs it.
			bulkCredential: {
				credentialId: { type: String },
				username: { type: String },
				password: { type: String, select: false },
				clusterId: { type: String },
			},
			// POST /sends needs a live credential for the tenant on the transactional cluster, not its password.
			transactionalCredential: {
				credentialId: { type: String },
				clusterId: { type: String },
			},
			// Set by an admin: a share of its readers (0 to 100) get its emails from this IP pool's own IPs
			// (lib/email-provider/postshiba-rules.js getPoolName).
			ipPool: {
				name: { type: String, match: /^[a-z0-9_-]{1,63}$/ },
				share: { type: Number, min: 0, max: 100 },
			},
		},
		// The last account-level check on recent sends.
		health: {
			checkedAt: { type: Date },
			sent: { type: Number },
			delivered: { type: Number },
			bounceRate: { type: Number },
			complaintRate: { type: Number },
			refusalRate: { type: Number },
			unsubscribeRate: { type: Number },
		},
		// What the account answered at /welcome (lib/onboarding.js): listSize picks the plan the paywall shows first.
		// checklistDismissedAt and checklistFinishedAt are from before each newsletter had its own get-started panel
		// (lib/get-started.js): nothing sets them now, and the panel stays hidden for the newsletters the account had then.
		onboarding: {
			listSize: { type: String, trim: true },
			listSource: { type: String, trim: true },
			completedAt: { type: Date },
			checklistDismissedAt: { type: Date },
			checklistFinishedAt: { type: Date },
		},
		// The changelog entries, by id, its owner closed the dashboard's what's new card on: MailCheap Cloud's WhatsNew
		// site extension (components/SiteExtensions.jsx) only lists the others.
		changelog: {
			seen: { type: [String], default: undefined },
		},
		// The timezone its newsletters' summary emails go out in (lib/summary.js), saved from its owner's browser by the
		// dashboard. How often each one comes is the newsletter's (notifications.summary).
		summary: {
			timeZone: { type: String },
		},
		// Where its owner's test emails go when they don't name addresses, saved from a test (lib/test-recipients.js):
		// without, the owner's own address. A team member's are on their membership.
		testRecipients: { type: [String], default: undefined },
		// Outside inboxes reserved together while a test send is in progress (lib/test-recipients.js).
		testRecipientRevision: { type: Number, select: false },
		testRecipientReservations: {
			type: [{ _id: String, at: Date, inboxes: [String] }],
			default: undefined,
			select: false,
		},
		// The fields its contacts can hold besides a first name and tags, shared by its newsletters (lib/contact-fields.js).
		// Each contact keeps its values under fields.<key>; deleting a field here leaves them on the contacts.
		contactFields: {
			type: [
				{
					_id: false,
					key: { type: String, required: true },
					label: { type: String, required: true, trim: true },
					type: { type: String, enum: FIELD_TYPE_IDS, required: true },
					createdAt: { type: Date },
				},
			],
			default: undefined,
		},
		// Set by an admin; they replace the plan's numbers.
		limitOverrides: {
			emailsPerMonth: { type: Number, min: 0 },
			subscribers: { type: Number, min: 0 },
		},
		// A free plan an admin gave from /admin (lib/billing.js grantFreePlan): the plan's limits without Stripe, from
		// grantedAt until `until`, or with no end. Ending it sets `until`. by: the admin's email.
		comp: {
			plan: { type: String, enum: PLAN_IDS },
			grantedAt: { type: Date },
			until: { type: Date },
			by: { type: String, trim: true },
		},
		// The owner deleted the account (lib/account-deletion.js): it stopped at once, and its data goes for good at
		// purgeAt unless they sign in and restore it before. Once the purge has started, it can't be restored.
		deletion: {
			requestedAt: { type: Date },
			purgeAt: { type: Date },
			purgeStartedAt: { type: Date },
		},
	},
	{ timestamps: true }
);

accountSchema.index(
	{ stripeCustomerId: 1 },
	{ unique: true, partialFilterExpression: { stripeCustomerId: { $type: "string" } } }
);
accountSchema.index({ stripeSubscriptionId: 1 }, { partialFilterExpression: { stripeSubscriptionId: { $type: "string" } } });
accountSchema.index({ createdAt: -1 });
accountSchema.index({ "ses.tenantName": 1 }, { unique: true, partialFilterExpression: { "ses.tenantName": { $type: "string" } } });
accountSchema.index({ "postshiba.tenantSlug": 1 }, { unique: true, partialFilterExpression: { "postshiba.tenantSlug": { $type: "string" } } });

export default mongoose.models.Account || mongoose.model("Account", accountSchema);
