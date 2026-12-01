"use client";

import { useState } from "react";
import { NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer } from "@tiptap/react";
import { Check, ChevronDown, Ungroup } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { BOX_COLORS, BOX_COLOR_LABELS, readBoxColor } from "@/lib/callouts";
import { Callout } from "@/lib/editor-callout";
import { getThemeVariables, resolveTheme } from "@/lib/themes";
import { cn } from "@/lib/utils";

// What a box in the theme's color takes from the newsletter's theme (app/globals.css), as buttons do.
const THEME_VARIABLES = ["--primary", "--primary-foreground"];

// A box (lib/callouts.js) with its color on a pill in its corner, shown while it's pointed at or its color is picked.
export default function BlockCallout({ node, updateAttributes, editor, getPos, extension }) {
	const [isOpen, setIsOpen] = useState(false);
	const color = readBoxColor(node.attrs.color);
	const style = getThemeStyle(extension.options.newsletter);

	function pick(next) {
		updateAttributes({ color: next === "gray" ? null : next });
	}

	// The box's blocks back in the issue.
	function remove() {
		const pos = getPos();
		if (typeof pos !== "number") return;
		setIsOpen(false);
		editor
			.chain()
			.focus()
			.command(({ tr }) => Boolean(tr.replaceWith(pos, pos + node.nodeSize, node.content)))
			.run();
	}

	return (
		<NodeViewWrapper data-callout="" data-color={color === "gray" ? undefined : color} style={style} className="group/box relative">
			<div contentEditable={false} className="absolute -top-3.5 right-3 z-10">
				<Popover open={isOpen} onOpenChange={setIsOpen}>
					<PopoverTrigger asChild>
						<button
							type="button"
							aria-label={`Box color: ${BOX_COLOR_LABELS[color]}`}
							className={cn(
								"flex h-7 items-center gap-1.5 rounded-full bg-popover pr-2 pl-1.5 text-xs font-medium text-popover-foreground shadow-float outline-none transition-[opacity,scale] duration-150 ease-out focus-visible:opacity-100 focus-visible:ring-3 focus-visible:ring-ring/50 active:scale-[0.97] data-[state=open]:opacity-100",
								"opacity-0 group-hover/box:opacity-100 [@media(pointer:coarse)]:opacity-100"
							)}
						>
							<span data-box-swatch={color} aria-hidden="true" className="size-4 rounded-full bg-(--box-background) shadow-border" />
							{BOX_COLOR_LABELS[color]}
							<ChevronDown aria-hidden="true" className="size-3.5 text-muted-foreground" />
						</button>
					</PopoverTrigger>
					<PopoverContent
						align="end"
						className="w-72 p-0"
						style={style}
						onCloseAutoFocus={(event) => {
							event.preventDefault();
							editor.commands.focus();
						}}
					>
						<div className="flex flex-col gap-2 p-3">
							<p className="text-sm font-medium">Box color</p>
							<div role="radiogroup" aria-label="Box color" className="grid grid-cols-6 gap-1">
								{BOX_COLORS.map((item) => (
									<button
										key={item}
										type="button"
										role="radio"
										aria-checked={color === item}
										onClick={() => pick(item)}
										className="group/swatch flex flex-col items-center gap-1 rounded-lg py-1 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
									>
										<span
											data-box-swatch={item}
											className={cn(
												"grid size-7 place-items-center rounded-full bg-(--box-background) shadow-border transition-[scale,box-shadow] duration-150 ease-out group-hover/swatch:scale-110 group-active/swatch:scale-95",
												color === item && "ring-2 ring-foreground ring-offset-2 ring-offset-popover"
											)}
										>
											{color === item && <Check aria-hidden="true" className={cn("size-3.5", item === "theme" ? "text-(--primary-foreground)" : "text-foreground")} />}
										</span>
										<span className="text-[0.6875rem] text-muted-foreground">{BOX_COLOR_LABELS[item]}</span>
									</button>
								))}
							</div>
						</div>
						<div className="flex flex-col border-t p-1">
							<button
								type="button"
								onClick={remove}
								className="flex h-8 items-center gap-2 rounded-lg px-2 text-left text-sm outline-none transition-colors duration-150 hover:bg-muted focus-visible:bg-muted"
							>
								<Ungroup aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
								Remove the box, keep its content
							</button>
						</div>
					</PopoverContent>
				</Popover>
			</div>
			<NodeViewContent />
		</NodeViewWrapper>
	);
}

function getThemeStyle(newsletter) {
	const variables = getThemeVariables(resolveTheme(newsletter?.theme));
	return Object.fromEntries(THEME_VARIABLES.filter((name) => variables[name]).map((name) => [name, variables[name]]));
}

// newsletter: whose theme color the box shows.
export const CalloutBlock = Callout.extend({
	addOptions() {
		return { newsletter: null };
	},

	addNodeView() {
		return ReactNodeViewRenderer(BlockCallout);
	},
});
