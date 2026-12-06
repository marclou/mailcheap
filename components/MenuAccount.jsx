"use client";

import { useActionState, useEffect, useState, useTransition } from "react";
import { BadgeCheck, Ban, CircleOff, CircleX, Gauge, Gift, HandCoins, Loader2, MoreHorizontal, ShieldCheck, ShieldOff } from "lucide-react";
import {
	approveRefundAction,
	blockAccountAction,
	declineRefundAction,
	endFreePlan,
	giveFreePlan,
	saveLimits,
	stopTrustingAccountAction,
	trustAccountAction,
	unblockAccountAction,
} from "@/app/admin/actions";
import InputDate from "@/components/InputDate";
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
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatCompact, formatNumber } from "@/lib/format";
import { PLANS } from "@/lib/plans";
import { toast } from "@/lib/toast";

// freePlan: { plan, until } while the account has a free plan running. blockedBy: who blocked it, while it's blocked.
// canTrust: MailCheap Cloud's checks of who sends and of its sends run here. isTrusted: an admin trusts its sends.
// refundPending: a new-account refund waits for Approve or Decline (lib/new-account-refund.js).
export default function MenuAccount({
	accountId,
	email,
	blockedBy,
	blockReason,
	hasLimits,
	canGiveFreePlan,
	freePlan,
	overrides,
	planLimits,
	canTrust = false,
	isTrusted = false,
	refundPending = false,
}) {
	const [dialog, setDialog] = useState(null);

	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button variant="ghost" size="icon-sm" aria-label="Actions" className="cursor-pointer">
						<MoreHorizontal />
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="min-w-56">
					{hasLimits && (
						<DropdownMenuItem onSelect={() => setDialog("limits")} className="cursor-pointer">
							<Gauge />
							Change limits
						</DropdownMenuItem>
					)}
					{canGiveFreePlan && (
						<DropdownMenuItem onSelect={() => setDialog("free-plan")} className="cursor-pointer">
							<Gift />
							{freePlan ? "Change free plan" : "Give a free plan"}
						</DropdownMenuItem>
					)}
					{canGiveFreePlan && freePlan && (
						<DropdownMenuItem variant="destructive" onSelect={() => setDialog("end-free-plan")} className="cursor-pointer">
							<CircleOff />
							End free plan
						</DropdownMenuItem>
					)}
					{canTrust && (
						<DropdownMenuItem onSelect={() => setDialog(isTrusted ? "stop-trusting" : "trust")} className="cursor-pointer">
							{isTrusted ? <ShieldOff /> : <BadgeCheck />}
							{isTrusted ? "Stop trusting its sends" : "Trust its sends"}
						</DropdownMenuItem>
					)}
					{refundPending && (
						<>
							<DropdownMenuItem onSelect={() => setDialog("approve-refund")} className="cursor-pointer">
								<HandCoins />
								Approve refund
							</DropdownMenuItem>
							<DropdownMenuItem variant="destructive" onSelect={() => setDialog("decline-refund")} className="cursor-pointer">
								<CircleX />
								Decline refund
							</DropdownMenuItem>
						</>
					)}
					{blockedBy ? (
						<DropdownMenuItem onSelect={() => setDialog("unblock")} className="cursor-pointer">
							<ShieldCheck />
							Unblock account
						</DropdownMenuItem>
					) : (
						<DropdownMenuItem variant="destructive" onSelect={() => setDialog("block")} className="cursor-pointer">
							<Ban />
							Block account
						</DropdownMenuItem>
					)}
				</DropdownMenuContent>
			</DropdownMenu>
			<Dialog open={dialog !== null} onOpenChange={(isOpen) => !isOpen && setDialog(null)}>
				<DialogContent className={dialog === "free-plan" || dialog === "trust" ? "sm:max-w-md" : "sm:max-w-sm"}>
					{dialog === "free-plan" && <FormFreePlan accountId={accountId} email={email} freePlan={freePlan} onDone={() => setDialog(null)} />}
					{dialog === "end-free-plan" && <FormEndFreePlan accountId={accountId} email={email} onDone={() => setDialog(null)} />}
					{dialog === "block" && <FormBlock accountId={accountId} email={email} onDone={() => setDialog(null)} />}
					{dialog === "unblock" && (
						<FormUnblock accountId={accountId} email={email} blockedBy={blockedBy} blockReason={blockReason} onDone={() => setDialog(null)} />
					)}
					{dialog === "approve-refund" && <FormApproveRefund accountId={accountId} email={email} onDone={() => setDialog(null)} />}
					{dialog === "decline-refund" && <FormDeclineRefund accountId={accountId} email={email} blockedBy={blockedBy} onDone={() => setDialog(null)} />}
					{dialog === "limits" && (
						<FormLimits accountId={accountId} overrides={overrides} planLimits={planLimits} onDone={() => setDialog(null)} />
					)}
					{dialog === "trust" && <FormTrust accountId={accountId} email={email} onDone={() => setDialog(null)} />}
					{dialog === "stop-trusting" && <FormStopTrusting accountId={accountId} email={email} onDone={() => setDialog(null)} />}
				</DialogContent>
			</Dialog>
		</>
	);
}

