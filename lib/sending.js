import "server-only";
import { Client } from "@upstash/qstash";
import { BLOCKED_CAMPAIGN_REASON, blockAccount } from "@/lib/account-blocks";
import {
	ACCESS_FIELDS,
	ERROR_CODES,
	codedError,
	getAccountSendProblem,
	getPlanLimitProblem,
	getWelcomePauseNotice,
	hasActiveSubscription,
	isBlocked,
	isTrustedAccount,
} from "@/lib/account-state";
import { maskEmails } from "@/lib/alert-rules";
import { countRecentAlerts, sendAlert } from "@/lib/alerts";
import { getLinkBaseUrl } from "@/lib/archive-hosts";
import { assignArchiveSlug } from "@/lib/archive-slugs";
import { buildAudienceQuery } from "@/lib/audience";
import { AUTHOR_NEEDED } from "@/lib/author-rules";
import { toSentAuthor, withAuthor } from "@/lib/authors";
import { toAutomationEmail } from "@/lib/automation-review";
import { getStepId } from "@/lib/automation-rules";
import { addEmailStats, pauseAutomation } from "@/lib/automation-state";
import {
	CLEANUP_FIELDS,
	NEVER_MAILED_FILTER,
	READERS_ONLY_DAYS,
	addToPreview,
	emptyPreview,
	getCleanupSettings,
	getNonReaderFilter,
	isNeverMailed,
	isReader,
	splitAudience,
	summarizePreview,
} from "@/lib/cleanup";
import { FIRST_SEND, LIMITS, getAppUrl, isCloud, isSendingEnabled } from "@/lib/config";
import { checkConfirmationRates } from "@/lib/confirmation-rates";
import { getConfirmUrl } from "@/lib/confirmation";
import { getConfirmationContent } from "@/lib/confirmation-content";
import { reviewBeforeSend } from "@/lib/content-review";
import { REJECTED_PAUSE_REASON, REVIEW_CODES, REVIEW_PAUSE_CODE, REVIEW_PAUSE_REASON } from "@/lib/content-review-codes";
import { PROVIDER_HOLD_PAUSE_CODE, alertCustomerBlocked, getProviderHoldReason } from "@/lib/customer-blocks";
import { ensureSenderReview } from "@/lib/sender-review";
import { SENDER_CODES, getSenderPauseReason } from "@/lib/sender-review-codes";
import { connectDb } from "@/lib/db";
import { getEmailProvider } from "@/lib/email-provider";
import { SEND_OUTCOMES } from "@/lib/email-provider/outcomes";
import {
	NEW_CONTACT_KINDS,
	RESULT_FIELDS,
	countResults,
	findUnsettled,
	getAccountSteps,
	getFirstSendProblem,
	getResumeStepSize,
} from "@/lib/first-send";
import { formatCount, formatNumber, formatPercent } from "@/lib/format";
import { UNDELIVERABLE_MESSAGE, findGloballySuppressed, markUndeliverable } from "@/lib/global-suppressions";
import { getKeepUrl } from "@/lib/last-chance";
import { getLastChanceContent } from "@/lib/last-chance-content";
import { SAMPLE_FIRST_NAME } from "@/lib/merge-tags";
import { getNewsletterPagePath } from "@/lib/newsletters";
import { notify, notifyCampaignSent } from "@/lib/notifications";
import { CHANGE_PLAN_PATH, PLANS, getAccountLimits, getAccountPlan, getSignupScale } from "@/lib/plans";
import { mailboxProvider } from "@/lib/providers";
import { countLeft, isRateLimited } from "@/lib/rate-limit";
import { EVERY_READER, listSectionSegmentIds, toSectionReader } from "@/lib/sections";
import { findCampaignSegmentFilter, findSectionSegments, findSegmentMembers } from "@/lib/segment-queries";
import { waitForSendSlot } from "@/lib/send-rate";
import { SEND_BATCH_SIZE, getGmailBatchStarts, getSenderMs, getSenderPace, sortGmailLine } from "@/lib/send-spread";
import { createSenderCache, loadSender } from "@/lib/sender";
import { getCampaignSenderVolumes, restartDomainTomorrow, startSenderWarmup } from "@/lib/sender-warmup";
import { ACCOUNT_HOLD_REASON, HOLD_PAUSE_CODES, SEND_HOLD_PAUSE_CODE, SEND_HOLD_REASON } from "@/lib/sending-check-codes";
import { holdAccount, holdIfAccountHeld, holdSend, releaseAccountHold, releaseSendHold } from "@/lib/sending-checks";
import { SIGNUP_EMAIL_KINDS, SIGNUP_EMAIL_MESSAGE_KINDS, reviewSignupEmail } from "@/lib/signup-email-review";
import { siteExtensions } from "@/lib/site-extensions";
import {
	CAMPAIGN_MESSAGE_KINDS,
	MAX_BATCH_MESSAGES,
	MAX_CONSECUTIVE_FAILURES,
	SIGNUP_MESSAGE_KINDS,
	TEST_CONTACT_ID,
	buildRecipientEmail,
	chunk,
	getCampaignRateProblem,
	getCampaignStatsPath,
	getFeedbackId,
	getNextStepLimit,
	getPublishProblem,
	getRefusalCode,
	getSendErrorAction,
	getSendProblem,
	getWelcomeContent,
	isCustomerRefusal,
	isPauseForAdmins,
	isRecentSignup,
	sumCampaignRates,
	toSentFrom,
	withSentFrom,
} from "@/lib/sending-rules";
import { assertTestAllowed } from "@/lib/test-send-review";
import { sendsEmail } from "@/lib/publish-to";
import { moveContacts } from "@/lib/status-changes";
import { blockAccountForHold } from "@/lib/tenant-events";
import { ensureTenant } from "@/lib/tenants";
import {
	addEmailsSent,
	claimPlanEmails,
	claimWelcomePausedNotice,
	countActiveContacts,
	countEmailsInFlight,
	rollUsagePeriod,
} from "@/lib/usage";
import { isObjectIdString, normalizeEmail } from "@/lib/validation";
import Account from "@/models/Account";
import Automation from "@/models/Automation";
import Campaign from "@/models/Campaign";
import Contact from "@/models/Contact";
import Message from "@/models/Message";
import Newsletter from "@/models/Newsletter";
import Suppression from "@/models/Suppression";

export { buildRecipientEmail } from "@/lib/sending-rules";

const QUEUEABLE_STATUSES = ["draft", "scheduled", "paused"];
const WAITING_STATUSES = ["queued", "held"];
const FIRST_SEND_PAUSE_CODE = "first_send_slice";
const RATES_PAUSE_CODE = "high_rates";
const RATE_LIMIT_PAUSE_CODE = "rate_limited";
// Resuming from one of these pauses is the owner accepting the rates: only the hold and block levels stop the send then.
const RATE_PAUSE_CODES = new Set([FIRST_SEND_PAUSE_CODE, RATES_PAUSE_CODE]);
const INSERT_CHUNK_SIZE = 1000;
const PUBLISH_CHUNK_SIZE = 100;
const MINUTE_MS = 60_000;
// A send the email provider's hold paused goes on by itself once a day at most (resumeProviderHeld).
const PROVIDER_RESUME_MS = 24 * 60 * MINUTE_MS;
// QStash may deliver a batch a little before its notBefore.
const SEND_AFTER_SKEW_MS = MINUTE_MS;
// The first check during a send (checkSend), after it starts; it says when the next one is.
const SEND_CHECK_MINUTES = 30;
const DAY_MS = 24 * 60 * MINUTE_MS;
const WELCOME_WINDOW_MS = 10 * 60 * 1000;
// An automation's email (lib/automations.js), which its automation's job settles once the batch is done.
const AUTOMATION_KIND = "automation";
// They take room in the plan's month before they go out. Confirmation emails always go out, so signups never break.
const PLAN_KINDS = new Set([...CAMPAIGN_MESSAGE_KINDS, "welcome", AUTOMATION_KIND]);
// A welcome or automation email skipped for want of room in the plan: an automation's goes out once there's some.
export const MONTH_USED_UP_REASON = "This month's emails are used up";
const WELCOME_HELD_REASON = "The welcome email is in review";
// A send gone on to its readers only leaves out the contacts it would have been the first email to (narrowSend).
const LEFT_OUT_REASON = "Its send went on to its readers, and it would have been their first email";
// Their links have to work, so they go out clean: no tracking pixel or redirect.
const UNTRACKED_KINDS = new Set(["confirmation", "last-chance"]);
// Signing up again resends the confirmation, but a script can't make us mail an address over and over.
const MAX_CONFIRMATIONS_PER_CONTACT = 3;
// Each newsletter's confirmation emails in a day: its plan's LIMITS.confirmationEmailsPerDay is the limit.
const CONFIRMATIONS_PER_DAY = { name: "confirmations-day", window: "1 d" };
// When the provider is full and says nothing more precise.
const DEFAULT_RETRY_SECONDS = 60;
const MAX_RETRY_SECONDS = 3600;
// Why a send stopped halfway; it resumes from the campaign's page once the reason is gone.
const PAUSE_REASONS = {
	[ERROR_CODES.subscriptionRequired]: "the account has no active plan",
	[ERROR_CODES.accountBlocked]: BLOCKED_CAMPAIGN_REASON,
	[ERROR_CODES.planLimitEmails]: "this month's emails are used up",
};
// The provider refusing MailCheap's own setup, not the account's: a key, a cluster, a credential or its approval.
const SETUP_OUTCOMES = new Set([SEND_OUTCOMES.misconfigured, SEND_OUTCOMES.approvalPending]);
// An account's own login refused may be the provider's blip: its batch goes again later, twice within the hour, and
// the third refusal pauses the campaign.
const CREDENTIAL_RETRIES = { name: "credential-refused", limit: 2, window: "1 h" };
// Accounts whose logins the provider refused within the hour: from this many, it's the provider, not one account.
const REFUSED_ACCOUNTS = 2;

let qstash;

// Codes from lib/actions/errors.js, so the API and MCP can tell these apart.
function fail(code, message) {
	return codedError({ code, message });
}

function assertSendingEnabled() {
	if (!isSendingEnabled()) throw fail("sending_disabled", "Sending is off");
}

export function getQStash() {
	if (!process.env.QSTASH_TOKEN) throw fail("unavailable", "QStash is not configured (QSTASH_TOKEN)");
	qstash ??= new Client({ token: process.env.QSTASH_TOKEN });
	return qstash;
}

function formatError(error) {
	return String(error?.message || error).slice(0, 500);
}

// QStash refusing a job (its token, its quota) stops every send, schedule and purge until it's fixed.
async function publishWith(publish) {
	const client = getQStash();
	try {
		return await publish(client);
	} catch (error) {
		await sendAlert({
			accountId: null,
			key: "qstash-refused",
			title: "QStash refused a job",
			detail: `${formatError(error)}.`,
			action: "Sends, schedules and purges can't start until it's fixed: check QSTASH_TOKEN and the plan's quota.",
			link: "https://console.upstash.com/qstash",
		});
		throw error;
	}
}

export function publishJob(request) {
	return publishWith((client) => client.publishJSON(request));
}

// One account's own login refused only shows on the admin page, unless another account's was refused within the
// hour: then the provider is refusing MailCheap, and the admins hear of it.
async function alertCredentialRefused(accountId, error, action) {
	const provider = getEmailProvider();
	await sendAlert({
		accountId: null,
		key: `credential-refused:${accountId}`,
		title: `${provider.name} refused an account's login`,
		detail: `Account ${accountId}: ${formatError(error)}.`,
		action:
			action === "pause"
				? "Its campaign paused on a third refusal within the hour: its owner can resume it."
				: "Its campaign tries again in a few minutes, and pauses on a third refusal within the hour.",
	});
	const accounts = await countRecentAlerts("credential-refused", 60);
	if (accounts < REFUSED_ACCOUNTS) return;
	await sendAlert({
		accountId: null,
		key: `send-refused:${error.outcome}`,
		title: `${provider.name} refuses MailCheap's sends`,
		detail: `It refused the logins of ${accounts} accounts within the hour, account ${accountId} last: ${formatError(error)}.`,
		action: `Their campaigns try again, then pause on a third refusal within the hour: check ${provider.name}'s status, or ask its support.`,
		...(provider.id === "postshiba" && { link: "https://app.postshiba.com" }),
	});
}

// What a failed send does (lib/sending-rules.js), except that an account's login refused twice within the hour already
// pauses its campaign instead of going again.
async function getSendAction(accountId, error) {
	const action = getSendErrorAction(error);
	if (error?.outcome !== SEND_OUTCOMES.credentialRefused) return action;
	return (await isRateLimited({ ...CREDENTIAL_RETRIES, key: String(accountId) })) ? "pause" : action;
}

// No account can fix these, nor SES suspending the whole AWS account, so the admins hear of them.
async function alertSendRefused(accountId, error, action) {
	if (error?.outcome === SEND_OUTCOMES.credentialRefused) return alertCredentialRefused(accountId, error, action);
	if (!SETUP_OUTCOMES.has(error?.outcome) && error?.name !== "AccountSuspendedException") return;
	const provider = getEmailProvider();
	await sendAlert({
		accountId: null,
		key: `send-refused:${error.outcome ?? error.name}`,
		title: `${provider.name} refuses MailCheap's sends`,
		detail: `Account ${accountId}: ${formatError(error)}.`,
		action:
			error.outcome === SEND_OUTCOMES.approvalPending
				? `Readers' emails are refused until ${provider.name} approves the team.`
				: `Campaigns pause and signup emails fail until it's fixed at ${provider.name}: its key, clusters or credentials.`,
		...(provider.id === "postshiba" && { link: "https://app.postshiba.com" }),
	});
}

// The provider refused the account's emails for its IP pool: they went out from the cluster's own IPs, and the account
// is off the pool (Account.postshiba.ipPool).
function alertPoolRefused(accountId, pool) {
	return sendAlert({
		accountId: null,
		key: `ip-pool-refused:${accountId}`,
		title: "PostShiba refused an IP pool",
		detail: `Account ${accountId}: PostShiba refused its emails for the "${pool}" pool. They went out from the cluster's own IPs, and the account is off the pool.`,
		action: "Attach the pool to the bulk cluster, with IPs in it, before putting the account back on it.",
		link: "https://app.postshiba.com",
	});
}

const REFUSED_SIGNUP_EMAILS = {
	confirmation: "Its confirmation emails fail, so new subscribers can't confirm.",
	welcome: "Its welcome emails fail.",
	[AUTOMATION_KIND]: "Its automation turned off, its people waiting where they are.",
	test: "Its test emails fail.",
};

// The provider refusing this customer's own emails (lib/sending-rules.js isCustomerRefusal): the admins hear of each
// campaign it paused, and of each newsletter whose signup or test emails it refuses.
async function alertProviderRefusal({ account, newsletter, campaign, kind, error }) {
	if (!newsletter || !isCustomerRefusal(error)) return;
	const provider = getEmailProvider();
	const waiting = campaign ? await Message.countDocuments({ accountId: account._id, campaignId: campaign._id, status: { $in: WAITING_STATUSES } }) : 0;
	await alertCustomerBlocked({
		account,
		newsletter,
		campaignId: campaign?._id,
		why: `${provider.name} refuses its emails (${getRefusalCode(error)})`,
		what: campaign ? `Its campaign paused with ${formatNumber(waiting)} ${waiting === 1 ? "email" : "emails"} waiting.` : REFUSED_SIGNUP_EMAILS[kind],
		action: `Nothing on their dashboard lifts it: ask ${provider.name} why, or lift it there.${
			!campaign ? "" : provider.id === "postshiba" ? " The campaign goes on by itself once it's lifted." : " Then they resume the campaign."
		}`,
	});
}

// A from address the account can't use, or a check the email itself fails (lib/sending-rules.js).
function sendProblemError(problem, sender) {
	return fail(problem === sender?.problem ? "sender_not_allowed" : "send_check_failed", problem);
}

function senderNotAllowed(problem) {
	return Object.assign(new Error(problem), { name: "SenderNotAllowed" });
}

// Each batch or test reads the account's tenant once, creating it if the plan started without one.
function createTenantLoader(account) {
	let tenant;
	return () => (tenant ??= ensureTenant(account));
}

