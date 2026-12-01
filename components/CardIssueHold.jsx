import { Hourglass } from "lucide-react";
import CardHold from "@/components/CardHold";
import LinkHelp from "@/components/LinkHelp";
import ListHeldIssues from "@/components/ListHeldIssues";
import { REVIEW_REPLY_HOURS } from "@/lib/review-reply";
import { getReviewerAside } from "@/lib/reviewer";

// Issues of the open newsletter that wait on someone else (lib/sending-holds.js): those the content check holds for a
// person ("review") or a check during their send ("check"), the account's sends waiting for one ("account"), or those the
// email provider holds with its address ("provider", whose title says so), which go on by themselves. campaigns: the
// latest of them, count in all; null on a held issue's own page, which it's about.
export default function CardIssueHold({ kind, title, campaigns = null, count = 1, stagger = 1 }) {
	const footer = campaigns?.length > 0 && <ListHeldIssues label="Waiting" campaigns={campaigns} />;
	if (kind === "provider") {
		return <CardHold icon={Hourglass} title={title} text="Sending goes on by itself once it's done, and you'll get an email." footer={footer} stagger={stagger} />;
	}
	const reply = `we typically reply within ${REVIEW_REPLY_HOURS} hours`;
	if (kind === "account") {
		return (
			<CardHold
				icon={Hourglass}
				title="Your sending is in review"
				text={
					<>
						A person at MailCheap{getReviewerAside()} takes a look before your next emails go out, and {reply}. Welcome and confirmation
						emails keep going out. <LinkHelp article="sending" section="in-review" />
					</>
				}
				footer={footer}
				stagger={stagger}
			/>
		);
	}

	const isMany = Boolean(campaigns) && count > 1;
	const isCheck = kind === "check";
	const look = isCheck ? "takes a look before the rest goes" : isMany ? "checks them before they go" : "checks it before it goes";
	return (
		<CardHold
			icon={Hourglass}
			title={!campaigns ? "This issue is in review" : isMany ? `${count} issues are in review` : "An issue is in review"}
			text={
				<>
					A person at MailCheap{getReviewerAside()} {look} out, and {reply}.{" "}
					<LinkHelp article="sending" section={isCheck ? "in-review" : "content-check"} />
				</>
			}
			footer={footer}
			stagger={stagger}
		/>
	);
}
