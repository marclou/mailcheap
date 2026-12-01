"use client";

import { useState } from "react";
import Link from "next/link";
import { MessageCircle } from "lucide-react";
import ButtonSubmit from "@/components/ButtonSubmit";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

// The reasons whose answer is the owner's own words.
const WORDS = {
	other_tool: { label: "What made you pick it?", placeholder: "Optional" },
	missing_feature: { label: "What's missing?", placeholder: "What would you need?", hint: "It helps us decide what to build next." },
	not_working: { label: "What happened?", placeholder: "Optional" },
	other: { label: "Anything we should know?", placeholder: "Optional" },
};

// The cancel page's question and buttons (app/(account)/billing/cancel): one reason, which can be skipped, the one offer
// that fits it, and both buttons always on screen. Cancel plan cancels at once, with no step after it: until the end
// date, Keep my plan undoes it. offers: what fits the account better than leaving, worded by the page. actions: the
// billing page's server actions.
export default function FormCancelPlan({ reasons, tools, endsOn, offers, supportChatPath, actions, maxCommentLength, maxToolLength }) {
	const [reason, setReason] = useState(null);
	const [tool, setTool] = useState("");
	const [comment, setComment] = useState("");
	const hasPriceOffer = Boolean(offers.smallerPlan || offers.yearly);
	const words = WORDS[reason] ?? (reason === "too_expensive" && !hasPriceOffer ? WORDS.other : null);

	return (
		<>
			<section style={{ "--stagger": 3 }} className="mt-10 flex flex-col gap-4 animate-enter">
				<div className="flex items-baseline gap-2">
					<h2 className="text-sm font-medium">What&apos;s making you leave?</h2>
					<span className="text-xs text-muted-foreground">Optional</span>
				</div>
				<div role="radiogroup" aria-label="What's making you leave?" className="flex flex-wrap gap-2">
					{reasons.map(({ id, label }) => (
						<button
							key={id}
							type="button"
							role="radio"
							aria-checked={reason === id}
							onClick={() => setReason(reason === id ? null : id)}
							className={cn(
								"rounded-full border px-3.5 py-1.5 text-sm transition-colors duration-150 outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
								reason === id ? "border-foreground bg-foreground text-background" : "border-border bg-card hover:bg-muted"
							)}
						>
							{label}
						</button>
					))}
				</div>
				<Offer reason={reason} offers={offers} endsOn={endsOn} supportChatPath={supportChatPath} actions={actions} />
				{reason === "other_tool" && (
					<div role="radiogroup" aria-label="Which one?" className="flex flex-wrap items-center gap-1.5">
						<span className="mr-1 text-sm text-muted-foreground">Which one?</span>
						{tools.map((name) => (
							<button
								key={name}
								type="button"
								role="radio"
								aria-checked={tool === name}
								onClick={() => setTool(tool === name ? "" : name)}
								className={cn(
									"rounded-lg px-2.5 py-1 text-sm transition-colors duration-150 outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
									tool === name ? "bg-foreground text-background" : "bg-muted hover:bg-muted/70"
								)}
							>
								{name}
							</button>
						))}
					</div>
				)}
				{words && (
					<label className="flex flex-col gap-2">
						<span className="text-sm text-muted-foreground">{words.label}</span>
						<Textarea
							value={comment}
							onChange={(event) => setComment(event.target.value)}
							maxLength={maxCommentLength}
							placeholder={words.placeholder}
							className="min-h-20 bg-card"
						/>
						{words.hint && <span className="text-xs text-muted-foreground">{words.hint}</span>}
					</label>
				)}
			</section>
			<div className="sticky bottom-0 z-10 -mx-4 mt-10 border-t border-border/60 bg-background/90 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur-md md:-mx-10 md:px-10">
				<form action={actions.cancel} className="mx-auto flex max-w-3xl flex-wrap items-center justify-end gap-x-3 gap-y-2">
					{reason && <input type="hidden" name="reason" value={reason} />}
					{reason === "other_tool" && tool && <input type="hidden" name="tool" value={tool.slice(0, maxToolLength)} />}
					{words && comment.trim() && <input type="hidden" name="comment" value={comment.trim()} />}
					<p className="mr-auto text-xs text-pretty text-muted-foreground tabular-nums">Nothing changes before {endsOn} either way.</p>
					<Button asChild>
						<Link href="/billing">Keep my plan</Link>
					</Button>
					<ButtonSubmit variant="outline">Cancel plan</ButtonSubmit>
				</form>
			</div>
		</>
	);
}