// sender: the from address checked against the account's domains (lib/sender.js), for every kind of email.
// The email goes through the account's tenant at the email provider (lib/email-provider). contactFields: the sending
// account's own, the only fields its emails print. reader: whose sections it has (lib/sections.js).
async function deliver({ message, content, newsletter, contact, contactFields, sender, getTenant, reader }) {
	if (sender.problem) throw senderNotAllowed(sender.problem);
	const provider = getEmailProvider();
	const tenant = await getTenant();
	const reference = { contactId: contact._id, newsletterId: newsletter._id };
	const baseUrl = getLinkBaseUrl(newsletter);
	const createdAt = new Date(message.createdAt ?? Date.now()).getTime();
	const email = buildRecipientEmail({
		campaign: content,
		newsletter,
		contact,
		contactFields,
		sender,
		reader,
		isTest: message.kind === "test",
		messageId: UNTRACKED_KINDS.has(message.kind) ? null : message._id,
		confirmUrl: message.kind === "confirmation" ? getConfirmUrl(reference, baseUrl, createdAt) : "",
		keepUrl: message.kind === "last-chance" ? getKeepUrl(reference, baseUrl, createdAt) : "",
	});
	const feedbackId = getFeedbackId({
		campaignId: message.campaignId ?? message.automationId,
		newsletterId: newsletter._id,
		accountId: message.accountId,
		kind: message.kind,
	});
	await waitForSendSlot(provider.getSendLane(message.kind));
	const { providerMessageId, poolRefused } = await provider.sendEmail({ tenant, message, email, feedbackId });
	if (poolRefused) await alertPoolRefused(message.accountId, poolRefused);
	return { providerMessageId, sentAt: new Date() };
}

// isHeld: the content check holds the newsletter's own confirmation or last-chance email, so the built-in one goes out.
// automation and stepId: an automation's email, as its step is now.
function getMessageContent({ kind, newsletter, campaign, isHeld = false, automation = null, stepId = null }) {
	if (kind === AUTOMATION_KIND) {
		const step = automation?.steps?.find((item) => item.type === "email" && getStepId(item) === String(stepId));
		return step ? toAutomationEmail(step) : null;
	}
	if (kind === "welcome") return getWelcomeContent(newsletter);
	if (kind === "confirmation") return newsletter ? getConfirmationContent(newsletter, { builtIn: isHeld }) : null;
	if (kind === "last-chance") return newsletter ? getLastChanceContent(newsletter, { builtIn: isHeld }) : null;
	return campaign;
}

// Welcome and confirmation emails share one cap per newsletter, so a signup flood can't burn its sending
// domain's reputation, and a flood on one newsletter doesn't hold up the others' signup emails. Welcome emails
// skipped for want of room never went out, so they don't hold up confirmation emails either.
function countRecentSignupEmails(newsletter) {
	return Message.countDocuments({
		accountId: newsletter.accountId,
		kind: { $in: SIGNUP_MESSAGE_KINDS },
		newsletterId: newsletter._id,
		status: { $ne: "skipped" },
		createdAt: { $gte: new Date(Date.now() - WELCOME_WINDOW_MS) },
	});
}

async function alertSignupCap(newsletter, { cap, canGrow }) {
	await sendAlert({
		accountId: newsletter.accountId,
		key: `welcome-cap:${newsletter.slug}`,
		title: "Signup emails capped",
		detail: `Over ${formatNumber(cap)} welcome and confirmation emails for ${newsletter.name} in 10 minutes. New signups get none until it slows down.${canGrow ? " Bigger plans send more." : ""}`,
		path: getNewsletterPagePath(newsletter._id, "/contacts"),
	});
}

async function alertConfirmationCap(newsletter, { dailyCap, canGrow }) {
	await sendAlert({
		accountId: newsletter.accountId,
		key: `confirmation-cap:${newsletter.slug}`,
		title: "Confirmation emails capped for today",
		detail: `${formatNumber(dailyCap)} confirmation emails for ${newsletter.name} today, its plan's most in a day. Until tomorrow, new signups join without one, and signing up again then sends it.${canGrow ? " Bigger plans send more." : ""}`,
		path: getNewsletterPagePath(newsletter._id, "/contacts"),
		cooldownMinutes: 24 * 60,
	});
}

// The signup emails a newsletter can send now within its 10-minute cap (room), for those that waited for its review
// (lib/signup-holds.js), which go out without crossing it. problem: why its account can't send them at all.
export async function countSignupEmailsLeft(newsletter) {
	await connectDb();
	const [recent, signup] = await Promise.all([countRecentSignupEmails(newsletter), readSignupAccount(newsletter)]);
	return { room: signup.problem ? 0 : Math.max(0, signup.cap - recent), problem: signup.problem };
}

// The segments each campaign's sections name (lib/sections.js), and which of the batch's readers are in each: read as
// the batch goes out, like a campaign's own segment. A lookup that fails fails the batch, which goes again: an email
// never goes out without its reader's sections known.
async function findSectionMembers(account, campaigns, messages) {
	const members = new Map();
	for (const [campaignId, campaign] of campaigns) {
		const segmentIds = campaign.format === "rich" ? listSectionSegmentIds(campaign.html) : [];
		if (segmentIds.length === 0) continue;
		const segments = await findSectionSegments(account, campaign.newsletterId, segmentIds);
		const contactIds = messages
			.filter(({ kind, campaignId: id }) => kind === "campaign" && String(id) === campaignId)
			.map(({ contactId }) => contactId);
		members.set(campaignId, await findSegmentMembers(account, contactIds, segments));
	}
	return members;
}

async function findByIds(Model, accountId, ids, select = null) {
	const uniqueIds = [...new Set(ids.filter(Boolean).map(String))];
	if (uniqueIds.length === 0) return new Map();
	const query = Model.find({ accountId, _id: { $in: uniqueIds } });
	const documents = await (select ? query.select(select) : query).lean();
	return new Map(documents.map((document) => [String(document._id), document]));
}

// The newsletters' own welcome, confirmation and last-chance emails among these messages that the content check holds
// (lib/signup-email-review.js), checked now if their content never was: "<newsletter id>:<message kind>".
async function findHeldSignupEmails(account, messages, newsletters) {
	const reviewKinds = new Map(SIGNUP_EMAIL_KINDS.map((kind) => [SIGNUP_EMAIL_MESSAGE_KINDS[kind], kind]));
	const pairs = new Set(messages.filter(({ kind }) => reviewKinds.has(kind)).map(({ newsletterId, kind }) => `${newsletterId}:${kind}`));
	const held = new Set();
	for (const pair of pairs) {
		const [newsletterId, kind] = pair.split(":");
		const newsletter = newsletters.get(newsletterId);
		if (newsletter && (await reviewSignupEmail({ account, newsletter, kind: reviewKinds.get(kind) })).held) held.add(pair);
	}
	return held;
}

async function findAccount(accountId) {
	const account = isObjectIdString(String(accountId)) ? await Account.findById(accountId).lean() : null;
	if (!account) throw fail("not_found", "Account not found");
	return account;
}

// isQuiet: the account's block that comes with it already tells the owner.
async function pauseCampaign({ accountId, campaignId, reason, code, isQuiet = false, isUrgent = false }) {
	const { modifiedCount } = await Campaign.updateOne(
		{ accountId, _id: campaignId, status: "sending" },
		{ $set: { status: "paused", pauseReason: reason, ...(code && { pauseCode: code }) }, ...(!code && { $unset: { pauseCode: 1 } }) }
	);
	if (!modifiedCount || isQuiet) return;
	await sendAlert({
		accountId,
		key: `campaign-paused-${campaignId}`,
		title: "Campaign paused",
		detail: reason,
		path: `/campaigns/${campaignId}`,
		cooldownMinutes: 1,
		isUrgent,
	});
}

// Gmail's spam rate for the account between the pause and block levels (lib/postmaster.js): its sends pause as a send
// over the pause level does, and one its owner resumed from such a pause goes on until the block level.
export async function pauseSendingCampaigns(accountId, reason) {
	await connectDb();
	const campaigns = await Campaign.find({ accountId, status: "sending", ratesAcceptedAt: null }).select({ _id: 1 }).lean();
	for (const { _id } of campaigns) await pauseCampaign({ accountId, campaignId: _id, reason, code: RATES_PAUSE_CODE });
	return campaigns.map(({ _id }) => String(_id));
}

// Gmail rate limiting a domain (lib/send-backoff.js): the sends still going out from it, of all the newsletters sending
// from it, pause, and each goes on by itself at resumeAt (resumeRateLimited), at the pace Gmail's readers get from then.
export async function pauseRateLimitedSends({ accountId, newsletterIds, reason, resumeAt }) {
	await connectDb();
	const campaigns = await Campaign.find({ accountId, newsletterId: { $in: newsletterIds }, status: "sending" }).select({ _id: 1 }).lean();
	for (const { _id } of campaigns) {
		await pauseCampaign({ accountId, campaignId: _id, reason, code: RATE_LIMIT_PAUSE_CODE });
		await publishJob({
			url: `${getAppUrl()}/api/jobs/resume-send`,
			body: { accountId: String(accountId), campaignId: String(_id) },
			notBefore: Math.floor(resumeAt.getTime() / 1000),
		});
	}
	return campaigns.map(({ _id }) => String(_id));
}

// Runs when QStash delivers it: a send a rate limit paused goes on, unless its owner resumed or canceled it since. One
// that can't (the account blocked, the month's emails used up) stays paused and says why, for its owner to resume.
export async function resumeRateLimited({ accountId, campaignId }) {
	if (!isObjectIdString(String(accountId)) || !isObjectIdString(String(campaignId))) return { skipped: "invalid job" };
	await connectDb();
	const campaign = await Campaign.findOne({ accountId, _id: campaignId }).select({ status: 1, pauseCode: 1 }).lean();
	if (!campaign) return { skipped: "campaign not found" };
	if (campaign.status !== "paused" || campaign.pauseCode !== RATE_LIMIT_PAUSE_CODE) return { skipped: `campaign is ${campaign.status}` };
	try {
		return { resumed: true, ...(await queueCampaign({ accountId, campaignId })) };
	} catch (error) {
		if (typeof error?.code !== "string") throw error;
		await Campaign.updateOne(
			{ accountId, _id: campaignId, status: "paused", pauseCode: RATE_LIMIT_PAUSE_CODE },
			{ $set: { pauseReason: `it couldn't go on by itself: ${formatError(error)}` }, $unset: { pauseCode: 1 } }
		);
		return { skipped: formatError(error) };
	}
}

// Runs once the email provider lifted the hold that paused a send (lib/postshiba-status.js): it goes on where it stopped,
// unless its owner resumed or canceled it since, or it went on by itself less than a day ago, as a hold that comes back
// would pause it again. One that can't go on stays paused for its owner to resume, and says why: the account blocked,
// without a plan or the month's emails used up keep their own code, as a send they stop midway does, so its page shows
// what to do. { skipped, code } then.
export async function resumeProviderHeld({ accountId, campaignId, now = new Date() }) {
	await connectDb();
	const { modifiedCount } = await Campaign.updateOne(
		{
			accountId,
			_id: campaignId,
			status: "paused",
			pauseCode: PROVIDER_HOLD_PAUSE_CODE,
			$or: [{ providerResumedAt: null }, { providerResumedAt: { $lte: new Date(now.getTime() - PROVIDER_RESUME_MS) } }],
		},
		{ $set: { providerResumedAt: now } }
	);
	if (!modifiedCount) return { skipped: "not held, or it went on less than a day ago" };
	try {
		return { resumed: true, ...(await queueCampaign({ accountId, campaignId })) };
	} catch (error) {
		if (typeof error?.code !== "string") throw error;
		const isStop = Object.values(ERROR_CODES).includes(error.code);
		await Campaign.updateOne(
			{ accountId, _id: campaignId, status: "paused", pauseCode: PROVIDER_HOLD_PAUSE_CODE },
			isStop
				? { $set: { pauseCode: error.code, pauseReason: PAUSE_REASONS[error.code] ?? formatError(error) } }
				: { $set: { pauseReason: `it couldn't go on by itself: ${formatError(error)}` }, $unset: { pauseCode: 1 } }
		);
		return { skipped: formatError(error), code: error.code };
	}
}

// A send its account's last unblock caught midway counts only the emails it sent since (Account.unblockedAt), so
// resuming it doesn't block the account again over the bounces the admin already settled, and one an admin let go on
// after a hold only those since (sendCheck.releasedAt). since: then, or null when the whole send counts.
async function readCampaignRates(campaign) {
	const account = await Account.findById(campaign.accountId).select({ unblockedAt: 1 }).lean();
	const since = latestDate(account?.unblockedAt, campaign.sendCheck?.releasedAt);
	if (!since || !campaign.startedAt || campaign.startedAt >= since) return { stats: campaign.stats, lastChance: campaign.lastChance, since: null };
	const [counts] = await Message.aggregate([
		{ $match: { accountId: campaign.accountId, campaignId: campaign._id, kind: { $in: CAMPAIGN_MESSAGE_KINDS }, sentAt: { $gte: since } } },
		{
			$group: {
				_id: null,
				sent: { $sum: 1 },
				bounced: { $sum: { $cond: [{ $ifNull: ["$bouncedAt", false] }, 1, 0] } },
				complained: { $sum: { $cond: [{ $ifNull: ["$complainedAt", false] }, 1, 0] } },
				signupComplained: { $sum: { $cond: [{ $and: [{ $ifNull: ["$complainedAt", false] }, { $eq: ["$recentSignup", true] }] }, 1, 0] } },
				refused: { $sum: { $cond: [{ $ifNull: ["$refusedAt", false] }, 1, 0] } },
				unsubscribed: { $sum: { $cond: [{ $ifNull: ["$unsubscribedAt", false] }, 1, 0] } },
			},
		},
	]);
	return { stats: counts ?? {}, lastChance: {}, since };
}

// Inboxes' refusals pause a send and never block its account, so its owner can resume it: the admins hear of it, to look
// at where its list came from.
async function alertGmailRefusals(campaign, reason) {
	const newsletter = await Newsletter.findOne({ accountId: campaign.accountId, _id: campaign.newsletterId }).select({ name: 1, sendingDomain: 1 }).lean();
	const sender = newsletter ? `${newsletter.name}${newsletter.sendingDomain ? ` (${newsletter.sendingDomain})` : ""}, ` : "";
	await sendAlert({
		accountId: null,
		key: `gmail-refusals:${campaign._id}`,
		title: "Inboxes refuse a campaign as unsolicited",
		detail: `${sender}account ${campaign.accountId}, campaign ${campaign._id}: ${reason}`,
		action: "Its send paused, and its owner can resume it. Look at where its contacts came from, and block the account if they never asked for its emails.",
		path: `/admin/campaigns/${campaign._id}`,
		cooldownMinutes: 24 * 60,
	});
}

// Unsubscribes pause a send and never block its account: the admin page shows it, for a look at where its list came from.
async function alertUnsubscribes(campaign, reason) {
	await sendAlert({
		accountId: null,
		key: `unsubscribe-rate:${campaign._id}`,
		title: "A campaign paused over its unsubscribes",
		detail: `Account ${campaign.accountId}, campaign ${campaign._id}: ${reason}`,
		action: "Its owner can resume it. Many readers leaving is a list that didn't expect these emails: look at where it came from.",
		path: `/admin/campaigns/${campaign._id}`,
		cooldownMinutes: 24 * 60,
	});
}

