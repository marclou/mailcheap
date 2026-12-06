"use client";

import { useActionState, useEffect } from "react";
import { Loader2 } from "lucide-react";
import { subscribe } from "@/app/archive/actions";
import { CardConfirmEmail, StatusSubscribed } from "@/components/StatusSubscribe";
import { Button } from "@/components/ui/button";
import { storeValue, subscribedKey } from "@/lib/storage";
import { cn } from "@/lib/utils";
import { SIGNUP_EVENT } from "@/lib/website-analytics";

// newsletter: from toSubscribePitch (lib/archive-data.js), with its texts.
export default function FormSubscribe({ newsletter, className }) {
	const { slug, texts, hasPendingHint } = newsletter;
	const [state, action, isPending] = useActionState(subscribe, null);

	useEffect(() => {
		if (!state?.ok) return;
		if (!state.pending) storeValue(subscribedKey(slug), 1);
		window.dispatchEvent(new Event(SIGNUP_EVENT));
	}, [state, slug]);

	if (state?.pending) {
		return (
			<CardConfirmEmail email={state.email} inbox={state.inbox} texts={texts} hasHint={hasPendingHint} className={className} />
		);
	}

	if (state?.ok) return <StatusSubscribed texts={texts} className={className} />;

	return (
		<form action={action} className={cn("w-full", className)}>
			<input type="hidden" name="newsletter" value={slug} />
			<div aria-hidden="true" className="absolute -left-[10000px] size-px overflow-hidden">
				<input type="text" name="website" tabIndex={-1} autoComplete="off" />
			</div>
			<div className="flex items-center gap-1.5 rounded-xl bg-background p-1.5 shadow-border transition-shadow duration-150 focus-within:shadow-border-hover focus-within:ring-3 focus-within:ring-ring/25">
				<input
					type="email"
					name="email"
					required
					autoComplete="email"
					placeholder="you@example.com"
					aria-label="Email"
					className="h-9 min-w-0 flex-1 bg-transparent px-2.5 text-base outline-none placeholder:text-muted-foreground"
				/>
				<Button type="submit" disabled={isPending} className="h-9 min-w-24 rounded-md px-4">
					{isPending ? <Loader2 className="animate-spin" /> : texts.subscribe}
				</Button>
			</div>
			{state?.error && (
				<p role="alert" className="mt-2 text-sm text-destructive">
					{state.error}
				</p>
			)}
		</form>
	);
}
