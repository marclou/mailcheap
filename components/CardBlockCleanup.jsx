"use client";

import { useId, useState, useTransition } from "react";
import { Loader2, Moon, Send } from "lucide-react";
import { makeNeverEngagedDormant, requestBlockReview } from "@/app/(app)/contacts/actions";
import LinkHelp from "@/components/LinkHelp";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { BLOCK_REVIEW_NOTE_MAX } from "@/lib/block-cleanup-rules";
import { formatCount, formatDate } from "@/lib/format";
import { toast } from "@/lib/toast";
import { useHasRole } from "@/lib/use-team-role";

// On the contacts page while the account is blocked for spam signals (lib/block-cleanup-rules.js canAskForReview): its
// active contacts who never engaged made dormant in one go, then a review asked for. neverEngaged: how many there are,
// signed up before signedUpBefore. reviewAskedAt: when the owner asked, for this block.
export default function CardBlockCleanup({ newsletterId, neverEngaged, signedUpBefore, reviewAskedAt }) {
	const titleId = useId();
	const isAdmin = useHasRole("admin");
	const isOwner = useHasRole("owner");
	const [isCleaning, startCleaning] = useTransition();
	const [isReviewOpen, setIsReviewOpen] = useState(false);
	if (!isAdmin) return null;

	function clean() {
		startCleaning(async () => {
			let done = 0;
			for (;;) {
				const result = await makeNeverEngagedDormant(newsletterId, signedUpBefore);
				if (result?.error) return void toast.error(result.error);
				done += result.changed;
				if (result.remaining === 0 || result.changed === 0) break;
			}
			toast.success(`${formatCount(done, "contact")} marked as dormant`);
		});
	}

	return (
		<section aria-labelledby={titleId} className="flex flex-col gap-3 rounded-xl bg-card p-4 shadow-border animate-enter sm:flex-row sm:items-center">
			<div className="flex min-w-0 flex-1 flex-col gap-1">
				<h2 id={titleId} className="text-sm font-medium">
					{reviewAskedAt ? `Review asked on ${formatDate(reviewAskedAt)}` : "Clean your list, then ask for a review"}
				</h2>
				<p className="text-sm text-pretty text-muted-foreground">
					{neverEngaged > 0
						? `${formatCount(neverEngaged, "active contact")} never opened, clicked or confirmed anything.`
						: "No active contact who joined over a month ago is left without opening, clicking or confirming."}{" "}
					<LinkHelp article="deliverability" section="blocks">What to clean</LinkHelp>
				</p>
			</div>
			<div className="flex flex-wrap gap-2">
				{neverEngaged > 0 && (
					<Button variant="outline" size="sm" onClick={clean} disabled={isCleaning}>
						{isCleaning ? <Loader2 data-icon="inline-start" className="animate-spin" /> : <Moon data-icon="inline-start" />}
						Mark them dormant
					</Button>
				)}
				{isOwner && (
					<Button size="sm" onClick={() => setIsReviewOpen(true)}>
						<Send data-icon="inline-start" />
						{reviewAskedAt ? "Ask again" : "Ask for a review"}
					</Button>
				)}
			</div>
			<DialogReview isOpen={isReviewOpen} onOpenChange={setIsReviewOpen} />
		</section>
	);
}

function DialogReview({ isOpen, onOpenChange }) {
	const [note, setNote] = useState("");
	const [isSending, startSending] = useTransition();

	function send(event) {
		event.preventDefault();
		startSending(async () => {
			const result = await requestBlockReview(note);
			if (result?.error) return void toast.error(result.error);
			onOpenChange(false);
			setNote("");
			toast.success("Review asked");
		});
	}

	return (
		<Dialog open={isOpen} onOpenChange={(open) => !isSending && onOpenChange(open)}>
			<DialogContent className="sm:max-w-md">
				<form onSubmit={send} className="flex flex-col gap-4">
					<DialogHeader>
						<DialogTitle>Ask for a review?</DialogTitle>
						<DialogDescription className="text-pretty">
							A person looks at what you cleaned. You get an email once it&apos;s unblocked.
						</DialogDescription>
					</DialogHeader>
					<Textarea
						aria-label="What you changed"
						placeholder="What you changed (optional)"
						value={note}
						maxLength={BLOCK_REVIEW_NOTE_MAX}
						onChange={(event) => setNote(event.target.value)}
						rows={4}
					/>
					<DialogFooter>
						<DialogClose asChild>
							<Button type="button" variant="outline" disabled={isSending}>
								Cancel
							</Button>
						</DialogClose>
						<Button type="submit" disabled={isSending} className="min-w-28">
							{isSending ? <Loader2 className="animate-spin" /> : "Ask for a review"}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
