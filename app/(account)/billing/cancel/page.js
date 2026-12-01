import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowRight, KeyRound, PenLine, Send, Upload, UserPlus } from "lucide-react";
import { cancelPlan, choosePlan, giveCancelReason, keepPlan, remindBeforeRenewal } from "@/app/(account)/billing/actions";
import ButtonSubmit from "@/components/ButtonSubmit";
import FormCancelPlan from "@/components/FormCancelPlan";
import FormCancelReason from "@/components/FormCancelReason";
import HeaderPage from "@/components/HeaderPage";
import ImageFavicon from "@/components/ImageFavicon";
import LayoutNarrow from "@/components/LayoutNarrow";
import { Button } from "@/components/ui/button";
import { getBlockedMessage, isBlocked } from "@/lib/account-state";
import { requireAccount } from "@/lib/auth";
import { formatCount, formatDate, formatNumber, formatUsd } from "@/lib/format";
import { SIGNUP_DAYS, getCancelPreview } from "@/lib/plan-cancellation";
import {
	CANCEL_REASONS,
	MAX_CANCEL_COMMENT_LENGTH,
	MAX_TOOL_LENGTH,
	OTHER_TOOLS,
	PLAN_REMINDER_DAYS,
	canCancelPlan,
	isPlanEnding,
} from "@/lib/plan-cancellation-rules";
import { YEARLY_MONTHS } from "@/lib/plans";
import { siteExtensions } from "@/lib/site-extensions";
import { readTimeZone } from "@/lib/time-zone";
import { cn } from "@/lib/utils";

export const metadata = { title: "Cancel your plan" };

const DAY_MS = 24 * 60 * 60 * 1000;
const ERRORS = {
	invalid: "Your answer didn't fit: shorten your comment and try again.",
	stripe: "Stripe can't be reached right now. Try again in a minute.",
	rate_limited: "Too many tries in the last hour. Try again later.",
	blocked: "Your account is blocked, so your plan can't change until it's unblocked.",
};