function FormApproveRefund({ accountId, email, onDone }) {
	const [isPending, startTransition] = useTransition();

	function approve(event) {
		event.preventDefault();
		startTransition(async () => {
			const result = await approveRefundAction(accountId);
			if (result?.error) return toast.error(result.error);
			toast.success(result?.pending ? "Approved, Stripe finishes it" : "Refund approved");
			onDone();
		});
	}

	return (
		<form onSubmit={approve} className="flex flex-col gap-4">
			<DialogHeader>
				<DialogTitle>Approve refund?</DialogTitle>
				<DialogDescription>
					{email ?? "This account"} gets its plan canceled and its first payment refunded in full.
				</DialogDescription>
			</DialogHeader>
			<DialogFooter>
				<DialogClose asChild>
					<Button variant="outline" className="cursor-pointer">Cancel</Button>
				</DialogClose>
				<Button type="submit" disabled={isPending} className="min-w-28 cursor-pointer">
					{isPending ? <Loader2 className="animate-spin" /> : "Approve refund"}
				</Button>
			</DialogFooter>
		</form>
	);
}

function FormDeclineRefund({ accountId, email, blockedBy, onDone }) {
	const [isPending, startTransition] = useTransition();

	function decline(event) {
		event.preventDefault();
		startTransition(async () => {
			const result = await declineRefundAction(accountId);
			if (result?.error) return toast.error(result.error);
			toast.success("Refund declined");
			onDone();
		});
	}

	return (
		<form onSubmit={decline} className="flex flex-col gap-4">
			<DialogHeader>
				<DialogTitle>Decline refund?</DialogTitle>
				<DialogDescription>
					{email ?? "This account"} keeps what it paid.
					{blockedBy ? " Its plan stays paused while it's blocked." : " Its plan is billed again."}
				</DialogDescription>
			</DialogHeader>
			<DialogFooter>
				<DialogClose asChild>
					<Button variant="outline" className="cursor-pointer">Cancel</Button>
				</DialogClose>
				<Button type="submit" variant="destructive" disabled={isPending} className="min-w-28 cursor-pointer">
					{isPending ? <Loader2 className="animate-spin" /> : "Decline refund"}
				</Button>
			</DialogFooter>
		</form>
	);
}

function FormBlock({ accountId, email, onDone }) {
	const [reason, setReason] = useState("");
	const [isPending, startTransition] = useTransition();

	function block(event) {
		event.preventDefault();
		startTransition(async () => {
			const result = await blockAccountAction(accountId, reason);
			if (result?.error) return toast.error(result.error);
			toast.success("Account blocked");
			onDone();
		});
	}

	return (
		<form onSubmit={block} className="flex flex-col gap-4">
			<DialogHeader>
				<DialogTitle>Block account?</DialogTitle>
				<DialogDescription>
					{email ?? "This account"} sends nothing until you unblock it, welcome emails included, and can only read, pause and
					cancel.
				</DialogDescription>
			</DialogHeader>
			<Input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Reason, shown to them" maxLength={200} />
			<DialogFooter>
				<DialogClose asChild>
					<Button variant="outline">Cancel</Button>
				</DialogClose>
				<Button type="submit" variant="destructive" disabled={isPending} className="min-w-20">
					{isPending ? <Loader2 className="animate-spin" /> : "Block"}
				</Button>
			</DialogFooter>
		</form>
	);
}