// Over the block level a send blocks its whole account, which pauses it with the others: "block". Over the pause
// level it pauses alone and its owner is emailed: "pause", unless its owner resumed it from such a pause already
// (ratesAcceptedAt), and then only the hold and block levels stop it. What MailCheap Cloud's count takes out for an
// admin's look (holdReason) holds the send for one instead, and so do refusals over the hold level, even once it paused
// for its rates, so its owner can't resume it, and complaints of new form signups past the block level once its owner
// resumed: "hold".
async function stopIfUnhealthy(accountId, campaignId) {
	const campaign = await Campaign.findOne({
		accountId,
		_id: campaignId,
		$or: [{ status: "sending" }, { status: "paused", pauseCode: { $in: [...RATE_PAUSE_CODES] } }],
	})
		.select("accountId newsletterId subject status startedAt stats lastChance ratesAcceptedAt sendCheck")
		.lean();
	if (!campaign) return null;
	const isPaused = campaign.status === "paused";
	const rates = await readCampaignRates(campaign);
	const counts = await siteExtensions.adjustRates(sumCampaignRates(rates.stats, rates.lastChance), {
		accountId,
		campaignId,
		sentSince: rates.since,
		ignoresPause: Boolean(campaign.ratesAcceptedAt),
	});
	if (counts.holdReason && !isPaused) {
		const account = await Account.findById(accountId).lean();
		return (await holdSend({ account, campaign, reason: counts.holdReason })) ? "hold" : null;
	}
	const problem = getCampaignRateProblem(counts);
	if (problem?.level === "hold") {
		const account = await Account.findById(accountId).lean();
		if (isBlocked(account)) return null;
		return (await holdSend({ account, campaign, reason: problem.reason, pausedCodes: [...RATE_PAUSE_CODES] })) ? "hold" : null;
	}
	if (isPaused) return null;
	if (problem?.isFromSignups && campaign.ratesAcceptedAt) {
		const account = await Account.findById(accountId).lean();
		return (await holdSend({ account, campaign, reason: problem.reason })) ? "hold" : null;
	}
	if (!problem || (problem.level === "pause" && campaign.ratesAcceptedAt)) return null;
	if (problem.level === "block") {
		await blockAccount(accountId, { reason: problem.reason, by: "campaign" });
		await pauseCampaign({ accountId, campaignId, reason: BLOCKED_CAMPAIGN_REASON, code: ERROR_CODES.accountBlocked, isQuiet: true });
	} else {
		await pauseCampaign({ accountId, campaignId, reason: problem.reason, code: RATES_PAUSE_CODE });
		if (problem.metric === "refusal") await alertGmailRefusals(campaign, problem.reason);
		if (problem.metric === "unsubscribe") await alertUnsubscribes(campaign, problem.reason);
	}
	return problem.level;
}

// After each bounce, complaint, refusal or unsubscribe (lib/email-events.js, app/api/unsubscribe): its campaign's own rates count at once instead of at its
// next batch, which can wait hours behind the account's other sends. Only a campaign still sending can stop, or one paused
// for its rates whose refusals go on past the hold level.
export async function recheckCampaign({ accountId, campaignId }) {
	await connectDb();
	return stopIfUnhealthy(accountId, campaignId);
}

const SIGNUP_TRAP_REASON =
	"An email reached a spam trap that signed up through your form in the last few days, as a script filling in your form would. Check its latest signups, then resume";

// A spam trap a form signed up in the last LIMITS.signupDays (lib/email-events.js): its send pauses for its owner instead
// of the account's block, and the admin page shows it. A signup email has no send to pause.
export async function pauseForSignupTrap({ accountId, message, detail }) {
	await connectDb();
	if (message.campaignId && CAMPAIGN_MESSAGE_KINDS.includes(message.kind)) {
		await pauseCampaign({ accountId, campaignId: message.campaignId, reason: SIGNUP_TRAP_REASON, code: RATES_PAUSE_CODE });
	}
	if (message.automationId && message.kind === AUTOMATION_KIND) {
		await pauseAutomation({ accountId, automationId: message.automationId, reason: SIGNUP_TRAP_REASON, code: RATES_PAUSE_CODE });
	}
	await sendAlert({
		accountId: null,
		key: `signup-trap:${accountId}`,
		title: "A spam trap signed up through a form",
		detail: `Account ${accountId}: ${detail}. It signed up in the last ${LIMITS.signupDays} days, so its send paused instead of the account's block.`,
		action: "Look at the newsletter's latest form signups: many from one place at once are a script's.",
		path: message.campaignId ? `/admin/campaigns/${message.campaignId}` : "/admin",
		cooldownMinutes: 60,
	});
}

async function settleCampaign(accountId, campaignId) {
	if (await stopIfUnhealthy(accountId, campaignId)) return;
	if (await Message.exists({ accountId, campaignId, kind: { $in: CAMPAIGN_MESSAGE_KINDS }, status: { $in: WAITING_STATUSES } })) return;
	// A campaign sent in steps keeps the date of its first step.
	const sent = await Campaign.findOneAndUpdate(
		{ accountId, _id: campaignId, status: "sending" },
		{ $set: { status: "sent", finishedAt: new Date() }, $min: { sentAt: new Date() }, $unset: { sendingUntil: 1 } },
		{ returnDocument: "after", projection: { accountId: 1, subject: 1, stats: 1 } }
	).lean();
	if (sent?.stats?.sent > 0) await notifyCampaignSent(sent);
}

async function insertIgnoringDuplicates(messages) {
	if (messages.length === 0) return;
	try {
		await Message.insertMany(messages, { ordered: false });
	} catch (error) {
		// Mongoose copies the driver's WriteErrors, which keeps the code on `err`.
		const codes = (error?.writeErrors ?? []).map(({ err, code }) => err?.code ?? code);
		const isOnlyDuplicates =
			codes.length > 0 ? codes.every((code) => code === 11000) : error?.code === 11000;
		if (!isOnlyDuplicates) throw error;
	}
}

async function* inChunks(items, size) {
	let pending = [];
	for await (const item of items) {
		pending.push(item);
		if (pending.length === size) {
			yield pending;
			pending = [];
		}
	}
	if (pending.length > 0) yield pending;
}

// emailed: the contacts that got an issue before issues were told apart from signup emails (findEmailedBefore).
function toMessages(campaign, kind, contacts, emailed = new Set(), now = Date.now()) {
	return contacts.map((contact) => ({
		kind,
		accountId: campaign.accountId,
		campaignId: campaign._id,
		newsletterId: campaign.newsletterId,
		contactId: contact._id,
		email: contact.email,
		provider: mailboxProvider(contact.email),
		...(kind === "campaign" && !contact.lastIssueAt && !emailed.has(String(contact._id)) && { firstSend: true }),
		...(isRecentSignup(contact, now) && { recentSignup: true }),
	}));
}

// Only an issue makes a contact one the account emailed: a welcome or confirmation email doesn't. Contacts emailed before
// lastIssueAt was kept are looked up in their messages, which an issue sets from then on.
async function findEmailedBefore(campaign, contacts) {
	const unsure = contacts.filter(({ lastSentAt, lastIssueAt }) => lastSentAt && !lastIssueAt).map(({ _id }) => _id);
	if (unsure.length === 0) return new Set();
	const ids = await Message.distinct("contactId", {
		accountId: campaign.accountId,
		contactId: { $in: unsure },
		kind: { $in: CAMPAIGN_MESSAGE_KINDS },
		sentAt: { $type: "date" },
	});
	return new Set(ids.map(String));
}

// Contacts this campaign already reached: an earlier step, or an attempt that stopped halfway.
async function findPreviousMessages(campaign) {
	const messages = await Message.find({
		accountId: campaign.accountId,
		campaignId: campaign._id,
		kind: { $in: CAMPAIGN_MESSAGE_KINDS },
	})
		.select({ _id: 0, contactId: 1, kind: 1 })
		.lean();
	return new Map(messages.map(({ contactId, kind }) => [String(contactId), kind]));
}

function findSuppressedEmails(accountId) {
	return Suppression.distinct("email", { accountId });
}

// Active, unsuppressed contacts of the campaign's segment, or of the whole list, most engaged first. With the list
// cleanup on, the limit counts issue recipients only, so it's applied while walking (lib/cleanup.js splitAudience).
async function findAudience({ campaign, settings, audienceLimit }) {
	const { filter, sort, limit } = buildAudienceQuery({
		accountId: campaign.accountId,
		newsletterId: campaign.newsletterId,
		suppressedEmails: await findSuppressedEmails(campaign.accountId),
		audienceLimit,
		segmentFilter: await findCampaignSegmentFilter(campaign),
	});
	const newness = { lastSentAt: 1, lastIssueAt: 1, formSignupAt: 1 };
	const query = Contact.find(filter)
		.sort(sort)
		.select(settings.enabled ? { ...CLEANUP_FIELDS, ...newness } : { email: 1, ...newness })
		.lean();
	if (limit && !settings.enabled) query.limit(limit);
	const previous = settings.enabled ? await findPreviousMessages(campaign) : new Map();
	return { contacts: query.cursor(), limit, previous };
}

async function makeDormant(campaign, contacts) {
	if (contacts.length === 0) return;
	// A sign of life since the walk read them sets ignoredIssues back to 0: those contacts stay.
	const moved = await moveContacts(
		{ accountId: campaign.accountId, _id: { $in: contacts.map(({ _id }) => _id) }, ignoredIssues: { $gt: 0 } },
		{ from: ["active"], to: "dormant", via: "cleanup" }
	);
	if (moved > 0) {
		await Campaign.updateOne(
			{ accountId: campaign.accountId, _id: campaign._id },
			{ $inc: { "lastChance.dormant": moved } }
		);
	}
}

// The list cleanup as a send applies it: always on MailCheap Cloud, with the date this send went on to its readers only
// (narrowSend), for its next steps.
function getSendCleanup(newsletter, campaign) {
	return { ...getCleanupSettings(newsletter, { isAlwaysOn: isCloud() }), readersOnlyAt: campaign?.sendCheck?.readersOnlyAt ?? null };
}

async function insertCampaignMessages(campaign, newsletter) {
	const settings = getSendCleanup(newsletter, campaign);
	const { contacts, limit, previous } = await findAudience({ campaign, settings, audienceLimit: campaign.audienceLimit });
	const now = Date.now();
	let remaining = limit ?? Infinity;
	for await (const group of inChunks(contacts, INSERT_CHUNK_SIZE)) {
		const split = splitAudience(group, { settings, limit: remaining, previous, now });
		const emailed = await findEmailedBefore(campaign, split.issue);
		await insertIgnoringDuplicates(toMessages(campaign, "campaign", split.issue, emailed, now));
		await insertIgnoringDuplicates(toMessages(campaign, "last-chance", split.lastChance, undefined, now));
		await makeDormant(campaign, split.dormant);
		remaining -= split.issue.length + split.received;
		if (remaining <= 0) break;
	}
}

// What the list cleanup would do at this send: one read-only walk over the whole list.
async function walkCleanupPreview(campaign, settings) {
	const { contacts, previous } = await findAudience({ campaign, settings });
	const preview = emptyPreview();
	const now = Date.now();
	for await (const group of inChunks(contacts, INSERT_CHUNK_SIZE)) addToPreview(preview, group, { settings, previous, now });
	return preview;
}

export async function getCleanupPreview({ accountId, campaignId }) {
	if (!isObjectIdString(String(campaignId))) throw fail("not_found", "Campaign not found");
	await connectDb();
	const campaign = await Campaign.findOne({ accountId, _id: campaignId })
		.select({ accountId: 1, newsletterId: 1, segmentId: 1, exceptSegmentIds: 1, "sendCheck.readersOnlyAt": 1 })
		.lean();
	if (!campaign) throw fail("not_found", "Campaign not found");
	const newsletter = await Newsletter.findOne({ accountId, _id: campaign.newsletterId }).select({ slug: 1, cleanup: 1 }).lean();
	const settings = getSendCleanup(newsletter, campaign);
	if (!settings.enabled) return { enabled: false };
	return { enabled: true, ...(await walkCleanupPreview(campaign, settings)) };
}

// The emails a send would add, counted before anything is written: the list cleanup makes contacts
// dormant as the send walks the list, so the plan check can't wait for that walk.
async function countNewEmails({ campaign, newsletter, audienceLimit, issuesSoFar = 0 }) {
	const settings = getSendCleanup(newsletter, campaign);
	if (settings.enabled) {
		const { issue, lastChance } = summarizePreview(await walkCleanupPreview(campaign, settings), audienceLimit);
		return Math.max(0, issue - issuesSoFar) + lastChance;
	}
	const { filter, limit } = buildAudienceQuery({
		accountId: campaign.accountId,
		newsletterId: campaign.newsletterId,
		suppressedEmails: await findSuppressedEmails(campaign.accountId),
		audienceLimit,
		segmentFilter: await findCampaignSegmentFilter(campaign),
	});
	const audience = await Contact.countDocuments(filter);
	return Math.max(0, Math.min(limit ?? Infinity, audience) - issuesSoFar);
}

function countQueuedEmails(campaign) {
	return Message.countDocuments({
		accountId: campaign.accountId,
		campaignId: campaign._id,
		kind: { $in: CAMPAIGN_MESSAGE_KINDS },
		status: { $in: WAITING_STATUSES },
	});
}

function publishFirstSendCheck(campaign, at) {
	return publishJob({
		url: `${getAppUrl()}/api/jobs/check-first-send`,
		body: { accountId: String(campaign.accountId), campaignId: String(campaign._id) },
		notBefore: Math.floor(at.getTime() / 1000),
	});
}

// A check that waits moves the time its step shows (firstSend.checkAt), unless another check let that step go meanwhile.
async function recheckFirstSend(campaign, at) {
	if (campaign.firstSend) {
		await Campaign.updateOne(
			{ accountId: campaign.accountId, _id: campaign._id, "firstSend.step": campaign.firstSend.step ?? null },
			{ $set: { "firstSend.checkAt": at } }
		);
	}
	await publishFirstSendCheck(campaign, at);
}

// A random sample of the held never-mailed contacts back in the queue, or all of them (size null): a list sorted by where
// its addresses came from can't hide its worst part behind its best. The ones it released.
async function releaseHeld(campaign, size = null) {
	if (size === 0) return [];
	const held = { accountId: campaign.accountId, campaignId: campaign._id, status: "held" };
	const released =
		size === null
			? await Message.find(held).sort({ _id: 1 }).select({ _id: 1, provider: 1 }).lean()
			: await Message.aggregate([{ $match: held }, { $sample: { size } }, { $project: { _id: 1, provider: 1 } }]);
	for (const group of chunk(released, INSERT_CHUNK_SIZE)) {
		await Message.updateMany(
			{ accountId: campaign.accountId, _id: { $in: group.map(({ _id }) => _id) }, status: "held" },
			{ $set: { status: "queued" } }
		);
	}
	return released;
}

function sum(values) {
	return values.reduce((total, value) => total + value, 0);
}

// One first send at a time for an account: another one still holding contacts, its steps started or older than this one,
// goes first, so several campaigns can't each send their first step side by side. Two waiting never wait for each other.
function isBehindAnotherFirstSend(campaign) {
	return Campaign.exists({
		accountId: campaign.accountId,
		_id: { $ne: campaign._id },
		status: "sending",
		"firstSend.held": { $gt: 0 },
		$or: [{ "firstSend.step": { $gte: 1 } }, { _id: { $lt: campaign._id } }],
	});
}

// The new contacts the account's other sends and its automations emailed since then, which a send's steps count as its
// first ones.
function countEarlierNewContacts(campaign, since) {
	return Message.countDocuments({
		accountId: campaign.accountId,
		kind: { $in: NEW_CONTACT_KINDS },
		firstSend: true,
		campaignId: { $ne: campaign._id },
		sentAt: { $gte: since },
	});
}

// Never-mailed contacts go in steps (lib/first-send.js), counted across the account: the new contacts its other sends
// emailed in the last FIRST_SEND.accountDays come first, so a list sent in pieces, by segment, a little more at a time or
// from several newsletters, still goes in steps, each judged with them (firstSend.accountSince). They all wait as "held",
// a random first step goes now (step 0 while another first send of the account goes first), and checkFirstSend lets each
// next step go once the one before it has its results.
async function holdFirstSendRest(campaign) {
	const filter = { accountId: campaign.accountId, campaignId: campaign._id, kind: "campaign", status: "queued", firstSend: true };
	const neverMailed = await Message.countDocuments(filter);
	const accountSince = new Date(Date.now() - FIRST_SEND.accountDays * 24 * 60 * MINUTE_MS);
	const earlier = neverMailed > 0 ? await countEarlierNewContacts(campaign, accountSince) : 0;
	const steps = getAccountSteps(neverMailed, earlier);
	if (!steps) return null;
	const isBehind = Boolean(await isBehindAnotherFirstSend(campaign));
	await Message.updateMany(filter, { $set: { status: "held" } });
	if (!isBehind) await releaseHeld(campaign, steps[0]);
	const checkAt = new Date(Date.now() + (isBehind ? FIRST_SEND.recheckMinutes : FIRST_SEND.waitMinutes) * MINUTE_MS);
	const firstSend = {
		steps,
		step: isBehind ? 0 : 1,
		slice: steps[0],
		held: sum(steps.slice(isBehind ? 0 : 1)),
		checkAt,
		...(earlier > 0 && { accountSince }),
	};
	await Campaign.updateOne({ accountId: campaign.accountId, _id: campaign._id }, { $set: { firstSend } });
	await publishFirstSendCheck(campaign, checkAt);
	return firstSend;
}

