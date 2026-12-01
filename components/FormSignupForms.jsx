"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { AppWindow, ChevronDown, ChevronRight, Loader2, PictureInPicture2, Plus, RectangleHorizontal } from "lucide-react";
import { createSignupForm, saveSignupForm } from "@/app/(app)/newsletters/actions";
import BarSave from "@/components/BarSave";
import { Field, Section } from "@/components/FormNewsletter";
import { Button } from "@/components/ui/button";
import InputSites from "@/components/InputSites";
import { Switch } from "@/components/ui/switch";
import { formatCount } from "@/lib/format";
import { getSectionPath } from "@/lib/newsletter-sections";
import { SIGNUP_FORM_LIMITS, getSignupFormDescription } from "@/lib/signup-form";
import { toast } from "@/lib/toast";
import { usePaywall } from "@/lib/use-paywall";

// Signup forms: the switch and the sites every form of the newsletter follows, saved with the bar, and its forms, each
// opening its own page (FormEmbed). siteSuggestions: the account's own domains, offered as sites.
// hasBotCheck: Vercel BotID runs on this server, which is what stops a script from naming a listed site (lib/bot-check.js).
export default function FormSignupForms({ newsletter, forms, siteSuggestions = [], hasBotCheck = true }) {
	const paywall = usePaywall();
	const hasPlan = paywall?.hasPlan ?? true;
	const [saved, setSaved] = useState(() => toDraft(newsletter.signupForm));
	const [draft, setDraft] = useState(saved);
	const [savedAt, setSavedAt] = useState(null);
	const [siteProblem, setSiteProblem] = useState(null);
	const [isSitesOpen, setIsSitesOpen] = useState(saved.allowedDomains.length > 0);
	const [isSaving, startSaving] = useTransition();

	function set(key, value) {
		setDraft((current) => ({ ...current, [key]: value }));
	}

	function save(event) {
		event.preventDefault();
		startSaving(async () => {
			const result = await saveSignupForm(newsletter._id, draft);
			if (result?.error) return void toast.error(result.error);
			const next = toDraft(result.signupForm);
			setSaved(next);
			setDraft(next);
			setSavedAt(Date.now());
		});
	}

	function discard() {
		setDraft(saved);
		setSavedAt(null);
		setSiteProblem(null);
		setIsSitesOpen(saved.allowedDomains.length > 0);
	}

	return (
		<form onSubmit={save} className="flex flex-col gap-4">
			<Section
				title="Take signups on your site"
				stagger={1}
				action={<Switch checked={draft.enabled} onCheckedChange={(isChecked) => set("enabled", isChecked)} aria-label="Take signups on your site" />}
			>
				<div className="px-4 py-3">
					<p className="text-sm text-pretty text-muted-foreground">
						Paste your forms on your site, blog or link page: whoever signs up there joins {newsletter.name}.{" "}
						<TextSignupPath newsletter={newsletter} />
						{!draft.enabled && " Turn it on, then save, to take signups."}
						{draft.enabled && !hasPlan && (
							<>
								{" "}
								It takes signups once you pick a plan.{" "}
								<button
									type="button"
									onClick={() => paywall.open("website")}
									className="font-medium text-foreground underline decoration-foreground/30 underline-offset-2 transition-colors duration-150 hover:decoration-foreground"
								>
									Pick a plan
								</button>
							</>
						)}
					</p>
				</div>
			</Section>
			<Section title="Forms" stagger={2} action={<ButtonNewForm newsletterId={newsletter._id} isAtLimit={forms.length >= SIGNUP_FORM_LIMITS.forms} />}>
				<ul className="divide-y divide-border/60">
					{forms.map((form) => (
						<li key={form.id}>
							<RowSignupForm form={form} />
						</li>
					))}
				</ul>
			</Section>
			<Section stagger={3}>
				{isSitesOpen ? (
					<Field label="Your sites" as="div" hint={siteProblem ?? getSitesHint(draft.allowedDomains, hasBotCheck)} isWarning={Boolean(siteProblem)}>
						<InputSites
							value={draft.allowedDomains}
							onChange={(allowedDomains) => set("allowedDomains", allowedDomains)}
							suggestions={siteSuggestions}
							max={SIGNUP_FORM_LIMITS.domains}
							onProblem={setSiteProblem}
						/>
					</Field>
				) : (
					<button
						type="button"
						onClick={() => setIsSitesOpen(true)}
						aria-expanded="false"
						className="flex h-12 w-full items-center justify-between gap-3 rounded-xl px-4 text-sm outline-none transition-colors duration-150 hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring/50"
					>
						<span className="font-medium">Your sites</span>
						<span className="flex items-center gap-1 text-muted-foreground">
							Any site
							<ChevronDown className="size-4" aria-hidden="true" />
						</span>
					</button>
				)}
			</Section>
			<BarSave
				isDirty={JSON.stringify(draft) !== JSON.stringify(saved)}
				isSaving={isSaving}
				savedAt={savedAt}
				onDiscard={discard}
			/>
		</form>
	);
}

