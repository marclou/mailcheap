"use client";

import { startTransition, useActionState, useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { startSubscribe, subscribe } from "@/app/archive/actions";
import { CardConfirmEmail, StatusSubscribed } from "@/components/StatusSubscribe";
import { Button } from "@/components/ui/button";
import { MAX_FIRST_NAME } from "@/lib/contact-fields";
import { storeValue, subscribedKey } from "@/lib/storage";
import { cn } from "@/lib/utils";
import { SIGNUP_EVENT } from "@/lib/website-analytics";

// A token kept longer is asked for again, well before the server finds it too old.
const TOKEN_REUSE_MS = 60 * 60 * 1000;
const FIELD =
	"flex items-center gap-1.5 rounded-xl bg-background p-1.5 shadow-border transition-shadow duration-150 focus-within:shadow-border-hover focus-within:ring-3 focus-within:ring-ring/25";
const INPUT = "h-9 min-w-0 flex-1 bg-transparent px-2.5 text-base outline-none placeholder:text-muted-foreground";
const FAILED = { error: "Couldn't sign you up. Try again in a minute." };

// newsletter: from toSubscribePitch (lib/archive-data.js), with its texts and whether it asks for a first name. The signup carries a token asked for once
// someone starts filling the form in (app/archive/actions.js startSubscribe), and goes once the token is old enough.
export default function FormSubscribe({ newsletter, className }) {
	const { slug, texts, firstName = "off", hasPendingHint } = newsletter;
	const [state, action, isPending] = useActionState(subscribe, null);
	const [isWaiting, setIsWaiting] = useState(false);
	const [tokenError, setTokenError] = useState(null);
	const token = useRef(null);

	function prepare() {
		if (token.current && Date.now() - token.current.at < TOKEN_REUSE_MS) return token.current.ready;
		const ready = startSubscribe(slug)
			.then((result) => ({ ...result, receivedAt: Date.now() }))
			.catch(() => FAILED);
		token.current = { ready, at: Date.now() };
		return ready;
	}

	async function submit(event) {
		event.preventDefault();
		const formData = new FormData(event.currentTarget);
		setTokenError(null);
		setIsWaiting(true);
		const prepared = await prepare();
		// Each token signs up one address.
		token.current = null;
		if (prepared.error) {
			setIsWaiting(false);
			setTokenError(prepared.error);
			return;
		}
		await new Promise((resolve) => setTimeout(resolve, Math.max(0, prepared.wait - (Date.now() - prepared.receivedAt))));
		formData.set("token", prepared.token);
		startTransition(() => {
			setIsWaiting(false);
			action(formData);
		});
	}

	// The next try's token, ready by the time a typo is fixed.
	useEffect(() => {
		if (state?.error) prepare();
	});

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
		<form action={action} onSubmit={submit} onFocus={prepare} className={cn("w-full", className)}>
			<input type="hidden" name="newsletter" value={slug} />
			<div aria-hidden="true" className="absolute -left-[10000px] size-px overflow-hidden">
				<input type="text" name="website" tabIndex={-1} autoComplete="off" />
			</div>
			{firstName !== "off" && (
				<div className={cn(FIELD, "mb-2")}>
					<input
						type="text"
						name="firstName"
						required={firstName === "required"}
						maxLength={MAX_FIRST_NAME}
						autoComplete="given-name"
						placeholder={texts.firstName}
						aria-label={texts.firstName}
						className={INPUT}
					/>
				</div>
			)}
			<div className={FIELD}>
				<input
					type="email"
					name="email"
					required
					autoComplete="email"
					placeholder="you@example.com"
					aria-label="Email"
					className={INPUT}
				/>
				<Button type="submit" disabled={isPending || isWaiting} className="h-9 min-w-24 rounded-md px-4">
					{isPending || isWaiting ? <Loader2 className="animate-spin" /> : texts.subscribe}
				</Button>
			</div>
			{(tokenError ?? state?.error) && (
				<p role="alert" className="mt-2 text-sm text-destructive">
					{tokenError ?? state.error}
				</p>
			)}
		</form>
	);
}