// The next step of new contacts back in the queue, or every one still held after the last, and its check published.
// The step is claimed first, so a check delivered twice releases it once: null for the one that came second. resumedAt:
// its owner resumed it after a step over the pause level, which splits what's held into steps the second one's size
// (getResumeStepSize), so the rest never goes at once. From a resume on, each step is judged on its own emails, its
// check counting from its release (firstSend.since). checksLeft: the checks still to come, the one published included.
async function releaseNextStep(campaign, { resumedAt = null } = {}) {
	const step = campaign.firstSend?.step ?? 1;
	const isResumed = Boolean(resumedAt ?? campaign.firstSend?.since);
	let steps = Array.isArray(campaign.firstSend?.steps) ? campaign.firstSend.steps : null;
	if (resumedAt) {
		const held = await Message.countDocuments({ accountId: campaign.accountId, campaignId: campaign._id, status: "held" });
		const size = getResumeStepSize(steps ? sum(steps) : held);
		const done = Array.from({ length: step }, (_, index) => steps?.[index] ?? 0);
		steps = [...done, ...Array.from({ length: Math.ceil(held / size) }, (_, index) => Math.min(size, held - index * size))];
	}
	const isLast = !steps || step + 1 >= steps.length;
	const checkAt = isLast ? null : new Date(Date.now() + FIRST_SEND.waitMinutes * MINUTE_MS);
	const { modifiedCount } = await Campaign.updateOne(
		{ accountId: campaign.accountId, _id: campaign._id, "firstSend.step": campaign.firstSend?.step ?? null },
		{
			$set: {
				...(resumedAt && { "firstSend.steps": steps }),
				...(isLast
					? { "firstSend.checkedAt": new Date(), "firstSend.step": steps?.length ?? 2, "firstSend.held": 0 }
					: { "firstSend.step": step + 1, "firstSend.checkAt": checkAt, "firstSend.held": sum(steps.slice(step + 1)) }),
				...(isResumed && { "firstSend.since": resumedAt ?? new Date() }),
			},
		}
	);
	if (!modifiedCount) return null;
	const released = await releaseHeld(campaign, isLast ? null : steps[step]);
	if (checkAt) await publishFirstSendCheck(campaign, checkAt);
	return { released, step: step + 1, checksLeft: isLast ? 0 : steps.length - step - 1 };
}

// Resuming a send that held contacts back: after a step over the pause level, its owner lets the rest go in steps the
// second one's size, each judged like the ones before on its own emails; any other pause checks the steps so far again
// first. checksLeft: the steps' checks still to come.
async function resumeHeldMessages(campaign) {
	const held = { accountId: campaign.accountId, campaignId: campaign._id, status: "held" };
	if (campaign.pauseCode === FIRST_SEND_PAUSE_CODE) {
		if (!(await Message.exists(held))) return { checksLeft: 0 };
		return { checksLeft: (await releaseNextStep(campaign, { resumedAt: new Date() }))?.checksLeft ?? 0 };
	}
	if (await Message.exists(held)) await recheckFirstSend(campaign, new Date());
	return { checksLeft: 0 };
}

function latestDate(...dates) {
	const times = dates.filter(Boolean).map((date) => new Date(date).getTime());
	return times.length > 0 ? new Date(Math.max(...times)) : null;
}

// The never-mailed contacts the steps let go so far: the ones not out yet, which the check waits for (due), the last of
// them the pace sends later (dueAt), then of the ones sent since the account's last unblock: those still without a result
// (pending: a refusal is one, though it stays sent), when the last went out, and their bounces, complaints and refusals.
// A send whose steps count the account's earlier new contacts (firstSend.accountSince), its automations' included, has them
// with its own (across).
async function countFirstSendSent(campaign, since) {
	const isCounted = { $gte: ["$sentAt", since ?? new Date(0)] };
	const [[own], [earlier]] = await Promise.all([
		Message.aggregate([
			{ $match: { accountId: campaign.accountId, campaignId: campaign._id, kind: { $in: CAMPAIGN_MESSAGE_KINDS }, firstSend: true, status: { $ne: "held" } } },
			{
				$group: {
					_id: null,
					due: { $sum: { $cond: [{ $eq: ["$status", "queued"] }, 1, 0] } },
					dueAt: { $max: { $cond: [{ $eq: ["$status", "queued"] }, "$sendAfter", null] } },
					...countResults(isCounted),
				},
			},
		]),
		campaign.firstSend?.accountSince
			? Message.aggregate([
					{
						$match: {
							accountId: campaign.accountId,
							kind: { $in: NEW_CONTACT_KINDS },
							firstSend: true,
							campaignId: { $ne: campaign._id },
							sentAt: { $gte: latestDate(campaign.firstSend.accountSince, since) },
						},
					},
					{ $group: { _id: null, ...countResults(true) } },
				])
			: [],
	]);
	const counts = { due: own?.due ?? 0, dueAt: own?.dueAt ?? null, lastSentAt: own?.lastSentAt ?? null };
	for (const field of RESULT_FIELDS) counts[field] = own?.[field] ?? 0;
	if (!campaign.firstSend?.accountSince) return counts;
	const across = { lastSentAt: latestDate(own?.lastSentAt, earlier?.lastSentAt) };
	for (const field of RESULT_FIELDS) across[field] = counts[field] + (earlier?.[field] ?? 0);
	return { ...counts, across };
}

// A step's emails still mostly without results FIRST_SEND.resultsWaitMinutes after the last went out: the provider or its
// events are late, so the admins hear of it while the next step keeps waiting.
function alertFirstSendWaiting(campaign, sent) {
	return sendAlert({
		accountId: null,
		key: `first-send-waiting:${campaign._id}`,
		title: "A first send waits for its results",
		detail: `${sent.pending} of the ${sent.sent} first emails of campaign ${campaign._id} (account ${campaign.accountId}) have no delivery, bounce or refusal ${FIRST_SEND.resultsWaitMinutes} minutes after they went out. Its next step waits until ${formatPercent(FIRST_SEND.minResultsShare)} of them have one.`,
		action: "Check the email provider's status and its events: the step goes on by itself once they arrive.",
		path: `/admin/campaigns/${campaign._id}`,
		cooldownMinutes: 6 * 60,
	});
}

// A first send's emails since `since`, judged the way its steps are: once they're all out, its Gmail readers the pace sends
// later included, since judged without them it would read as its other addresses alone, like a list's company addresses;
// then on what came back: nearly all of it, or past the wait, enough that what's still on its way is mostly Gmail
// delivering late. Its own emails, and with the account's earlier new contacts when it counts them, each on its own: the
// earlier ones' results can't make up for its own. { sent, isWaiting } once the next check is set; { sent, holdReason }
// for an admin's look, over the hold level or what MailCheap Cloud's count takes out; { sent, problem } over the block or
// pause level; { sent } when they look right. describe: a problem's words (lib/first-send.js).
async function judgeFirstSendEmails(campaign, { since, describe }) {
	const recheckAt = (at) => recheckFirstSend(campaign, new Date(Math.max(at, Date.now()) + FIRST_SEND.recheckMinutes * MINUTE_MS));
	const sent = await countFirstSendSent(campaign, since);
	if (sent.due > 0) {
		await recheckAt(sent.dueAt ? new Date(sent.dueAt).getTime() : 0);
		return { sent, isWaiting: true };
	}
	const own = Object.fromEntries(RESULT_FIELDS.map((field) => [field, sent[field]]));
	const groups = [own, sent.across].filter(Boolean);
	const isPastWait = Date.now() - new Date(sent.lastSentAt ?? Date.now()).getTime() >= FIRST_SEND.resultsWaitMinutes * MINUTE_MS;
	const unsettled = findUnsettled(groups, isPastWait);
	if (unsettled) {
		if (isPastWait) await alertFirstSendWaiting(campaign, unsettled);
		await recheckFirstSend(campaign, new Date(Date.now() + (isPastWait ? FIRST_SEND.waitMinutes : FIRST_SEND.recheckMinutes) * MINUTE_MS));
		return { sent, isWaiting: true };
	}
	const scope = { accountId: campaign.accountId, firstSend: true };
	const judged = await Promise.all([
		siteExtensions.adjustRates(own, { ...scope, campaignId: campaign._id, sentSince: since }),
		sent.across && siteExtensions.adjustRates(sent.across, { ...scope, sentSince: latestDate(campaign.firstSend.accountSince, since) }),
	]);
	const holdReason = judged.find((counts) => counts?.holdReason)?.holdReason;
	if (holdReason) return { sent, holdReason };
	const problems = judged.filter(Boolean).map(describe).filter(Boolean);
	const problem = problems.find(({ level }) => level === "block") ?? problems.find(({ level }) => level === "hold") ?? problems[0] ?? null;
	if (problem?.level === "hold") return { sent, holdReason: problem.reason };
	return { sent, problem };
}

// Runs when QStash delivers the check: a step still going out waits a little more; new contacts over the block level
// block the account, over the hold level wait for an admin, over the pause level hold the rest until its owner resumes;
// good ones let the next step go, and the last one everyone held. A send in steps from before there were several has one
// step left.
export async function checkFirstSend({ accountId, campaignId }) {
	if (!isObjectIdString(String(accountId)) || !isObjectIdString(String(campaignId))) return { skipped: "invalid job" };
	await connectDb();
	const campaign = await Campaign.findOne({ accountId, _id: campaignId }).select("accountId newsletterId subject status firstSend sendCheck").lean();
	if (!campaign) return { skipped: "campaign not found" };
	const held = { accountId: campaign.accountId, campaignId: campaign._id, status: "held" };
	if (!(await Message.exists(held))) return { skipped: "nothing held" };
	if (campaign.status !== "sending") return { skipped: `campaign is ${campaign.status}` };
	const recheckLater = (minutes = FIRST_SEND.recheckMinutes) => recheckFirstSend(campaign, new Date(Date.now() + minutes * MINUTE_MS));
	if (campaign.firstSend?.step === 0 && (await isBehindAnotherFirstSend(campaign))) {
		await recheckLater();
		return { waiting: true, behind: true };
	}

	const account = await Account.findById(campaign.accountId).lean();
	// What went out since the account's last unblock, since its owner resumed after a step over the pause level, or since
	// an admin let it go on after a hold.
	const resumedAt = campaign.firstSend?.since ? new Date(campaign.firstSend.since) : null;
	const since = latestDate(account?.unblockedAt, resumedAt, campaign.sendCheck?.releasedAt);
	const isAfterResume = Boolean(resumedAt) && since.getTime() === resumedAt.getTime();
	const { sent, isWaiting, holdReason, problem } = await judgeFirstSendEmails(campaign, {
		since,
		describe: (counts) => getFirstSendProblem(counts, { isAfterResume }),
	});
	if (isWaiting) return { waiting: true, ...sent };
	if (holdReason) {
		await holdSend({ account, campaign, reason: holdReason });
		return { held: true, ...sent };
	}
	if (problem?.level === "block") {
		const reason = `${problem.reason}. The rest of the new contacts weren't sent.`;
		await pauseCampaign({ accountId: campaign.accountId, campaignId: campaign._id, reason, code: FIRST_SEND_PAUSE_CODE, isQuiet: true });
		await blockAccount(campaign.accountId, { reason: problem.reason, by: "slice" });
		return { paused: true, blocked: true, ...sent };
	}
	if (problem) {
		const reason = `${problem.reason}. The rest of the new contacts wait: clean the list of addresses you can't vouch for, then resume to send the next step, checked like this one.`;
		await pauseCampaign({ accountId: campaign.accountId, campaignId: campaign._id, reason, code: FIRST_SEND_PAUSE_CODE });
		if (problem.metric === "refusal") await alertGmailRefusals(campaign, reason);
		if (problem.metric === "unsubscribe") await alertUnsubscribes(campaign, reason);
		return { paused: true, ...sent };
	}
	// Its own Gmail readers already scheduled go before the ones it releases.
	const sender = await loadSenderPace(campaign, { isReleasing: true });
	const next = await releaseNextStep(campaign);
	if (!next) return { skipped: "another check released this step" };
	const { released, step, checksLeft } = next;
	const { batches, gmailMs } = await publishInLine(campaign, released, sender);
	if (checksLeft === 0) {
		const gmail = sender ? released.filter(({ provider }) => provider === "gmail").length : 0;
		await setSendingUntil(campaign, gmailMs ?? (gmail > 0 ? getSenderMs(sender, gmail - 1) : 0));
	}
	return { released: released.length, step, batches, ...sent };
}

// Campaign sends stop when the account can't send or the plan has no room for them. Signups don't.
async function assertCanSendCampaign(account, recipients) {
	const accountProblem = getAccountSendProblem(account);
	if (accountProblem) throw codedError(accountProblem);
	const current = await rollUsagePeriod(account);
	const [activeContacts, queued] = await Promise.all([
		countActiveContacts(account._id),
		countEmailsInFlight(account._id),
	]);
	const problem = getPlanLimitProblem({
		account: current,
		emailsSent: current.usage?.emailsSent ?? 0,
		queued,
		recipients,
		activeContacts,
	});
	if (problem) throw codedError(problem);
}

// Before scheduling. A send that goes out after the month resets only needs the account able to send and
// under its subscriber limit; it's checked in full when it goes out. segmentId and exceptSegmentIds: those the schedule is
// about to set (null for none), undefined to keep the campaign's.
export async function checkCampaignSend({ accountId, campaignId, audienceLimit, at, segmentId, exceptSegmentIds }) {
	await connectDb();
	const account = await findAccount(accountId);
	const stored = await Campaign.findOne({ accountId: account._id, _id: campaignId }).lean();
	if (!stored) throw fail("not_found", "Campaign not found");
	const campaign = {
		...stored,
		...(segmentId !== undefined && { segmentId }),
		...(exceptSegmentIds !== undefined && { exceptSegmentIds: exceptSegmentIds ?? undefined }),
	};
	const newsletter = await Newsletter.findOne({ accountId: account._id, _id: campaign.newsletterId }).lean();
	const periodEnd = account.usage?.periodEnd;
	const isAfterReset = Boolean(at && periodEnd && at >= new Date(periodEnd));
	const newEmails = isAfterReset ? 0 : await countNewEmails({ campaign, newsletter, audienceLimit });
	await assertCanSendCampaign(account, newEmails);
}

function countCampaignMessages(campaign) {
	return Promise.all(
		CAMPAIGN_MESSAGE_KINDS.map((kind) =>
			Message.countDocuments({ accountId: campaign.accountId, campaignId: campaign._id, kind, error: { $ne: LEFT_OUT_REASON } })
		)
	);
}

// Gmail readers a new domain sends on a later day say when they're due, so a first send's check doesn't wait for them
// (countFirstSendSent).
async function markSendAfter(campaign, batches) {
	const byStart = new Map();
	for (const { group, start } of batches) {
		if (start) byStart.set(start, [...(byStart.get(start) ?? []), ...group.map(({ _id }) => _id)]);
	}
	for (const [start, ids] of byStart) {
		for (const part of chunk(ids, INSERT_CHUNK_SIZE)) {
			await Message.updateMany({ accountId: campaign.accountId, _id: { $in: part } }, { $set: { sendAfter: new Date(start * 1000) } });
		}
	}
}

// Each batch goes at once, except a new domain's Gmail readers past its day's share, which wait for their day at its
// pace (lib/send-spread.js); like every batch, it checks the campaign's rates first. messages: { _id, provider }.
async function publishBatches(campaign, messages, sender) {
	const url = `${getAppUrl()}/api/jobs/send-batch`;
	// One batch at a time per account, whatever its number of campaigns, so a large send can't take every
	// slot: other accounts' batches run beside it, and all of them share the SES rate (lib/send-rate.js).
	const flowControl = { key: `account-${campaign.accountId}`, parallelism: 1 };
	const accountId = String(campaign.accountId);
	const isPaced = ({ provider }) => Boolean(sender) && provider === "gmail";
	const paced = chunk(messages.filter(isPaced), SEND_BATCH_SIZE);
	const starts = getGmailBatchStarts(paced.length, sender);
	const batches = [
		...chunk(messages.filter((message) => !isPaced(message)), SEND_BATCH_SIZE).map((group) => ({ group, start: null })),
		...paced.map((group, index) => ({ group, start: starts[index] })),
	];
	await markSendAfter(campaign, batches);
	const requests = batches.map(({ group, start }) => ({
		url,
		body: { accountId, messageIds: group.map(({ _id }) => String(_id)) },
		flowControl,
		...(start && { notBefore: start }),
	}));

	for (const group of chunk(requests, PUBLISH_CHUNK_SIZE)) await publishWith((client) => client.batchJSON(group));
	return requests.length;
}

