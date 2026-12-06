import { Check, MailOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { joinSentences } from "@/lib/reader-texts";
import { cn } from "@/lib/utils";

// What the website's signup form turns into once someone signs up (components/FormSubscribe.jsx), and what the Website
// editor previews: texts from getReaderTexts (lib/reader-texts.js).
export function StatusSubscribed({ texts, className }) {
	return (
		<p role="status" className={cn("flex min-h-12 items-center justify-center gap-2 font-medium text-balance animate-enter", className)}>
			<span className="grid size-6 shrink-0 place-items-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
				<Check className="size-3.5 animate-icon-in" />
			</span>
			{joinSentences(texts.subscribed, texts.subscribedText)}
		</p>
	);
}

// Until they click the link, they get nothing: say so plainly and put their inbox one tap away. Amber over the page's
// own color, so it reads on every newsletter theme.
export function CardConfirmEmail({ email, inbox, texts, hasHint, className }) {
	return (
		<div
			role="status"
			className={cn(
				"w-full rounded-2xl bg-[color-mix(in_oklab,var(--color-amber-500)_12%,var(--background))] p-5 text-left ring-1 ring-amber-500/30 animate-enter",
				className
			)}
		>
			<div className="flex items-start gap-3.5">
				<span className="relative grid size-10 shrink-0 place-items-center rounded-full bg-amber-500 text-white">
					<MailOpen className="size-5 animate-icon-in" aria-hidden="true" />
					<span className="absolute -top-0.5 -right-0.5 size-3 animate-pulse rounded-full bg-red-500 ring-2 ring-[color-mix(in_oklab,var(--color-amber-500)_12%,var(--background))]" />
				</span>
				<div className="min-w-0">
					<p className="font-semibold text-foreground">{texts.pending}</p>
					<p className="text-sm font-medium break-words text-foreground">{email}</p>
					<p className="mt-1 text-sm leading-relaxed text-pretty text-foreground/75">{texts.pendingText}</p>
				</div>
			</div>
			{inbox && (
				<Button asChild size="lg" className="mt-4 w-full">
					<a href={inbox.url} target="_blank" rel="noopener noreferrer">
						Open {inbox.name}
					</a>
				</Button>
			)}
			{hasHint && <p className="mt-3 text-xs text-foreground/60">Not in your inbox? Check Promotions or Spam.</p>}
		</div>
	);
}
