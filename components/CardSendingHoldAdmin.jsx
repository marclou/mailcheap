"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { BadgeCheck, CircleStop, Loader2, Play } from "lucide-react";
import { endSendHoldAction, releaseAccountHoldAction, releaseSendHoldAction, trustAccountAction } from "@/app/admin/actions";
import BadgeStatus from "@/components/BadgeStatus";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatRelative } from "@/lib/format";
import { toast } from "@/lib/toast";

// A send, or every send of an account, a check during a send holds for an admin (lib/sending-checks.js), for admins only:
// why, and letting it go on, or ending a send where it stopped. kind: "send" (id: the campaign's) or "account" (id: the
// account's), which can be trusted too, so nothing holds it for an admin again. campaignId: on an account's card, the send
// it can end. gmailWait: how long its domain's Gmail readers still wait, whatever the admin decides (lib/sender-warmup.js
// getGmailWait).
export default function CardSendingHoldAdmin({ kind, id, campaignId = null, reason, at = null, gmailWait = null, stagger = 6 }) {
	const router = useRouter();
	const [isReleasing, startRelease] = useTransition();
	const [isTrusting, startTrust] = useTransition();
	const [isEnding, startEnd] = useTransition();
	const [isConfirmingEnd, setIsConfirmingEnd] = useState(false);
	const isPending = isReleasing || isTrusting || isEnding;
	const canEnd = kind === "send" || Boolean(campaignId);
	const release = () =>
		startRelease(async () => {
			const result = await (kind === "account" ? releaseAccountHoldAction(id) : releaseSendHoldAction(id));
			if (result?.error) return toast.error(result.error);
			toast.success(kind === "account" ? "Its sends go on" : "It goes on");
			router.refresh();
		});
	const trust = () =>
		startTrust(async () => {
			const result = await trustAccountAction(id);
			if (result?.error) return toast.error(result.error);
			toast.success("Trusted: its sends go on");
			router.refresh();
		});
	const end = () =>
		startEnd(async () => {
			const result = await endSendHoldAction(campaignId ?? id);
			if (result?.error) return toast.error(result.error);
			setIsConfirmingEnd(false);
			toast.success("The send ended here");
			router.refresh();
		});

	return (
		<section style={{ "--stagger": stagger }} className="mt-6 flex flex-col gap-3 animate-enter">
			<div className="flex items-center justify-between gap-3">
				<h2 className="text-sm font-medium text-muted-foreground">{kind === "account" ? "The account's sends wait for you" : "This send waits for you"}</h2>
				<BadgeStatus status="paused" label="Waiting" />
			</div>
			<div className="flex flex-col gap-3 rounded-xl bg-card p-4 text-sm shadow-border sm:flex-row sm:items-center sm:justify-between">
				<p className="min-w-0 text-pretty">
					{reason || "A check during a send held it."}
					{at && <span className="text-muted-foreground"> · {formatRelative(at)}</span>}
					{gmailWait && (
						<span className="mt-1 block text-muted-foreground">
							{kind === "account" ? "If its sends go on" : "If it goes on"}, Gmail readers on {gmailWait.domain} wait {gmailWait.time}, and other
							inboxes get {kind === "account" ? "them" : "it"} at once.
						</span>
					)}
				</p>
				<div className="flex shrink-0 flex-wrap gap-2">
					{kind === "account" && (
						<Button size="sm" variant="outline" onClick={trust} disabled={isPending}>
							{isTrusting ? <Loader2 data-icon="inline-start" className="animate-spin" /> : <BadgeCheck data-icon="inline-start" />}
							Trust the account
						</Button>
					)}
					{canEnd && (
						<Button size="sm" variant="outline" onClick={() => setIsConfirmingEnd(true)} disabled={isPending}>
							<CircleStop data-icon="inline-start" />
							End the send
						</Button>
					)}
					<Button size="sm" onClick={release} disabled={isPending}>
						{isReleasing ? <Loader2 data-icon="inline-start" className="animate-spin" /> : <Play data-icon="inline-start" />}
						Let it go on
					</Button>
				</div>
			</div>
			{canEnd && (
				<Dialog open={isConfirmingEnd} onOpenChange={setIsConfirmingEnd}>
					<DialogContent>
						<DialogHeader>
							<DialogTitle>End the send here?</DialogTitle>
							<DialogDescription>
								The emails it still has waiting are left out for good. It counts as sent, and its owner gets an email that it
								finished.
								{kind === "account" && " The account's other sends keep waiting until you let them go on."}
							</DialogDescription>
						</DialogHeader>
						<DialogFooter>
							<DialogClose asChild>
								<Button variant="outline">Cancel</Button>
							</DialogClose>
							<Button onClick={end} disabled={isEnding} className="min-w-24">
								{isEnding ? <Loader2 className="animate-spin" /> : "End the send"}
							</Button>
						</DialogFooter>
					</DialogContent>
				</Dialog>
			)}
		</section>
	);
}
