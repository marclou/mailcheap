"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { Loader2, UserMinus, Users } from "lucide-react";
import { loadAutomationPeople, removeFromAutomation } from "@/app/(app)/automations/actions";
import AvatarContact from "@/components/AvatarContact";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { EXIT_LABELS } from "@/lib/automation-rules";
import { formatCount, formatDate, formatNumber } from "@/lib/format";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

const TABS = [
	{ status: "active", label: "In progress" },
	{ status: "finished", label: "Finished" },
	{ status: "exited", label: "Left" },
];

// Who an automation has: on their way through it, done, or gone before the end, the latest to enter first.
export default function SheetAutomationPeople({ automationId, people: counts, isOpen, onOpenChange, onRemoved }) {
	const [status, setStatus] = useState("active");
	const [page, setPage] = useState({ people: [], nextCursor: null, isLoaded: false });
	const [isLoading, startLoading] = useTransition();

	function load(nextStatus, cursor = null) {
		startLoading(async () => {
			const result = await loadAutomationPeople(automationId, { status: nextStatus, cursor });
			if (result.error) return void toast.error(result.error);
			setPage((current) => ({
				people: cursor ? [...current.people, ...result.people] : result.people,
				nextCursor: result.nextCursor,
				isLoaded: true,
			}));
		});
	}

	useEffect(() => {
		if (isOpen) load(status);
		// Loaded again each time it opens, and for each tab.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [isOpen, status]);

	async function remove(person) {
		const result = await removeFromAutomation(automationId, person.contact.id);
		if (result.error) return void toast.error(result.error);
		setPage((current) => ({ ...current, people: current.people.filter((item) => item !== person) }));
		onRemoved?.();
		toast.success(`${person.contact.email} left the automation`);
	}

	const total = { active: counts.inProgress, finished: counts.finished, exited: counts.exited };
	return (
		<Sheet open={isOpen} onOpenChange={onOpenChange}>
			<SheetContent className="gap-0 sm:max-w-md">
				<SheetHeader className="border-b border-border/60">
					<SheetTitle>People</SheetTitle>
					<SheetDescription>{formatNumber(counts.entered)} entered since it started.</SheetDescription>
				</SheetHeader>
				<div role="tablist" aria-label="People" className="flex gap-1 border-b border-border/60 p-2">
					{TABS.map((tab) => (
						<button
							key={tab.status}
							type="button"
							role="tab"
							aria-selected={status === tab.status}
							onClick={() => setStatus(tab.status)}
							className={cn(
								"flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg text-sm transition-colors duration-150",
								status === tab.status ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:text-foreground"
							)}
						>
							{tab.label}
							<span className="text-xs text-muted-foreground tabular-nums">{formatNumber(total[tab.status])}</span>
						</button>
					))}
				</div>
				<div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
					{!page.isLoaded ? (
						<div className="grid flex-1 place-items-center py-16">
							<Loader2 className="size-5 animate-spin text-muted-foreground" />
						</div>
					) : page.people.length === 0 ? (
						<div className="flex flex-col items-center gap-3 px-6 py-16 text-center">
							<span className="grid size-10 place-items-center rounded-xl bg-muted text-muted-foreground">
								<Users className="size-5" />
							</span>
							<p className="text-sm text-pretty text-muted-foreground">{EMPTY[status]}</p>
						</div>
					) : (
						<ul className="divide-y divide-border/60">
							{page.people.map((person, index) => (
								<RowPerson key={`${person.contact?.id ?? "gone"}-${index}`} person={person} onRemove={remove} />
							))}
						</ul>
					)}
					{page.nextCursor && (
						<div className="border-t border-border/60 p-2">
							<Button variant="ghost" className="w-full text-muted-foreground" disabled={isLoading} onClick={() => load(status, page.nextCursor)}>
								{isLoading ? <Loader2 className="animate-spin" /> : "Show more"}
							</Button>
						</div>
					)}
				</div>
			</SheetContent>
		</Sheet>
	);
}

const EMPTY = {
	active: "Nobody is on their way through it now. People enter as their trigger happens while it's on.",
	finished: "Nobody got every email yet.",
	exited: "Nobody left before the end.",
};

function RowPerson({ person, onRemove }) {
	const [isRemoving, startRemoving] = useTransition();
	const { contact } = person;
	return (
		<li className="flex items-center gap-3 px-4 py-3">
			{contact ? (
				<AvatarContact email={contact.email} gravatarHash={person.gravatarHash} size={32} />
			) : (
				<span className="size-8 shrink-0 rounded-full bg-muted" aria-hidden="true" />
			)}
			<div className="flex min-w-0 flex-1 flex-col">
				{contact ? (
					<Link href={`/contacts/${contact.id}`} className="truncate text-sm font-medium hover:underline">
						{contact.firstName || contact.email}
					</Link>
				) : (
					<span className="text-sm text-muted-foreground">Deleted contact</span>
				)}
				<span className="truncate text-xs text-muted-foreground">{describePlace(person)}</span>
			</div>
			{person.status === "active" && contact && (
				<Button
					variant="ghost"
					size="icon-sm"
					aria-label={`Remove ${contact.email}`}
					disabled={isRemoving}
					onClick={() => startRemoving(() => onRemove(person))}
					className="text-muted-foreground hover:text-red-600"
				>
					{isRemoving ? <Loader2 className="animate-spin" /> : <UserMinus />}
				</Button>
			)}
		</li>
	);
}

function describePlace(person) {
	if (person.status === "finished") return `Reached the end with ${formatCount(person.emailsReceived, "email")} · ${formatDate(person.endedAt)}`;
	if (person.status === "exited") return `${EXIT_LABELS[person.exitReason] ?? "Left"} · ${formatDate(person.endedAt)}`;
	const when = person.nextAt ? new Date(person.nextAt) : null;
	const due = when && when.getTime() > Date.now() ? `on ${formatDate(when)}` : "soon";
	if (person.atCondition) return `At a condition, ${due}`;
	if (person.atAction) return `At an action, ${due}`;
	if (!person.nextEmail) return "On the way";
	return `Email ${person.nextEmail.number} ${due}`;
}
