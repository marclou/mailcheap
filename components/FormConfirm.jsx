"use client";

import { startTransition, useActionState, useEffect } from "react";
import { Link2Off, Loader2, MailCheck } from "lucide-react";
import CardNotice from "@/components/CardNotice";
import { Button } from "@/components/ui/button";
import { fillText } from "@/lib/fill-text";
import { postLinkToken } from "@/lib/link-pages";

// Confirms once the page's script runs, so a link scanner that only loads the page doesn't (lib/link-pages.js). No
// <form>, so nothing posts before the script does. texts: the newsletter's language's (lib/languages.js).
export default function FormConfirm({ token, newsletterName, fromName, fromEmail, archiveUrl, texts }) {
	const [state, confirm, isPending] = useActionState(postLinkToken.bind(null, "/api/confirm", token), null);

	useEffect(() => {
		startTransition(confirm);
	}, [confirm]);

	if (state?.ok) {
		const [beforeSender, afterSender = ""] = texts.confirmedText.split("{sender}");
		return (
			<CardNotice icon={MailCheck} tone="success" title={texts.confirmedTitle}>
				{fillText(beforeSender, { name: newsletterName })}
				<span className="font-medium text-foreground">{fromName || fromEmail}</span>
				{fromName && <bdi>{` (${fromEmail})`}</bdi>}
				{fillText(afterSender, { name: newsletterName })}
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
				{texts.confirmExpired}
			</CardNotice>
		);
	}

	return (
		<CardNotice
			icon={isPending ? Loader2 : MailCheck}
			spin={isPending}
			title={fillText(texts.confirmSubject, { name: newsletterName })}
		>
			{state?.error === "busy" ? texts.busy : state?.error ? texts.failed : texts.confirmWaiting}
			<Button size="lg" disabled={isPending} onClick={() => startTransition(confirm)} className="mt-6 w-full">
				{isPending ? texts.confirming : texts.confirmButton}
			</Button>
		</CardNotice>
	);
}
