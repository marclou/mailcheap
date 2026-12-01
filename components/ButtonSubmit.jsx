"use client";

import { useFormStatus } from "react-dom";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

// A form's submit button that can't be pressed again before its action answers: Next.js runs server actions one after
// another, so every tap meanwhile would run it once more. Its label keeps its place under the spinner.
export default function ButtonSubmit({ children, variant, size }) {
	const { pending } = useFormStatus();
	return (
		<Button type="submit" variant={variant} size={size} disabled={pending} aria-busy={pending} className="relative">
			<span className={cn("inline-flex items-center gap-[inherit]", pending && "opacity-0")}>{children}</span>
			{pending && <Loader2 aria-hidden className="absolute inset-0 m-auto animate-spin" />}
		</Button>
	);
}