// Canceling a plan that started, on one page: what stops on its last day with the account's own numbers, a question
// that can be skipped with the one offer that fits its answer, and Cancel plan, which cancels at once. Once canceled, the
// same page says when it ends, keeps it in one click, and asks for a skipped reason in one tap.
export default async function CancelPlanPage({ searchParams }) {
	const { account } = await requireAccount();
	if (!canCancelPlan(account) && !isPlanEnding(account)) redirect("/billing");
	const [params, preview] = await Promise.all([searchParams, getCancelPreview(account)]);
	const endsOn = formatDate(preview.endsAt);
	const error = ERRORS[params.error];

	if (preview.isEnding) {
		const isAccountBlocked = isBlocked(account);
		return (
			<LayoutNarrow>
				<HeaderPage title={`Your plan ends on ${endsOn}`} parent={{ label: "Billing", href: "/billing" }} />
				{error && <TextError text={error} />}
				<p style={{ "--stagger": 1 }} className="text-pretty text-muted-foreground animate-enter">
					{isAccountBlocked
						? `${getBlockedMessage(account)} Once it's unblocked, you can keep your plan here before then.`
						: "Everything keeps working until then. Changed your mind? Keep your plan, and it renews as before, at the same price."}
				</p>
				<div style={{ "--stagger": 2 }} className="mt-5 flex flex-wrap items-center gap-2 animate-enter">
					{!isAccountBlocked && (
						<form action={keepPlan}>
							<ButtonSubmit>Keep my plan</ButtonSubmit>
						</form>
					)}
					<Button asChild variant="ghost">
						<Link href="/billing">Back to billing</Link>
					</Button>
				</div>
				{params.reason === "thanks" ? (
					<p className="mt-10 text-sm text-pretty text-muted-foreground animate-enter">Thanks for telling us: it helps us decide what to build next.</p>
				) : (
					!preview.reason && <FormCancelReason reasons={CANCEL_REASONS.map(({ id, label }) => ({ id, label }))} action={giveCancelReason} />
				)}
				<p className="mt-10 text-xs text-pretty text-muted-foreground">
					Need your contacts somewhere else? Export them from{" "}
					<Link href="/contacts" className="underline underline-offset-2 hover:text-foreground">
						Contacts
					</Link>{" "}
					before {endsOn}.
				</p>
			</LayoutNarrow>
		);
	}

	const plan = preview.plan;
	const renewsAt = account.currentPeriodEnd ? new Date(account.currentPeriodEnd) : null;
	const offers = {
		remind: preview.offers.canRemind ? { remindOn: formatDate(new Date(renewsAt.getTime() - PLAN_REMINDER_DAYS * DAY_MS)), days: PLAN_REMINDER_DAYS } : null,
		smallerPlan: preview.offers.smallerPlan && {
			...preview.offers.smallerPlan,
			title:
				preview.subscribers > 0
					? `Your ${formatCount(preview.subscribers, "subscriber")} fit ${preview.offers.smallerPlan.name}`
					: `${preview.offers.smallerPlan.name} is enough to start`,
			price: formatUsd(preview.offers.smallerPlan.price),
			current: formatUsd(plan.price),
		},
		yearly: preview.offers.yearly && {
			plan: plan.id,
			price: formatUsd(preview.offers.yearly.price),
			monthsPrice: formatUsd(preview.offers.yearly.monthsPrice),
			freeMonths: 12 - YEARLY_MONTHS,
		},
	};
	const price = plan ? ` (${formatUsd(plan.price)} a ${plan.interval})` : "";

	return (
		<LayoutNarrow>
			<HeaderPage title="Cancel your plan" parent={{ label: "Billing", href: "/billing" }} />
			{error && <TextError text={error} />}
			<p style={{ "--stagger": 1 }} className="text-pretty text-muted-foreground animate-enter">
				{preview.hasSent
					? `Your ${plan?.name ?? ""} plan${price} stays on until ${endsOn}. Then:`
					: `Your ${plan?.name ?? ""} plan${price} stays on until ${endsOn}, and you haven't sent your first issue yet. The ${formatCount(preview.daysLeft, "day")} left are enough to:`}
			</p>
			<ul style={{ "--stagger": 2 }} className="mt-5 flex flex-col divide-y divide-border/60 overflow-hidden rounded-2xl bg-card shadow-border animate-enter">
				{(preview.hasSent ? getLosses(preview) : STEPS).map(({ key, ...row }) => (
					<RowCancel key={key} {...row} />
				))}
			</ul>
			<p style={{ "--stagger": 2 }} className="mt-4 text-sm text-pretty text-muted-foreground animate-enter">
				{preview.hasSent
					? `Kept for when you come back: your newsletter, ${formatCount(preview.subscribers, "subscriber")}, your issues and their stats. Pick a plan anytime, and it's all back as it was.`
					: "Nothing is live yet, so nothing goes offline. What you set up is kept for when you come back."}
			</p>
			<FormCancelPlan
				reasons={CANCEL_REASONS.map(({ id, label }) => ({ id, label }))}
				tools={OTHER_TOOLS}
				endsOn={endsOn}
				offers={offers}
				supportChatPath={siteExtensions.supportChatPath}
				actions={{ cancel: cancelPlan, choosePlan, remind: remindBeforeRenewal }}
				maxCommentLength={MAX_CANCEL_COMMENT_LENGTH}
				maxToolLength={MAX_TOOL_LENGTH}
			/>
		</LayoutNarrow>
	);
}

