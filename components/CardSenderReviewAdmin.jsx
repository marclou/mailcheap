"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, Loader2, MessageCircleQuestion, RotateCcw, X } from "lucide-react";
import { approveSenderReviewAction, askSenderQuestionsAction, rejectSenderReviewAction, revokeSenderApprovalAction } from "@/app/admin/actions";
import BadgeStatus from "@/components/BadgeStatus";
import ListAdminItems from "@/components/ListAdminItems";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { BLOCKED_PLAN_DAYS } from "@/lib/account-state";
import { formatRelative } from "@/lib/format";
import { MAX_REVIEW_QUESTIONS, SENDER_PASSED_STATUSES } from "@/lib/sender-review-codes";
import { toast } from "@/lib/toast";

// The review of who sends a newsletter (lib/sender-review.js), for admins only: who it seems to be and why it waits, what
// MailCheap Cloud adds about it (rows, from the server), the issues themselves (children, rendered on the server), the
// questions asked and answered, and the decision on one that waits, the approval that undoes a rejection, or one that
// passed sent back to review or rejected, or approved when issues stayed held for it (hasHeldIssues).
export default function CardSenderReviewAdmin({
	newsletterId,
	accountId,
	isAccountBlocked = false,
	isLastSender = false,
	hasHeldIssues = false,
	sendsOnApproval = false,
	review,
	rows = [],
	ownerEmail,
	stagger = 2,
	children,
}) {
	const status = STATUSES[review.status] ?? STATUSES.clear;
	const isPending = ["review", "questions", "answered"].includes(review.status);
	const isRejected = review.status === "rejected";
	const isPassed = SENDER_PASSED_STATUSES.has(review.status);
	const canApprove = isPending || isRejected || (isPassed && hasHeldIssues);
	const willSend = sendsOnApproval && !isAccountBlocked;
	const lines = [
		review.summary && { label: "Who", value: review.summary },
		review.reasons?.length > 0 && { label: "Why", value: <ListAdminItems items={review.reasons.map((text) => ({ text }))} /> },
		...rows.map(({ label, items }) => ({ label, value: <ListAdminItems items={items} /> })),
		review.questions?.length > 0 && {
			label: "Questions",
			value: (
				<ul className="flex flex-col gap-2">
					{review.questions.map(({ text, answer }) => (
						<li key={text} className="flex flex-col gap-0.5">
							<span className="text-pretty">{text}</span>
							<span className="text-pretty text-muted-foreground">{answer ? `“${answer}”` : "No answer yet"}</span>
						</li>
					))}
				</ul>
			),
		},
		review.decidedAt && {
			label: review.status === "rejected" ? "Rejected" : review.status === "approved" ? "Approved" : "Asked",
			value: `${review.decidedBy ?? "An admin"}, ${formatRelative(review.decidedAt ?? review.askedAt)}${review.note ? ` · "${review.note}"` : ""}`,
		},
		review.revokedAt && { label: "Revoked", value: `${review.revokedBy ?? "An admin"}, ${formatRelative(review.revokedAt)}` },
		review.checkedAt && { label: "Checked", value: formatRelative(review.checkedAt) },
	].filter(Boolean);

	return (
		<section style={{ "--stagger": stagger }} className="mt-8 flex flex-col gap-3 animate-enter">
			<div className="flex items-center justify-between gap-3">
				<h2 className="text-base font-semibold tracking-tight">Who sends it</h2>
				<BadgeStatus status={status.tone} label={status.label} />
			</div>
			<dl className="divide-y divide-border rounded-xl bg-card text-sm shadow-border">
				{lines.map(({ label, value }) => (
					<div key={label} className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-4 px-4 py-2.5">
						<dt className="text-muted-foreground">{label}</dt>
						<dd className="min-w-0">{value}</dd>
					</div>
				))}
			</dl>
			{canApprove && isAccountBlocked && (
				<p className="text-sm text-pretty text-muted-foreground">
					Approving it doesn&apos;t unblock its account: its issues wait until the account is unblocked.{" "}
					<Link href={`/admin?account=${accountId}`} className="font-medium text-foreground underline decoration-foreground/30 underline-offset-4">
						Unblock the account
					</Link>
				</p>
			)}
			{children}
			{isPending && (
				<ActionsReview newsletterId={newsletterId} review={review} ownerEmail={ownerEmail} willSend={willSend} isLastSender={isLastSender && !isAccountBlocked} />
			)}
			{isRejected && <ActionsRejected newsletterId={newsletterId} ownerEmail={ownerEmail} isAccountBlocked={isAccountBlocked} willSend={willSend} />}
			{isPassed && (
				<ActionsPassed
					newsletterId={newsletterId}
					ownerEmail={ownerEmail}
					isLastSender={isLastSender && !isAccountBlocked}
					willSend={willSend}
					canApprove={canApprove}
				/>
			)}
		</section>
	);
}

