import CardIssueHold from "@/components/CardIssueHold";
import CardSenderReview from "@/components/CardSenderReview";
import CardSignupHold from "@/components/CardSignupHold";
import { cn } from "@/lib/utils";

// What keeps the open newsletter's emails waiting (lib/sending-holds.js), a card for each: on the overview, the
// campaigns page and a held issue's own page. canAnswer: its owner answers the review's questions.
export default function ListSendingHolds({ holds, canAnswer, stagger = 1, className }) {
	if (!holds) return null;

	return (
		<div className={cn("flex flex-col gap-3", className)}>
			{holds.sender && <CardSenderReview notice={holds.sender} canAnswer={canAnswer} stagger={stagger} />}
			{holds.account && <CardIssueHold kind="account" campaigns={holds.account.campaigns} count={holds.account.count} stagger={stagger} />}
			{holds.issues.map((hold) => (
				<CardIssueHold key={hold.kind} {...hold} stagger={stagger} />
			))}
			{holds.signups && <CardSignupHold hold={holds.signups} stagger={stagger} />}
		</div>
	);
}
