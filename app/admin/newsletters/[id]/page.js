import Link from "next/link";
import { notFound } from "next/navigation";
import AvatarNewsletter from "@/components/AvatarNewsletter";
import BadgeStatus from "@/components/BadgeStatus";
import CardBlockCleanupAdmin from "@/components/CardBlockCleanupAdmin";
import CardContentReview from "@/components/CardContentReview";
import CardSenderReviewAdmin from "@/components/CardSenderReviewAdmin";
import CardSendingHoldAdmin from "@/components/CardSendingHoldAdmin";
import CardSignupHoldAdmin from "@/components/CardSignupHoldAdmin";
import HeaderPage from "@/components/HeaderPage";
import LinkWebsite from "@/components/LinkWebsite";
import ListAdminItems from "@/components/ListAdminItems";
import ListSenderDomainsAdmin from "@/components/ListSenderDomainsAdmin";
import { describeBlocker, getAccountStatus, hasActiveSubscription, isBlocked } from "@/lib/account-state";
import { getNewsletterForAdmin, listIssuesForAdmin } from "@/lib/admin-stats";
import { hasPublishedIssue } from "@/lib/archive-data";
import { getArchiveUrls } from "@/lib/archive-hosts";
import { requireAdmin } from "@/lib/auth";
import { countWaitingContacts, getBlockCleanupSummary } from "@/lib/block-cleanup";
import { CONFIRM_URL_PLACEHOLDER, KEEP_URL_PLACEHOLDER } from "@/lib/action-links";
import { getCleanupSettings } from "@/lib/cleanup";
import { isCloud } from "@/lib/config";
import { toPreviewHtml } from "@/lib/email-preview";
import { formatRelative } from "@/lib/format";
import { getPostalAddress } from "@/lib/postal-address";
import { renderEmail } from "@/lib/render-email";
import { SENDER_PASSED_STATUSES, SENDER_PENDING_STATUSES } from "@/lib/sender-review-codes";
import { getGmailWait, listSenderDomains } from "@/lib/sender-warmup";
import { removeTracking } from "@/lib/tracking";
import { serialize } from "@/lib/serialize";
import { getSignupHoldForAdmin } from "@/lib/signup-bounces";
import { SIGNUP_EMAIL_KINDS, getCurrentReview, getOwnSignupEmail } from "@/lib/signup-email-review";
import { siteExtensions } from "@/lib/site-extensions";
import { isObjectIdString } from "@/lib/validation";

export const metadata = { title: "Newsletter" };

// Any account's newsletter, read-only: the issues it would send, its own welcome, confirmation and last-chance emails as
// readers get them, what the content check found in each, and the decision on who sends it. The layout lets only
// ADMIN_EMAILS in; this page checks again, and everyone else gets the same 404 as a missing newsletter.
export default async function AdminNewsletterPage({ params }) {
	await requireAdmin();
	const { id } = await params;
	if (!isObjectIdString(id)) notFound();
	const found = await getNewsletterForAdmin(id);
	if (!found) notFound();

	const newsletter = { ...found.newsletter, postalAddress: getPostalAddress(found.newsletter, siteExtensions.defaultPostalAddress) };
	const reviewStatus = newsletter.senderReview?.status;
	const isAccountBlocked = isBlocked(found.account);
	const [domains, hasWebIssue, issues, gmailWait, cleanup, waiting, signupHold] = await Promise.all([
		listSenderDomains(found.account._id),
		newsletter.archiveEnabled ? hasPublishedIssue(newsletter) : false,
		listIssuesForAdmin(found.newsletter),
		found.account.sendingHold?.at ? getGmailWait(found.account, newsletter.sendingDomain) : null,
		isAccountBlocked ? getBlockCleanupSummary(found.account) : null,
		isAccountBlocked ? 0 : countWaitingContacts(found.account),
		getSignupHoldForAdmin(newsletter),
	]);
	// One that passed while an issue stayed held for it is approved like one that waits.
	const hasHeldIssues = issues.previews.some(({ role }) => role !== "other");
	const decides = SENDER_PENDING_STATUSES.has(reviewStatus) || reviewStatus === "rejected" || (SENDER_PASSED_STATUSES.has(reviewStatus) && hasHeldIssues);
	return (
		<>
			<HeaderPage
				title={newsletter.name}
				backHref="/admin"
				icon={<AvatarNewsletter newsletter={newsletter} size={28} />}
				meta={<span className="text-sm text-muted-foreground">/{newsletter.slug}</span>}
			/>
			<ListDetails {...found} newsletter={newsletter} hasWebIssue={hasWebIssue} />
			{(cleanup || waiting > 0) && (
				<CardBlockCleanupAdmin
					accountId={String(found.account._id)}
					newsletterId={String(newsletter._id)}
					summary={cleanup && serialize(cleanup)}
					waiting={waiting}
				/>
			)}
			{found.account.sendingHold?.at && (
				<CardSendingHoldAdmin
					kind="account"
					id={String(found.account._id)}
					reason={found.account.sendingHold.reason ?? null}
					at={serialize(found.account.sendingHold.at)}
					gmailWait={gmailWait}
				/>
			)}
			{signupHold && <CardSignupHoldAdmin newsletterId={String(newsletter._id)} hold={serialize(signupHold)} />}
			<ListSenderDomainsAdmin accountId={String(found.account._id)} domains={serialize(domains)} />
			{newsletter.senderReview ? (
				<CardSenderReviewAdmin
					newsletterId={String(newsletter._id)}
					accountId={String(found.account._id)}
					isAccountBlocked={isAccountBlocked}
					isLastSender={found.isLastSender}
					hasHeldIssues={hasHeldIssues}
					sendsOnApproval={issues.previews.some(({ role }) => role === "latest")}
					review={toReviewProps(newsletter.senderReview)}
					rows={found.senderRows.review}
					ownerEmail={found.ownerEmail}
				>
					<IssuePreviews issues={issues} decides={decides} newsletter={newsletter} nested />
				</CardSenderReviewAdmin>
			) : (
				<SectionIssues issues={issues} newsletter={newsletter} />
			)}
			{SIGNUP_EMAIL_KINDS.map((kind, index) => (
				<SectionSignupEmail key={kind} kind={kind} newsletter={newsletter} ownerEmail={found.ownerEmail} stagger={2 + index * 2} />
			))}
		</>
	);
}

