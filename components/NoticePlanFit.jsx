import { cn } from "@/lib/utils";

// Under the plan picker when the list is over the plan being looked at. note: getPlanFitNote. supportChatPath: where
// Chat with us goes, passed down from a server component (the site extensions can't reach the browser).
export default function NoticePlanFit({ note, supportChatPath = null, className }) {
	if (!note) return null;

	return (
		<p role="status" className={cn("rounded-xl bg-amber-500/10 px-4 py-3 text-sm text-pretty animate-enter", className)}>
			{note.text}
			{note.exceedsAll && supportChatPath && (
				<>
					{" "}
					<a href={supportChatPath} className="cursor-pointer font-medium text-foreground underline underline-offset-4">
						Chat with us
					</a>
					.
				</>
			)}
		</p>
	);
}