function RowSignupForm({ form }) {
	return (
		<Link
			href={`${getSectionPath("form")}/${form.id}`}
			className="group flex items-center gap-3 px-4 py-3 outline-none transition-colors duration-150 hover:bg-muted/40 focus-visible:bg-muted/40"
		>
			<DisplayIcon display={form.display} />
			<span className="flex min-w-0 flex-1 flex-col gap-0.5">
				<span className="truncate text-sm font-medium">{form.name}</span>
				<span className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
					<span className="truncate">{getSignupFormDescription(form)}</span>
					{form.tag && (
						<span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-xs leading-none font-medium text-foreground/75">{form.tag}</span>
					)}
				</span>
			</span>
			<span className="shrink-0 text-sm text-muted-foreground tabular-nums">{formatCount(form.signups, "signup")}</span>
			<ChevronRight
				aria-hidden="true"
				className="size-4 shrink-0 text-muted-foreground/60 transition-[translate,color] duration-150 ease-out group-hover:translate-x-0.5 group-hover:text-foreground"
			/>
		</Link>
	);
}

function DisplayIcon({ display }) {
	const Icon = DISPLAY_ICONS[display] ?? RectangleHorizontal;
	return (
		<span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground transition-colors duration-150 group-hover:text-foreground">
			<Icon className="size-4" />
		</span>
	);
}

function ButtonNewForm({ newsletterId, isAtLimit }) {
	const [isCreating, startCreating] = useTransition();

	function create() {
		startCreating(async () => {
			const result = await createSignupForm(newsletterId);
			if (result?.error) toast.error(result.error);
		});
	}

	return (
		<Button
			type="button"
			variant="outline"
			size="sm"
			onClick={create}
			disabled={isCreating || isAtLimit}
			title={isAtLimit ? `${SIGNUP_FORM_LIMITS.forms} forms at most` : undefined}
		>
			{isCreating ? <Loader2 className="animate-spin" /> : <Plus />}
			New form
		</Button>
	);
}

// What happens after someone signs up there: the newsletter's confirmed opt-in, or its welcome email.
function TextSignupPath({ newsletter }) {
	const text = newsletter.requireConfirmation
		? "They confirm their address first."
		: newsletter.welcome?.enabled
			? "They join at once and get your welcome email."
			: "They join at once.";
	return (
		<>
			{text}{" "}
			<Link
				href={getSectionPath(newsletter.requireConfirmation ? "signups" : "welcome")}
				className="font-medium whitespace-nowrap text-foreground underline decoration-foreground/30 underline-offset-4 transition-colors duration-150 hover:decoration-foreground"
			>
				{newsletter.requireConfirmation ? "Confirm signups" : "Welcome email"}
			</Link>
		</>
	);
}

function toDraft(signupForm) {
	return { enabled: Boolean(signupForm?.enabled), allowedDomains: signupForm?.allowedDomains ?? [] };
}

function getSitesHint(sites, hasBotCheck) {
	if (sites.length === 0) return null;
	return `Your forms only show on ${sites.length === 1 ? "this site and its" : "these sites and their"} subdomains.${hasBotCheck ? "" : SITES_WITHOUT_BOT_CHECK}`;
}

const DISPLAY_ICONS = { inline: RectangleHorizontal, popup: AppWindow, "slide-in": PictureInPicture2 };

// Without BotID, a script can still name a listed site: the frame's policy only binds browsers.
const SITES_WITHOUT_BOT_CHECK =
	" On this server, the list keeps the forms off other sites' pages, but a script can still name one of yours: the signup limits apply, and confirmed opt-in keeps its addresses out of your list.";