// Approving sends the latest issue it holds at once, which the card shows right above.
function useApprove(newsletterId) {
	const router = useRouter();
	const [isPending, startTransition] = useTransition();

	function approve() {
		startTransition(async () => {
			const result = await approveSenderReviewAction(newsletterId);
			if (result?.error) return toast.error(result.error);
			toast.success(describeApproved(result));
			router.refresh();
		});
	}

	return { approve, isPending };
}

// One that sends can go back to review, or be rejected outright: each asks first. Issues still held for it go out on an
// approval (canApprove).
function ActionsPassed({ newsletterId, ownerEmail, isLastSender, willSend, canApprove }) {
	const [dialog, setDialog] = useState(null);
	const { approve, isPending } = useApprove(newsletterId);
	return (
		<div className="flex flex-wrap items-center gap-2">
			{canApprove && (
				<Button onClick={approve} disabled={isPending}>
					{isPending ? <Loader2 className="animate-spin" /> : <Check data-icon="inline-start" />}
					{willSend ? "Approve and send" : "Approve"}
				</Button>
			)}
			<Button variant="outline" onClick={() => setDialog("revoke")} disabled={isPending}>
				<RotateCcw data-icon="inline-start" />
				Revoke approval
			</Button>
			<Button variant="outline" onClick={() => setDialog("reject")} disabled={isPending}>
				<X data-icon="inline-start" />
				Reject
			</Button>
			<Dialog open={dialog !== null} onOpenChange={(isOpen) => !isOpen && setDialog(null)}>
				<DialogContent className="sm:max-w-md">
					{dialog === "revoke" && <FormRevoke newsletterId={newsletterId} ownerEmail={ownerEmail} onDone={() => setDialog(null)} />}
					{dialog === "reject" && <FormReject newsletterId={newsletterId} ownerEmail={ownerEmail} isLastSender={isLastSender} onDone={() => setDialog(null)} />}
				</DialogContent>
			</Dialog>
		</div>
	);
}

function FormRevoke({ newsletterId, ownerEmail, onDone }) {
	const router = useRouter();
	const [isPending, startTransition] = useTransition();

	function revoke(event) {
		event.preventDefault();
		startTransition(async () => {
			const result = await revokeSenderApprovalAction(newsletterId);
			if (result?.error) return toast.error(result.error);
			toast.success(result.paused ? "Back in review, what was going out paused" : "Back in review");
			onDone();
			router.refresh();
		});
	}

	return (
		<form onSubmit={revoke} className="flex flex-col gap-4">
			<DialogHeader>
				<DialogTitle>Send it back to review?</DialogTitle>
				<DialogDescription>
					Its next issues wait for you again, an issue going out pauses where it is, and {ownerEmail ?? "its owner"} gets an email saying
					it&apos;s in review. Approving it sends the latest one.
				</DialogDescription>
			</DialogHeader>
			<DialogFooter>
				<DialogClose asChild>
					<Button variant="outline">Cancel</Button>
				</DialogClose>
				<Button type="submit" disabled={isPending} className="min-w-20">
					{isPending ? <Loader2 className="animate-spin" /> : "Revoke approval"}
				</Button>
			</DialogFooter>
		</form>
	);
}

