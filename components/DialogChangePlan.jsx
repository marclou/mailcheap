"use client";

import { useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { ArrowUpDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { CHANGE_PLAN_PARAM } from "@/lib/plans";

// The plans of an account that has one (app/(account)/billing), behind Change plan on its plan's card rather than across
// the page. Upgrade links open it (CHANGE_PLAN_PATH), and closing it takes that out of the address, so the next one
// opens it again. children: the plans (components/ListPricing.jsx), rendered on the server.
export default function DialogChangePlan({ note, children }) {
	const pathname = usePathname();
	const searchParams = useSearchParams();
	const [isOpen, setIsOpen] = useState(false);
	const isLinked = searchParams.has(CHANGE_PLAN_PARAM);

	function changeOpen(open) {
		setIsOpen(open);
		if (open || !isLinked) return;
		const params = new URLSearchParams(searchParams);
		params.delete(CHANGE_PLAN_PARAM);
		const query = params.toString();
		window.history.replaceState(null, "", query ? `${pathname}?${query}` : pathname);
	}

	return (
		<Dialog open={isOpen || isLinked} onOpenChange={changeOpen}>
			<DialogTrigger asChild>
				<Button variant="outline">
					<ArrowUpDown data-icon="inline-start" />
					Change plan
				</Button>
			</DialogTrigger>
			<DialogContent className="gap-5 p-4 sm:max-w-4xl sm:p-6">
				<DialogHeader>
					<DialogTitle>Change plan</DialogTitle>
					<DialogDescription>{note}</DialogDescription>
				</DialogHeader>
				{children}
			</DialogContent>
		</Dialog>
	);
}
