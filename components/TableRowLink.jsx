"use client";

import { useRouter } from "next/navigation";
import { TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";

// What keeps its own click inside a row: its links, buttons, boxes and fields.
const INTERACTIVE = "a, button, input, label, select, textarea, [role='checkbox'], [role='menuitem']";

// A table row that opens href wherever it's clicked, as its own link in it does for the keyboard and screen readers. Not a
// link stretched over the row: Safari doesn't make a positioned <tr> its containing block (WebKit bug 291407), so the
// last row's would cover the whole table and catch every click. A modifier key or the middle button opens a new tab, and
// a click that ends a text selection selects.
export default function TableRowLink({ href, className, ...props }) {
	const router = useRouter();

	function open(event) {
		// A menu the row opens sits elsewhere in the page, though its clicks reach the row.
		if (!event.currentTarget.contains(event.target) || event.target.closest(INTERACTIVE)) return;
		if (window.getSelection()?.type === "Range") return;
		if (event.metaKey || event.ctrlKey || event.shiftKey || event.button === 1) window.open(href, "_blank", "noopener");
		else router.push(href);
	}

	return (
		<TableRow
			className={cn("cursor-pointer", className)}
			onClick={open}
			onAuxClick={(event) => event.button === 1 && open(event)}
			{...props}
		/>
	);
}