function describeApproved(result) {
	if (result.isAccountBlocked) return "Approved, its account is still blocked";
	const older = result.older ? `, ${result.older === 1 ? "an older one waits" : `${result.older} older ones wait`} for its owner` : "";
	return result.released ? `Approved, its latest issue is going out${older}` : `Approved${older}`;
}

const STATUSES = {
	review: { tone: "pending", label: "Waiting for you" },
	answered: { tone: "pending", label: "Answers in" },
	questions: { tone: "paused", label: "Waiting for answers" },
	approved: { tone: "success", label: "Approved" },
	rejected: { tone: "blocked", label: "Rejected" },
	checking: { tone: "none", label: "Being checked" },
	error: { tone: "none", label: "Didn't run" },
	clear: { tone: "success", label: "Passed" },
};

function ActionsReview({ newsletterId, review, ownerEmail, willSend, isLastSender }) {
	const [dialog, setDialog] = useState(null);
	const { approve, isPending } = useApprove(newsletterId);

	return (
		<div className="flex flex-wrap items-center gap-2">
			<Button onClick={approve} disabled={isPending}>
				{isPending ? <Loader2 className="animate-spin" /> : <Check data-icon="inline-start" />}
				{willSend ? "Approve and send" : "Approve"}
			</Button>
			{review.status !== "questions" && (
				<Button variant="outline" onClick={() => setDialog("ask")} disabled={isPending}>
					<MessageCircleQuestion data-icon="inline-start" />
					Ask questions
				</Button>
			)}
			<Button variant="outline" onClick={() => setDialog("reject")} disabled={isPending}>
				<X data-icon="inline-start" />
				Reject
			</Button>
			<Dialog open={dialog !== null} onOpenChange={(isOpen) => !isOpen && setDialog(null)}>
				<DialogContent className="sm:max-w-md">
					{dialog === "ask" && <FormAsk newsletterId={newsletterId} suggested={review.suggested ?? []} ownerEmail={ownerEmail} onDone={() => setDialog(null)} />}
					{dialog === "reject" && (
						<FormReject newsletterId={newsletterId} ownerEmail={ownerEmail} isLastSender={isLastSender} onDone={() => setDialog(null)} />
					)}
				</DialogContent>
			</Dialog>
		</div>
	);
}

// Undoing a rejection sends what it kept, so it asks first.
function ActionsRejected({ newsletterId, ownerEmail, isAccountBlocked, willSend }) {
	const [isOpen, setIsOpen] = useState(false);
	return (
		<div className="flex flex-wrap items-center gap-2">
			<Button variant="outline" onClick={() => setIsOpen(true)}>
				<Check data-icon="inline-start" />
				Approve
			</Button>
			<Dialog open={isOpen} onOpenChange={setIsOpen}>
				<DialogContent className="sm:max-w-md">
					<FormApprove newsletterId={newsletterId} ownerEmail={ownerEmail} isAccountBlocked={isAccountBlocked} willSend={willSend} onDone={() => setIsOpen(false)} />
				</DialogContent>
			</Dialog>
		</div>
	);
}

function FormApprove({ newsletterId, ownerEmail, isAccountBlocked, willSend, onDone }) {
	const router = useRouter();
	const [isPending, startTransition] = useTransition();

	function approve(event) {
		event.preventDefault();
		startTransition(async () => {
			const result = await approveSenderReviewAction(newsletterId);
			if (result?.error) return toast.error(result.error);
			toast.success(describeApproved(result));
			onDone();
			router.refresh();
		});
	}

	return (
		<form onSubmit={approve} className="flex flex-col gap-4">
			<DialogHeader>
				<DialogTitle>Approve this newsletter?</DialogTitle>
				<DialogDescription>
					It undoes the rejection, and {ownerEmail ?? "its owner"} gets an email saying it&apos;s approved.{" "}
					{isAccountBlocked
						? "Its issues wait until its account is unblocked."
						: willSend
							? "The latest issue goes out now. Older issues wait for their owner."
							: "No issue is waiting to go out right now. If the owner submits a new one before you approve, it goes out."}
				</DialogDescription>
			</DialogHeader>
			<DialogFooter>
				<DialogClose asChild>
					<Button variant="outline">Cancel</Button>
				</DialogClose>
				<Button type="submit" disabled={isPending} className="min-w-20">
					{isPending ? <Loader2 className="animate-spin" /> : "Approve"}
				</Button>
			</DialogFooter>
		</form>
	);
}

