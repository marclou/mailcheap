import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

// One of the ways a New dialog starts something (DialogNewCampaign, DialogNewAutomation): a drawing of it, then its title.
// children: the drawing, which can move on the tile's hover (group-hover).
export default function TileStart({ title, autoFocus = false, isStarting = false, isDimmed = false, isDisabled, onPick, children }) {
	return (
		<button
			type="button"
			autoFocus={autoFocus}
			disabled={isDisabled}
			aria-busy={isStarting || undefined}
			onClick={onPick}
			className={cn(
				"group flex flex-col gap-2.5 rounded-xl p-1.5 pb-3 outline-none shadow-border transition-[box-shadow,scale,opacity] duration-150 ease-out hover:shadow-border-hover focus-visible:ring-3 focus-visible:ring-ring/50 active:scale-[0.98] disabled:pointer-events-none",
				isDimmed && "opacity-50"
			)}
		>
			<span aria-hidden="true" className="grid aspect-[4/3] place-items-center rounded-md bg-muted/60">
				{children}
			</span>
			<span className="flex items-center justify-center gap-1.5 text-sm font-medium">
				{title}
				{isStarting && <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />}
			</span>
		</button>
	);
}
