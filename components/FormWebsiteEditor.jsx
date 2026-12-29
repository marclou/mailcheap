"use client";

import { useDeferredValue, useId, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { ArrowUpRight, ChevronRight, CircleCheck, House, MailOpen, Moon, Sun, UserRound, X } from "lucide-react";
import { saveNewsletter } from "@/app/(app)/newsletters/actions";
import AvatarUser from "@/components/AvatarUser";
import BarSave from "@/components/BarSave";
import { ListSwatches } from "@/components/CardSettingsSection";
import ImageFavicon from "@/components/ImageFavicon";
import InputSocialLinks from "@/components/InputSocialLinks";
import PreviewWebsite from "@/components/PreviewWebsite";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { getDraftKey, getNewsletterDraft } from "@/lib/newsletter-form";
import { WEBSITE_PATH } from "@/lib/newsletter-sections";
import { MAX_DESCRIPTION_LENGTH } from "@/lib/newsletters";
import { MIN_READERS_SHOWN, READER_TEXT_DEFAULTS, READER_TEXT_LIMITS, READERS_TAG } from "@/lib/reader-texts";
import { resolveTheme } from "@/lib/themes";
import { toast } from "@/lib/toast";
import { useCollapsedSidebar } from "@/lib/use-collapsed-sidebar";
import { cn } from "@/lib/utils";
import { WEBSITE_FIRST_NAME_OPTIONS } from "@/lib/website-signup";

// The website's editor, Website's own mode over the whole page: what readers read on the site, the description, the
// publication's social links, the signup texts and the first name field, beside a live preview of its home page, laid out like Design's
// customizer. A field about signing up shows the form as it turns out in the preview. The default author and the theme
// are a link away, on Sender and Design. address: the site's while it's live. readers and issues: what the site shows
// of them (components/PreviewWebsite.jsx).
export default function FormWebsiteEditor({
	newsletter,
	defaultAuthor = null,
	sharedDomain,
	defaultPostalAddress,
	isCloud,
	address = null,
	readers = 0,
	issues = [],
}) {
	const savedArgs = { newsletter, domains: [], sharedDomain, defaultPostalAddress, isCleanupAlwaysOn: isCloud };
	const [draft, setDraft] = useState(() => getNewsletterDraft(savedArgs));
	const draftKey = getDraftKey(draft, { newsletter, sharedDomain });
	const [savedKey, setSavedKey] = useState(() => getDraftKey(getNewsletterDraft(savedArgs), { newsletter, sharedDomain }));
	const [savedAt, setSavedAt] = useState(null);
	// The social links keep the rows being typed: a discard starts them over.
	const [discardCount, setDiscardCount] = useState(0);
	const [isSaving, startSaving] = useTransition();
	const [view, setView] = useState("home");
	const [pickedMode, setPickedMode] = useState(null);
	const socialsRef = useRef(null);
	const previewRef = useRef(null);
	const descriptionId = useId();
	useCollapsedSidebar();

	const theme = useMemo(() => resolveTheme(newsletter.theme), [newsletter.theme]);
	const isAuto = theme.appearance === "auto";
	const mode = isAuto ? (pickedMode ?? theme.mode) : theme.appearance;
	const socialLinks = useMemo(() => toLinks(draft.socialLinks), [draft.socialLinks]);
	const previewDraft = useDeferredValue(
		useMemo(
			() => ({ description: draft.description, socialLinks, texts: draft.texts, websiteFirstName: draft.websiteFirstName }),
			[draft.description, socialLinks, draft.texts, draft.websiteFirstName]
		)
	);

	function set(key, value) {
		setDraft((current) => ({ ...current, [key]: value }));
	}

	function setText(key, value) {
		setDraft((current) => ({ ...current, texts: { ...current.texts, [key]: value } }));
	}

	// The form readers see as the field being edited changes it, at the top of the preview where it is.
	function show(next) {
		if (next === view) return;
		setView(next);
		const isReduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		previewRef.current?.scrollTo({ top: 0, behavior: isReduced ? "auto" : "smooth" });
	}

	function save(event) {
		event.preventDefault();
		const socials = socialsRef.current?.commitAll?.();
		if (socials?.error) return void toast.error(socials.error);
		const formData = new FormData(event.currentTarget);
		startSaving(async () => {
			const result = await saveNewsletter(null, formData);
			if (result?.error) return void toast.error(result.error);
			setSavedKey(draftKey);
			setSavedAt(result.savedAt);
		});
	}

	function discard() {
		const saved = getNewsletterDraft(savedArgs);
		setDraft(saved);
		setSavedKey(getDraftKey(saved, { newsletter, sharedDomain }));
		setSavedAt(null);
		setDiscardCount((count) => count + 1);
	}

	function textInput(key, label, Control = Input) {
		return (
			<Control
				name={`texts.${key}`}
				value={draft.texts[key]}
				maxLength={READER_TEXT_LIMITS[key]}
				placeholder={READER_TEXT_DEFAULTS[key]}
				aria-label={label}
				rows={Control === Textarea ? 2 : undefined}
				className={Control === Textarea ? "min-h-0 resize-none" : undefined}
				onChange={(event) => setText(key, event.target.value)}
			/>
		);
	}

	// The whole page, like the automation canvas (app/globals.css folds the sidebar for it): from lg the fields and the
	// preview each scroll in their panel under the bar; below it the page scrolls, the preview first.
	return (
		<form onSubmit={save} data-website-editor className="flex flex-col lg:h-[max(34rem,calc(100dvh-var(--plan-bar-height)))]">
			<input type="hidden" name="id" value={newsletter._id} />
			<input type="hidden" name="section" value="website" />
			<header className="sticky top-[calc(var(--plan-bar-height)+3.5rem)] z-20 flex h-16 shrink-0 items-center gap-2 border-b border-border/60 bg-background/80 px-3 backdrop-blur-md md:top-(--plan-bar-height) md:px-5">
				<Button asChild variant="ghost" className="px-2.5">
					<Link href={WEBSITE_PATH}>
						<X />
						Exit
					</Link>
				</Button>
				<span aria-hidden="true" className="h-5 w-px shrink-0 bg-border" />
				<h1 className="truncate px-1.5 text-base font-semibold tracking-tight">Website editor</h1>
				{address && <LinkWebsite address={address} />}
			</header>
			<div className="grid min-h-0 flex-1 animate-enter lg:grid-cols-[22rem_minmax(0,1fr)]">
				<div className="flex flex-col border-border/60 max-lg:border-t lg:min-h-0 lg:border-r">
					<div className="flex flex-col divide-y divide-border/60 px-4 py-5 lg:min-h-0 lg:flex-1 lg:overflow-y-auto lg:overscroll-contain lg:px-5 lg:pb-24 lg:[scrollbar-width:thin]">
						<Group label="Description" htmlFor={descriptionId} onFocus={() => show("home")}>
							<Textarea
								id={descriptionId}
								name="description"
								value={draft.description}
								rows={3}
								maxLength={MAX_DESCRIPTION_LENGTH}
								placeholder="One idea about building things, every Sunday."
								className="resize-none"
								onChange={(event) => set("description", event.target.value)}
							/>
						</Group>
						<Group label="Social links" onFocus={() => show("home")}>
							<InputSocialLinks
								key={discardCount}
								ref={socialsRef}
								name="socialLinks"
								value={socialLinks}
								onChange={(links) => set("socialLinks", links.join("\n"))}
							/>
						</Group>
						<Group label="Subscribe button" onFocus={() => show("home")}>
							{textInput("subscribe", "Subscribe button")}
						</Group>
						<Group label="First name" onFocus={() => show("home")}>
							<div className="flex flex-col gap-2">
								<PickerFirstName value={draft.websiteFirstName} onChange={(value) => set("websiteFirstName", value)} />
								{draft.websiteFirstName === "off" ? (
									<input type="hidden" name="texts.firstName" value={draft.texts.firstName} />
								) : (
									textInput("firstName", "First name field")
								)}
							</div>
						</Group>
						<Group
							label="Reader count"
							hint={`${READERS_TAG} is how many readers you have, shown from ${MIN_READERS_SHOWN}`}
							onFocus={() => show("home")}
						>
							{textInput("join", "Reader count")}
						</Group>
						<Group label="Under the form" onFocus={() => show("home")}>
							{textInput("free", "Under the form")}
						</Group>
						<Group label="After signing up" onFocus={() => show("subscribed")}>
							<div className="flex flex-col gap-2">
								{textInput("subscribed", "Title after signing up")}
								{textInput("subscribedText", "Text after signing up", Textarea)}
							</div>
						</Group>
						<Group
							label="Before they confirm"
							hint={newsletter.requireConfirmation ? null : "Readers see it once signups need confirming"}
							onFocus={() => show("pending")}
						>
							<div className="flex flex-col gap-2">
								{textInput("pending", "Title before they confirm")}
								{textInput("pendingText", "Text before they confirm", Textarea)}
							</div>
						</Group>
						<Group label="Author">
							<LinkRow
								href="/newsletters/sender"
								media={
									defaultAuthor ? (
										<AvatarUser
											name={defaultAuthor.name}
											email={defaultAuthor.email}
											image={defaultAuthor.imageUrl}
											gravatarHash={defaultAuthor.gravatarHash}
											size={32}
										/>
									) : (
										<span className="grid size-8 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground">
											<UserRound className="size-4" aria-hidden="true" />
										</span>
									)
								}
								title={defaultAuthor?.name ?? "Add an author"}
								details="Bio and social links, on Sender"
							/>
						</Group>
						<Group label="Colors and fonts">
							<LinkRow
								href="/newsletters/design"
								media={
									<span className="flex w-8 shrink-0 justify-center">
										<ListSwatches colors={[theme.colors.background, theme.colors.text, theme.colors.accent]} />
									</span>
								}
								title={theme.isCustomized ? `${theme.name} · Customized` : theme.name}
								details="For the website and emails, on Design"
							/>
						</Group>
					</div>
				</div>

				<div className="order-first flex flex-col gap-3 bg-muted/30 p-4 lg:order-none lg:min-h-0 lg:p-6">
					<div className="flex shrink-0 items-center justify-between gap-3">
						<div role="tablist" aria-label="Preview" className="flex w-fit gap-1 rounded-xl bg-muted p-1">
							{VIEWS.map(({ id, label, icon: Icon }) => (
								<button
									key={id}
									type="button"
									role="tab"
									aria-selected={view === id}
									onClick={() => show(id)}
									className={cn(
										"flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-sm font-medium text-muted-foreground transition-[color,background-color,box-shadow,scale] duration-150 ease-out hover:text-foreground active:scale-[0.96]",
										view === id && "bg-background text-foreground shadow-border"
									)}
								>
									<Icon className="size-4" aria-hidden="true" />
									<span className="max-sm:sr-only">{label}</span>
								</button>
							))}
						</div>
						{isAuto && <PickerPreviewMode value={mode} onChange={setPickedMode} />}
					</div>
					<div
						ref={previewRef}
						className="h-[min(62svh,40rem)] overflow-y-auto overscroll-contain rounded-xl bg-background shadow-border lg:h-auto lg:min-h-0 lg:flex-1"
					>
						<PreviewWebsite
							theme={theme}
							mode={mode}
							newsletter={{ name: newsletter.name, imageUrl: newsletter.imageUrl }}
							draft={previewDraft}
							view={view}
							readers={readers}
							issues={issues}
						/>
					</div>
				</div>
			</div>

			{/* From lg its place at the page's end would add to the screen's height: the bar itself is fixed. */}
			<div className="lg:h-0 lg:overflow-hidden">
				<BarSave isDirty={draftKey !== savedKey} isSaving={isSaving} savedAt={savedAt} onDiscard={discard} />
			</div>
		</form>
	);
}

// The site, live: its address opens it.
function LinkWebsite({ address }) {
	const host = new URL(address).host;
	return (
		<Button asChild variant="ghost" className="ml-auto min-w-0">
			<a href={address} target="_blank" rel="noreferrer">
				<ImageFavicon domain={host} />
				<span className="truncate max-sm:sr-only">{host}</span>
				<ArrowUpRight data-icon="inline-end" className="opacity-60" />
			</a>
		</Button>
	);
}

// A group of the panel, named above its fields as on Design (components/FieldsTheme.jsx). htmlFor: the one field it
// names. onFocus: a field in it got the focus.
function Group({ label, htmlFor, hint, onFocus, children }) {
	const id = useId();
	const Name = htmlFor ? "label" : "p";
	return (
		<div role="group" aria-labelledby={id} onFocus={onFocus} className="py-4 first:pt-0 last:pb-0">
			<Name id={id} htmlFor={htmlFor} className="mb-2.5 block text-xs font-medium text-muted-foreground">
				{label}
			</Name>
			{children}
			{hint && <p className="mt-2 text-xs text-pretty text-muted-foreground">{hint}</p>}
		</div>
	);
}

// Another settings page, with what it holds for the website: media, a title and a line under it.
function LinkRow({ href, media, title, details }) {
	return (
		<Link
			href={href}
			className="group -mx-2 flex cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 transition-colors duration-150 hover:bg-muted"
		>
			{media}
			<span className="flex min-w-0 flex-1 flex-col">
				<span className="truncate text-sm font-medium">{title}</span>
				<span className="truncate text-xs text-muted-foreground">{details}</span>
			</span>
			<ChevronRight
				aria-hidden="true"
				className="size-4 shrink-0 text-muted-foreground/60 transition-[translate,color] duration-150 ease-out group-hover:translate-x-0.5 group-hover:text-foreground"
			/>
		</Link>
	);
}

// Whether the website's forms ask for a first name: radio inputs, so the form sends the choice and the arrow keys move it.
function PickerFirstName({ value, onChange }) {
	return (
		<div role="radiogroup" aria-label="Ask for a first name" className="flex gap-1 rounded-xl bg-muted p-1">
			{WEBSITE_FIRST_NAME_OPTIONS.map((option) => (
				<label
					key={option.value}
					className="grid h-8 flex-1 cursor-pointer place-items-center rounded-lg px-3 text-sm font-medium text-muted-foreground transition-[color,background-color,box-shadow,scale] duration-150 ease-out hover:text-foreground active:scale-[0.96] has-checked:bg-background has-checked:text-foreground has-checked:shadow-border has-focus-visible:ring-3 has-focus-visible:ring-ring/50"
				>
					<input
						type="radio"
						name="websiteFirstName"
						value={option.value}
						checked={value === option.value}
						onChange={() => onChange(option.value)}
						className="sr-only"
					/>
					{option.label}
				</label>
			))}
		</div>
	);
}

// Which colors the preview shows, light or dark, as readers on auto get one or the other (components/FormTheme.jsx).
function PickerPreviewMode({ value, onChange }) {
	return (
		<div role="group" aria-label="Preview in" className="flex shrink-0 gap-1 rounded-xl bg-muted p-1">
			{PREVIEW_MODES.map(({ id, label, icon: Icon }) => (
				<button
					key={id}
					type="button"
					aria-label={label}
					aria-pressed={value === id}
					title={`Preview in ${label.toLowerCase()}`}
					onClick={() => onChange(id)}
					className={cn(
						"grid h-8 w-9 cursor-pointer place-items-center rounded-lg text-muted-foreground transition-[color,background-color,box-shadow,scale] duration-150 ease-out hover:text-foreground active:scale-[0.96]",
						value === id && "bg-background text-foreground shadow-border"
					)}
				>
					<Icon className="size-4" aria-hidden="true" />
				</button>
			))}
		</div>
	);
}

// The draft keeps the social links a line each, as the settings form sends them.
function toLinks(value) {
	return value ? value.split(/\n+/).filter(Boolean) : [];
}

const VIEWS = [
	{ id: "home", label: "Home", icon: House },
	{ id: "subscribed", label: "Signed up", icon: CircleCheck },
	{ id: "pending", label: "Confirming", icon: MailOpen },
];
const PREVIEW_MODES = [
	{ id: "light", label: "Light", icon: Sun },
	{ id: "dark", label: "Dark", icon: Moon },
];
