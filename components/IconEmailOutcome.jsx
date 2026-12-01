import { Ban, Clock, Mail, MailOpen, MailWarning, MailX, MousePointerClick, Send, ShieldAlert } from "lucide-react";
import { cn } from "@/lib/utils";

// How each outcome of lib/email-outcome.js shows, on a contact's timeline and in a campaign's recipients.
export const EMAIL_OUTCOME_LOOKS = {
	complained: { verb: "Marked as spam", icon: ShieldAlert },
	bounced: { verb: "Bounced", icon: MailX },
	clicked: { verb: "Clicked", icon: MousePointerClick },
	opened: { verb: "Opened", icon: MailOpen },
	delivered: { verb: "Received", icon: Mail },
	undelivered: { verb: "Not delivered", icon: MailWarning },
	sent: { verb: "Sent", icon: Send },
	waiting: { verb: "Sending", icon: Clock },
	unsent: { verb: "Not sent", icon: Ban },
};

export default function IconEmailOutcome({ outcome, className }) {
	const { icon: Icon } = EMAIL_OUTCOME_LOOKS[outcome] ?? EMAIL_OUTCOME_LOOKS.sent;
	return (
		<span aria-hidden="true" className={cn("grid size-6 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground", className)}>
			<Icon className="size-3" />
		</span>
	);
}
