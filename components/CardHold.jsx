import { MessageCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { siteExtensions } from "@/lib/site-extensions";

// What waits on MailCheap, on the overview, the campaigns page and a held issue's page: what it is in a line or two, what
// waits under it, and the support chat on its right. text: the lines under the title, help link included. footer: under
// them, like the issues that wait or the questions to answer.
export default function CardHold({ icon: Icon, title, text, footer, stagger = 1 }) {
	const { supportChatPath } = siteExtensions;

	return (
		<section style={{ "--stagger": stagger }} aria-live="polite" className="flex gap-3 rounded-xl bg-card p-4 shadow-border animate-enter">
			<span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted text-foreground/75">
				<Icon className="size-[18px]" />
			</span>
			<div className="flex min-w-0 flex-1 flex-col gap-3">
				<div className="flex flex-col gap-x-6 gap-y-3 sm:flex-row sm:items-start">
					<div className="flex min-w-0 flex-1 flex-col gap-0.5">
						<h2 className="text-sm font-semibold text-balance">{title}</h2>
						<p className="text-sm text-pretty text-muted-foreground">{text}</p>
					</div>
					{supportChatPath && (
						<Button asChild variant="outline" size="sm" className="shrink-0 self-start">
							<a href={supportChatPath}>
								<MessageCircle data-icon="inline-start" />
								Chat with us
							</a>
						</Button>
					)}
				</div>
				{footer}
			</div>
		</section>
	);
}