// Issues first; last-chance emails go to the least engaged addresses, after everyone else.
function findQueuedMessages(campaign) {
	return Message.find({
		accountId: campaign.accountId,
		campaignId: campaign._id,
		kind: { $in: CAMPAIGN_MESSAGE_KINDS },
		status: "queued",
	})
		.sort({ kind: 1, _id: 1 })
		.select({ _id: 1, provider: 1 })
		.lean();
}

// The contacts of these messages who read the newsletter (lib/cleanup.js isReader), by id.
async function findReaderIds(accountId, messages) {
	const readers = new Set();
	const now = Date.now();
	for (const group of chunk(messages, INSERT_CHUNK_SIZE)) {
		const contacts = await Contact.find({ accountId, _id: { $in: group.map(({ contactId }) => contactId) } })
			.select(CLEANUP_FIELDS)
			.lean();
		for (const contact of contacts) if (isReader(contact, now)) readers.add(String(contact._id));
	}
	return readers;
}

// The account's sends going out from a domain share its Gmail days in one line, readers first (lib/send-spread.js
// sortGmailLine): a send's readers never wait behind another's new contacts, and what a hold stops is at the back. Each
// Gmail email waiting takes its place's time, published again only when that moved or it joins the line (joining: the
// send's own ids): a batch published before finds it due later and leaves it, or already sent (sendAfter). { batches,
// ends }: when each send's last Gmail email goes, in ms from now.
async function publishGmailLine(campaign, joining, sender) {
	const { accountId } = campaign;
	const sends = await Campaign.find({ accountId, newsletterId: { $in: sender.newsletterIds }, status: "sending" })
		.sort({ startedAt: 1, _id: 1 })
		.select({ _id: 1 })
		.lean();
	const sendIndex = new Map(sends.map(({ _id }, index) => [String(_id), index]));
	const waiting = await Message.find({
		accountId,
		campaignId: { $in: sends.map(({ _id }) => _id) },
		kind: { $in: CAMPAIGN_MESSAGE_KINDS },
		provider: "gmail",
		status: "queued",
		sentAt: null,
	})
		.sort({ _id: 1 })
		.select({ _id: 1, campaignId: 1, contactId: 1, kind: 1, firstSend: 1, sendAfter: 1 })
		.lean();
	const readers = await findReaderIds(accountId, waiting.filter(({ kind, firstSend }) => kind === "campaign" && !firstSend));
	const now = Date.now();
	const line = sortGmailLine(
		waiting.map((message, index) => ({
			...message,
			isReader: readers.has(String(message.contactId)),
			at: joining.has(String(message._id)) ? null : message.sendAfter ? Math.max(0, new Date(message.sendAfter).getTime() - now) : 0,
			sendIndex: sendIndex.get(String(message.campaignId)),
			index,
		}))
	);
	const groups = chunk(line, SEND_BATCH_SIZE);
	const starts = getGmailBatchStarts(groups.length, { ...sender, inFlight: 0 });
	const url = `${getAppUrl()}/api/jobs/send-batch`;
	const flowControl = { key: `account-${accountId}`, parallelism: 1 };
	const moves = [];
	const ends = new Map();
	for (const [index, group] of groups.entries()) {
		const start = starts[index];
		const startMs = start ? Math.max(0, start * 1000 - now) : 0;
		for (const { campaignId } of group) ends.set(String(campaignId), startMs);
		const moved = group.filter(({ at }) => at === null || Math.abs(at - startMs) >= SEND_AFTER_SKEW_MS);
		if (moved.length > 0) moves.push({ ids: moved.map(({ _id }) => _id), start });
	}
	// Published before their time moves: a publish that fails leaves the emails it didn't reach their time and batch.
	for (const part of chunk(moves, PUBLISH_CHUNK_SIZE)) {
		const requests = part.map(({ ids, start }) => ({ url, body: { accountId: String(accountId), messageIds: ids.map(String) }, flowControl, ...(start && { notBefore: start }) }));
		await publishWith((client) => client.batchJSON(requests));
		for (const { ids, start } of part) {
			await Message.updateMany({ accountId, _id: { $in: ids }, status: "queued" }, start ? { $set: { sendAfter: new Date(start * 1000) } } : { $unset: { sendAfter: 1 } });
		}
	}
	// Another send's end can be its first-send steps', which this doesn't know: it only moves later.
	for (const [campaignId, ms] of ends) {
		if (campaignId === String(campaign._id) || ms === 0) continue;
		await Campaign.updateOne({ accountId, _id: campaignId, status: "sending" }, { $max: { sendingUntil: new Date(now + ms) } });
	}
	return { batches: moves.length, ends };
}

// A send's emails going out now (messages: { _id, provider }): its Gmail readers in the domain's line when another of the
// account's sends has some queued (publishGmailLine), else after its own already queued (publishBatches). { batches,
// gmailMs }: when its last Gmail email goes, in ms, null when only the pace tells (getSenderMs).
async function publishInLine(campaign, messages, sender) {
	const isGmail = ({ provider }) => provider === "gmail";
	if (!(sender?.others > 0) || !messages.some(isGmail)) return { batches: await publishBatches(campaign, messages, sender), gmailMs: null };
	const others = await publishBatches(campaign, messages.filter((message) => !isGmail(message)), sender);
	const line = await publishGmailLine(campaign, new Set(messages.filter(isGmail).map(({ _id }) => String(_id))), sender);
	return { batches: others + line.batches, gmailMs: line.ends.get(String(campaign._id)) ?? 0 };
}

// The pace of the domain its newsletter sends from (lib/send-spread.js getSenderPace), after what it sent today and what
// the account's other sends from it have queued (others), with its newsletters. isReleasing: a step of the send's own,
// whose Gmail readers already scheduled go first. null on a self-hosted server.
async function loadSenderPace(campaign, { isReleasing = false } = {}) {
	if (!isCloud()) return null;
	const volumes = await getCampaignSenderVolumes(campaign, { isReleasing });
	return volumes && { ...getSenderPace(volumes), others: volumes.others, newsletterIds: volumes.newsletterIds };
}

// About when a send's last email goes, for the dashboard; none for a send that goes at once.
function setSendingUntil(campaign, endsInMs) {
	return Campaign.updateOne(
		{ accountId: campaign.accountId, _id: campaign._id },
		endsInMs > 0 ? { $set: { sendingUntil: new Date(Date.now() + endsInMs) } } : { $unset: { sendingUntil: 1 } }
	);
}

function countWaitingGmail(campaign) {
	return Message.countDocuments({
		accountId: campaign.accountId,
		campaignId: campaign._id,
		kind: { $in: CAMPAIGN_MESSAGE_KINDS },
		provider: "gmail",
		status: { $in: WAITING_STATUSES },
	});
}

// After its domain's Gmail day restarted (restartCampaignGmail): a send's emails still queued, published again from the
// restart, its own not counted ahead of themselves, and its end with them.
async function publishFromRestart(campaign, messages) {
	const sender = await loadSenderPace(campaign);
	const { batches, gmailMs } = await publishInLine(campaign, messages, sender);
	const gmail = sender ? await countWaitingGmail(campaign) : 0;
	await setSendingUntil(campaign, gmailMs ?? (gmail > 0 ? getSenderMs(sender, gmail - 1) : 0));
	return batches;
}

// What a send queued goes out now; contacts held back for the first-send steps follow as each check passes. Its end: the
// steps' checks, or its last Gmail reader a new domain sends a later day.
async function publishSend(campaign, { isResuming = false } = {}) {
	const sender = await loadSenderPace(campaign);
	const resumed = isResuming ? await resumeHeldMessages(campaign) : null;
	if (isResuming) {
		// Published again from now: a day the pace gave them before no longer holds.
		await Message.updateMany(
			{ accountId: campaign.accountId, campaignId: campaign._id, status: "queued", sendAfter: { $exists: true } },
			{ $unset: { sendAfter: 1 } }
		);
	}
	const firstSend = isResuming ? null : await holdFirstSendRest(campaign);
	const { batches, gmailMs } = await publishInLine(campaign, await findQueuedMessages(campaign), sender);
	const gmail = await countWaitingGmail(campaign);
	const checksLeft = firstSend ? firstSend.steps.length - 1 : (resumed?.checksLeft ?? 0);
	const stepsMs = checksLeft * FIRST_SEND.waitMinutes * MINUTE_MS;
	await setSendingUntil(campaign, Math.max(stepsMs, gmailMs ?? (sender && gmail > 0 ? getSenderMs(sender, gmail - 1) : 0)));
	if (siteExtensions.sendCheck && gmail > 0) await publishSendCheck(campaign, new Date(Date.now() + SEND_CHECK_MINUTES * MINUTE_MS));
	return batches;
}

function publishHoldRecheck(campaign, at) {
	return publishJob({
		url: `${getAppUrl()}/api/jobs/recheck-hold`,
		body: { accountId: String(campaign.accountId), campaignId: String(campaign._id) },
		notBefore: Math.floor(at.getTime() / 1000),
	});
}

// Who lets a hold go on when its recheck finds enough opens, as the logs and the alerts name it.
const HOLD_RECHECK_ADMIN = { email: "MailCheap's recheck" };

// Runs when QStash delivers it: a hold MailCheap Cloud's check placed during a send, read again once the emails it judged
// had longer to be opened (siteExtensions.sendCheck.recheckHold). Most holds were readers opening later in the day, not
// a list nobody asked for: enough opens let what waits go on, as an admin's release does, and too few leave it for an
// admin, who hears of it only now.
export async function recheckHold({ accountId, campaignId, now = new Date() }) {
	const recheck = siteExtensions.sendCheck?.recheckHold;
	if (!recheck) return { skipped: "no recheck" };
	if (!isObjectIdString(String(accountId)) || !isObjectIdString(String(campaignId))) return { skipped: "invalid job" };
	await connectDb();
	const campaign = await Campaign.findOne({ accountId, _id: campaignId }).select("accountId newsletterId subject status pauseCode sendCheck").lean();
	if (!campaign) return { skipped: "campaign not found" };
	const account = await Account.findById(campaign.accountId).lean();
	if (!account || isBlocked(account)) return { skipped: "the account can't send" };
	const isAccountHeld = Boolean(account.sendingHold?.at) && String(account.sendingHold.campaignId) === String(campaign._id);
	const isSendHeld = campaign.status === "paused" && campaign.pauseCode === SEND_HOLD_PAUSE_CODE;
	if (!isAccountHeld && !isSendHeld) return { skipped: "nothing waits" };
	const check = isAccountHeld ? (account.sendingHold.check ?? "account") : "send";
	const judged = await recheck({ account, campaign, check, now });
	const plan = getAccountPlan(account)?.name ?? "no plan";
	const what = isAccountHeld ? `Account ${account._id} (${plan}), after “${campaign.subject}”` : `“${campaign.subject}”, account ${account._id} (${plan})`;
	if (!judged.release) {
		await sendAlert({
			accountId: null,
			key: `${isAccountHeld ? "account-review" : "send-review"}:${isAccountHeld ? account._id : campaign._id}`,
			title: isAccountHeld ? "An account's sends wait for your review" : "A send waits for your review",
			detail: `${what}: ${account.sendingHold?.reason ?? campaign.sendCheck?.holdReason ?? "a check held it"}. Read again, ${judged.reason}`,
			action: isAccountHeld ? "Let its sends go on from a campaign's or a newsletter's admin page, or block the account." : "Let it go on or end it from its admin page, or block the account.",
			path: `/admin/campaigns/${campaign._id}`,
			cooldownMinutes: 1,
		});
		return { released: false };
	}
	const result = isAccountHeld
		? await releaseAccountHold({ accountId: account._id, admin: HOLD_RECHECK_ADMIN, queue: queueCampaign })
		: await releaseSendHold({ campaignId: campaign._id, admin: HOLD_RECHECK_ADMIN, queue: queueCampaign });
	await sendAlert({
		accountId: null,
		key: `${isAccountHeld ? "account-review-released" : "send-review-released"}:${isAccountHeld ? account._id : campaign._id}`,
		title: isAccountHeld ? "An account's sends went on by themselves" : "A send went on by itself",
		detail: `${what}: read again, ${judged.reason}${result.error ? `. ${result.error}` : ""}`,
		action: "Nothing to do: block the account from its admin page if it still looks wrong.",
		path: `/admin/campaigns/${campaign._id}`,
		cooldownMinutes: 1,
	});
	return { released: true, ...(result.error && { error: result.error }) };
}

// MailCheap Cloud's check during a send (siteExtensions.sendCheck): the latest one published is the one that runs, so a
// send resumed doesn't read itself twice.
async function publishSendCheck(campaign, at) {
	await Campaign.updateOne({ accountId: campaign.accountId, _id: campaign._id }, { $set: { "sendCheck.checkAt": at } });
	return publishJob({
		url: `${getAppUrl()}/api/jobs/check-send`,
		body: { accountId: String(campaign.accountId), campaignId: String(campaign._id) },
		notBefore: Math.floor(at.getTime() / 1000),
	});
}

// The issues a send still has to send to contacts who aren't its readers (lib/cleanup.js isReader), apart: those to
// contacts the account emailed before (asked), and those it would be the first email to (isNeverMailed).
async function findNonReaderMessages(campaign, now) {
	const waiting = await Message.find({ accountId: campaign.accountId, campaignId: campaign._id, kind: "campaign", status: { $in: WAITING_STATUSES } })
		.select({ _id: 1, contactId: 1 })
		.lean();
	const found = { asked: [], neverMailed: [] };
	for (const group of chunk(waiting, INSERT_CHUNK_SIZE)) {
		const contacts = await Contact.find({ accountId: campaign.accountId, _id: { $in: group.map(({ contactId }) => contactId) } })
			.select(CLEANUP_FIELDS)
			.lean();
		const byId = new Map(contacts.map((contact) => [String(contact._id), contact]));
		for (const message of group) {
			const contact = byId.get(String(message.contactId));
			if (contact && isReader(contact, now)) continue;
			found[contact && isNeverMailed(contact) ? "neverMailed" : "asked"].push(message);
		}
	}
	return found;
}

// The contacts a send reached, by chunks of their IDs: everyone it emailed or asked, not those it left out.
function findReachedContactIds(campaign) {
	const messages = Message.find({ accountId: campaign.accountId, campaignId: campaign._id, kind: { $in: CAMPAIGN_MESSAGE_KINDS }, status: { $ne: "skipped" } })
		.select({ _id: 0, contactId: 1 })
		.lean()
		.cursor();
	return (async function* () {
		for await (const group of inChunks(messages, INSERT_CHUNK_SIZE)) yield group.map(({ contactId }) => contactId);
	})();
}

// The active contacts a send reached who aren't its readers, as their next issue finds them: asked with the last-chance email.
async function countReachedNonReaders(campaign, now) {
	let count = 0;
	for await (const ids of findReachedContactIds(campaign)) {
		count += await Contact.countDocuments({
			accountId: campaign.accountId,
			_id: { $in: ids },
			status: "active",
			...getNonReaderFilter(now),
			$nor: [NEVER_MAILED_FILTER],
		});
	}
	return count;
}

// Their next issue is the last-chance email, unless they're readers by then (lib/cleanup.js isPastReadersOnly).
async function markReached(campaign, now) {
	for await (const ids of findReachedContactIds(campaign)) {
		await Contact.updateMany({ accountId: campaign.accountId, _id: { $in: ids } }, { $max: { readersOnlyAt: now } });
	}
}

