import Link from "next/link";
import { redirect } from "next/navigation";
import { Ban, CalendarCheck, CalendarX, CreditCard } from "lucide-react";
import { choosePlan, keepPlan, openBillingPortal } from "@/app/(account)/billing/actions";
import ButtonSubmit from "@/components/ButtonSubmit";
import CardSubscription from "@/components/CardSubscription";
import CardUsage from "@/components/CardUsage";
import DialogChangePlan from "@/components/DialogChangePlan";
import HeaderPage from "@/components/HeaderPage";
import ListPricing from "@/components/ListPricing";
import NoticeWelcomePaused from "@/components/NoticeWelcomePaused";
import StateEmpty from "@/components/StateEmpty";
import { Button } from "@/components/ui/button";
import { getBlockedMessage, getWelcomePauseNotice, hasActiveSubscription, isBlocked } from "@/lib/account-state";
import { requireAccount } from "@/lib/auth";
import { isCloud } from "@/lib/config";
import { formatDate } from "@/lib/format";
import { getRecommendedPlanId } from "@/lib/onboarding";
import { PLAN_REMINDER_DAYS, canCancelPlan, isPlanEnding } from "@/lib/plan-cancellation-rules";
import { getAccountLimits, getPlanIdForList, isOnFreePlan, readInterval } from "@/lib/plans";
import { findPlansOnSale } from "@/lib/stripe";
import { countActiveContacts, getUsage, hasWelcomeEmailsOn } from "@/lib/usage";
import { cn } from "@/lib/utils";

export const metadata = { title: "Billing" };

// The plans as the pricing page shows them: without an active plan, across the page, starting on the one the account's
// list fits; with one, behind Change plan on its card, on the account's plan, marked, so the page leads with the plan and
// the month's usage. Upgrade links open them (CHANGE_PLAN_PATH). A free plan subscribes through Checkout like no plan, and
// a paid plan's changes are confirmed on Stripe. A plan is canceled on its own page (billing/cancel) and kept here. A
// blocked account picks or changes none until it's unblocked (change_plan refuses it), keeps the portal for its card and
// invoices, and can still cancel.
export default async function BillingPage({ searchParams }) {
	const { account } = await requireAccount();
	if (!isCloud()) return <PageBillingOff />;
	const params = await searchParams;
	const isActive = hasActiveSubscription(account);
	if (isActive && params.checkout === "pending") redirect("/");
	const interval = readInterval(params.interval ?? account.interval);
	const notice = getNotice({ account, isActive, ...params });
	const isAccountBlocked = isBlocked(account);

	if (!isActive && isAccountBlocked) return <PageBillingBlocked account={account} notice={notice} />;
	if (!isActive) {
		const [plans, subscribers] = await Promise.all([findPlansOnSale(), countActiveContacts(account._id)]);
		const initialPlanId = getPlanIdForList(subscribers, getRecommendedPlanId(account, plans), { plans });
		return (
			<div className="relative isolate">
				{params.checkout === "pending" && <meta httpEquiv="refresh" content="3" />}
				<div aria-hidden="true" className="pointer-events-none absolute inset-x-0 -top-24 -z-10 h-[30rem] bg-dots" />
				<div className="mx-auto mb-10 flex max-w-xl flex-col items-center text-center animate-enter">
					<h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">Pick a plan</h1>
					<p className="mt-3 text-muted-foreground text-balance">
						Every plan has every feature. They differ in emails sent each month and subscribers.
					</p>
				</div>
				{notice && <TextNotice {...notice} className="mx-auto mb-8 max-w-xl text-center" />}
				<ListPricing initialPlanId={initialPlanId} initialPeriod={interval} subscribers={subscribers} />
			</div>
		);
	}

	const usage = await getUsage(account);
	const isWelcomePaused = usage.welcomeEmailsPaused && (await hasWelcomeEmailsOn(account._id));
	const isFree = isOnFreePlan(account);
	const current = isFree ? { plan: account.comp.plan } : { plan: account.plan, interval: readInterval(account.interval) };
	const plans = await findPlansOnSale();
	const initialPlanId = getPlanIdForList(usage.subscribers, current.plan, {
		plans,
		limit: getAccountLimits(account)?.subscribers ?? null,
	});
	return (
		<>
			<HeaderPage title="Billing">
				{account.stripeCustomerId && <ButtonBillingPortal />}
				<ActionPlan account={account} />
			</HeaderPage>
			{notice && <TextNotice {...notice} className="mb-6" />}
			<div className="flex flex-col gap-8">
				<CardSubscription
					account={account}
					action={
						!isAccountBlocked && (
							<DialogChangePlan note={isFree ? "A paid plan takes over from your free plan." : "Stripe shows what you'll pay before you confirm."}>
								<ListPricing
									initialPlanId={initialPlanId}
									initialPeriod={interval}
									current={current}
									action={isFree ? undefined : choosePlan}
									subscribers={usage.subscribers}
								/>
							</DialogChangePlan>
						)
					}
				/>
				<section style={{ "--stagger": 1 }} className="flex flex-col gap-3 animate-enter">
					<h2 className="text-sm font-medium text-muted-foreground">This month</h2>
					{isWelcomePaused && <NoticeWelcomePaused {...getWelcomePauseNotice(usage)} className="rounded-xl px-4 py-3" />}
					<CardUsage usage={usage} />
				</section>
			</div>
		</>
	);
}

