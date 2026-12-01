"use client";

import { useFormStatus } from "react-dom";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

// Once a plan is canceled, the reason its owner skipped, in one tap (app/(account)/billing/cancel). Like ButtonSubmit,
// its buttons wait for the answer, and the one tapped shows it's on its way.
export default function FormCancelReason({ reasons, action }) {
	return (
		<form action={action} style={{ "--stagger": 3 }} className="mt-10 flex flex-col gap-3 animate-enter">
			<h2 className="text-sm font-medium">One tap: what made you leave?</h2>
			<div className="flex flex-wrap gap-2">
				{reasons.map(({ id, label }) => (
					<ButtonReason key={id} id={id}>
						{label}
					</ButtonReason>
				))}
			</div>
		</form>
	);
}

function ButtonReason({ id, children }) {
	const { pending, data } = useFormStatus();
	const isSending = pending && data?.get("reason") === id;
	return (
		<button
			type="submit"
			name="reason"
			value={id}
			disabled={pending}
			aria-busy={isSending}
			className={cn(
				"relative rounded-full border border-border bg-card px-3.5 py-1.5 text-sm transition-[background-color,opacity] duration-150 outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none",
				pending && !isSending && "opacity-50"
			)}
		>
			<span className={cn(isSending && "opacity-0")}>{children}</span>
			{isSending && <Loader2 aria-hidden className="absolute inset-0 m-auto size-4 animate-spin" />}
		</button>
	);
}