// What the review card gets in the browser: its details stay here, already its rows.
function toReviewProps(review) {
	return serialize(Object.fromEntries(Object.entries(review).filter(([key]) => key !== "details")));
}

function ListDetails({ newsletter, account, ownerEmail, alerts, senderRows, hasWebIssue }) {
	const websiteNote = getWebsiteNote({ newsletter, account, hasWebIssue });
	const rows = [
		{
			label: "Account",
			value: (
				<>
					<span className="flex flex-wrap items-center gap-x-2 gap-y-1">
						<Link href={`/admin?account=${account._id}`} className="truncate font-medium underline decoration-foreground/30 underline-offset-4">
							{ownerEmail ?? "Unknown owner"}
						</Link>
						<BadgeStatus status={getAccountStatus(account)} />
					</span>
					{isBlocked(account) && (
						<span className="block text-xs text-red-600 dark:text-red-400">
							Blocked by {describeBlocker(account.pausedBy)}
							{account.pauseReason ? `: ${account.pauseReason}` : ""}
						</span>
					)}
				</>
			),
		},
		...senderRows.account.map(({ label, items }) => ({ label, value: <ListAdminItems items={items} /> })),
		{ label: "Sender", value: `${newsletter.fromName || newsletter.name} <${newsletter.fromEmail}>` },
		{
			label: "Website",
			value: websiteNote ? <span className="text-muted-foreground">{websiteNote}</span> : <LinkWebsite href={getArchiveUrls(newsletter).siteIndex} />,
		},
		{ label: "Signups", value: newsletter.requireConfirmation ? "Confirm by email first" : "Join right away" },
		alerts.length > 0 && {
			label: "Alerts",
			value: (
				<ul className="flex flex-col gap-0.5">
					{alerts.map((alert) => (
						<li key={alert.id} className="flex gap-2">
							<span className="min-w-0 truncate">{alert.title}</span>
							<span className="shrink-0 text-muted-foreground tabular-nums">{formatRelative(alert.at)}</span>
						</li>
					))}
				</ul>
			),
		},
	].filter(Boolean);

	return (
		<dl className="divide-y divide-border rounded-xl bg-card text-sm shadow-border animate-enter">
			{rows.map(({ label, value }) => (
				<div key={label} className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-4 px-4 py-2.5">
					<dt className="text-muted-foreground">{label}</dt>
					<dd className="min-w-0">{value}</dd>
				</div>
			))}
		</dl>
	);
}

// Why there's no website to open: it answers once it's on, its account has a plan and an issue is on it, as
// lib/archive-data.js serves it. Null once it's live.
function getWebsiteNote({ newsletter, account, hasWebIssue }) {
	if (!newsletter.archiveEnabled) return "Off";
	if (!hasActiveSubscription(account)) return "Offline: no active plan";
	return hasWebIssue ? null : "Not live yet: no issue on it";
}

// The issues, on their own when nothing is in review. One a review is deciding on sits inside that card instead.
function SectionIssues({ issues, newsletter }) {
	if (issues.previews.length === 0 && issues.links.length === 0) return null;
	return (
		<section className="mt-8 flex flex-col gap-3 animate-enter">
			<IssuePreviews issues={issues} decides={false} newsletter={newsletter} />
		</section>
	);
}

