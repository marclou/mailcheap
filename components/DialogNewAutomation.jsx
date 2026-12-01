"use client";

import { useState, useTransition } from "react";
import { BookOpen, ChevronLeft, Gift, Hand, Loader2, Plus, Sparkles } from "lucide-react";
import { createAutomation } from "@/app/(app)/automations/actions";
import TileStart from "@/components/TileStart";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { AUTOMATION_TEMPLATES, BLANK_TEMPLATE } from "@/lib/automation-rules";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

const TEMPLATE_ICONS = { welcome: Hand, "lead-magnet": Gift, course: BookOpen, "start-here": Sparkles };
const NODE = "flex h-4 w-[4.25rem] items-center gap-1 rounded-[4px] bg-background px-1 shadow-border";
const LINE = "h-2 w-px bg-foreground/20 transition-colors duration-200 ease-out group-hover:bg-foreground/60";

// New automation: a blank one, or one of the templates, which opens on its canvas ready to change. children: the button
// that opens it.
export default function DialogNewAutomation({ newsletterId, children }) {
	const [isOpen, setIsOpen] = useState(false);
	const [step, setStep] = useState("choose");
	const [pendingId, setPendingId] = useState(null);
	const [isPending, startTransition] = useTransition();

	// Set as it opens rather than as it closes, so the step fading out keeps its content.
	function changeOpen(next) {
		if (next) setStep("choose");
		setIsOpen(next);
	}

	function start(id) {
		setPendingId(id);
		startTransition(async () => {
			const result = await createAutomation(newsletterId, id);
			if (result?.error) toast.error(result.error);
		});
	}

	const isStarting = (id) => isPending && pendingId === id;

	return (
		<Dialog open={isOpen} onOpenChange={changeOpen}>
			<DialogTrigger asChild>{children}</DialogTrigger>
			<DialogContent aria-describedby={undefined} className="sm:max-w-md">
				{step === "templates" ? (
					<div className="grid gap-3 animate-fade-in">
						<DialogHeader className="flex-row items-center gap-1">
							<Button variant="ghost" size="icon-sm" aria-label="Back" onClick={() => setStep("back")} className="-ml-1.5">
								<ChevronLeft />
							</Button>
							<DialogTitle>Use a template</DialogTitle>
						</DialogHeader>
						<ul className="-mx-2 max-h-[min(22rem,55dvh)] overflow-y-auto overscroll-contain [scrollbar-width:thin]">
							{AUTOMATION_TEMPLATES.map((template, index) => (
								<li key={template.id}>
									<OptionTemplate
										template={template}
										autoFocus={index === 0}
										isStarting={isStarting(template.id)}
										isDimmed={isPending && !isStarting(template.id)}
										isDisabled={isPending}
										onPick={() => start(template.id)}
									/>
								</li>
							))}
						</ul>
					</div>
				) : (
					<div className={cn("grid gap-4", step === "back" && "animate-fade-in")}>
						<DialogHeader>
							<DialogTitle>New automation</DialogTitle>
						</DialogHeader>
						<div className="grid grid-cols-2 gap-2">
							<TileStart title="Blank" isStarting={isStarting(BLANK_TEMPLATE.id)} isDisabled={isPending} onPick={() => start(BLANK_TEMPLATE.id)}>
								<span className="flex flex-col items-center">
									<StepDrawing />
									<span className={cn(LINE, "h-3")} />
									<span className="grid size-5 place-items-center rounded-full bg-background shadow-border transition-[translate,scale] duration-200 ease-out group-hover:-translate-y-0.5 group-hover:scale-110">
										<Plus className="size-3 text-muted-foreground transition-colors duration-150 group-hover:text-foreground" />
									</span>
								</span>
							</TileStart>
							<TileStart
								title="Use a template"
								autoFocus={step === "back"}
								isDimmed={isPending}
								isDisabled={isPending}
								onPick={() => setStep("templates")}
							>
								<span className="flex flex-col items-center">
									<StepDrawing />
									<span className={LINE} />
									<StepDrawing />
									<span className={cn(LINE, "delay-75")} />
									<span className="h-2.5 w-8 rounded-full bg-background shadow-border" />
									<span className={cn(LINE, "delay-150")} />
									<StepDrawing />
								</span>
							</TileStart>
						</div>
					</div>
				)}
			</DialogContent>
		</Dialog>
	);
}

// A step of the drawings: its icon and a line of text.
function StepDrawing() {
	return (
		<span className={NODE}>
			<span className="size-2 shrink-0 rounded-[2px] bg-foreground/15" />
			<span className="h-1 w-6 rounded-full bg-foreground/15" />
		</span>
	);
}

function OptionTemplate({ template, autoFocus, isStarting, isDimmed, isDisabled, onPick }) {
	const Icon = TEMPLATE_ICONS[template.id];

	return (
		<button
			type="button"
			autoFocus={autoFocus}
			disabled={isDisabled}
			aria-busy={isStarting || undefined}
			onClick={onPick}
			className={cn(
				"flex w-full items-center gap-3 rounded-lg p-2 text-left outline-none transition-[background-color,opacity] duration-150 hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset disabled:pointer-events-none",
				isDimmed && "opacity-50"
			)}
		>
			<span className="grid size-10 shrink-0 place-items-center rounded-lg bg-background shadow-border">
				<Icon aria-hidden="true" className="size-4" />
			</span>
			<span className="min-w-0 flex-1">
				<span className="block truncate text-sm font-medium">{template.name}</span>
				<span className="mt-0.5 block text-xs text-pretty text-muted-foreground">{template.description}</span>
			</span>
			{isStarting && <Loader2 aria-hidden="true" className="size-4 shrink-0 animate-spin text-muted-foreground" />}
		</button>
	);
}