function FormUnblock({ accountId, email, blockedBy, blockReason, onDone }) {
	const [isPending, startTransition] = useTransition();

	function unblock(event) {
		event.preventDefault();
		startTransition(async () => {
			const result = await unblockAccountAction(accountId);
			if (result?.error) return toast.error(result.error);
			toast.success("Account unblocked");
			onDone();
		});
	}

	return (
		<form onSubmit={unblock} className="flex flex-col gap-4">
			<DialogHeader>
				<DialogTitle>Unblock account?</DialogTitle>
				<DialogDescription>
					{email ?? "This account"} can send again. Its paused campaigns stay paused until its owner resumes them.
				</DialogDescription>
			</DialogHeader>
			<p className="rounded-lg bg-muted/60 px-3 py-2.5 text-sm text-pretty">
				{blockedBy}
				{blockReason && `: ${blockReason}`}
			</p>
			<DialogFooter>
				<DialogClose asChild>
					<Button variant="outline">Cancel</Button>
				</DialogClose>
				<Button type="submit" disabled={isPending} className="min-w-24">
					{isPending ? <Loader2 className="animate-spin" /> : "Unblock"}
				</Button>
			</DialogFooter>
		</form>
	);
}

function FormTrust({ accountId, email, onDone }) {
	const [isPending, startTransition] = useTransition();

	function trust(event) {
		event.preventDefault();
		startTransition(async () => {
			const result = await trustAccountAction(accountId);
			if (result?.error) return toast.error(result.error);
			toast.success("Its sends are trusted");
			onDone();
		});
	}

	return (
		<form onSubmit={trust} className="flex flex-col gap-4">
			<DialogHeader>
				<DialogTitle>Trust its sends?</DialogTitle>
				<DialogDescription>
					{email ?? "This account"} sends without waiting for you: the review of who sends and the checks during a send never
					hold it again, and what waits for you now goes on. The content check, bounces, complaints and refusals still stop it.
				</DialogDescription>
			</DialogHeader>
			<DialogFooter>
				<DialogClose asChild>
					<Button variant="outline">Cancel</Button>
				</DialogClose>
				<Button type="submit" disabled={isPending} className="min-w-20">
					{isPending ? <Loader2 className="animate-spin" /> : "Trust"}
				</Button>
			</DialogFooter>
		</form>
	);
}

function FormStopTrusting({ accountId, email, onDone }) {
	const [isPending, startTransition] = useTransition();

	function stop(event) {
		event.preventDefault();
		startTransition(async () => {
			const result = await stopTrustingAccountAction(accountId);
			if (result?.error) return toast.error(result.error);
			toast.success("Its sends are checked again");
			onDone();
		});
	}

	return (
		<form onSubmit={stop} className="flex flex-col gap-4">
			<DialogHeader>
				<DialogTitle>Stop trusting its sends?</DialogTitle>
				<DialogDescription>{email ?? "This account"} is reviewed and checked like anyone again.</DialogDescription>
			</DialogHeader>
			<DialogFooter>
				<DialogClose asChild>
					<Button variant="outline">Cancel</Button>
				</DialogClose>
				<Button type="submit" variant="destructive" disabled={isPending} className="min-w-24">
					{isPending ? <Loader2 className="animate-spin" /> : "Stop trusting"}
				</Button>
			</DialogFooter>
		</form>
	);
}

function FormLimits({ accountId, overrides, planLimits, onDone }) {
	const [state, action, isPending] = useActionState(saveLimits, null);

	useEffect(() => {
		if (!state?.ok) return;
		toast.success("Limits saved");
		onDone();
	}, [state, onDone]);

	return (
		<form action={action} className="flex flex-col gap-4">
			<input type="hidden" name="accountId" value={accountId} />
			<DialogHeader>
				<DialogTitle>Change limits</DialogTitle>
				<DialogDescription>Leave a field empty to use the plan&apos;s number.</DialogDescription>
			</DialogHeader>
			<FieldLimit label="Emails a month" name="emailsPerMonth" value={overrides.emailsPerMonth} planValue={planLimits?.emailsPerMonth} />
			<FieldLimit label="Subscribers" name="subscribers" value={overrides.subscribers} planValue={planLimits?.subscribers} />
			{state?.error && <p className="text-sm text-destructive">{state.error}</p>}
			<DialogFooter>
				<DialogClose asChild>
					<Button variant="outline">Cancel</Button>
				</DialogClose>
				<Button type="submit" disabled={isPending} className="min-w-20">
					{isPending ? <Loader2 className="animate-spin" /> : "Save"}
				</Button>
			</DialogFooter>
		</form>
	);
}