// What stops on the plan's last day, each only where the account uses it. Sending always does.
function getLosses(preview) {
	const losses = preview.websites.map(({ url, host, issues, views }) => ({
		key: url,
		icon: <ImageFavicon domain={host} size={16} />,
		title: "Your website goes offline",
		detail: `${host} and its ${formatCount(issues, "issue")}${views > 0 ? `, read ${formatCount(views, "time")}` : ""}. The Read online links in your emails stop working too.`,
	}));
	if (preview.formSignups > 0 || preview.websites.length > 0) {
		const joined = preview.formSignups > 0 ? `${formatNumber(preview.formSignups)} ${preview.formSignups === 1 ? "person" : "people"} joined through them in the last ${SIGNUP_DAYS} days. ` : "";
		losses.push({ key: "forms", icon: <UserPlus />, title: "Your forms stop taking signups", detail: `${joined}Visitors see “Signups are closed for now”.` });
	}
	const [next] = preview.scheduled;
	const scheduled = next
		? `, and “${next.subject || "Untitled"}”, scheduled for ${formatDate(next.scheduledAt, readTimeZone(next.timeZone) ?? undefined)}, won't go out${preview.scheduled.length > 1 || preview.moreScheduled ? ", nor the other sends scheduled after it" : ""}`
		: "";
	losses.push({
		key: "sending",
		icon: <Send />,
		title: "Sending stops",
		detail: `${preview.subscribers > 0 ? `${formatCount(preview.subscribers, "subscriber")} ${preview.subscribers === 1 ? "stops" : "stop"} hearing from you` : "Issues, tests and welcome emails stop"}${scheduled}.`,
	});
	if (preview.apiKeys > 0 || preview.connectedApps > 0 || preview.apiSignups > 0) {
		const access = [preview.apiKeys > 0 && formatCount(preview.apiKeys, "API key"), preview.connectedApps > 0 && formatCount(preview.connectedApps, "connected app")].filter(Boolean);
		const signups = preview.apiSignups > 0 ? ` ${formatCount(preview.apiSignups, "contact")} came in through the API in the last ${SIGNUP_DAYS} days.` : "";
		const stop = preview.apiKeys + preview.connectedApps === 1 ? "stops" : "stop";
		losses.push({
			key: "api",
			icon: <KeyRound />,
			title: "Your API keys and AI assistants stop",
			detail: `${access.length > 0 ? `${access.join(" and ")} ${stop} working.` : "Signups through the API are refused."}${signups}`,
		});
	}
	return losses;
}

// For a plan that started before its first issue: what's left to try in the days it paid for.
const STEPS = [
	{ key: "list", icon: <Upload />, title: "Bring your list", detail: "Import it from beehiiv, Substack, Mailchimp or a CSV file.", href: "/contacts" },
	{ key: "issue", icon: <PenLine />, title: "Write your first issue", detail: "With the AI agent in the editor, or from your own AI assistant.", href: "/campaigns" },
	{ key: "form", icon: <UserPlus />, title: "Put the signup form on your site", detail: "New readers join your list and get your welcome email.", href: "/newsletters/form" },
];

function RowCancel({ icon, title, detail, href }) {
	const content = (
		<>
			<span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground [&_svg]:size-4">{icon}</span>
			<span className="flex min-w-0 flex-1 flex-col gap-0.5">
				<span className="text-sm font-medium">{title}</span>
				<span className="text-sm text-pretty text-muted-foreground">{detail}</span>
			</span>
			{href && <ArrowRight aria-hidden className="size-4 shrink-0 self-center text-muted-foreground" />}
		</>
	);
	return (
		<li>
			{href ? (
				<Link href={href} className={cn(ROW_CLASS, "transition-colors duration-150 hover:bg-muted/50")}>
					{content}
				</Link>
			) : (
				<div className={ROW_CLASS}>{content}</div>
			)}
		</li>
	);
}

const ROW_CLASS = "flex items-start gap-3 px-4 py-3.5";

function TextError({ text }) {
	return (
		<p role="alert" className="mb-6 rounded-xl bg-destructive/10 px-4 py-3 text-sm text-pretty text-destructive animate-enter">
			{text}
		</p>
	);
}
