"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Plus } from "lucide-react";
import { addToAutomation } from "@/app/(app)/automations/actions";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { toast } from "@/lib/toast";

// On a contact's page: into one of the newsletter's live automations that start when someone is added to them.
// automations: [{ id, name }], the ones they've never been in.
export default function MenuAddToAutomation({ contactId, automations }) {
	const router = useRouter();
	const [isAdding, startAdding] = useTransition();

	function add({ id, name }) {
		startAdding(async () => {
			const result = await addToAutomation(id, contactId);
			if (result?.error) return void toast.error(result.error);
			if (!result.added) return void toast.error("They can't be added to it", { description: "Its segment leaves them out." });
			toast.success(`Added to ${name}`, { description: "They get its first email at its time." });
			router.refresh();
		});
	}

	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button variant="ghost" size="sm" disabled={isAdding} className="-mr-2 text-muted-foreground">
					{isAdding ? <Loader2 className="animate-spin" /> : <Plus />}
					Add
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="w-60">
				<DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Add them to</DropdownMenuLabel>
				{automations.map((automation) => (
					<DropdownMenuItem key={automation.id} onSelect={() => add(automation)}>
						<span className="truncate">{automation.name}</span>
					</DropdownMenuItem>
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