function FormFreePlan({ accountId, email, freePlan, onDone }) {
	const [state, action, isPending] = useActionState(giveFreePlan, null);

	useEffect(() => {
		if (!state?.ok) return;
		toast.success(freePlan ? "Free plan changed" : "Free plan given");
		onDone();
	}, [state, freePlan, onDone]);

	return (
		<form action={action} className="flex flex-col gap-4">
			<input type="hidden" name="accountId" value={accountId} />
			<DialogHeader>
				<DialogTitle>{freePlan ? "Change free plan" : "Give a free plan"}</DialogTitle>
				<DialogDescription>
					{email ?? "This account"} gets the plan&apos;s emails and subscribers without paying. A paid plan takes over while
					there&apos;s one.
				</DialogDescription>
			</DialogHeader>
			<fieldset className="grid gap-2">
				<legend className="sr-only">Plan</legend>
				{PLANS.map((plan) => (
					<label
						key={plan.id}
						className="flex items-center gap-3 rounded-lg px-3 py-2.5 shadow-border transition-[box-shadow,background-color] duration-150 hover:shadow-border-hover has-checked:bg-muted/60 has-checked:shadow-border-hover"
					>
						<input
							type="radio"
							name="plan"
							value={plan.id}
							defaultChecked={plan.id === freePlan?.plan}
							required
							className="size-4 shrink-0 accent-foreground"
						/>
						<span className="text-sm font-medium">{plan.name}</span>
						<span className="ml-auto text-xs text-muted-foreground tabular-nums">
							{formatCompact(plan.emailsPerMonth)} emails · {formatCompact(plan.subscribers)} subscribers
						</span>
					</label>
				))}
			</fieldset>
			<div className="flex flex-col gap-1.5">
				<Label htmlFor={`free-plan-until-${accountId}`}>
					Ends on <span className="font-normal text-muted-foreground">(optional)</span>
				</Label>
				<InputDate
					id={`free-plan-until-${accountId}`}
					name="until"
					min={getTomorrow()}
					defaultValue={freePlan?.until?.slice(0, 10) ?? ""}
				/>
				<p className="text-xs text-muted-foreground">Without a date, it has no end.</p>
			</div>
			{state?.error && <p className="text-sm text-destructive">{state.error}</p>}
			<DialogFooter>
				<DialogClose asChild>
					<Button variant="outline">Cancel</Button>
				</DialogClose>
				<Button type="submit" disabled={isPending} className="min-w-24">
					{isPending ? <Loader2 className="animate-spin" /> : freePlan ? "Save" : "Give plan"}
				</Button>
			</DialogFooter>
		</form>
	);
}

function FormEndFreePlan({ accountId, email, onDone }) {
	const [isPending, startTransition] = useTransition();

	function end(event) {
		event.preventDefault();
		startTransition(async () => {
			const result = await endFreePlan(accountId);
			if (result?.error) return toast.error(result.error);
			toast.success("Free plan ended");
			onDone();
		});
	}

	return (
		<form onSubmit={end} className="flex flex-col gap-4">
			<DialogHeader>
				<DialogTitle>End free plan?</DialogTitle>
				<DialogDescription>
					{email ?? "This account"} keeps its newsletters, contacts and campaigns, and stops sending unless it pays for a plan.
				</DialogDescription>
			</DialogHeader>
			<DialogFooter>
				<DialogClose asChild>
					<Button variant="outline">Cancel</Button>
				</DialogClose>
				<Button type="submit" variant="destructive" disabled={isPending} className="min-w-24">
					{isPending ? <Loader2 className="animate-spin" /> : "End plan"}
				</Button>
			</DialogFooter>
		</form>
	);
}

// The first day the date field takes: a free plan ends at midnight UTC of the day picked, and today's has passed.
function getTomorrow() {
	return new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function FieldLimit({ label, name, value, planValue }) {
	return (
		<div className="flex flex-col gap-1.5">
			<Label htmlFor={`limit-${name}`}>{label}</Label>
			<Input
				id={`limit-${name}`}
				name={name}
				inputMode="numeric"
				defaultValue={value ?? ""}
				placeholder={planValue === undefined ? "No plan" : `${formatNumber(planValue)} (plan)`}
				className="tabular-nums"
			/>
		</div>
	);
}
