import { CircleAlert, Link2Off, MailCheck, MailX } from "lucide-react";
import StyleTheme from "@/components/StyleTheme";
import { Button } from "@/components/ui/button";
import { UNSUBSCRIBABLE_STATUSES } from "@/lib/contact-status";
import { connectDb } from "@/lib/db";
import { fillText, getTextDirection, getTexts, readLanguage } from "@/lib/languages";
import { findNewsletterAnywhere } from "@/lib/public-newsletters";
import { verifyUnsubscribeToken } from "@/lib/unsubscribe";
import Contact from "@/models/Contact";

// The URL carries the unsubscribe token: keep it out of search results and referrer headers.
export const metadata = {
	title: "Unsubscribe",
	robots: { index: false, follow: false },
	referrer: "no-referrer",
};

export default async function UnsubscribePage({ searchParams }) {
	const { token, status } = await searchParams;
	const validToken = typeof token === "string" ? token : null;
	const reference = verifyUnsubscribeToken(validToken);
	const subscription = reference ? await getSubscription(reference) : null;
	const view = getView({ reference, status, subscription });
	const texts = getTexts(subscription?.language);
	const { icon: Icon, title, description } = getCopy(view, subscription?.newsletterName, texts);
	const hasForm = view === "confirm" || view === "error";

	return (
		<main
			lang={readLanguage(subscription?.language)}
			dir={getTextDirection(subscription)}
			className="flex min-h-dvh items-center justify-center bg-background px-4 py-16"
		>
			<StyleTheme theme={subscription?.theme} />
			<div className="w-full max-w-sm rounded-xl bg-card p-6 text-center shadow-border sm:p-8">
				<div className="mx-auto flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
					<Icon className="size-5" aria-hidden="true" />
				</div>
				<h1 className="mt-4 text-lg font-theme-heading text-balance">{title}</h1>
				<p className="mt-1.5 text-sm leading-relaxed text-pretty text-muted-foreground">
					{description}
				</p>

				{hasForm && (
					<form method="post" action={`/api/unsubscribe?token=${validToken}`} className="mt-6">
						<input type="hidden" name="source" value="page" />
						<Button type="submit" size="lg" className="w-full">
							{texts.unsubscribe}
						</Button>
					</form>
				)}
			</div>
		</main>
	);
}

async function getSubscription({ contactId, newsletterId }) {
	try {
		await connectDb();
		const newsletter = await findNewsletterAnywhere({ _id: newsletterId });
		const contact =
			newsletter &&
			(await Contact.findOne({ accountId: newsletter.accountId, _id: contactId, newsletterId })
				.select({ status: 1 })
				.lean());
		return {
			newsletterName: newsletter?.name,
			theme: newsletter?.theme,
			language: newsletter?.language,
			isSubscribed: !contact || UNSUBSCRIBABLE_STATUSES.includes(contact.status),
		};
	} catch (error) {
		console.error("[unsubscribe] Could not load the subscription:", error.message);
		return { isSubscribed: true };
	}
}

function getView({ reference, status, subscription }) {
	if (!reference) return "invalid";
	if (status === "done" || status === "error") return status;
	return subscription?.isSubscribed === false ? "done" : "confirm";
}

// In the newsletter's language (lib/languages.js), English for a link that names none.
function getCopy(view, newsletterName, texts) {
	const values = { name: newsletterName || texts.thisNewsletter };
	return {
		invalid: { icon: Link2Off, title: texts.linkBroken, description: texts.unsubscribeLinkBroken },
		confirm: { icon: MailX, title: fillText(texts.unsubscribeTitle, values), description: texts.unsubscribeText },
		error: { icon: CircleAlert, title: texts.errorTitle, description: fillText(texts.unsubscribeError, values) },
		done: { icon: MailCheck, title: texts.unsubscribedTitle, description: fillText(texts.unsubscribedText, values) },
	}[view];
}
