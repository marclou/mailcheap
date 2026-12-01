import Link from "next/link";
import NoticeWarmup from "@/components/NoticeWarmup";
import { formatNumber } from "@/lib/format";
import { getAccountSteps } from "@/lib/first-send";
import { GMAIL_WHY, STEPS_WHY, getGmailTrack, getStepItems } from "@/lib/warmup-status";

const LINK_CLASS =
	"font-medium whitespace-nowrap text-foreground underline decoration-foreground/30 underline-offset-4 transition-colors duration-150 hover:decoration-foreground";

// In the send step and the send-more dialog, only when a send won't go out at once, a section for each reason: the steps
// its contacts who never got an issue go in (lib/first-send.js), counting the new contacts the account's other sends
// reached this week (earlierNewContacts), and the Gmail readers its domain's pace sends later (lib/send-spread.js).
// gmailShare: the audience's share of Gmail addresses. Self-hosted servers have no pace (null): only the steps. chatPath:
// the support chat's (lib/site-extensions.js supportChatPath), passed in since the send step renders in the browser.
export default function NoticePace({ pace, emails, newContacts = 0, earlierNewContacts = 0, gmailShare = 0, isSharedSender = false, chatPath = null }) {
	const sender = pace?.sender ?? null;
	const neverMailed = Math.min(newContacts, emails);
	const steps = getAccountSteps(neverMailed, earlierNewContacts);
	const gmail = getGmailTrack(sender, Math.round(emails * gmailShare));
	if (!steps && !gmail) return null;

	return (
		<NoticeWarmup
			sections={[
				steps && {
					title: `${formatNumber(neverMailed)} new contacts get it in ${steps.length} steps`,
					steps: getStepItems(steps),
					why: STEPS_WHY,
					help: { article: "sending", section: "first-send" },
				},
				gmail && {
					title: getGmailTitle(sender, gmail),
					tracks: [gmail],
					why: GMAIL_WHY,
					help: { article: "warm-up", section: "gmail-pace" },
					action: isSharedSender ? (
						<>
							A domain of your own builds its own reputation:{" "}
							<Link href="/domains" className={LINK_CLASS}>
								Add a domain
							</Link>
						</>
					) : (
						chatPath && (
							<>
								Moving a domain that already sends newsletters elsewhere?{" "}
								<a href={chatPath} className={LINK_CLASS}>
									Chat with us
								</a>{" "}
								and it starts at its usual pace.
							</>
						)
					),
				},
			]}
		/>
	);
}

function getGmailTitle(sender, gmail) {
	if (sender.waitMs > 0) return "Gmail gets it more slowly for now";
	return gmail.days > 2 ? `Gmail readers get it over ${gmail.days} days` : "Some Gmail readers get it tomorrow";
}
