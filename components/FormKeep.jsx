"use client";

import { startTransition, useActionState, useEffect } from "react";
import { HeartHandshake, Link2Off, Loader2, MailCheck } from "lucide-react";
import CardNotice from "@/components/CardNotice";
import { Button } from "@/components/ui/button";
import { postLinkToken } from "@/lib/link-pages";

// Says yes once the page's script runs, so a link scanner that only loads the page doesn't (lib/link-pages.js). No
// <form>, so nothing posts before the script does.
export default function FormKeep({ token, newsletterName, archiveUrl }) {
	const [state, keep, isPending] = useActionState(postLinkToken.bind(null, "/api/keep", token), null);

	useEffect(() => {
		startTransition(keep);
	}, [keep]);

	if (state?.ok) {
		return (
			<CardNotice icon={MailCheck} tone="success" title={`You'll keep getting ${newsletterName}`}>
				Thanks for letting me know. The next issue lands in your inbox.
				{archiveUrl && (
					<Button asChild size="lg" variant="outline" className="mt-6 w-full">
						<a href={archiveUrl}>Read past issues</a>
					</Button>
				)}
			</CardNotice>
		);
	}

	if (state?.error === "invalid") {
		return (
			<CardNotice icon={Link2Off} title="This link doesn't work">
				It may be older than 90 days, or you unsubscribed. Sign up again to get {newsletterName}.
				{archiveUrl && (
					<Button asChild size="lg" variant="outline" className="mt-6 w-full">
						<a href={archiveUrl}>Sign up again</a>
					</Button>
				)}
			</CardNotice>
		);
	}

	return (
		<CardNotice
			icon={isPending ? Loader2 : HeartHandshake}
			spin={isPending}
			title={`Keep getting ${newsletterName}?`}
		>
			{state?.error === "busy"
				? "Too many clicks from your network. Try again in a few minutes."
				: state?.error
					? "That didn't go through. Try again in a minute."
					: "One click and it keeps coming."}
			<Button size="lg" disabled={isPending} onClick={() => startTransition(keep)} className="mt-6 w-full">
				{isPending ? "Saving…" : "Yes, keep sending it"}
			</Button>
		</CardNotice>
	);
}