// A send's issues still waiting for contacts it would be the first email to: skipped. The contacts stay active, and a
// later send takes them as it takes any contact it never emailed, in steps. How many.
async function leaveOutNeverMailed(campaign, messages) {
	let skipped = 0;
	for (const group of chunk(messages, INSERT_CHUNK_SIZE)) {
		const { modifiedCount } = await Message.updateMany(
			{ accountId: campaign.accountId, _id: { $in: group.map(({ _id }) => _id) }, kind: "campaign", status: { $in: WAITING_STATUSES } },
			{ $set: { status: "skipped", error: LEFT_OUT_REASON } }
		);
		skipped += modifiedCount;
	}
	return skipped;
}

// A send whose first readers barely opened it goes on to its readers only, instead of waiting for an admin: what it
// still has to send contacts it emailed before becomes the last-chance email, the contacts it never emailed are left out
// of it, its Gmail readers wait for the next day as a hold would have them, and the next issue of everyone it reached
// asks the same (markReached). Once a send, and once a newsletter within READERS_ONLY_DAYS: after that, or when only
// readers are left, null, and it waits for an admin.
async function narrowSend({ account, campaign, hold, reason, now }) {
	const newsletter = await Newsletter.findOne({ accountId: campaign.accountId, _id: campaign.newsletterId }).select({ readersOnlyAt: 1 }).lean();
	const lastTime = newsletter?.readersOnlyAt ? new Date(newsletter.readersOnlyAt).getTime() : null;
	if (!newsletter || campaign.sendCheck?.readersOnlyAt || (lastTime && now.getTime() - lastTime < READERS_ONLY_DAYS * DAY_MS)) return null;
	const isOut = campaign.status === "sent";
	const others = isOut ? { asked: [], neverMailed: [] } : await findNonReaderMessages(campaign, now);
	const later = isOut ? await countReachedNonReaders(campaign, now) : 0;
	if (others.asked.length + others.neverMailed.length + later === 0) return null;
	const { modifiedCount } = await Campaign.updateOne(
		{ accountId: campaign.accountId, _id: campaign._id, "sendCheck.readersOnlyAt": null },
		{ $set: { "sendCheck.readersOnlyAt": now, "sendCheck.releasedAt": now } }
	);
	if (!modifiedCount) return null;
	await Newsletter.updateOne({ accountId: campaign.accountId, _id: campaign.newsletterId }, { $max: { readersOnlyAt: now } });
	// What the account sent until now isn't judged again, as when an admin lets its sends go on.
	if (hold === "account") await Account.updateOne({ _id: account._id }, { $set: { holdReleasedAt: now } });
	let moved = 0;
	for (const group of chunk(others.asked, INSERT_CHUNK_SIZE)) {
		const { modifiedCount: count } = await Message.updateMany(
			{ accountId: campaign.accountId, _id: { $in: group.map(({ _id }) => _id) }, kind: "campaign", status: { $in: WAITING_STATUSES } },
			{ $set: { kind: "last-chance" } }
		);
		moved += count;
	}
	const left = await leaveOutNeverMailed(campaign, others.neverMailed);
	await markReached(campaign, now);
	if (moved + left > 0) {
		const [[recipients, lastChances], isHolding] = await Promise.all([
			countCampaignMessages(campaign),
			Message.exists({ accountId: campaign.accountId, campaignId: campaign._id, status: "held" }),
		]);
		await Campaign.updateOne(
			{ accountId: campaign.accountId, _id: campaign._id },
			{ $set: { "stats.recipients": recipients, "lastChance.recipients": lastChances } }
		);
		// Nothing held anymore, the send's steps are over, and the account's other first sends don't wait for it.
		if (!isHolding) await Campaign.updateOne({ accountId: campaign.accountId, _id: campaign._id, "firstSend.held": { $gt: 0 } }, { $set: { "firstSend.held": 0 } });
	}
	if (campaign.status === "sending") {
		await restartCampaignGmail(campaign, now);
		await Campaign.updateOne({ accountId: campaign.accountId, _id: campaign._id }, { $set: { "sendCheck.gmailPausedAt": now } });
		// Published again, as when a send resumes: a batch published before skips an email whose kind changed since.
		await Message.updateMany(
			{ accountId: campaign.accountId, campaignId: campaign._id, status: "queued", sendAfter: { $exists: true } },
			{ $unset: { sendAfter: 1 } }
		);
		await publishFromRestart(campaign, await findQueuedMessages(campaign));
	}
	const people = (count) => `${formatNumber(count)} ${count === 1 ? "person" : "people"}`;
	const subject = campaign.subject?.trim() ? `“${campaign.subject.trim()}”` : null;
	const askedCount = isOut ? later : moved;
	const who = isOut ? `${subject ?? "your issue"} reached who haven't opened one of your emails` : "who haven't opened one";
	const asked = askedCount ? ` The ${people(askedCount)} ${who} yet get your last-chance email instead: a click on it keeps them.` : "";
	const leftOut = left ? ` The ${people(left)} you've never emailed are left out of this one.` : "";
	const plan = getAccountPlan(account)?.name ?? "no plan";
	await Promise.all([
		notify({
			accountId: campaign.accountId,
			key: `readers-only:${campaign._id}`,
			kind: "readers-only",
			...(isOut
				? {
						title: "Your next issue goes to your readers",
						body: `${asked}${leftOut}`.trim(),
						path: getNewsletterPagePath(campaign.newsletterId, "/newsletters/cleanup"),
					}
				: {
						title: "Your issue goes on to your readers",
						body: `${subject ?? "Your issue"} goes on to the people who read your emails.${asked}${leftOut}`,
						path: `/campaigns/${campaign._id}`,
					}),
		}),
		sendAlert({
			accountId: null,
			key: `readers-only:${campaign._id}`,
			title: "A send went on to its readers only",
			detail: `“${campaign.subject}”, account ${account._id} (${plan}): ${reason}. ${
				isOut
					? `It was out: the ${formatNumber(later)} it reached who aren't readers get the last-chance email at their next issue`
					: `${formatNumber(moved)} of the emails it had left became the last-chance email${left ? `, and ${formatNumber(left)} to contacts it never emailed were left out` : ""}`
			}.`,
			action: "Nothing to do: block the account from its admin page if it's cold outreach.",
			path: `/admin/campaigns/${campaign._id}`,
			cooldownMinutes: 1,
		}),
	]);
	return { moved, leftOut: left, later };
}

// Runs when QStash delivers it: what MailCheap Cloud's check makes of the send so far (lib/site-extensions.js sendCheck).
// A send its first readers barely opened goes on to its readers only (narrowSend); when it can't, every send of the
// account, or this one, waits for an admin (lib/sending-checks.js), and its domain's Gmail readers for the next day too,
// unless an admin trusts the account; or only its Gmail readers wait for the next day. Then the next check, until
// there's nothing left to read.
export async function checkSend({ accountId, campaignId, now = new Date() }) {
	if (!siteExtensions.sendCheck) return { skipped: "no check" };
	if (!isObjectIdString(String(accountId)) || !isObjectIdString(String(campaignId))) return { skipped: "invalid job" };
	await connectDb();
	const campaign = await Campaign.findOne({ accountId, _id: campaignId }).select("accountId newsletterId subject status sendCheck").lean();
	if (!campaign) return { skipped: "campaign not found" };
	const checkAt = campaign.sendCheck?.checkAt ? new Date(campaign.sendCheck.checkAt).getTime() : null;
	if (!checkAt || checkAt > now.getTime() + SEND_AFTER_SKEW_MS) return { skipped: "another check runs" };
	const account = await Account.findById(campaign.accountId).lean();
	if (!account || isBlocked(account) || account.sendingHold?.at) return { skipped: "the account can't send" };
	const judged = await siteExtensions.sendCheck.judge({ account, campaign, now });
	const found = isTrustedAccount(account) ? null : (judged.hold ?? null);
	const narrowed = found ? await narrowSend({ account, campaign, hold: found, reason: judged.reason, now }) : null;
	const hold = narrowed ? null : found;
	const { recheckHold: recheck, holdRecheckMinutes } = siteExtensions.sendCheck;
	const recheckAt = hold && recheck ? new Date(now.getTime() + holdRecheckMinutes * MINUTE_MS) : null;
	let isHeld = false;
	if (hold === "account") isHeld = await holdAccount({ account, campaign, reason: judged.reason, recheckAt });
	else if (hold === "send") {
		// A send already out has nothing left to hold: the account's next sends wait for the look instead.
		isHeld = await holdSend({ account, campaign, reason: judged.reason, recheckAt });
		if (!isHeld && campaign.status === "sent") {
			isHeld = await holdAccount({ account, campaign, reason: `${judged.reason}, after it went out`, check: "send", recheckAt });
		}
	}
	if (isHeld && recheckAt) await publishHoldRecheck(campaign, recheckAt);
	else if (judged.pauseGmail && campaign.status === "sending") {
		await deferCampaignGmail(campaign, judged.reason);
		await Campaign.updateOne({ accountId: campaign.accountId, _id: campaign._id }, { $set: { "sendCheck.gmailPausedAt": now } });
	}
	// Gmail took today's emails badly: an admin letting the rest go on the same day would send it there at once.
	if (isHeld) await restartCampaignGmail(campaign, now);
	// Gone on to its readers only, a send can have nothing left, and no batch left to settle it.
	if (campaign.status === "sending" && (narrowed || campaign.sendCheck?.readersOnlyAt)) await settleCampaign(campaign.accountId, campaign._id);
	const next = hold ? null : judged.checkAt;
	if (next) await publishSendCheck(campaign, new Date(next));
	else await Campaign.updateOne({ accountId: campaign.accountId, _id: campaign._id }, { $unset: { "sendCheck.checkAt": 1 } });
	return {
		hold,
		...(narrowed && { readersOnly: true }),
		pauseGmail: Boolean(judged.pauseGmail),
		checkAt: next ? new Date(next).toISOString() : null,
	};
}

// The domain the send's newsletter sends from has its Gmail readers wait for its next day's start, which starts again from
// half of what it sent today (lib/sender-warmup.js). { newsletter, until }, or null before its first send.
async function restartCampaignGmail(campaign, now = new Date()) {
	const newsletter = await Newsletter.findOne({ accountId: campaign.accountId, _id: campaign.newsletterId }).select({ name: 1, sendingDomain: 1 }).lean();
	if (!newsletter?.sendingDomain) return null;
	return { newsletter, until: await restartDomainTomorrow({ _id: campaign.accountId }, newsletter.sendingDomain, { why: "check", now }) };
}

// The send's Gmail readers still queued wait for the next day (restartCampaignGmail): Gmail took today's emails badly.
// The batches published for them before find them due later and leave them (sendAfter).
export async function deferCampaignGmail(campaign, reason) {
	const restart = await restartCampaignGmail(campaign);
	if (!restart) return null;
	const { newsletter, until } = restart;
	const queued = await Message.find({
		accountId: campaign.accountId,
		campaignId: campaign._id,
		kind: { $in: CAMPAIGN_MESSAGE_KINDS },
		provider: "gmail",
		status: "queued",
	})
		.sort({ kind: 1, _id: 1 })
		.select({ _id: 1, provider: 1 })
		.lean();
	if (queued.length > 0) await publishFromRestart(campaign, queued);
	await sendAlert({
		accountId: null,
		key: `gmail-tomorrow:${campaign._id}`,
		title: "A send's Gmail readers wait for tomorrow",
		detail: `${newsletter.name} (${newsletter.sendingDomain}), account ${campaign.accountId}: ${reason}. Its ${formatNumber(queued.length)} Gmail emails left go from ${until.toISOString()}, its domain's day starting again from half of what it sent today.`,
		path: `/admin/campaigns/${campaign._id}`,
		cooldownMinutes: 6 * 60,
	});
	return until;
}

// A send starts the days its newsletter's domain holds Gmail's readers back (lib/sender-warmup.js), or goes on with them.
async function startSenderPace(account, newsletter, sender, { isResuming = false } = {}) {
	if (isCloud()) await startSenderWarmup(account, newsletter, sender.identity, new Date(), { isResuming });
}

async function loadCampaign({ accountId, campaignId }) {
	if (!isObjectIdString(String(campaignId))) throw fail("not_found", "Campaign not found");
	await connectDb();
	const account = await findAccount(accountId);
	const campaign = await Campaign.findOne({ accountId: account._id, _id: campaignId }).lean();
	if (!campaign) throw fail("not_found", "Campaign not found");
	const newsletter = await Newsletter.findOne({ accountId: account._id, _id: campaign.newsletterId }).lean();
	return { account, campaign: await withAuthor(campaign), newsletter };
}

function assertCanQueue() {
	assertSendingEnabled();
	if (!process.env.QSTASH_TOKEN) throw fail("unavailable", "QStash is not configured (QSTASH_TOKEN)");
}

async function loadCampaignSend({ accountId, campaignId }) {
	assertCanQueue();
	return loadCampaign({ accountId, campaignId });
}

function assertQueueable(campaign) {
	if (!QUEUEABLE_STATUSES.includes(campaign.status)) {
		throw fail("conflict", `Campaign is already ${campaign.status}`);
	}
	if (campaign.status === "paused" && REVIEW_CODES.has(campaign.pauseCode)) {
		throw fail("conflict", campaign.pauseCode === REVIEW_PAUSE_CODE ? REVIEW_PAUSE_REASON : REJECTED_PAUSE_REASON);
	}
	// Held by the review of who sends it (lib/sender-review.js): only an admin's decision starts it, or the check it waits
	// for (lib/sender-check.js).
	if (campaign.status === "paused" && SENDER_CODES.has(campaign.pauseCode)) throw fail("conflict", getSenderPauseReason(campaign.pauseCode));
	// Held by a check during its send, or with its account's sends (lib/sending-checks.js): only an admin's release.
	if (campaign.status === "paused" && HOLD_PAUSE_CODES.has(campaign.pauseCode)) {
		throw fail("conflict", campaign.pauseCode === SEND_HOLD_PAUSE_CODE ? SEND_HOLD_REASON : ACCOUNT_HOLD_REASON);
	}
}

// A send goes on from who it was from as it started (Campaign.sentFrom), unless that address can't send any more, like
// a shared address whose newsletter changed its slug: then from the newsletter's own.
async function canSendAsStarted(account, campaign, newsletter) {
	if (!campaign.sentFrom?.fromEmail) return false;
	const started = withSentFrom(newsletter, campaign);
	return !getSendProblem({ campaign, newsletter: started, sender: await loadSender(account, started) });
}

// One whose author was removed since it was scheduled waits for another; an issue from before authors has none to lose.
function assertHasAuthor(campaign) {
	if (campaign.authorId && !campaign.author) throw fail("send_check_failed", AUTHOR_NEEDED);
}

// Web only: the issue goes on the newsletter's website and no email goes out, so nothing counts against the plan, the
// steps or the list, and sending can be off. The content check runs first, as before a send, and holds it the same way.
async function publishOnWeb({ account, campaign, newsletter }) {
	const accountProblem = getAccountSendProblem(account);
	if (accountProblem) throw codedError(accountProblem);
	const problem = getPublishProblem({ campaign, newsletter });
	if (problem) throw fail("send_check_failed", problem);
	assertHasAuthor(campaign);

	const senderReview = await ensureSenderReview({ account, campaign, newsletter, heldStatuses: ["draft", "scheduled"] });
	if (senderReview.held) return { held: true, recipients: 0, batches: 0 };
	const { held } = await reviewBeforeSend({ account, campaign, newsletter, heldStatuses: ["draft", "scheduled"] });
	if (held) return { held: true, recipients: 0, batches: 0 };
	// A post from another platform keeps the date it went out there.
	const now = campaign.imported?.publishedAt ?? new Date();
	const { modifiedCount } = await Campaign.updateOne(
		{ accountId: campaign.accountId, _id: campaign._id, status: { $in: ["draft", "scheduled"] }, publishTo: "web" },
		{
			$set: { status: "sent" },
			$unset: { pauseReason: 1, pauseCode: 1, scheduledAt: 1 },
			$min: { startedAt: now, sentAt: now },
		}
	);
	if (!modifiedCount) throw fail("conflict", "The campaign changed, refresh and try again");
	await assignArchiveSlug({ campaign, newsletter });
	return { recipients: 0, batches: 0, published: true };
}

// Draft or scheduled: selects the audience. Paused: resumes with the audience it already has. A send the content check
// holds (lib/content-review.js) waits, paused, for an admin: { held: true }, and only an admin's approval starts it. A
// web-only issue publishes instead (publishOnWeb). stopForTips: when the check has tips, nothing happens yet: { tips }.
// scheduledAt: a scheduled send's time (lib/scheduling.js), which one unscheduled or moved since no longer goes out at.
// isWebOnly: refuses one that would email anyone.
export async function queueCampaign({ accountId, campaignId, stopForTips = false, scheduledAt = null, isWebOnly = false }) {
	const loaded = await loadCampaign({ accountId, campaignId });
	if (scheduledAt && (loaded.campaign.status !== "scheduled" || loaded.campaign.scheduledAt?.getTime() !== scheduledAt.getTime())) {
		throw fail("conflict", "It isn't scheduled for this time anymore");
	}
	assertQueueable(loaded.campaign);
	if (!sendsEmail(loaded.campaign)) return publishOnWeb(loaded);
	if (isWebOnly) throw fail("sends_email", "This issue goes out by email");
	assertCanQueue();
	const { account, campaign, newsletter } = loaded;
	const sender = newsletter && (await loadSender(account, newsletter, { checkDns: true }));
	const problem = getSendProblem({ campaign, newsletter, sender });
	if (problem) throw sendProblemError(problem, sender);
	assertHasAuthor(campaign);

	const isResuming = campaign.status === "paused";
	const newEmails = isResuming
		? await countQueuedEmails(campaign)
		: await countNewEmails({ campaign, newsletter, audienceLimit: campaign.audienceLimit });
	await assertCanSendCampaign(account, newEmails);

	const heldStatuses = isResuming ? ["paused"] : ["draft", "scheduled"];
	const senderReview = await ensureSenderReview({ account, campaign, newsletter, heldStatuses });
	if (senderReview.held) return { held: true, recipients: 0, batches: 0 };
	if ((await holdIfAccountHeld(account, campaign, heldStatuses)).held) return { held: true, recipients: 0, batches: 0 };
	if (!isResuming) {
		const { held, tips } = await reviewBeforeSend({ account, campaign, newsletter, heldStatuses: ["draft", "scheduled"], stopForTips });
		if (tips) return { tips, recipients: 0, batches: 0 };
		if (held) return { held: true, recipients: 0, batches: 0 };
		await insertCampaignMessages(campaign, newsletter);
	}
	const [recipients, lastChances] = await countCampaignMessages(campaign);
	if (recipients + lastChances === 0) throw fail("no_recipients", "No active contacts to send to");

	await startSenderPace(account, newsletter, sender, { isResuming });
	const keepsSender = isResuming && (await canSendAsStarted(account, campaign, newsletter));
	const now = new Date();
	const { modifiedCount } = await Campaign.updateOne(
		{ accountId: campaign.accountId, _id: campaign._id, status: campaign.status },
		{
			$set: {
				status: "sending",
				"stats.recipients": recipients,
				"lastChance.recipients": lastChances,
				...(isResuming && RATE_PAUSE_CODES.has(campaign.pauseCode) && { ratesAcceptedAt: now }),
				...(!isResuming && campaign.author && { sentAuthor: toSentAuthor(campaign.author) }),
				...(!keepsSender && { sentFrom: toSentFrom(newsletter) }),
			},
			$unset: { pauseReason: 1, pauseCode: 1, spreadHours: 1 },
			$min: { startedAt: now, "links.countedAt": now },
		}
	);
	if (!modifiedCount) throw fail("conflict", "The campaign changed, refresh and try again");

	try {
		await assignArchiveSlug({ campaign, newsletter });
		const batches = await publishSend(campaign, { isResuming });
		if (batches === 0) await settleCampaign(campaign.accountId, campaign._id);
		return { recipients, batches };
	} catch (error) {
		await pauseCampaign({
			accountId: campaign.accountId,
			campaignId: campaign._id,
			reason: `queueing failed: ${formatError(error)}`,
		});
		throw fail("unavailable", `Could not queue the campaign, it is paused: ${formatError(error)}`);
	}
}

// Sending in steps: a sent campaign goes to the next most engaged contacts. It takes the top of the
// audience again and the one-email-per-contact index skips everyone who already received it.
export async function sendToMoreContacts({ accountId, campaignId, additional }) {
	const { account, campaign, newsletter } = await loadCampaignSend({ accountId, campaignId });
	if (!sendsEmail(campaign)) throw fail("conflict", "A web-only issue doesn't go out by email");
	if (campaign.status !== "sent") throw fail("conflict", "Wait until the current step has gone out");
	const sender = newsletter && (await loadSender(account, newsletter, { checkDns: true }));
	const problem = getSendProblem({ campaign, newsletter, sender });
	if (problem) throw sendProblemError(problem, sender);

	const [sentSoFar, lastChancesSoFar] = await countCampaignMessages(campaign);
	const audienceLimit = getNextStepLimit({ sentSoFar, additional });
	// At least this many: contacts who got it and left since make room for new ones.
	const newEmails = await countNewEmails({ campaign, newsletter, audienceLimit, issuesSoFar: sentSoFar });
	await assertCanSendCampaign(account, newEmails);
	// Issues sent before the checks get them at their next step; one they would hold refuses until an admin approves it.
	await ensureSenderReview({ account, campaign, newsletter });
	await reviewBeforeSend({ account, campaign, newsletter });
	if (account.sendingHold?.at) throw fail("conflict", ACCOUNT_HOLD_REASON);

	await insertCampaignMessages({ ...campaign, audienceLimit }, newsletter);
	const [recipients, lastChances] = await countCampaignMessages(campaign);
	if (recipients === sentSoFar && lastChances === lastChancesSoFar) throw fail("no_recipients", "Everyone has received it already");

	await startSenderPace(account, newsletter, sender);
	const { modifiedCount } = await Campaign.updateOne(
		{ accountId: campaign.accountId, _id: campaign._id, status: "sent" },
		{
			$set: {
				status: "sending",
				"stats.recipients": recipients,
				"lastChance.recipients": lastChances,
				sentFrom: toSentFrom(newsletter),
				...(audienceLimit && { audienceLimit }),
			},
			$unset: { pauseReason: 1, pauseCode: 1, spreadHours: 1, ...(!audienceLimit && { audienceLimit: 1 }) },
		}
	);
	if (!modifiedCount) throw fail("conflict", "The campaign changed, refresh and try again");

	try {
		const batches = await publishSend(campaign);
		if (batches === 0) await settleCampaign(campaign.accountId, campaign._id);
		return { added: recipients - sentSoFar, recipients, batches };
	} catch (error) {
		await pauseCampaign({
			accountId: campaign.accountId,
			campaignId: campaign._id,
			reason: `queueing failed: ${formatError(error)}`,
		});
		throw fail("unavailable", `Could not queue the next step, the campaign is paused: ${formatError(error)}`);
	}
}

// Every issue counts toward the list cleanup until a sign of life sets the count back (lib/cleanup.js).
async function recordSent({ message, campaign, contact, providerMessageId, sentAt }) {
	const { accountId } = message;
	await Message.updateOne(
		{ accountId, _id: message._id },
		{ $set: { ...(providerMessageId && { providerMessageId }), sentAt }, $unset: { error: 1 } }
	);
	const statsPath = getCampaignStatsPath(message.kind);
	await Promise.all([
		campaign && Campaign.updateOne({ accountId, _id: campaign._id }, { $inc: { [`${statsPath}.sent`]: 1 } }),
		message.kind === AUTOMATION_KIND && addEmailStats(message, { sent: 1 }),
		Contact.updateOne(
			{ accountId, _id: contact._id },
			{
				$set: {
					lastSentAt: sentAt,
					...(CAMPAIGN_MESSAGE_KINDS.includes(message.kind) && { lastIssueAt: sentAt }),
					...(message.kind === "last-chance" && { lastChanceAt: sentAt }),
				},
				$inc: { "stats.sent": 1, ...(message.kind === "campaign" && { ignoredIssues: 1 }) },
			}
		),
	]);
}

// The provider refuses the address for this account: it's kept out of the account's next sends too.
async function recordSuppressed({ message, error }) {
	const { accountId } = message;
	await Message.updateOne({ accountId, _id: message._id }, { $set: { status: "suppressed", error: formatError(error) } });
	await Suppression.updateOne(
		{ accountId, email: message.email },
		{ $setOnInsert: { reason: "provider", detail: formatError(error).slice(0, 200) } },
		{ upsert: true }
	);
}

async function recordFailed({ message, campaign, error }) {
	const { accountId } = message;
	await Message.updateOne(
		{ accountId, _id: message._id },
		{ $set: { status: "failed", error: formatError(error) } }
	);
	if (campaign) {
		await Campaign.updateOne(
			{ accountId, _id: campaign._id },
			{ $inc: { [`${getCampaignStatsPath(message.kind)}.failed`]: 1 } }
		);
	}
	if (message.kind === AUTOMATION_KIND) await addEmailStats(message, { failed: 1 });
}

// Skipped for good: a month reset or an upgrade lets the next ones go, not this one. The owner hears once a month.
async function skipWelcomeEmail(account, message) {
	await Message.updateOne(
		{ accountId: account._id, _id: message._id, status: "queued" },
		{ $set: { status: "skipped", error: MONTH_USED_UP_REASON } }
	);
	if (!(await claimWelcomePausedNotice(account._id))) return;
	const notice = getWelcomePauseNotice({ emailsLimit: getAccountLimits(account).emails, periodEnd: account.usage?.periodEnd });
	// The account's usage.welcomePausedAt already holds it to once a month, however close two months' ends are.
	await sendAlert({
		accountId: account._id,
		key: "welcome-paused",
		title: notice.title,
		detail: `${notice.detail} Confirmation emails still go out.`,
		path: CHANGE_PLAN_PATH,
		cooldownMinutes: 0,
	});
}

// At most once per message: the queued -> sent claim happens before SES is called. Campaign and welcome emails
// take room in the plan first (claimPlanEmails); what a batch doesn't send goes back at the end.
export async function sendMessageBatch({ accountId, messageIds }) {
	assertSendingEnabled();
	const ids = [
		...new Set((Array.isArray(messageIds) ? messageIds : []).map((id) => String(id).toLowerCase())),
	]
		.filter(isObjectIdString)
		.slice(0, MAX_BATCH_MESSAGES);
	const result = { sent: 0, failed: 0, suppressed: 0, skipped: 0, retry: false };
	if (ids.length === 0 || !isObjectIdString(String(accountId))) return result;

	await connectDb();
	const stored = await Account.findById(accountId).lean();
	if (!stored) {
		result.skipped = ids.length;
		return result;
	}
	const account = await rollUsagePeriod(stored);
	const order = new Map(ids.map((id, index) => [id, index]));
	const messages = (
		await Message.find({
			accountId: account._id,
			_id: { $in: ids },
			status: "queued",
			kind: { $in: [...CAMPAIGN_MESSAGE_KINDS, ...SIGNUP_MESSAGE_KINDS, AUTOMATION_KIND] },
		}).lean()
	).sort((a, b) => order.get(String(a._id)) - order.get(String(b._id)));
	result.skipped = ids.length - messages.length;
	if (messages.length === 0) return result;

	const [campaigns, automations, newsletters, contacts, suppressedEmails, undeliverable] = await Promise.all([
		findByIds(Campaign, account._id, messages.map(({ campaignId }) => campaignId)),
		findByIds(Automation, account._id, messages.map(({ automationId }) => automationId), "status deletedAt steps"),
		findByIds(Newsletter, account._id, messages.map(({ newsletterId }) => newsletterId), "+reviews"),
		findByIds(Contact, account._id, messages.map(({ contactId }) => contactId)),
		Suppression.distinct("email", { accountId: account._id, email: { $in: messages.map(({ email }) => email) } }),
		// Checked as each batch goes, so an address listed after its send was queued is skipped too.
		findGloballySuppressed(messages.map(({ email }) => email)),
	]);
	for (const [id, campaign] of campaigns) campaigns.set(id, await withAuthor(campaign));
	const suppressed = new Set(suppressedEmails);
	const sectionMembers = await findSectionMembers(account, campaigns, messages);
	let hasBlocked = false;
	for (const campaignId of campaigns.keys()) hasBlocked = (await stopIfUnhealthy(account._id, campaignId)) === "block" || hasBlocked;

	const accountProblem = getAccountSendProblem(hasBlocked ? await findAccount(account._id) : account);
	const planMessageCount = messages.filter(({ kind }) => PLAN_KINDS.has(kind)).length;
	const allowance = accountProblem ? 0 : await claimPlanEmails(account, planMessageCount);
	const heldSignupEmails = accountProblem ? new Set() : await findHeldSignupEmails(account, messages, newsletters);
	const sentByKind = { plan: 0, confirmation: 0 };
	const senderFor = createSenderCache(account);
	const getTenant = createTenantLoader(account);

	try {
		let consecutiveFailures = 0;
		for (const message of messages) {
			if (!isSendingEnabled()) {
				result.retry = true;
				break;
			}
			const campaign = campaigns.get(String(message.campaignId)) ?? null;
			const automation = automations.get(String(message.automationId)) ?? null;
			const isCampaignMessage = CAMPAIGN_MESSAGE_KINDS.includes(message.kind);
			const isAutomationMessage = message.kind === AUTOMATION_KIND;
			if (isCampaignMessage) {
				const isCampaignSending = await Campaign.exists({
					accountId: account._id,
					_id: message.campaignId,
					status: "sending",
				});
				if (!isCampaignSending) {
					result.skipped++;
					continue;
				}
				// A Gmail reader a new domain's pace moved to a later day waits for the batch published for then, whatever an
				// older batch of it says.
				if (message.sendAfter && new Date(message.sendAfter).getTime() > Date.now() + SEND_AFTER_SKEW_MS) {
					result.skipped++;
					continue;
				}
				// Left queued, so the send picks them up again when it resumes.
				const stopCode = accountProblem?.code ?? (sentByKind.plan >= allowance ? ERROR_CODES.planLimitEmails : null);
				if (stopCode) {
					await pauseCampaign({
						accountId: account._id,
						campaignId: message.campaignId,
						code: stopCode,
						reason: PAUSE_REASONS[stopCode],
						isUrgent: stopCode === ERROR_CODES.accountBlocked,
					});
					result.skipped++;
					continue;
				}
			} else if (isAutomationMessage) {
				// Left queued: its automation's job sends it once the automation is on again and the account can send.
				if (accountProblem || automation?.status !== "on" || automation.deletedAt) {
					result.skipped++;
					continue;
				}
			} else if (accountProblem) {
				await Message.updateOne(
					{ accountId: account._id, _id: message._id, status: "queued" },
					{ $set: { status: "failed", error: accountProblem.message } }
				);
				result.failed++;
				continue;
			}

			const contact = contacts.get(String(message.contactId));
			const requiredStatus = message.kind === "confirmation" ? "pending" : "active";
			const isUndeliverable = undeliverable.has(message.email);
			if (contact?.status !== requiredStatus || suppressed.has(message.email) || isUndeliverable) {
				await Message.updateOne(
					{ accountId: account._id, _id: message._id, status: "queued" },
					{ $set: { status: "suppressed", ...(isUndeliverable && { error: UNDELIVERABLE_MESSAGE }) } }
				);
				if (isUndeliverable && contact) await markUndeliverable(account._id, contact._id);
				result.suppressed++;
				continue;
			}
			const isHeld = heldSignupEmails.has(`${message.newsletterId}:${message.kind}`);
			if (message.kind === "welcome" && isHeld) {
				await Message.updateOne(
					{ accountId: account._id, _id: message._id, status: "queued" },
					{ $set: { status: "skipped", error: WELCOME_HELD_REASON } }
				);
				result.skipped++;
				continue;
			}
			if (message.kind === "welcome" && sentByKind.plan >= allowance) {
				await skipWelcomeEmail(account, message);
				result.skipped++;
				continue;
			}
			// It waits for room in the plan: its automation's job sends it again once there's some (lib/automations.js).
			if (isAutomationMessage && sentByKind.plan >= allowance) {
				await Message.updateOne(
					{ accountId: account._id, _id: message._id, status: "queued" },
					{ $set: { status: "skipped", error: MONTH_USED_UP_REASON } }
				);
				result.skipped++;
				continue;
			}

			// The kind as this batch read it: a send gone on to its readers only (narrowSend) may have changed it since.
			const claim = await Message.updateOne(
				{ accountId: account._id, _id: message._id, status: "queued", kind: message.kind },
				{ $set: { status: "sent", provider: mailboxProvider(message.email) } }
			);
			if (!claim.modifiedCount) {
				result.skipped++;
				continue;
			}

			// A campaign's emails come from who it was from as its send started; signup emails from the newsletter as it is.
			const stored = newsletters.get(String(message.newsletterId));
			const newsletter = isCampaignMessage ? withSentFrom(stored, campaign) : stored;
			const content = getMessageContent({ kind: message.kind, newsletter, campaign, isHeld, automation, stepId: message.stepId });
			let delivery;
			try {
				if (!newsletter || !content) throw new Error("Newsletter or email content not found");
				delivery = await deliver({
					message,
					content,
					newsletter,
					contact,
					contactFields: account.contactFields,
					sender: await senderFor(newsletter),
					getTenant,
					reader: message.kind === "campaign" ? toSectionReader(contact, sectionMembers.get(String(message.campaignId))) : undefined,
				});
			} catch (error) {
				// Signup emails have no campaign to pause: they fail, unless the provider says to retry or skip them. An automation's
				// email pauses its automation instead.
				const canPause = Boolean(campaign) || isAutomationMessage;
				const outcomeAction = canPause || error?.outcome ? await getSendAction(account._id, error) : "fail";
				const action = !canPause && outcomeAction === "pause" ? "fail" : outcomeAction;
				if (error?.hold) await blockAccountForHold(account._id, error);
				await alertSendRefused(account._id, error, action);
				if (action === "suppress") {
					await recordSuppressed({ message, error });
					result.suppressed++;
					continue;
				}
				if (action === "fail") {
					await recordFailed({ message, campaign, error });
					result.failed++;
					consecutiveFailures++;
					if (!campaign) await alertProviderRefusal({ account, newsletter, kind: message.kind, error });
					if (!campaign || consecutiveFailures < MAX_CONSECUTIVE_FAILURES) continue;
					await pauseCampaign({
						accountId: account._id,
						campaignId: campaign._id,
						reason: `${consecutiveFailures} sends failed in a row`,
					});
					break;
				}
				await Message.updateOne(
					{ accountId: account._id, _id: message._id, status: "sent" },
					{ $set: { status: "queued" } }
				);
				if (action === "pause" && isAutomationMessage) {
					const isHeld = newsletter && isCustomerRefusal(error);
					await pauseAutomation({
						accountId: account._id,
						automationId: message.automationId,
						code: "provider_refused",
						reason: isHeld ? getProviderHoldReason(newsletter) : formatError(error),
						isUrgent: isPauseForAdmins(error),
					});
					await alertProviderRefusal({ account, newsletter, kind: message.kind, error });
				} else if (action === "pause") {
					const isHeld = newsletter && isCustomerRefusal(error);
					await pauseCampaign({
						accountId: account._id,
						campaignId: campaign._id,
						reason: isHeld ? getProviderHoldReason(newsletter) : formatError(error),
						...(isHeld && { code: PROVIDER_HOLD_PAUSE_CODE }),
						isUrgent: isPauseForAdmins(error),
					});
					await alertProviderRefusal({ account, newsletter, campaign, error });
				} else {
					result.retry = true;
					result.error = maskEmails(formatError(error));
					if (error?.retryAfter) result.retryAfter = error.retryAfter;
				}
				break;
			}

			await recordSent({ message, campaign, contact, ...delivery });
			result.sent++;
			sentByKind[PLAN_KINDS.has(message.kind) ? "plan" : "confirmation"]++;
			consecutiveFailures = 0;
		}
	} finally {
		await addEmailsSent(account._id, sentByKind.confirmation + sentByKind.plan - allowance);
	}

	for (const campaignId of campaigns.keys()) await settleCampaign(account._id, campaignId);
	return result;
}

// to: the addresses (lib/test-recipients.js), each its own email. contact: who it reads as, with reader, the sections
// they get (lib/sections.js). Without, each address reads as itself, its first name when it's one of the newsletter's
// contacts with one, else a sample, so {{first_name}} shows a name, and its field values, else each field's fallback.
// Like a send's, its emails take their room in the plan's month before they go out, all or none.
async function sendTest({ account, content, newsletter, campaignId, to, contact = null, reader = EVERY_READER }) {
	const emails = [...new Set(to.map(normalizeEmail))];
	if (emails.length === 0 || emails.includes(null)) throw fail("validation_failed", "The test email address is invalid");
	const sender = newsletter && (await loadSender(account, newsletter, { checkDns: true }));
	const problem = getSendProblem({ campaign: content, newsletter, sender });
	if (problem) throw sendProblemError(problem, sender);
	const campaign = campaignId ? { accountId: account._id, _id: campaignId } : null;
	await assertTestAllowed({ account, content, newsletter, campaign });
	// Free accounts (no active plan) still send a few tests a day; they take no room in a month they don't have.
	if (hasActiveSubscription(account)) {
		const granted = await claimPlanEmails(await rollUsagePeriod(account), emails.length);
		if (granted < emails.length) {
			await addEmailsSent(account._id, -granted);
			throw codedError({
				code: ERROR_CODES.planLimitEmails,
				message: `This test needs ${formatCount(emails.length, "email")} and your plan has ${formatNumber(granted)} left this month. Upgrade to send.`,
			});
		}
	}

	const ownContacts = contact
		? []
		: await Contact.find({ accountId: account._id, newsletterId: newsletter._id, email: { $in: emails } })
				.select({ email: 1, firstName: 1, fields: 1 })
				.lean();
	const getTenant = createTenantLoader(account);
	const sent = [];
	for (const email of emails) {
		const own = ownContacts.find((item) => item.email === email);
		const shownAs = contact ?? { firstName: own?.firstName || SAMPLE_FIRST_NAME, fields: own?.fields };
		try {
			sent.push(await deliverTest({ account, content, newsletter, campaignId, sender, getTenant, email, shownAs, reader }));
		} catch (error) {
			// Free accounts claimed no plan emails: don't drive usage.emailsSent negative for a failed delivery.
			if (hasActiveSubscription(account)) await addEmailsSent(account._id, sent.length - emails.length);
			throw error;
		}
	}
	return sent;
}

async function deliverTest({ account, content, newsletter, campaignId, sender, getTenant, email, shownAs, reader }) {
	const message = await Message.create({
		kind: "test",
		accountId: account._id,
		campaignId,
		newsletterId: newsletter._id,
		email,
		provider: mailboxProvider(email),
	});
	let delivery;
	try {
		delivery = await deliver({
			message,
			content: { ...content, subject: `[Test] ${content.subject}` },
			newsletter,
			contact: { _id: TEST_CONTACT_ID, email, firstName: shownAs.firstName ?? "", fields: shownAs.fields },
			contactFields: account.contactFields,
			sender,
			getTenant,
			reader,
		});
	} catch (error) {
		if (error?.hold) await blockAccountForHold(account._id, error);
		await alertSendRefused(account._id, error);
		await alertProviderRefusal({ account, newsletter, kind: "test", error });
		await recordFailed({ message, campaign: null, error });
		throw fail(error.name === "SenderNotAllowed" ? "sender_not_allowed" : "unavailable", formatError(error));
	}

	const { providerMessageId, sentAt } = delivery;
	await Message.updateOne(
		{ accountId: account._id, _id: message._id },
		{ $set: { status: "sent", ...(providerMessageId && { providerMessageId }), sentAt } }
	);
	return { messageId: String(message._id), providerMessageId, sentAt };
}

async function loadTestAccount(accountId) {
	const account = await findAccount(accountId);
	// Tests go out without a plan (a small daily cap), so only a block stops them here.
	if (isBlocked(account)) throw codedError(getAccountSendProblem(account));
	return account;
}

// Each address's { messageId, providerMessageId, sentAt }, in order. contact and reader: as sendTest takes them.
export async function sendTestEmail({ accountId, campaignId, to, contact = null, reader = EVERY_READER }) {
	assertSendingEnabled();
	if (!isObjectIdString(String(campaignId))) throw fail("not_found", "Campaign not found");

	await connectDb();
	const account = await loadTestAccount(accountId);
	const campaign = await Campaign.findOne({ accountId: account._id, _id: campaignId }).lean();
	if (!campaign) throw fail("not_found", "Campaign not found");
	const newsletter = await Newsletter.findOne({ accountId: account._id, _id: campaign.newsletterId }).lean();
	const sent = await sendTest({ account, content: await withAuthor(campaign), newsletter, campaignId: campaign._id, to, contact, reader });
	await Campaign.updateOne({ accountId: account._id, _id: campaign._id }, { $set: { testSentAt: sent.at(-1).sentAt } });
	return sent;
}

// Sends the saved welcome email, whether or not it's switched on yet. As a contact, it has the sections a new
// subscriber's has, those for everyone.
export async function sendWelcomeTestEmail({ accountId, newsletterId, to, contact = null }) {
	assertSendingEnabled();
	if (!isObjectIdString(String(newsletterId))) throw fail("not_found", "Newsletter not found");

	await connectDb();
	const account = await loadTestAccount(accountId);
	const newsletter = await Newsletter.findOne({ accountId: account._id, _id: newsletterId }).lean();
	if (!newsletter) throw fail("not_found", "Newsletter not found");
	const content = getWelcomeContent({ welcome: { ...newsletter.welcome, enabled: true } });
	if (!content) throw fail("send_check_failed", "Save a subject and content first");
	return sendTest({ account, content, newsletter, to, contact, reader: contact ? null : EVERY_READER });
}

// Sends one of an automation's emails as it's saved, on or off. contact: whose first name and fields it reads as.
export async function sendAutomationTestEmail({ accountId, automationId, stepId, to, contact = null }) {
	assertSendingEnabled();
	if (!isObjectIdString(String(automationId))) throw fail("not_found", "Automation not found");

	await connectDb();
	const account = await loadTestAccount(accountId);
	const automation = await Automation.findOne({ accountId: account._id, _id: automationId, deletedAt: null }).lean();
	if (!automation) throw fail("not_found", "Automation not found");
	const content = getMessageContent({ kind: AUTOMATION_KIND, automation, stepId });
	if (!content) throw fail("not_found", "Email not found");
	const newsletter = await Newsletter.findOne({ accountId: account._id, _id: automation.newsletterId }).lean();
	return sendTest({ account, content, newsletter, to, contact });
}

// cap: the welcome and confirmation emails each of an account's newsletters sends in 10 minutes, and dailyCap its
// confirmation emails in a day, as its plan has them (lib/plans.js getSignupScale); canGrow: a bigger plan has more.
function getSignupCaps(account) {
	const scale = getSignupScale(account);
	return {
		cap: LIMITS.welcomeEmailsPer10Minutes * scale,
		dailyCap: LIMITS.confirmationEmailsPerDay * scale,
		canGrow: scale < PLANS.at(-1).signupScale,
	};
}

// A canceled account takes no signups, so it sends no signup emails either; a blocked one sends nothing.
async function readSignupAccount(newsletter) {
	const account = await Account.findById(newsletter.accountId).select({ ...ACCESS_FIELDS, status: 1, plan: 1, sendingTrust: 1 }).lean();
	const problem = isBlocked(account) ? "account is blocked" : hasActiveSubscription(account) ? null : "no active plan";
	return { problem, isTrusted: isTrustedAccount(account), ...getSignupCaps(account) };
}

// Both caps and what's left of them now, each counted over its last 10 minutes or 24 hours.
export async function readSignupEmailsLeft(account, newsletter) {
	const { cap, dailyCap } = getSignupCaps(account);
	const [recent, confirmationsLeft] = await Promise.all([
		countRecentSignupEmails(newsletter),
		countLeft({ ...CONFIRMATIONS_PER_DAY, limit: dailyCap, key: String(newsletter._id) }),
	]);
	return { limit: cap, left: Math.max(0, cap - recent), confirmationsPerDay: dailyCap, confirmationsLeft };
}

export async function queueWelcomeEmail({ newsletter, contact }) {
	assertSendingEnabled();
	const content = getWelcomeContent(newsletter);
	if (!content) return { skipped: "welcome email is off" };
	if (contact?.status !== "active") return { skipped: "contact is not active" };

	await connectDb();
	const { accountId } = newsletter;
	const [isSuppressed, hasWelcome, recentWelcomes, signup] = await Promise.all([
		Suppression.exists({ accountId, email: contact.email }),
		Message.exists({ accountId, kind: "welcome", contactId: contact._id }),
		countRecentSignupEmails(newsletter),
		readSignupAccount(newsletter),
	]);
	if (signup.problem) return { skipped: signup.problem };
	if (isSuppressed) return { skipped: "suppressed" };
	if (hasWelcome) return { skipped: "already sent" };
	if (recentWelcomes >= signup.cap) {
		await alertSignupCap(newsletter, signup);
		return { skipped: "rate limited" };
	}
	const problem = getSendProblem({ campaign: content, newsletter, sender: await loadSender({ _id: accountId }, newsletter) });
	if (problem) {
		console.warn(`[sending] Welcome email for ${newsletter.slug} not sent: ${problem}`);
		return { skipped: problem };
	}
	return sendSignupEmail({ kind: "welcome", newsletter, contact });
}

export async function queueConfirmationEmail({ newsletter, contact }) {
	assertSendingEnabled();
	if (contact?.status !== "pending") return { skipped: "contact is not pending" };

	await connectDb();
	const { accountId } = newsletter;
	const [isSuppressed, sentToContact, sentRecently, recentSignupEmails, signup] = await Promise.all([
		Suppression.exists({ accountId, email: contact.email }),
		Message.countDocuments({ accountId, kind: "confirmation", contactId: contact._id }),
		Message.exists({
			accountId,
			kind: "confirmation",
			contactId: contact._id,
			createdAt: { $gte: new Date(Date.now() - WELCOME_WINDOW_MS) },
		}),
		countRecentSignupEmails(newsletter),
		readSignupAccount(newsletter),
	]);
	if (signup.problem) return { skipped: signup.problem };
	if (isSuppressed) return { skipped: "suppressed" };
	if (sentRecently || sentToContact >= MAX_CONFIRMATIONS_PER_CONTACT) return { skipped: "already sent" };
	if (recentSignupEmails >= signup.cap) {
		await alertSignupCap(newsletter, signup);
		return { skipped: "rate limited" };
	}
	// "held" or "paced": it waits (lib/signup-holds.js), before it uses up any of the day's.
	const wait = await checkConfirmationRates({ newsletter, contact, isTrusted: signup.isTrusted });
	if (wait) return { skipped: wait };
	if (await isRateLimited({ ...CONFIRMATIONS_PER_DAY, limit: signup.dailyCap, key: String(newsletter._id) })) {
		await alertConfirmationCap(newsletter, signup);
		return { skipped: "daily cap" };
	}
	return sendSignupEmail({ kind: "confirmation", newsletter, contact });
}

async function sendSignupEmail({ kind, newsletter, contact }) {
	const message = await Message.create({
		kind,
		accountId: newsletter.accountId,
		newsletterId: newsletter._id,
		contactId: contact._id,
		email: contact.email,
		provider: mailboxProvider(contact.email),
		...(isRecentSignup(contact) && { recentSignup: true }),
	});
	const job = { accountId: String(newsletter.accountId), messageIds: [String(message._id)] };
	const result = await sendMessageBatch(job);
	// Sent from the signup request itself: when the provider is full, QStash brings it back later.
	if (result.retry) {
		await publishBatchRetry(job, result.retryAfter).catch((error) => {
			console.error(`[sending] The ${kind} email for ${message._id} stays queued: ${error.message}`);
		});
	}
	return { messageId: String(message._id), ...result };
}

// A batch the provider couldn't take yet goes again once it says there's room, as one more QStash job.
export async function publishBatchRetry({ accountId, messageIds }, retryAfterSeconds) {
	const delay = Math.min(Math.max(Math.ceil(retryAfterSeconds || DEFAULT_RETRY_SECONDS), 10), MAX_RETRY_SECONDS);
	return publishJob({
		url: `${getAppUrl()}/api/jobs/send-batch`,
		body: { accountId: String(accountId), messageIds },
		notBefore: Math.floor(Date.now() / 1000) + delay,
		flowControl: { key: `account-${accountId}`, parallelism: 1 },
	});
}
