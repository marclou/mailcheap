"use client";

import { useDeferredValue, useEffect, useId, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { Loader2, Trash2 } from "lucide-react";
import { searchTags } from "@/app/(app)/automations/actions";
import { deleteSignupForm, saveSignupFormDesign } from "@/app/(app)/newsletters/actions";
import BarSave from "@/components/BarSave";
import BlockCode from "@/components/BlockCode";
import BlockPrompt from "@/components/BlockPrompt";
import { Segmented } from "@/components/FieldsTheme";
import { Field, Section } from "@/components/FormNewsletter";
import LinkHelp from "@/components/LinkHelp";
import { PickerTagInline } from "@/components/PickerTag";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { cleanTag } from "@/lib/contact-fields";
import { firstNameTag } from "@/lib/merge-tags";
import { FORM_SECTION, getSectionPath } from "@/lib/newsletter-sections";
import {
	SIGNUP_FORM_DEFAULTS,
	SIGNUP_FORM_LIMITS,
	SIGNUP_FORM_TRIGGER_LABELS,
	getAgentPrompt,
	getEmbedCode,
	getSignupFormHeading,
	hasCard,
	isFloatingForm,
	toSignupFormDesign,
} from "@/lib/signup-form";
import { renderFormPage } from "@/lib/signup-form-page";
import { toast } from "@/lib/toast";
import { useIsClient } from "@/lib/use-is-client";
import { usePaywall } from "@/lib/use-paywall";
import { cn } from "@/lib/utils";

// A signup form's page: the form owners paste on their own site (lib/signup-form.js), previewed in its frame as a
// reader sees it, where and when it shows, its text and tag, and the code to paste. Saved with the bar like the other
// settings. form: from getSignupForm, with the switch and the sites every form follows, which the forms list sets.
export default function FormEmbed({ newsletter, form, tags, appUrl }) {
	const tagId = useId();
	const paywall = usePaywall();
	const hasPlan = paywall?.hasPlan ?? true;
	const [saved, setSaved] = useState(() => toDraft(form, newsletter));
	const [draft, setDraft] = useState(saved);
	const [savedAt, setSavedAt] = useState(null);
	const [isSaving, startSaving] = useTransition();
	const input = toSignupFormInput(draft, newsletter);
	const settings = { ...toSignupFormDesign(input), enabled: form.enabled, allowedDomains: form.allowedDomains };
	const code = getEmbedCode({ appUrl, formId: form.id, settings, theme: newsletter.theme, newsletter });
	const prompt = getAgentPrompt({ appUrl, formId: form.id, newsletter, settings, code, isOn: form.enabled, hasPlan });
	const isFloating = isFloatingForm(settings);

	function set(key, value) {
		setDraft((current) => ({ ...current, [key]: value }));
	}

	function save(event) {
		event.preventDefault();
		startSaving(async () => {
			const result = await saveSignupFormDesign(newsletter._id, form.id, input);
			if (result?.error) return void toast.error(result.error);
			const next = toDraft(result.form, newsletter);
			setSaved(next);
			setDraft(next);
			setSavedAt(Date.now());
		});
	}

	function discard() {
		setDraft(saved);
		setSavedAt(null);
	}

	return (
		<form onSubmit={save} className="flex flex-col gap-4">
			{!form.enabled && (
				<p className="rounded-xl bg-muted/60 px-4 py-3 text-sm text-pretty text-muted-foreground animate-enter">
					Your forms are off.{" "}
					<Link
						href={getSectionPath(FORM_SECTION.id)}
						className="font-medium text-foreground underline decoration-foreground/30 underline-offset-4 transition-colors duration-150 hover:decoration-foreground"
					>
						Turn them on
					</Link>{" "}
					to take signups.
				</p>
			)}
			<Section title="Form" stagger={1}>
				<Field label="Name">
					<Input
						value={draft.name}
						maxLength={SIGNUP_FORM_LIMITS.name}
						placeholder={form.isMain ? SIGNUP_FORM_DEFAULTS.name : "Blog popup"}
						onChange={(event) => set("name", event.target.value)}
					/>
				</Field>
				<Field label="Shows" as="div">
					<span className="flex sm:pt-0.5">
						<Segmented size="sm" label="Shows" value={draft.display} options={DISPLAY_OPTIONS} onChange={(display) => set("display", display)} />
					</span>
				</Field>
				{isFloating ? (
					<Field label="Opens" as="div">
						<span className="flex sm:pt-0.5">
							<Segmented size="sm" label="Opens" value={draft.trigger} options={TRIGGER_OPTIONS} onChange={(trigger) => set("trigger", trigger)} />
						</span>
					</Field>
				) : (
					<Field label="Layout" as="div">
						<span className="flex sm:pt-0.5">
							<Segmented size="sm" label="Layout" value={draft.layout} options={LAYOUT_OPTIONS} onChange={(layout) => set("layout", layout)} />
						</span>
					</Field>
				)}
				<Field label="Tag" htmlFor={tagId}>
					<PickerTagInline
						id={tagId}
						value={draft.tag}
						onChange={(tag) => set("tag", tag)}
						inputValue={draft.tagText}
						onInputChange={(text) => set("tagText", text)}
						tags={tags}
						onSearch={(search) => searchTags(newsletter._id, search)}
						placeholder="Optional"
					/>
				</Field>
			</Section>
			<Section title="Preview" stagger={2}>
				<PreviewSignupForm newsletter={newsletter} settings={settings} />
				{hasCard(settings) && (
					<>
						<Field label="Headline" hint={draft.headline ? null : "Empty: no headline."}>
							<Input
								value={draft.headline}
								maxLength={SIGNUP_FORM_LIMITS.headline}
								placeholder={newsletter.name}
								onChange={(event) => set("headline", event.target.value)}
							/>
						</Field>
						<Field label="Text" hint={draft.subheadline ? null : "Under the headline. Empty: none."}>
							<Textarea
								value={draft.subheadline}
								rows={2}
								maxLength={SIGNUP_FORM_LIMITS.subheadline}
								placeholder="Optional"
								className="min-h-0 resize-none"
								onChange={(event) => set("subheadline", event.target.value)}
							/>
						</Field>
					</>
				)}
				<Field
					label="First name"
					as="div"
					hint={
						<>
							Saved as their first name, which{" "}
							<code className="rounded bg-muted px-1 py-0.5 font-mono text-foreground">{firstNameTag()}</code> prints in your
							emails. <LinkHelp article="writing" section="first-name" />
						</>
					}
				>
					<label className="flex items-center gap-3 text-sm text-muted-foreground sm:pt-2">
						<Switch checked={draft.askFirstName} onCheckedChange={(isChecked) => set("askFirstName", isChecked)} />
						Ask for it above the email, optional for readers
					</label>
				</Field>
				<Field label="Button">
					<Input
						value={draft.buttonText}
						maxLength={SIGNUP_FORM_LIMITS.buttonText}
						placeholder={SIGNUP_FORM_DEFAULTS.buttonText}
						onChange={(event) => set("buttonText", event.target.value)}
					/>
				</Field>
				<Field label="Placeholder">
					<Input
						value={draft.placeholder}
						maxLength={SIGNUP_FORM_LIMITS.placeholder}
						placeholder={SIGNUP_FORM_DEFAULTS.placeholder}
						onChange={(event) => set("placeholder", event.target.value)}
					/>
				</Field>
			</Section>
			<Section title="Code to paste" stagger={3}>
				<CodeSignupForm code={code} prompt={prompt} isFloating={isFloating} />
			</Section>
			{!form.isMain && (
				<div style={{ "--stagger": 4 }} className="flex justify-end animate-enter">
					<DialogDeleteSignupForm newsletterId={newsletter._id} form={form} />
				</div>
			)}
			<BarSave
				isDirty={JSON.stringify(input) !== JSON.stringify(toSignupFormInput(saved, newsletter))}
				isSaving={isSaving}
				savedAt={savedAt}
				onDiscard={discard}
			/>
		</form>
	);
}

function DialogDeleteSignupForm({ newsletterId, form }) {
	const [isOpen, setIsOpen] = useState(false);
	const [isDeleting, startDeleting] = useTransition();

	function remove() {
		startDeleting(async () => {
			const result = await deleteSignupForm(newsletterId, form.id);
			if (result?.error) toast.error(result.error);
		});
	}

	return (
		<Dialog open={isOpen} onOpenChange={setIsOpen}>
			<DialogTrigger asChild>
				<Button type="button" variant="ghost" size="sm" className="text-muted-foreground hover:text-destructive">
					<Trash2 />
					Delete form
				</Button>
			</DialogTrigger>
			<DialogContent className="sm:max-w-sm">
				<DialogHeader>
					<DialogTitle>Delete {form.name}?</DialogTitle>
					<DialogDescription>Where its code is pasted, it says signups are closed. Contacts who signed up with it stay.</DialogDescription>
				</DialogHeader>
				<DialogFooter>
					<DialogClose asChild>
						<Button variant="outline">Cancel</Button>
					</DialogClose>
					<Button variant="destructive" onClick={remove} disabled={isDeleting} className="min-w-20">
						{isDeleting ? <Loader2 className="animate-spin" /> : "Delete"}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

// The form as its frame draws it (lib/signup-form-page.js), on a canvas that stands for the owner's site: where it sits,
// or over a page, as a popup or in its corner. Submitting shows what a reader sees next, without signing anyone up. The
// frame reports its height as it does on a site.
function PreviewSignupForm({ newsletter, settings }) {
	const frameRef = useRef(null);
	// The frame only gets its document in the browser: rendered on the server, it would load and report its height
	// before the page could listen.
	const isClient = useIsClient();
	const [height, setHeight] = useState(52);
	const settingsKey = useDeferredValue(JSON.stringify(settings));
	const html = useMemo(
		() => renderFormPage({ newsletter, settings: JSON.parse(settingsKey), endpoint: "#", isPreview: true }),
		[newsletter, settingsKey]
	);
	const { display } = settings;

	useEffect(() => {
		function onMessage(event) {
			if (event.source !== frameRef.current?.contentWindow || event.data?.type !== "mailcheap:height") return;
			if (event.data.height > 0) setHeight(Math.ceil(event.data.height));
		}
		window.addEventListener("message", onMessage);
		return () => window.removeEventListener("message", onMessage);
	}, []);

	return (
		<div
			className={cn(
				"relative overflow-hidden bg-muted/40 bg-[radial-gradient(var(--color-border)_1px,transparent_1px)] bg-size-[16px_16px] px-4",
				display === "inline" ? "py-10" : display === "popup" ? "py-14" : "flex min-h-72 items-end justify-end pt-24 pb-4"
			)}
		>
			{display !== "inline" && <PreviewPage isDimmed={display === "popup"} />}
			<iframe
				ref={frameRef}
				title="Signup form preview"
				srcDoc={isClient ? html : undefined}
				sandbox="allow-scripts allow-forms"
				style={{ height }}
				className={cn(
					"relative block w-full border-0 bg-transparent scheme-light-dark transition-[height] duration-200 ease-out",
					display === "slide-in" ? "max-w-[380px]" : display === "popup" ? "mx-auto max-w-[440px]" : "mx-auto max-w-[480px]"
				)}
			/>
		</div>
	);
}

// The site under a popup or slide-in: a few lines of text, dimmed behind a popup.
function PreviewPage({ isDimmed }) {
	return (
		<div aria-hidden="true" className="absolute inset-0 flex flex-col gap-3 p-6">
			<span className="h-3 w-28 rounded-full bg-foreground/10" />
			<span className="mt-3 h-5 w-2/3 rounded-md bg-foreground/10" />
			<span className="h-2.5 w-full rounded-full bg-foreground/[0.07]" />
			<span className="h-2.5 w-11/12 rounded-full bg-foreground/[0.07]" />
			<span className="h-2.5 w-4/5 rounded-full bg-foreground/[0.07]" />
			<span className="h-2.5 w-full rounded-full bg-foreground/[0.07]" />
			<span className="h-2.5 w-3/5 rounded-full bg-foreground/[0.07]" />
			{isDimmed && <span className="absolute inset-0 bg-zinc-950/40" />}
		</div>
	);
}

// The prompt comes first: people build their sites with AI agents, which pick the code that fits. Where to paste it is for
// the codes, as the agent knows where the form goes.
function CodeSignupForm({ code, prompt, isFloating }) {
	const [tab, setTab] = useState("agent");

	return (
		<Tabs value={tab} onValueChange={setTab} className="gap-3 p-4">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<TabsList>
					<TabsTrigger value="agent" className="px-3">
						AI agent
					</TabsTrigger>
					<TabsTrigger value="script" className="px-3">
						Script
					</TabsTrigger>
					<TabsTrigger value="html" className="px-3">
						HTML
					</TabsTrigger>
				</TabsList>
				{tab !== "agent" && (
					<LinkHelp article="website" section="form-on-your-site" className="text-xs">
						Where to paste it
					</LinkHelp>
				)}
			</div>
			<TabsContent value="agent" className="flex flex-col gap-2">
				<BlockPrompt prompt={prompt} />
				<p className="text-xs text-pretty text-muted-foreground">
					For the AI agent that builds your site, like Cursor, Claude Code, Codex or Lovable: it picks the code that fits your site,
					adds the form, then tells you what&apos;s left to do here.
				</p>
			</TabsContent>
			<TabsContent value="script" className="flex flex-col gap-2">
				<BlockCode title="Script" code={code.script} hasCopyLabel />
				<p className="text-xs text-pretty text-muted-foreground">
					{isFloating
						? "Paste it once on each page it should open on, like in your site's footer. Changes you save here reach your site on their own."
						: "Your theme, and the thank-you shows in place. Changes you save here reach your site on their own."}
				</p>
			</TabsContent>
			<TabsContent value="html" className="flex flex-col gap-2">
				{code.html ? (
					<>
						<BlockCode title="HTML" code={code.html} hasCopyLabel />
						<p className="text-xs text-pretty text-muted-foreground">
							Works without JavaScript and takes your site&apos;s font. Copy it again after changing the form&apos;s text or layout.
						</p>
					</>
				) : (
					<p className="rounded-lg bg-muted/60 px-3 py-2.5 text-xs text-pretty text-muted-foreground">
						{isFloating
							? "Popups and slide-ins open with the script. Use the script."
							: "Off while your sites are listed: a plain form can't prove which site it's on. Use the script."}
					</p>
				)}
			</TabsContent>
		</Tabs>
	);
}

// The headline's fields start from what the card shows, so the newsletter's name and description are there to edit.
function toDraft(form, newsletter) {
	const settings = toSignupFormDesign(form);
	return { ...settings, ...getSignupFormHeading(settings, newsletter), tag: settings.tag ?? "", tagText: "" };
}

// Left as the newsletter's name or description, the headline keeps following them, through a rename too.
export function toSignupFormInput(draft, newsletter) {
	const headline = draft.headline.trim();
	const subheadline = draft.subheadline.trim();
	return {
		name: draft.name.trim(),
		display: draft.display,
		trigger: draft.trigger,
		layout: draft.layout,
		headline: headline === newsletter.name ? null : headline,
		subheadline: subheadline === (newsletter.description ?? "") ? null : subheadline,
		askFirstName: draft.askFirstName,
		buttonText: draft.buttonText.trim(),
		placeholder: draft.placeholder.trim(),
		tag: cleanTag(draft.tag || draft.tagText),
	};
}

const DISPLAY_OPTIONS = [
	{ value: "inline", label: "Inline", content: "Inline" },
	{ value: "popup", label: "Popup", content: "Popup" },
	{ value: "slide-in", label: "Slide-in", content: "Slide-in" },
];
const TRIGGER_OPTIONS = Object.entries(SIGNUP_FORM_TRIGGER_LABELS).map(([value, label]) => ({ value, label, content: label }));
const LAYOUT_OPTIONS = [
	{ value: "inline", label: "Plain", content: "Plain" },
	{ value: "card", label: "Card", content: "Card" },
];
