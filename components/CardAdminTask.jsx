"use client";

import { useState, useTransition } from "react";
import { Loader2, Play, ScanSearch } from "lucide-react";
import { runAdminTaskAction } from "@/app/admin/actions";
import BadgeStatus from "@/components/BadgeStatus";
import ListAdminItems from "@/components/ListAdminItems";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/lib/toast";

// One of MailCheap Cloud's one-off jobs (siteExtensions.adminTasks): a dry run first, then the run, which asks before it
// starts. Each goes a part at a time until the server says it's done, showing the rows it wrote about it until then.
export default function CardAdminTask({ id, title, description }) {
	const [result, setResult] = useState(null);
	const [runningMode, setRunningMode] = useState(null);
	const [isConfirming, setIsConfirming] = useState(false);
	const [isRunning, startRunning] = useTransition();
	const isDryRunDone = result?.dryRun === true && result.isDone;

	function run(dryRun) {
		setIsConfirming(false);
		setRunningMode(dryRun ? "dry" : "real");
		startRunning(async () => {
			let cursor = null;
			do {
				const answer = await runAdminTaskAction(id, { dryRun, cursor });
				if (answer?.error) return void toast.error(answer.error);
				cursor = answer.cursor;
				setResult({ dryRun, rows: answer.rows, isDone: !cursor });
			} while (cursor);
			toast.success(dryRun ? "Dry run done: nothing changed" : "Done");
		});
	}

	return (
		<div className="flex flex-col gap-4 rounded-xl bg-card p-4 shadow-border">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="flex min-w-0 flex-col gap-1">
					<p className="text-sm font-medium">{title}</p>
					{description && <p className="max-w-prose text-xs text-pretty text-muted-foreground">{description}</p>}
				</div>
				<div className="flex gap-2">
					<Button variant="outline" size="sm" onClick={() => run(true)} disabled={isRunning} className="min-w-24">
						{isRunning && runningMode === "dry" ? <Loader2 className="animate-spin" /> : <ScanSearch data-icon="inline-start" />}
						Dry run
					</Button>
					<Button size="sm" onClick={() => setIsConfirming(true)} disabled={isRunning || !isDryRunDone} className="min-w-20">
						{isRunning && runningMode === "real" ? <Loader2 className="animate-spin" /> : <Play data-icon="inline-start" />}
						Run
					</Button>
				</div>
			</div>
			{result && (
				<div className="flex flex-col gap-2 animate-fade-in">
					<BadgeStatus status={result.isDone ? "success" : "sending"} label={result.dryRun ? "Dry run" : "Run"} className="self-start" />
					<dl className="divide-y divide-border/60 rounded-lg bg-muted/60 text-sm">
						{result.rows.map(({ label, items }) => (
							<div key={label} className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-4 px-3 py-2">
								<dt className="text-muted-foreground">{label}</dt>
								<dd className="min-w-0 tabular-nums">
									<ListAdminItems items={items} />
								</dd>
							</div>
						))}
					</dl>
				</div>
			)}
			<Dialog open={isConfirming} onOpenChange={setIsConfirming}>
				<DialogContent className="sm:max-w-sm">
					<DialogHeader>
						<DialogTitle>Run it?</DialogTitle>
						<DialogDescription>{title}: it makes the changes the dry run counted.</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<DialogClose asChild>
							<Button variant="outline">Cancel</Button>
						</DialogClose>
						<Button onClick={() => run(false)} className="min-w-20">
							Run
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</div>
	);
}
