"use client";

import { startTransition, useActionState, useEffect } from "react";
import { HeartHandshake, Link2Off, Loader2, MailCheck } from "lucide-react";
import CardNotice from "@/components/CardNotice";
import { Button } from "@/components/ui/button";
import { fillText } from "@/lib/fill-text";
import { postLinkToken } from "@/lib/link-pages";

// Says yes once the page's script runs, so a link scanner that only loads the page doesn't (lib/link-pages.js). No
// <form>, so nothing posts before the script does. texts: the newsletter's language's (lib/languages.js).
export default function FormKeep({ token, newsletterName, archiveUrl, texts }) {
	const values = { name: newsletterName };
	const [state, keep, isPending] = useActionState(postLinkToken.bind(null, "/api/keep", token), null);

	useEffect(() => {
		startTransition(keep);
	}, [keep]);

	if (state?.ok) {
		return (
			<CardNotice icon={MailCheck} tone="success" title={fillText(texts.keptTitle, values)}>
				{texts.keptText}
				{archiveUrl && (
					<Button asChild size="lg" variant="outline" className="mt-6 w-full">
						<a href={archiveUrl}>{texts.pastIssues}</a>
					</Button>
				)}
			</CardNotice>
		);
	}

	if (state?.error === "invalid") {
		return (
			<CardNotice icon={Link2Off} title={texts.linkBroken}>
				{fillText(texts.keepInvalid, values)}
				{archiveUrl && (
					<Button asChild size="lg" variant="outline" className="mt-6 w-full">
						<a href={archiveUrl}>{texts.signUpAgain}</a>
					</Button>
				)}
			</CardNotice>
		);
	}

	return (
		<CardNotice
			icon={isPending ? Loader2 : HeartHandshake}
			spin={isPending}
			title={fillText(texts.keepTitle, values)}
		>
			{state?.error === "busy" ? texts.busy : state?.error ? texts.failed : texts.keepWaiting}
			<Button size="lg" disabled={isPending} onClick={() => startTransition(keep)} className="mt-6 w-full">
				{isPending ? texts.saving : texts.keepButton}
			</Button>
		</CardNotice>
	);
}
