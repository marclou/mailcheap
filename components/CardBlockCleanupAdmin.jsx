"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Moon, Undo2 } from "lucide-react";
import { cleanBlockedListAction, releaseBlockCleanupAction } from "@/app/admin/actions";
import { Button } from "@/components/ui/button";
import { formatCount, formatNumber, formatRelative } from "@/lib/format";
import { toast } from "@/lib/toast";

const VIAS = { dashboard: "the dashboard", api: "the API", mcp: "MCP", admin: "an admin" };

// For admins, on a newsletter's admin page: what a blocked account took off its list since the block
// (lib/block-cleanup.js getBlockCleanupSummary), the review its owner asked for, and its never engaged contacts made
// dormant for it. After the unblock, waiting: how many of them can't come back yet, which the admin can let back.
export default function CardBlockCleanupAdmin({ accountId, newsletterId, summary = null, waiting = 0 }) {
	const router = useRouter();
	const [isCleaning, startCleaning] = useTransition();
	const [isReleasing, startReleasing] = useTransition();

	function clean() {
		startCleaning(async () => {
			const result = await cleanBlockedListAction(accountId, newsletterId);
			if (result?.error) return void toast.error(result.error);
			toast.success(`${formatCount(result.changed, "contact")} marked as dormant`);
			router.refresh();
		});
	}

	function release() {
		startReleasing(async () => {
			const result = await releaseBlockCleanupAction(accountId);
			if (result?.error) return void toast.error(result.error);
			toast.success("They can come back");
			router.refresh();
		});
	}

	if (!summary) {
		return (
			<div className="flex flex-col gap-3 rounded-xl bg-card p-4 text-sm shadow-border animate-enter sm:flex-row sm:items-center">
				<p className="min-w-0 flex-1 text-pretty">
					{formatCount(waiting, "contact")} taken off the list during a block can&apos;t come back yet.
				</p>
				<Button variant="outline" size="sm" onClick={release} disabled={isReleasing}>
					{isReleasing ? <Loader2 data-icon="inline-start" className="animate-spin" /> : <Undo2 data-icon="inline-start" />}
					Let them come back
				</Button>
			</div>
		);
	}

	return (
		<div className="flex flex-col gap-3 rounded-xl bg-card p-4 text-sm shadow-border animate-enter">
			<ul className="flex flex-col gap-1">
				{summary.changes.map(({ to, via, count }) => (
					<li key={`${to}-${via}`} className="tabular-nums">
						{formatNumber(count)} {to === "dormant" ? "made dormant" : "unsubscribed"} from {VIAS[via] ?? via}
					</li>
				))}
				{summary.deleted > 0 && <li className="tabular-nums">{formatNumber(summary.deleted)} deleted</li>}
				{summary.changes.length === 0 && summary.deleted === 0 && <li className="text-muted-foreground">Nothing taken off the list yet</li>}
				<li className="text-muted-foreground tabular-nums">
					{formatNumber(summary.active)} active left, {formatNumber(summary.neverEngaged)} of them never engaged
					{summary.lastAt && ` · last change ${formatRelative(summary.lastAt)}`}
				</li>
			</ul>
			{summary.review && (
				<div className="flex flex-col gap-1 rounded-lg bg-muted/60 px-3 py-2">
					<p className="font-medium">Review asked {formatRelative(summary.review.requestedAt)}</p>
					{summary.review.note && <p className="whitespace-pre-line text-pretty text-muted-foreground">{summary.review.note}</p>}
				</div>
			)}
			{summary.neverEngaged > 0 && (
				<div>
					<Button variant="outline" size="sm" onClick={clean} disabled={isCleaning}>
						{isCleaning ? <Loader2 data-icon="inline-start" className="animate-spin" /> : <Moon data-icon="inline-start" />}
						Make this newsletter&apos;s never engaged dormant
					</Button>
				</div>
			)}
		</div>
	);
}
