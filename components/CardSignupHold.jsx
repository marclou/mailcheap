import { Hourglass } from "lucide-react";
import CardHold from "@/components/CardHold";
import LinkHelp from "@/components/LinkHelp";
import { formatCount, formatNumber } from "@/lib/format";
import { PROVIDER_LABELS } from "@/lib/providers";
import { REVIEW_REPLY_HOURS } from "@/lib/review-reply";
import { getReviewerAside } from "@/lib/reviewer";

// The open newsletter's signups whose welcome and confirmation emails wait for a person at MailCheap, after many of the
// last ones to its form signups bounced, or few of the people they went to confirmed, among its contacts added through the
// API or its form signups (lib/sending-holds.js findSignupHold): on the overview and the campaigns page.
export default function CardSignupHold({ hold, stagger = 1 }) {
	const isConfirmations = hold.reason === "confirmations";
	const isApi = isConfirmations && hold.from === "api";
	return (
		<CardHold
			icon={Hourglass}
			title="Signup emails are in review"
			text={
				<>
					{isConfirmations ? (
						<>
							Only {formatNumber(hold.confirmed)} of the last {formatNumber(hold.sent)}{" "}
							{isApi ? "people you added through the API" : "people who signed up on your forms"}
							{hold.provider && ` at ${PROVIDER_LABELS[hold.provider] ?? hold.provider}`} confirmed their subscription, which is what{" "}
							{isApi ? "a list that didn't sign up for your newsletter" : "a bot signing up strangers' addresses on a form"} looks
							like. New contacts are still added, and their confirmation emails wait
						</>
					) : (
						<>
							{formatNumber(hold.bounced)} of the last {formatNumber(hold.sent)} confirmation and welcome emails to people who signed
							up on your forms bounced, which is what a bot typing made-up addresses into a form looks like. New signups are still
							added, and their emails wait
						</>
					)}{" "}
					until a person at MailCheap{getReviewerAside()} takes a look: we typically reply within {REVIEW_REPLY_HOURS} hours. Your
					issues aren&apos;t affected.{" "}
					{isApi ? <LinkHelp article="api-and-ai" section="api-signups" /> : <LinkHelp article="website" section="bot-signups" />}
				</>
			}
			footer={hold.waiting > 0 && <p className="text-sm text-muted-foreground tabular-nums">{formatCount(hold.waiting, "signup")} waiting</p>}
			stagger={stagger}
		/>
	);
}
