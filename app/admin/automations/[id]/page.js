import Link from "next/link";
import { notFound } from "next/navigation";
import AvatarNewsletter from "@/components/AvatarNewsletter";
import BadgeStatus from "@/components/BadgeStatus";
import CardContentReview from "@/components/CardContentReview";
import HeaderPage from "@/components/HeaderPage";
import { describeBlocker, getAccountStatus, isBlocked } from "@/lib/account-state";
import { getAutomationForAdmin } from "@/lib/admin-stats";
import { requireAdmin } from "@/lib/auth";
import { getCurrentEmailReview, isHeldReview, toAutomationEmail } from "@/lib/automation-review";
import { describeTrigger, formatDuration, getStepId, getWaitAnchor, getWaitBefore, listEmails } from "@/lib/automation-rules";
import { toPreviewHtml } from "@/lib/email-preview";
import { formatNumber } from "@/lib/format";
import { getPostalAddress } from "@/lib/postal-address";
import { renderEmail } from "@/lib/render-email";
import { withAllSections } from "@/lib/sections";
import { serialize } from "@/lib/serialize";
import { siteExtensions } from "@/lib/site-extensions";
import { removeTracking } from "@/lib/tracking";
import { cn } from "@/lib/utils";
import { isObjectIdString } from "@/lib/validation";

export const metadata = { title: "Automation" };

// Any account's automation, read-only: who enters it, and each of its emails as people get them, with what the content
// check found and the decision on the ones it holds. The layout lets only ADMIN_EMAILS in; this page checks again, and
// everyone else gets the same 404 as a missing automation.
export default async function AdminAutomationPage({ params }) {
	await requireAdmin();
	const { id } = await params;
	if (!isObjectIdString(id)) notFound();
	const found = await getAutomationForAdmin(id);
	if (!found) notFound();

	const { automation } = found;
	const newsletter = { ...found.newsletter, postalAddress: getPostalAddress(found.newsletter, siteExtensions.defaultPostalAddress) };
	const isOn = automation.status === "on";
	return (
		<>
			<HeaderPage
				title={automation.name || "Untitled automation"}
				backHref="/admin"
				icon={<AvatarNewsletter newsletter={newsletter} size={28} />}
				meta={<BadgeStatus status={isOn ? "active" : automation.pauseReason ? "paused" : "off"} label={isOn ? "On" : "Off"} />}
			/>
			<ListDetails {...found} newsletter={newsletter} />
			{listEmails(automation.steps).map((step, index) => (
				<SectionEmail
					key={getStepId(step)}
					step={step}
					number={index + 1}
					automation={automation}
					newsletter={newsletter}
					ownerEmail={found.ownerEmail}
					stagger={2 + index * 2}
				/>
			))}
		</>
	);
}

function ListDetails({ automation, account, ownerEmail, newsletter }) {
	const stats = automation.stats ?? {};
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
						<span className={cn("block text-xs", RED)}>
							Blocked by {describeBlocker(account.pausedBy)}
							{account.pauseReason ? `: ${account.pauseReason}` : ""}
						</span>
					)}
				</>
			),
		},
		{
			label: "Newsletter",
			value: (
				<Link href={`/admin/newsletters/${newsletter._id}`} className="flex min-w-0 items-center gap-2">
					<AvatarNewsletter newsletter={newsletter} size={20} />
					<span className="truncate underline decoration-foreground/30 underline-offset-4">{newsletter.name}</span>
					<span className="truncate text-muted-foreground">
						{newsletter.fromName || newsletter.name} &lt;{newsletter.fromEmail}&gt;
					</span>
				</Link>
			),
		},
		{ label: "Starts", value: describeTrigger(automation.trigger) },
		automation.pauseReason && { label: "Turned off", value: automation.pauseReason },
		{
			label: "People",
			value: `${formatNumber(stats.entered ?? 0)} entered · ${formatNumber(stats.finished ?? 0)} finished · ${formatNumber(stats.exited ?? 0)} left`,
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

// One email as people get it, every section shown, with the content check of what it says now.
function SectionEmail({ step, number, automation, newsletter, ownerEmail, stagger }) {
	const stepId = getStepId(step);
	const review = getCurrentEmailReview(automation, newsletter, step);
	const waitMs = getWaitBefore(automation.steps, stepId);
	const anchor = { enter: "they enter", email: "the email before", condition: "the condition before", action: "the action before" }[
		getWaitAnchor(automation.steps, stepId)
	];
	const email = toAutomationEmail(step);
	const { html } = renderEmail({ ...email, html: withAllSections(email.html), newsletter });
	return (
		<section style={{ "--stagger": stagger }} className="mt-8 flex flex-col gap-3 animate-enter">
			<div className="flex flex-col gap-0.5">
				<h2 className="text-base font-semibold tracking-tight">
					Email {number}: {step.subject || "No subject"}
				</h2>
				<p className="text-sm text-muted-foreground">
					{waitMs ? `${formatDuration(waitMs)} after ${anchor}` : `Right after ${anchor}`}
				</p>
			</div>
			{review ? (
				<CardContentReview
					automationId={String(automation._id)}
					stepId={stepId}
					review={serialize(review)}
					isPending={isHeldReview(review) && !review.decision}
					ownerEmail={ownerEmail}
					stagger={stagger + 1}
				/>
			) : (
				<p className="text-sm text-muted-foreground">Not checked yet: the check reads it when the automation turns on, and at each change while it&apos;s on.</p>
			)}
			{/* No permissions at all: nothing in it runs, submits or navigates the page. */}
			<iframe
				title={`Email ${number}`}
				sandbox=""
				referrerPolicy="no-referrer"
				srcDoc={removeTracking(toPreviewHtml(html))}
				className="mt-3 block h-[32rem] w-full rounded-xl bg-white shadow-border"
			/>
		</section>
	);
}

const RED = "text-red-600 dark:text-red-400";
