"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, RotateCcw } from "lucide-react";
import { setDomainStartAction, startDomainOverAction } from "@/app/admin/actions";
import ImageFavicon from "@/components/ImageFavicon";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { formatNumber } from "@/lib/format";
import { toast } from "@/lib/toast";

// The account's sending domains and their Gmail pace (lib/sender-warmup.js listSenderDomains), for admins only: today's
// Gmail emails and cap, the best day it grows from, when its days start, and an admin's start. Start at: a domain moving
// from another platform begins higher. Start over: its days are forgotten.
export default function ListSenderDomainsAdmin({ accountId, domains, stagger = 6 }) {
	if (domains.length === 0) return null;
	return (
		<section style={{ "--stagger": stagger }} className="mt-8 flex flex-col gap-3 animate-enter">
			<h2 className="text-base font-semibold tracking-tight">Sending pace</h2>
			<ul className="divide-y divide-border rounded-xl bg-card text-sm shadow-border">
				{domains.map((domain) => (
					<RowDomain key={domain.domain} accountId={accountId} domain={domain} />
				))}
			</ul>
		</section>
	);
}

function RowDomain({ accountId, domain }) {
	const router = useRouter();
	const [isPending, startTransition] = useTransition();
	const startOver = () =>
		startTransition(async () => {
			const result = await startDomainOverAction(accountId, domain.domain);
			if (result?.error) return toast.error(result.error);
			toast.success(`${domain.domain} starts over`);
			router.refresh();
		});

	return (
		<li className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
			<div className="flex min-w-0 flex-col gap-0.5">
				<span className="flex items-center gap-1.5 font-medium">
					<ImageFavicon domain={domain.domain} size={14} />
					<span className="truncate">{domain.domain}</span>
				</span>
				<span className="text-xs text-pretty text-muted-foreground tabular-nums">
					Gmail today {formatNumber(domain.sentToday)} of {formatNumber(domain.cap)}, best day {formatNumber(domain.best)}, days
					start {formatDayStart(domain.dayStart)} UTC
					{domain.restartWhy && ` · starting again after ${domain.restartWhy === "backoff" ? "a back-off" : "a check"}`}
					{domain.startAt && ` · started at ${formatNumber(domain.startAt)}: ${domain.startNote}`}
				</span>
			</div>
			<div className="flex shrink-0 gap-2">
				<DialogStartAt accountId={accountId} domain={domain.domain} />
				<Button variant="outline" size="sm" onClick={startOver} disabled={isPending}>
					{isPending ? <Loader2 data-icon="inline-start" className="animate-spin" /> : <RotateCcw data-icon="inline-start" />}
					Start over
				</Button>
			</div>
		</li>
	);
}

function formatDayStart(minutes = 0) {
	return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

function DialogStartAt({ accountId, domain }) {
	const router = useRouter();
	const [isOpen, setIsOpen] = useState(false);
	const [startAt, setStartAt] = useState("");
	const [note, setNote] = useState("");
	const [isPending, startTransition] = useTransition();
	const save = (event) => {
		event.preventDefault();
		startTransition(async () => {
			const result = await setDomainStartAction(accountId, domain, { startAt: Number(startAt.replaceAll(",", "")), note });
			if (result?.error) return toast.error(result.error);
			toast.success(`${domain} starts at ${formatNumber(Number(startAt.replaceAll(",", "")))} Gmail emails a day`);
			setIsOpen(false);
			router.refresh();
		});
	};

	return (
		<Dialog open={isOpen} onOpenChange={setIsOpen}>
			<DialogTrigger asChild>
				<Button variant="outline" size="sm">
					Start at…
				</Button>
			</DialogTrigger>
			<DialogContent>
				<form onSubmit={save} className="flex flex-col gap-4">
					<DialogHeader>
						<DialogTitle>Start {domain} higher</DialogTitle>
						<DialogDescription>
							For a domain that already sends this many Gmail emails a day elsewhere. Its days grow from there as usual.
						</DialogDescription>
					</DialogHeader>
					<div className="flex flex-col gap-2">
						<Label htmlFor={`start-at-${domain}`}>Gmail emails on its first day</Label>
						<Input id={`start-at-${domain}`} inputMode="numeric" value={startAt} onChange={(event) => setStartAt(event.target.value)} required />
					</div>
					<div className="flex flex-col gap-2">
						<Label htmlFor={`start-note-${domain}`}>Why</Label>
						<Textarea id={`start-note-${domain}`} value={note} onChange={(event) => setNote(event.target.value)} maxLength={200} required />
					</div>
					<DialogFooter>
						<DialogClose asChild>
							<Button type="button" variant="outline">
								Cancel
							</Button>
						</DialogClose>
						<Button type="submit" disabled={isPending}>
							{isPending && <Loader2 data-icon="inline-start" className="animate-spin" />}
							Save
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