// One question a line, the review's suggestions to start with.
function FormAsk({ newsletterId, suggested, ownerEmail, onDone }) {
	const router = useRouter();
	const [text, setText] = useState(() => suggested.slice(0, MAX_REVIEW_QUESTIONS).join("\n"));
	const [isPending, startTransition] = useTransition();
	const questions = text
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);

	function ask(event) {
		event.preventDefault();
		startTransition(async () => {
			const result = await askSenderQuestionsAction(newsletterId, questions);
			if (result?.error) return toast.error(result.error);
			toast.success("Asked, its owner can answer on their overview");
			onDone();
			router.refresh();
		});
	}

	return (
		<form onSubmit={ask} className="flex flex-col gap-4">
			<DialogHeader>
				<DialogTitle>Ask its owner a few questions?</DialogTitle>
				<DialogDescription>
					{ownerEmail ?? "Its owner"} gets an email with them and answers on their overview. Its issues keep waiting, and you hear of the
					answers. One question a line, {MAX_REVIEW_QUESTIONS} at most.
				</DialogDescription>
			</DialogHeader>
			<Textarea value={text} onChange={(event) => setText(event.target.value)} rows={5} aria-label="Questions, one a line" />
			<DialogFooter>
				<DialogClose asChild>
					<Button variant="outline">Cancel</Button>
				</DialogClose>
				<Button type="submit" disabled={isPending || questions.length === 0 || questions.length > MAX_REVIEW_QUESTIONS} className="min-w-20">
					{isPending ? <Loader2 className="animate-spin" /> : "Ask"}
				</Button>
			</DialogFooter>
		</form>
	);
}

// isLastSender: rejecting it leaves the account nothing that can send, while its plan is billed unless it's blocked too.
function FormReject({ newsletterId, ownerEmail, isLastSender, onDone }) {
	const router = useRouter();
	const [note, setNote] = useState("");
	const [isBlocking, setIsBlocking] = useState(false);
	const [isPending, startTransition] = useTransition();

	function reject(event) {
		event.preventDefault();
		startTransition(async () => {
			const result = await rejectSenderReviewAction(newsletterId, { note, block: isBlocking });
			if (result?.error) return toast.error(result.error);
			toast.success(isBlocking ? "Rejected and account blocked" : "Rejected");
			onDone();
			router.refresh();
		});
	}

	return (
		<form onSubmit={reject} className="flex flex-col gap-4">
			<DialogHeader>
				<DialogTitle>Reject this newsletter?</DialogTitle>
				<DialogDescription>
					{ownerEmail ?? "Its owner"} gets an email saying it can&apos;t send for now, with your message if you write one. Its issues stay
					unsent, and the chat stays open to talk about it.
				</DialogDescription>
			</DialogHeader>
			<Textarea
				value={note}
				onChange={(event) => setNote(event.target.value)}
				placeholder="Message to the owner (optional)"
				maxLength={300}
				aria-label="Message to the owner"
			/>
			<Label className="flex items-center gap-3 text-sm font-normal">
				<Switch checked={isBlocking} onCheckedChange={setIsBlocking} />
				Block the account too
			</Label>
			{isLastSender && (
				<p className="-mt-2 text-sm text-pretty text-muted-foreground">
					It&apos;s the account&apos;s only newsletter that can send: blocking it too pauses its plan&apos;s billing while you work it out,
					and ends the plan if it&apos;s still blocked {BLOCKED_PLAN_DAYS} days later.
				</p>
			)}
			<DialogFooter>
				<DialogClose asChild>
					<Button variant="outline">Cancel</Button>
				</DialogClose>
				<Button type="submit" variant="destructive" disabled={isPending} className="min-w-20">
					{isPending ? <Loader2 className="animate-spin" /> : "Reject"}
				</Button>
			</DialogFooter>
		</form>
	);
}
