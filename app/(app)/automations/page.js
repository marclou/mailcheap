import Link from "next/link";
import { ChevronRight, Plus, Workflow } from "lucide-react";
import BadgeStatus from "@/components/BadgeStatus";
import DialogNewAutomation from "@/components/DialogNewAutomation";
import HeaderPage from "@/components/HeaderPage";
import LinkHelp from "@/components/LinkHelp";
import StateEmpty from "@/components/StateEmpty";
import { Button } from "@/components/ui/button";
import { runAction } from "@/lib/actions/run-action";
import { formatNumber } from "@/lib/format";
import { requireRole } from "@/lib/selected-newsletter";

export const metadata = { title: "Automations" };

// The open newsletter's automations: who enters each, its path, and how many people are on it.
export default async function AutomationsPage() {
	const { user, account, selected } = await requireRole("admin");
	const newsletterId = selected ? String(selected._id) : null;
	const { automations } = newsletterId
		? await runAction("list_automations", { account, user, input: { newsletter: newsletterId }, via: "dashboard" })
		: { automations: [] };
	const newAutomation = newsletterId && (
		<DialogNewAutomation newsletterId={newsletterId}>
			<Button>
				<Plus data-icon="inline-start" />
				New automation
			</Button>
		</DialogNewAutomation>
	);

	return (
		<>
			<HeaderPage title="Automations">{automations.length > 0 && newAutomation}</HeaderPage>

			{automations.length === 0 ? (
				<StateEmpty icon={Workflow} title="No automations yet">
					<p className="max-w-sm text-sm text-pretty text-muted-foreground">
						An automation sends its emails on its own, to each person at their pace: a welcome over their first week, the guide
						they asked for, or a short course. <LinkHelp article="automations" />
					</p>
					{newAutomation}
				</StateEmpty>
			) : (
				<ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
					{automations.map((automation, index) => (
						<li key={automation.id} style={{ "--stagger": index }} className="animate-enter">
							<CardAutomation automation={automation} />
						</li>
					))}
				</ul>
			)}
		</>
	);
}

function CardAutomation({ automation }) {
	const { people, status, pauseReason } = automation;
	return (
		<Link
			href={`/automations/${automation.id}`}
			className="group flex h-full flex-col gap-4 rounded-xl p-4 shadow-border outline-none transition-[background-color,scale] duration-150 ease-out hover:bg-muted/40 focus-visible:ring-3 focus-visible:ring-ring/50 active:scale-[0.99]"
		>
			<span className="flex flex-col gap-1">
				<span className="flex items-center justify-between gap-2">
					<span className="truncate font-medium">{automation.name}</span>
					<span className="flex shrink-0 items-center gap-1">
						<BadgeStatus status={status === "on" ? "active" : pauseReason ? "paused" : "off"} label={status === "on" ? "On" : pauseReason ? "Turned off" : "Off"} />
						<ChevronRight
							aria-hidden="true"
							className="size-4 text-muted-foreground transition-transform duration-150 ease-out group-hover:translate-x-0.5"
						/>
					</span>
				</span>
				<span className="line-clamp-2 text-sm text-pretty text-muted-foreground">
					{automation.trigger.description}
					{automation.length && `, over ${automation.length}`}
				</span>
			</span>
			<span className="mt-auto grid grid-cols-3 gap-3 tabular-nums">
				<Count label="In progress" value={people.inProgress} />
				<Count label="Finished" value={people.finished} />
				<Count label="Entered" value={people.entered} />
			</span>
		</Link>
	);
}

function Count({ label, value }) {
	return (
		<span className="flex flex-col">
			<span className="text-lg leading-tight font-semibold tracking-tight">{formatNumber(value)}</span>
			<span className="text-xs text-muted-foreground">{label}</span>
		</span>
	);
}
