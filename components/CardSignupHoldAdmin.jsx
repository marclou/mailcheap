"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Send, Trash2 } from "lucide-react";
import { endSignupHoldAction } from "@/app/admin/actions";
import AvatarContact from "@/components/AvatarContact";
import BadgeStatus from "@/components/BadgeStatus";
import { Button } from "@/components/ui/button";
import { formatCount, formatNumber, formatRelative } from "@/lib/format";
import { PROVIDER_LABELS } from "@/lib/providers";
import { toast } from "@/lib/toast";

// For admins, on a newsletter's admin page: its form signups' welcome and confirmation emails, held after many bounced
// (lib/signup-bounces.js getSignupHoldForAdmin), with the latest addresses that wait. Send them if people typed them,
// delete them if a script did. Held after few of the people its confirmation emails went to confirmed
// (lib/confirmation-rates.js): contacts added through the API stay on its list without the email when not sent.
export default function CardSignupHoldAdmin({ newsletterId, hold, stagger = 6 }) {
	const isConfirmations = hold.reason === "confirmations";
	const isApi = isConfirmations && hold.from !== "form";
	const where = hold.provider ? ` at ${PROVIDER_LABELS[hold.provider] ?? hold.provider}` : "";
	const router = useRouter();
	const [isPending, startTransition] = useTransition();
	const [decision, setDecision] = useState(null);

	function decide(send) {
		const question = isApi
			? `Don't send the ${formatCount(hold.waiting, "signup")} waiting their confirmation email? Form signups among them are deleted.`
			: `Delete the ${formatCount(hold.waiting, "signup")} waiting? Their emails never go out.`;
		if (!send && !window.confirm(question)) return;
		setDecision(send ? "send" : "drop");
		startTransition(async () => {
			const result = await endSignupHoldAction(newsletterId, { send });
			if (result?.error) return void toast.error(result.error);
			toast.success(send ? "Their emails go out" : isApi ? "Their emails won't go out" : `${formatCount(result.deleted, "signup")} deleted`);
			router.refresh();
		});
	}

	return (
		<section style={{ "--stagger": stagger }} className="mt-6 flex flex-col gap-3 animate-enter">
			<div className="flex items-center justify-between gap-3">
				<h2 className="text-sm font-medium text-muted-foreground">Signup emails wait for you</h2>
				<BadgeStatus status="paused" label="Waiting" />
			</div>
			<div className="flex flex-col gap-3 rounded-xl bg-card p-4 text-sm shadow-border">
				<div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
					<p className="min-w-0 text-pretty">
						{isConfirmations
							? `${formatNumber(hold.confirmed)} of the last ${formatNumber(hold.sent)} ${isApi ? "contacts added through the API" : "form signups"}${where} confirmed`
							: `${formatNumber(hold.bounced)} of the last ${formatNumber(hold.sent)} confirmation and welcome emails to form signups bounced`}
						<span className="text-muted-foreground"> · {formatRelative(hold.at)}</span>
						<span className="mt-1 block text-muted-foreground">{formatCount(hold.waiting, "signup")} waiting</span>
					</p>
					<div className="flex shrink-0 flex-wrap gap-2">
						<Button size="sm" variant="outline" onClick={() => decide(false)} disabled={isPending}>
							{isPending && decision === "drop" ? <Loader2 data-icon="inline-start" className="animate-spin" /> : <Trash2 data-icon="inline-start" />}
							{isApi ? "Don't send" : "Delete them"}
						</Button>
						<Button size="sm" onClick={() => decide(true)} disabled={isPending}>
							{isPending && decision === "send" ? <Loader2 data-icon="inline-start" className="animate-spin" /> : <Send data-icon="inline-start" />}
							Send them
						</Button>
					</div>
				</div>
				{hold.latest.length > 0 && (
					<ul className="flex flex-col divide-y divide-border/60 border-t border-border/60">
						{hold.latest.map((signup) => (
							<li key={`${signup.email}-${signup.at}`} className="flex min-w-0 items-center gap-2.5 py-2 first:pt-3 last:pb-0">
								<AvatarContact email={signup.email} gravatarHash={signup.gravatarHash} size={20} />
								<span className="min-w-0 flex-1 truncate">{signup.email}</span>
								<span className="shrink-0 text-xs text-muted-foreground">
									{[signup.source, signup.country, formatRelative(signup.at)].filter(Boolean).join(" · ")}
								</span>
							</li>
						))}
					</ul>
				)}
			</div>
		</section>
	);
}
