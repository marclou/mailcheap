"use client";

import { useTransition } from "react";
import { Loader2 } from "lucide-react";
import { setCampaignInternalName } from "@/app/(app)/campaigns/actions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { MAX_INTERNAL_NAME_LENGTH } from "@/lib/campaign-name";
import { toast } from "@/lib/toast";

export default function DialogCampaignName({ id, internalName = "", isOpen, onOpenChange, onCloseAutoFocus }) {
	const [isSaving, startSaving] = useTransition();

	function save(event) {
		event.preventDefault();
		const name = new FormData(event.currentTarget).get("internalName").trim();
		if (name === internalName) return onOpenChange(false);
		startSaving(async () => {
			const result = await setCampaignInternalName(id, name);
			if (result?.error) return void toast.error(result.error);
			onOpenChange(false);
			toast.success(name ? "Internal name saved" : "Internal name removed");
		});
	}

	return (
		<Dialog open={isOpen} onOpenChange={(open) => !isSaving && onOpenChange(open)}>
			<DialogContent aria-describedby={undefined} onCloseAutoFocus={onCloseAutoFocus}>
				<form onSubmit={save} className="flex flex-col gap-4">
					<DialogHeader>
						<DialogTitle>Set internal name</DialogTitle>
					</DialogHeader>
					<Input
						name="internalName"
						aria-label="Internal name"
						placeholder="Use the subject"
						defaultValue={internalName}
						maxLength={MAX_INTERNAL_NAME_LENGTH}
						autoComplete="off"
						disabled={isSaving}
						autoFocus
					/>
					<DialogFooter>
						<DialogClose asChild>
							<Button type="button" variant="outline" disabled={isSaving}>Cancel</Button>
						</DialogClose>
						<Button type="submit" disabled={isSaving} className="min-w-20">
							{isSaving ? <Loader2 className="animate-spin" /> : "Save"}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
