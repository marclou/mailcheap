import { Ban, Hourglass, MessageCircleQuestion, ScanSearch } from "lucide-react";
import CardHold from "@/components/CardHold";
import FormSenderAnswers from "@/components/FormSenderAnswers";
import LinkHelp from "@/components/LinkHelp";
import ListHeldIssues from "@/components/ListHeldIssues";
import { REVIEW_REPLY_HOURS } from "@/lib/review-reply";
import { getReviewerAside } from "@/lib/reviewer";

// Why a newsletter waits for a person before its first issues, on its card while it does.
const WHY = "We look at new newsletters before they send because we care about your deliverability: when something could be better, we hold your issues first.";

// The review of who sends the open newsletter while it waits, or after a rejection (lib/sender-review.js), on the
// overview, the campaigns page and its held issues' pages: where it's at, the issues that wait, what its owner can do,
// and the chat. Never the review's reasons. canAnswer: the owner answers the questions; a newsletter's team only sees
// that they were asked.
export default function CardSenderReview({ notice, canAnswer = true, stagger = 1 }) {
	const { icon, title, text } = describe(notice, canAnswer);
	const isRejected = notice.status === "rejected";
	const isAsking = canAnswer && notice.status === "questions" && notice.questions.length > 0;

	return (
		<CardHold
			icon={icon}
			title={title}
			text={
				<>
					{text}{" "}
					{isRejected ? (
						<LinkHelp article="sending" section="newsletter-review" />
					) : (
						<LinkHelp article="sending" section="review-why">
							Learn why
						</LinkHelp>
					)}
				</>
			}
			footer={
				(notice.campaigns.length > 0 || isAsking) && (
					<>
						<ListHeldIssues label={isRejected ? "Not sent" : "Waiting"} campaigns={notice.campaigns} />
						{isAsking && <FormSenderAnswers newsletterId={notice.newsletterId} questions={notice.questions} />}
					</>
				)
			}
			stagger={stagger}
		/>
	);
}

function describe({ status, name, note }, canAnswer) {
	const newsletter = `“${name}”`;
	const aside = getReviewerAside();
	const reply = `we typically reply within ${REVIEW_REPLY_HOURS} hours`;
	if (status === "questions") {
		return {
			icon: MessageCircleQuestion,
			title: `A few questions about ${newsletter}`,
			text: canAnswer
				? `To finish its review, we'd like to know a bit more. Your answers go straight to a person at MailCheap${aside}, and ${reply} once you've sent them.`
				: "To finish its review, we'd like to know a bit more from its owner, who answers on their overview. Its latest issue goes out as soon as it's approved.",
		};
	}
	if (status === "answered") {
		return {
			icon: Hourglass,
			title: "Thanks, we're reading your answers",
			text: `A person at MailCheap${aside} reads them, and ${reply}. ${newsletter}'s latest issue goes out as soon as it's approved.`,
		};
	}
	if (status === "checking") {
		return {
			icon: ScanSearch,
			title: `We're checking ${newsletter}`,
			text: "It's a quick look before its issues go out, which usually takes a few minutes. There's nothing to do meanwhile: they go out on their own once it's done, and we'll email you if we need anything.",
		};
	}
	if (status === "rejected") {
		return {
			icon: Ban,
			title: `${newsletter} can't send for now`,
			text: `${note ? `${note}.` : "It doesn't follow MailCheap's acceptable use policy."} Its issues stay unsent, and we're happy to talk about it in the chat.`,
		};
	}
	return {
		icon: Hourglass,
		title: `${newsletter} is in review`,
		text: `${WHY} A person at MailCheap${aside} takes a look, and ${reply}.`,
	};
}
