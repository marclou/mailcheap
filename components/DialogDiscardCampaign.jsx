"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { discardCampaign } from "@/app/(app)/campaigns/actions";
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
import { formatScheduledTime } from "@/lib/format";
import { readTimeZone } from "@/lib/time-zone";
import { toast } from "@/lib/toast";

// Opened from a menu, so the caller owns the open state. timeZone: the one whose clock its time shows on
// (getScheduleTimeZone), else the browser's.
export default function DialogDiscardCampaign({ id, subject, scheduledAt, timeZone = null, isHeld = false, isOpen, onOpenChange, redirectTo }) {
	const router = useRouter();
	const [isDiscarding, startDiscarding] = useTransition();
	const isScheduled = Boolean(scheduledAt);

	function discard() {
		startDiscarding(async () => {
			const result = await discardCampaign(id);
			if (result?.error) return void toast.error(result.error);
			onOpenChange(false);
			toast.success(isScheduled || isHeld ? "Campaign discarded, it won't go out" : "Draft discarded");
			if (redirectTo) router.replace(redirectTo);
		});
	}

	return (
		<Dialog open={isOpen} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-sm">
				<DialogHeader>
					<DialogTitle>{isHeld ? "Discard this issue?" : isScheduled ? "Discard this scheduled campaign?" : "Discard this draft?"}</DialogTitle>
					<DialogDescription>
						<span className="font-medium text-foreground">{subject || "Untitled"}</span>{" "}
						{isHeld
							? "will leave your campaigns and won’t go out, even after approval. Your newsletter’s review stays the same."
							: isScheduled
								? `won't go out on ${formatScheduledTime(scheduledAt, readTimeZone(timeZone) ?? undefined)} and leaves your campaigns.`
								: "leaves your campaigns. Nothing is sent."}
					</DialogDescription>
				</DialogHeader>
				<DialogFooter>
					<DialogClose asChild>
						<Button variant="outline">Cancel</Button>
					</DialogClose>
					<Button variant="destructive" onClick={discard} disabled={isDiscarding} className="min-w-20">
						{isDiscarding ? <Loader2 className="animate-spin" /> : "Discard"}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