// The one offer for the reason picked, or for none.
function Offer({ reason, offers, endsOn, supportChatPath, actions }) {
	if (!reason && offers.remind) {
		return (
			<BoxOffer title="Not sure yet?">
				No need to cancel to avoid a surprise charge: we&apos;ll email you on {offers.remind.remindOn}, {offers.remind.days} days before your
				plan renews.
				<form action={actions.remind} className="mt-3">
					<ButtonSubmit variant="outline" size="sm">
						Remind me instead
					</ButtonSubmit>
				</form>
			</BoxOffer>
		);
	}
	if (reason === "not_using_yet") {
		return (
			<BoxOffer title="Let's get it set up together">
				Chat with us: we&apos;ll help you bring your list in and send your first issue before {endsOn}.
				<ButtonChat path={supportChatPath} />
			</BoxOffer>
		);
	}
	if (reason === "between_issues") {
		return (
			<BoxOffer title="Your newsletter waits for you">
				Everything stays here between issues: pick a plan when you send again, and it&apos;s all back as it was.
			</BoxOffer>
		);
	}
	if (reason === "too_expensive" && offers.smallerPlan) {
		const { id, name, interval, price, current, title } = offers.smallerPlan;
		return (
			<BoxOffer title={title}>
				{price} a {interval} instead of {current}, from {endsOn}. Stripe shows what you&apos;ll pay before you confirm.
				<FormSwitch action={actions.choosePlan} plan={id} interval={interval} label={`Switch to ${name}`} />
			</BoxOffer>
		);
	}
	if (reason === "too_expensive" && offers.yearly) {
		const { plan, price, monthsPrice, freeMonths } = offers.yearly;
		return (
			<BoxOffer title={`Pay yearly, get ${freeMonths} months free`}>
				{price} a year instead of {monthsPrice} for 12 months, with the same emails every month. Stripe shows what you&apos;ll pay
				before you confirm.
				<FormSwitch action={actions.choosePlan} plan={plan} interval="year" label="Switch to yearly" />
			</BoxOffer>
		);
	}
	if (reason === "not_working") {
		return (
			<BoxOffer title="Tell us what happened">
				Chat with us, and we&apos;ll look at it with you before {endsOn}.
				<ButtonChat path={supportChatPath} />
			</BoxOffer>
		);
	}
	return null;
}

function BoxOffer({ title, children }) {
	return (
		<div role="status" className="rounded-xl bg-muted/60 px-4 py-3.5 text-sm text-pretty animate-enter">
			<p className="font-medium">{title}</p>
			<div className="mt-1 text-muted-foreground">{children}</div>
		</div>
	);
}

function FormSwitch({ action, plan, interval, label }) {
	return (
		<form action={action} className="mt-3">
			<input type="hidden" name="plan" value={plan} />
			<input type="hidden" name="interval" value={interval} />
			<ButtonSubmit variant="outline" size="sm">
				{label}
			</ButtonSubmit>
		</form>
	);
}

function ButtonChat({ path }) {
	if (!path) return null;
	return (
		<span className="mt-3 flex">
			<Button asChild variant="outline" size="sm">
				<a href={path}>
					<MessageCircle data-icon="inline-start" />
					Chat with us
				</a>
			</Button>
		</span>
	);
}