function PageBillingBlocked({ account, notice }) {
	return (
		<>
			<HeaderPage title="Billing">{account.stripeCustomerId && <ButtonBillingPortal />}</HeaderPage>
			{notice?.tone === "error" && <TextNotice {...notice} className="mb-6" />}
			<StateEmpty icon={Ban} title="Pick a plan once your account is unblocked">
				<p className="max-w-sm text-sm text-pretty text-muted-foreground">{getBlockedMessage(account)}</p>
			</StateEmpty>
		</>
	);
}

// Beside Manage billing: a plan that started is canceled on its own page, and one that's ending is kept here in one click.
function ActionPlan({ account }) {
	if (isPlanEnding(account) && !isBlocked(account)) {
		return (
			<form action={keepPlan}>
				<ButtonSubmit>
					<CalendarCheck data-icon="inline-start" />
					Keep my plan
				</ButtonSubmit>
			</form>
		);
	}
	if (!canCancelPlan(account)) return null;
	return (
		<Button asChild variant="outline">
			<Link href="/billing/cancel">
				<CalendarX data-icon="inline-start" />
				Cancel plan
			</Link>
		</Button>
	);
}

function ButtonBillingPortal() {
	return (
		<form action={openBillingPortal}>
			<Button type="submit" variant="outline">
				<CreditCard data-icon="inline-start" />
				Manage billing
			</Button>
		</form>
	);
}

function PageBillingOff() {
	return (
		<>
			<HeaderPage title="Billing" />
			<StateEmpty icon={CreditCard} title="Billing is off on this server">
				<p className="max-w-sm text-sm text-pretty text-muted-foreground">
					Every account has every feature, without plan limits on emails or subscribers.
				</p>
			</StateEmpty>
		</>
	);
}

function getNotice({ account, isActive, checkout, error, plan, reminder }) {
	if (error === "blocked") return { tone: "error", text: "Your account is blocked, so plans can't change until it's unblocked." };
	if (error === "ended") return { tone: "error", text: "Your plan already ended. Pick a plan to send again: everything is back as it was." };
	if (error === "stripe") return { tone: "error", text: "Stripe can't be reached right now. Try again in a minute." };
	if (error === "rate_limited") return { tone: "error", text: "You opened Stripe too many times in the last hour. Try again later." };
	if (plan === "kept" && canCancelPlan(account)) return { tone: "info", text: `You kept your plan: it renews on ${formatDate(account.currentPeriodEnd)}, as before.` };
	if (reminder === "set" && account.renewalReminder?.for) {
		const remindAt = new Date(new Date(account.renewalReminder.for).getTime() - PLAN_REMINDER_DAYS * 24 * 60 * 60 * 1000);
		return { tone: "info", text: `We'll email you on ${formatDate(remindAt)}, ${PLAN_REMINDER_DAYS} days before your plan renews.` };
	}
	if (checkout === "pending") return { tone: "info", text: "Payment received. Your plan turns on in a few seconds." };
	// A plan that never started (lib/legacy-pending-plans.js), which the hourly check ends without a charge.
	if (!isActive && account.pendingPlan?.since) {
		return { tone: "info", text: "Plans now start the day you pick them, and the plan you picked before ended without a charge. Pick one to start sending." };
	}
	if (!isActive && (account.subscriptionStatus || account.comp?.plan)) {
		return { tone: "info", text: "Your plan isn't active. Your newsletter, contacts and campaigns are kept: pick a plan to send again." };
	}
	return null;
}

function TextNotice({ tone, text, className }) {
	return (
		<p
			role={tone === "error" ? "alert" : "status"}
			className={cn(
				"rounded-xl px-4 py-3 text-sm text-pretty animate-enter",
				tone === "error" ? "bg-destructive/10 text-destructive" : "bg-muted text-foreground",
				className
			)}
		>
			{text}
		</p>
	);
}