// Who and why aren't enough to approve: the issue itself, between them and the buttons when a review is open (nested).
// The latest one a review holds is what an approval sends. Nothing in the frame runs.
function IssuePreviews({ issues, decides, newsletter, nested = false }) {
	const { previews, links, more } = issues;
	if (previews.length === 0 && links.length === 0) return decides ? <p className="text-sm text-muted-foreground">No issue yet.</p> : null;
	const Heading = nested ? "h3" : "h2";
	const count = previews.length + links.length + more;
	return (
		<div className="flex flex-col gap-3">
			<Heading className={nested ? "text-sm font-medium text-muted-foreground" : "text-base font-semibold tracking-tight"}>
				{count > 1 ? "Issues" : "Issue"}
			</Heading>
			{previews.map((issue) => {
				const { html } = renderEmail({
					format: issue.format,
					markdown: issue.markdown,
					html: issue.html,
					subject: issue.subject,
					previewText: issue.previewText,
					newsletter,
				});
				return (
					<article key={issue.id} className="flex flex-col gap-2">
						<p className="text-sm">
							<Link href={`/admin/campaigns/${issue.id}`} className="font-medium underline decoration-foreground/30 underline-offset-4">
								{issue.subject || "Untitled"}
							</Link>
							<span className="text-muted-foreground"> · {describeIssue(issue, decides)}</span>
						</p>
						{issue.previewText && <p className="text-sm text-muted-foreground">{issue.previewText}</p>}
						<iframe
							title={issue.subject || "Issue"}
							sandbox=""
							referrerPolicy="no-referrer"
							srcDoc={removeTracking(toPreviewHtml(html))}
							className="block h-[42rem] w-full rounded-xl bg-white shadow-border"
						/>
					</article>
				);
			})}
			{links.length > 0 && (
				<ul className="flex flex-col gap-1 text-sm">
					{links.map((issue) => (
						<li key={issue.id}>
							<Link href={`/admin/campaigns/${issue.id}`} className="underline decoration-foreground/30 underline-offset-4">
								{issue.subject || "Untitled"}
							</Link>
							<span className="text-muted-foreground"> · {ISSUE_STATUS[issue.status] ?? "Issue"}</span>
						</li>
					))}
				</ul>
			)}
			{more > 0 && <p className="text-sm text-muted-foreground">And {more} more.</p>}
		</div>
	);
}

function describeIssue(issue, decides) {
	if (decides && issue.role === "latest") return "Goes out if you approve";
	if (decides && issue.role === "older") return issue.started ? "Stays paused for its owner if you approve" : "Goes back to drafts if you approve";
	return ISSUE_STATUS[issue.status] ?? "Issue";
}

const ISSUE_STATUS = { draft: "Draft", scheduled: "Scheduled", sending: "Sending", paused: "Paused", sent: "Sent", canceled: "Canceled" };

// The newsletter's own email of this kind and its check, or what goes out without one.
function SectionSignupEmail({ kind, newsletter, ownerEmail, stagger }) {
	const content = getOwnSignupEmail(newsletter, kind);
	const review = content ? getCurrentReview(newsletter, kind) : null;
	return (
		<section style={{ "--stagger": stagger }} className="mt-8 flex flex-col gap-3 animate-enter">
			<h2 className="text-base font-semibold tracking-tight">{TITLES[kind]}</h2>
			{!content && <p className="text-sm text-muted-foreground">{describeWithout(newsletter, kind)}</p>}
			{content && !review && <p className="text-sm text-muted-foreground">Not checked yet: the check reads it at its next save or send.</p>}
			{review && (
				<CardContentReview
					newsletterId={String(newsletter._id)}
					kind={kind}
					review={serialize(review)}
					isPending={review.outcome === "block" && !review.decision}
					ownerEmail={ownerEmail}
					stagger={stagger + 1}
				/>
			)}
			{content && (
				// No permissions at all: nothing in it runs, submits or navigates the page.
				<iframe
					title={TITLES[kind]}
					sandbox=""
					referrerPolicy="no-referrer"
					srcDoc={toPreviewHtml(renderEmail({ ...content, newsletter, isConfirmation: kind === "confirmation" }).html)
						.replaceAll(CONFIRM_URL_PLACEHOLDER, "#")
						.replaceAll(KEEP_URL_PLACEHOLDER, "#")}
					className="mt-3 block h-[32rem] w-full rounded-xl bg-white shadow-border"
				/>
			)}
		</section>
	);
}

function describeWithout(newsletter, kind) {
	if (kind === "confirmation") return newsletter.requireConfirmation ? "The built-in one goes out." : "Off: new subscribers join without confirming.";
	if (kind === "lastChance") {
		return getCleanupSettings(newsletter, { isAlwaysOn: isCloud() }).enabled ? "The built-in one goes out." : "Off: list cleanup is off.";
	}
	return newsletter.requireConfirmation ? "Off: new subscribers get the confirmation email instead." : "Off.";
}

const TITLES = { confirmation: "Confirmation email", welcome: "Welcome email", lastChance: "Last-chance email" };
