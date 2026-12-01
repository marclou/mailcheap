"use client";

import { useActionState, useState } from "react";
import { Loader2 } from "lucide-react";
import { answerConsentRequest } from "@/app/oauth/consent/actions";
import AvatarNewsletter from "@/components/AvatarNewsletter";
import { Button } from "@/components/ui/button";
import { OWN_ACCOUNT_CHOICE } from "@/lib/oauth-rules";

// choices: for someone on a newsletter's team, where the app works, { value, name, detail, note, newsletter }: their
// own account, then each newsletter shared with them, whose note says what their role there allows. ownNote: what only
// their own account needs, like a plan.
export default function FormConsent({ oauthQuery, choices = [], defaultChoice = OWN_ACCOUNT_CHOICE, ownNote = null }) {
	const [state, action, isPending] = useActionState(answerConsentRequest, null);
	const [decision, setDecision] = useState(null);
	const [choice, setChoice] = useState(defaultChoice);
	const note = choices.find(({ value }) => value === choice)?.note;

	return (
		<form action={action} className="flex flex-col gap-3">
			<input type="hidden" name="oauth_query" value={oauthQuery} />
			{choices.length > 0 && (
				<fieldset className="mb-1 grid gap-2">
					<legend className="mb-2 text-sm font-medium">Works on</legend>
					{choices.map(({ value, name, detail, newsletter }) => (
						<label
							key={value}
							className="flex items-center gap-3 rounded-lg p-3 shadow-border transition-[box-shadow,background-color] duration-150 hover:shadow-border-hover has-checked:bg-muted/60 has-checked:shadow-border-hover"
						>
							<input
								type="radio"
								name="newsletter"
								value={value}
								checked={choice === value}
								onChange={() => setChoice(value)}
								className="size-4 shrink-0 accent-foreground"
							/>
							<AvatarNewsletter newsletter={newsletter ?? { name }} size={24} />
							<span className="flex min-w-0 flex-col">
								<span className="truncate text-sm font-medium">{name}</span>
								<span className="text-xs text-muted-foreground">{detail}</span>
							</span>
						</label>
					))}
				</fieldset>
			)}
			{choice === OWN_ACCOUNT_CHOICE && ownNote}
			{note && <p className="text-center text-sm text-pretty text-muted-foreground">{note}</p>}
			{state?.error && (
				<p role="alert" className="text-center text-sm text-pretty text-destructive">
					{state.error}
				</p>
			)}
			<div className="grid grid-cols-2 gap-2">
				<Button type="submit" name="decision" value="deny" variant="outline" size="lg" disabled={isPending} onClick={() => setDecision("deny")}>
					{isPending && decision === "deny" ? <Loader2 className="animate-spin" /> : "Cancel"}
				</Button>
				<Button type="submit" name="decision" value="allow" size="lg" disabled={isPending} onClick={() => setDecision("allow")}>
					{isPending && decision === "allow" ? <Loader2 className="animate-spin" /> : "Allow"}
				</Button>
			</div>
		</form>
	);
}
