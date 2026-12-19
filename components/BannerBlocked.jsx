import Link from "next/link";
import { Ban, MessageCircle, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { canAskForReview, hasAskedForReview } from "@/lib/block-cleanup-rules";
import { siteExtensions } from "@/lib/site-extensions";

// Across the top of every dashboard page while the account is blocked (lib/account-blocks.js), instead of
// BannerPlan: why, and who unblocks it. A block its owner fixes by cleaning the list leads to the contacts page, where
// they ask for its review (components/CardBlockCleanup.jsx).
export default function BannerBlocked({ account }) {
	const reason = account.pauseReason?.trim().replace(/\.$/, "");
	const { supportChatPath } = siteExtensions;
	const canClean = canAskForReview(account);

	return (
		<div
			data-plan-bar
			data-blocked-bar
			role="status"
			className="sticky top-0 z-40 flex h-(--plan-bar-height) items-center justify-center gap-3 bg-red-600 px-3 text-white sm:gap-4 sm:px-4 dark:bg-red-700"
		>
			<Ban aria-hidden className="size-4 shrink-0" />
			<p className="line-clamp-2 min-w-0 text-[13px] leading-snug font-medium text-pretty md:truncate md:text-sm" title={reason}>
				Account blocked{reason && `: ${reason}`}
				<span className="hidden font-normal text-white/75 xl:inline">
					{account.billingPausedAt ? " · Nothing is sent or billed until it's unblocked" : " · Nothing is sent until it's unblocked"}
				</span>
			</p>
			{canClean && (
				<Button asChild size="sm" variant="secondary" className="shrink-0">
					<Link href="/contacts">
						<Sparkles data-icon="inline-start" />
						{hasAskedForReview(account) ? "In review" : "Clean your list"}
					</Link>
				</Button>
			)}
			{supportChatPath ? (
				<Button asChild size="sm" variant="secondary" className={canClean ? "hidden shrink-0 sm:inline-flex" : "shrink-0"}>
					<a href={supportChatPath}>
						<MessageCircle data-icon="inline-start" />
						Chat with us
					</a>
				</Button>
			) : (
				<span className="hidden shrink-0 text-[13px] text-white/75 sm:inline">An admin can unblock it</span>
			)}
		</div>
	);
}
