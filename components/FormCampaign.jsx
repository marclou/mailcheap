"use client";

import { useCallback, useDeferredValue, useEffect, useEffectEvent, useMemo, useRef, useState, useTransition } from "react";
import { flushSync } from "react-dom";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
	ArrowRight,
	CalendarClock,
	ChevronLeft,
	CircleAlert,
	Copy,
	Eye,
	FlaskConical,
	Globe,
	Loader2,
	MoreHorizontal,
	Pencil,
	Send,
	Trash2,
	UserRound,
} from "lucide-react";
import {
	addCampaignAuthor,
	countAllSectionReaders,
	countSectionReaders,
	duplicateCampaign,
	loadDraft,
	saveCampaign,
	sendTestCampaign,
	setCampaignAuthor,
	setCampaignPublishTo,
} from "@/app/(app)/campaigns/actions";
import AvatarNewsletter from "@/components/AvatarNewsletter";
import BadgeStatus from "@/components/BadgeStatus";
import CardSettings from "@/components/CardSettings";
import CardTips from "@/components/CardTips";
import DialogCampaignName from "@/components/DialogCampaignName";
import DialogDiscardCampaign from "@/components/DialogDiscardCampaign";
import DialogPreviewEmail from "@/components/DialogPreviewEmail";
import DialogSegment from "@/components/DialogSegment";
import DialogSendTest from "@/components/DialogSendTest";
import EditorRich from "@/components/EditorRich";
import FooterEmail from "@/components/FooterEmail";
import IconField from "@/components/IconField";
import LinkHelpFields from "@/components/LinkHelpFields";
import ListChecks from "@/components/ListChecks";
import NavSteps from "@/components/NavSteps";
import NoticeSendProblems, { ListSendProblems } from "@/components/NoticeSendProblems";
import OverlayCollaborators from "@/components/OverlayCollaborators";
import PanelSend from "@/components/PanelSend";
import PickerAuthor from "@/components/PickerAuthor";
import RowCampaign from "@/components/RowCampaign";
import StackCollaborators from "@/components/StackCollaborators";
import StatusSaved from "@/components/StatusSaved";
import { Button } from "@/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { getAuthorByline } from "@/lib/author-rules";
import { getCampaignName } from "@/lib/campaign-name";
import { getCheckFix, getTipFix } from "@/lib/campaign-steps";
import { toPreviewFrame } from "@/lib/email-preview";
import { formatCount } from "@/lib/format";
import { markdownToHtml } from "@/lib/markdown";
import { fieldTag, firstNameTag } from "@/lib/merge-tags";
import { getContentWarnings, getPresendChecks } from "@/lib/presend-checks";
import { readPublishTo } from "@/lib/publish-to";
import { renderEmail } from "@/lib/render-email";
import { describeSectionGroup, forReader, hasSections, listSectionGroups, withEmailSections } from "@/lib/sections";
import { EXCEPT_SEGMENT_DELETED, SEGMENT_DELETED } from "@/lib/segments";
import { describeTestRecipients } from "@/lib/test-email-rules";
import { toast } from "@/lib/toast";
import { useCollapsedSidebar } from "@/lib/use-collapsed-sidebar";
import { useDraftSync } from "@/lib/use-draft-sync";
import { useMediaQuery } from "@/lib/use-media-query";
import { usePaywall } from "@/lib/use-paywall";
import { usePresence } from "@/lib/use-presence";
import { useSendCampaign } from "@/lib/use-send-campaign";
import { useHasRole } from "@/lib/use-team-role";
import { useAutosave } from "@/lib/use-autosave";
import { cn } from "@/lib/utils";
import { getBodySizeProblem } from "@/lib/validation";

const UPLOADING_MESSAGE = "Wait for images to finish uploading";
const SEND_BY_ADMIN = "Only the newsletter's admins send and schedule issues. Your draft is saved for them in Campaigns.";
const NO_FIELDS = [];
const NO_AUTHORS = [];
const SUBJECT_MAX = 200;
// Below lg, as the step bar's classes.
const COMPACT_SCREEN = "(width < 64rem)";

export default function FormCampaign({
	campaign,
	newsletter,
	audienceCount,
	everyoneCount,
	segments,
	contactFields: savedFields = NO_FIELDS,
	isSegmentDeleted,
	isExceptSegmentDeleted = false,
	senderProblem,
	isSharedSender = false,
	chatPath = null,
	domainNudge = null,
	isSendingEnabled,
	testRecipients,
	sendTimes,
	archiveUrlBase,
	planProblem,
	emailsLeft,
	pace,
	newContacts,
	earlierNewContacts = 0,
	gmailShare = 0,
	tips: storedTips = [],
	otherPictures = [],
	collaboration = null,
	authors: savedAuthors = NO_AUTHORS,
	authorSuggestion = null,
}) {
	const isHtml = campaign.format === "html";
	// The newsletter's authors (components/PickerAuthor.jsx) and the draft's, saved as they're picked.
	const [authors, setAuthors] = useState(savedAuthors);
	const [authorId, setAuthorId] = useState(campaign.authorId ?? null);
	const author = authors.find(({ id }) => id === authorId) ?? null;
	const byline = useMemo(() => getAuthorByline(author, "email"), [author]);
	const authorPicker = {
		authors,
		authorId: author?.id ?? null,
		suggestion: authorSuggestion,
		onPick: (id) => setCampaignAuthor(campaign._id, id),
		onAdd: (values) => addCampaignAuthor(campaign._id, newsletter._id, values),
		onAuthorsChange: setAuthors,
		onAuthorChange: setAuthorId,
	};
	// The account's fields as the page got them, or as the editor left them once one was added or deleted there.
	const [editedFields, setEditedFields] = useState(null);
	const contactFields = editedFields ?? savedFields;
	const [step, setStep] = useState("write");
	const [isNameOpen, setIsNameOpen] = useState(false);
	const [isDiscardOpen, setIsDiscardOpen] = useState(false);
	const [isPreviewOpen, setIsPreviewOpen] = useState(false);
	const format = isHtml ? "html" : "rich";
	const [initialBody] = useState(() =>
		campaign.format === "markdown" ? markdownToHtml(campaign.markdown) : campaign.html
	);
	const [values, setValues] = useState({
		subject: campaign.subject,
		previewText: campaign.previewText,
		body: initialBody,
	});
	const editorRef = useRef(null);
	// The write step's card, beside which the editor's problems show (components/GutterProblems.jsx).
	const writeRef = useRef(null);
	const subjectRef = useRef(null);
	const previewTextRef = useRef(null);
	const fieldRefs = useMemo(() => ({ subject: subjectRef, previewText: previewTextRef }), []);
	const valuesRef = useRef(values);
	useEffect(() => {
		valuesRef.current = values;
	}, [values]);
	// Checked here too: a server action's request stops at 1 MB, before the save could say what's wrong.
	const saveDraft = useCallback(
		(snapshot) => {
			const sizeProblem = getBodySizeProblem(snapshot.body);
			return sizeProblem ? { error: sizeProblem } : saveCampaign(campaign._id, { ...snapshot, format });
		},
		[campaign._id, format]
	);
	const loadSaved = useCallback(() => loadDraft(campaign._id), [campaign._id]);
	// This instant's, with what the editor hasn't passed on yet.
	const readValues = useCallback(
		() => ({
			subject: subjectRef.current?.value ?? valuesRef.current.subject,
			previewText: previewTextRef.current?.value ?? valuesRef.current.previewText,
			body: editorRef.current?.getEditor()?.getHTML() ?? valuesRef.current.body,
		}),
		[]
	);
	// collaboration: on a newsletter whose team someone joined, the draft's revision. Saves then never write over someone
	// else's, and the write step shows who else is on it and where.
	const sync = useDraftSync({
		revision: collaboration?.revision,
		format,
		initialValues: values,
		editorRef,
		save: saveDraft,
		load: loadSaved,
		read: readValues,
		show: setValues,
	});
	const { isDirty, isSaving, savedAt, error, flush, markSaved } = useAutosave(values, sync.save);
	const presence = usePresence({
		campaignId: campaign._id,
		isEnabled: Boolean(collaboration),
		rootRef: writeRef,
		editorRef,
		fieldRefs,
		onRevision: (revision) => {
			if (!isDirty && !isSaving) sync.pull(revision, markSaved);
		},
	});
	// The content check's tips for the draft as it is: the page's, or those a send or a schedule stopped for. A change
	// hides them, and the next send or schedule checks again.
	const [knownTips, setKnownTips] = useState(() => ({ values, list: storedTips }));
	useCollapsedSidebar();
	const [isTestOpen, setIsTestOpen] = useState(false);
	const [isWorking, startWorking] = useTransition();
	const [publishTo, setPublishTo] = useState(() => readPublishTo(campaign));
	const [isChangingPublishTo, startChangingPublishTo] = useTransition();
	const isWebOnly = publishTo === "web";
	const paywall = usePaywall();
	const hasPlan = paywall?.hasPlan ?? true;
	const canSend = useHasRole("admin");
	const deferredValues = useDeferredValue(values);
	// The editor's own pictures: an HTML block's code is text.
	const isUploading = /<img\b[^>]*\ssrc="blob:/.test(values.body);
	const scheduledAt = campaign.status === "scheduled" ? campaign.scheduledAt : null;
	const isCompact = useMediaQuery(COMPACT_SCREEN);
	const rootRef = useRef(null);
	const subjectSelectionRef = useRef(null);
	const authorRef = useRef(null);
	const dialogOpenerRef = useRef(null);
	const scrollsRef = useRef({});

	async function persist() {
		if (await flush()) return true;
		toast.error("Couldn't save the draft");
		return false;
	}

	// The biggest email, every section in, which the checks read; the preview renders each reader's own.
	const rendered = useMemo(
		() =>
			renderEmail({
				format,
				html: format === "rich" ? withEmailSections(deferredValues.body) : deferredValues.body,
				subject: deferredValues.subject,
				previewText: deferredValues.previewText,
				newsletter,
				author: byline,
			}),
		[format, deferredValues, newsletter, byline]
	);
	const previewHtml = useMemo(() => toPreviewFrame(rendered.html), [rendered.html]);
	const sections = useSections({ campaignId: campaign._id, segments });
	const isWithSections = format === "rich" && hasSections(deferredValues.body);
	// The preview's readers for an issue with sections: as one of its contacts, their tags and segments, or as any reader a
	// section names, all called Jane. Only its live segments count: one deleted shows its sections to nobody.
	const sectionPreview = useMemo(() => {
		if (!isWithSections) return null;
		const live = new Set(sections.segments.map(({ id }) => id));
		const groups = listSectionGroups(deferredValues.body).filter(({ kind, value }) => kind === "tag" || live.has(value));
		const segmentIds = groups.filter(({ kind }) => kind === "segment").map(({ value }) => value);
		const toSegments = (group) => Object.fromEntries(segmentIds.map((id) => [id, group?.kind === "segment" && group.value === id]));
		return {
			segmentIds,
			sample: { tags: [], segments: toSegments(null) },
			groups: groups.map((group) => ({
				id: `${group.kind}:${group.value}`,
				isGroup: true,
				name: describeSectionGroup(group, sections.segments),
				tags: group.kind === "tag" ? [group.value] : [],
				segments: toSegments(group),
			})),
			getHtml: (reader) =>
				toPreviewFrame(
					renderEmail({
						format,
						html: forReader(deferredValues.body, reader),
						subject: deferredValues.subject,
						previewText: deferredValues.previewText,
						newsletter,
						author: byline,
					}).html
				),
		};
	}, [isWithSections, sections.segments, deferredValues, format, newsletter, byline]);
	// A long issue takes a few milliseconds to read, so it's read apart from typing.
	const contentWarnings = useMemo(
		() => getContentWarnings({ ...deferredValues, format, contactFields }),
		[deferredValues, format, contactFields]
	);
	const { checks } = getPresendChecks({
		campaign: { ...campaign, ...values, publishTo, authorId: author?.id ?? null },
		newsletter,
		rendered,
		contactFields,
		senderProblem,
		isSharedSender,
		isSendingEnabled,
		planProblem,
		contentWarnings,
		segmentIds: sections.segments.map(({ id }) => id),
	});
	const reviewChecks = checks.map((check) => ({ ...check, fix: getCheckFix(check, { newsletterId: newsletter._id }) }));
	const blocking = [
		...(isUploading ? [{ id: "uploading", message: UPLOADING_MESSAGE }] : []),
		...(isSegmentDeleted && !isWebOnly ? [{ id: "segment", message: SEGMENT_DELETED }] : []),
		...(isExceptSegmentDeleted && !isWebOnly ? [{ id: "except", message: EXCEPT_SEGMENT_DELETED }] : []),
		...reviewChecks.filter(({ isOk, isWarning }) => !isOk && !isWarning),
	];
	const sending = useSendCampaign({
		campaignId: campaign._id,
		audienceCount,
		audienceLimit: campaign.audienceLimit,
		emailsLeft,
		scheduledAt,
		scheduledTimeZone: campaign.timeZone ?? null,
		newsletterTimeZone: newsletter.timeZone ?? null,
		isCleanupEnabled: Boolean(newsletter.cleanup?.enabled),
		sendTimes,
		blocking,
		hasPlan,
		isWebOnly,
		onBeforeSend: persist,
		onTips: (list) => setKnownTips({ values, list }),
	});
	// A web-only issue goes to no inbox.
	const tips = knownTips.values === values && !isWebOnly ? knownTips.list : [];
	// The account's doing rather than the email's, so above the review and send steps instead of in the checklist; the
	// send step adds the plan's emails a send now would go over. Without a plan, Send and Schedule open the paywall
	// first, and the checks wait until there's one.
	const accountProblems = hasPlan ? (step === "send" ? sending.problems : blocking).filter(({ isAccount }) => isAccount) : [];
	const isTestDisabled = hasPlan && !isSendingEnabled;

	// Saved right away, like the segment: the send step and the checks follow it.
	function changePublishTo(next) {
		const previous = publishTo;
		if (next === previous) return;
		setPublishTo(next);
		startChangingPublishTo(async () => {
			const result = await setCampaignPublishTo(campaign._id, next);
			if (result?.error) {
				setPublishTo(previous);
				return void toast.error(result.error);
			}
			if (previous === "web") sending.prepare();
		});
	}

	function returnDialogFocus(event) {
		event.preventDefault();
		dialogOpenerRef.current?.focus();
	}

	function openName(opener) {
		dialogOpenerRef.current = opener;
		setIsNameOpen(true);
	}

	function openTest(opener) {
		if (!hasPlan) return paywall.open("test");
		dialogOpenerRef.current = opener;
		setIsTestOpen(true);
	}

	// The draft as it is now, saved first.
	async function sendTest(values) {
		if (isUploading) return { error: UPLOADING_MESSAGE };
		if (!(await flush())) return { error: "Couldn't save the draft" };
		return sendTestCampaign(campaign._id, values);
	}

	function duplicate() {
		startWorking(async () => {
			if (isUploading) return void toast.error(UPLOADING_MESSAGE);
			if (!(await persist())) return;
			const result = await duplicateCampaign(campaign._id);
			if (result?.error) toast.error(result.error);
		});
	}

	// Each step keeps its own scroll, so going back to the draft lands where the writing was.
	function goToStep(next) {
		if (next === step) return;
		scrollsRef.current[step] = window.scrollY;
		if (next === "send") sending.prepare();
		flushSync(() => setStep(next));
		window.scrollTo({ top: scrollsRef.current[next] ?? 0 });
	}

	// words: a tip's or a warning's, selected where the field has them as they are, so typing replaces them. problem: a
	// check of the issue's, which the editor goes to (components/EditorRich.jsx).
	function editField(field, words, problem) {
		goToStep("write");
		if (field === "body" && (words || problem) && editorRef.current?.reveal({ ...problem, words })) return;
		const target =
			field === "subject"
				? subjectRef.current
				: field === "previewText"
					? previewTextRef.current
					: field === "author"
						? authorRef.current
						: rootRef.current?.querySelector('[aria-label="Content"]');
		target?.focus({ preventScroll: true });
		target?.scrollIntoView({ block: "center" });
		const start = words && typeof target?.value === "string" ? target.value.toLowerCase().indexOf(words.toLowerCase()) : -1;
		if (start >= 0) target.setSelectionRange(start, start + words.length);
	}

	function openPreview(opener) {
		dialogOpenerRef.current = opener;
		setIsPreviewOpen(true);
	}

	const onKeyDown = useEffectEvent((event) => {
		if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
			event.preventDefault();
			flush();
		}
	});
	const onBeforeUnload = useEffectEvent((event) => {
		if (!isDirty && !isSaving) return;
		flush();
		event.preventDefault();
	});

	useEffect(() => {
		function handleKeyDown(event) {
			onKeyDown(event);
		}
		function handleBeforeUnload(event) {
			onBeforeUnload(event);
		}
		window.addEventListener("keydown", handleKeyDown);
		window.addEventListener("beforeunload", handleBeforeUnload);
		return () => {
			window.removeEventListener("keydown", handleKeyDown);
			window.removeEventListener("beforeunload", handleBeforeUnload);
		};
	}, []);

	function update(key) {
		return (event) => setValues((current) => ({ ...current, [key]: event.target.value }));
	}

	// A merge tag (lib/merge-tags.js) where the cursor last was in the subject, or at its end if it never was there: the
	// fields' menu takes the focus, so the subject's selection is kept as it changes.
	function insertTag(tag) {
		const input = subjectRef.current;
		const [start, end] = (subjectSelectionRef.current ?? [input.value.length, input.value.length]).map((index) =>
			Math.min(index, input.value.length)
		);
		const subject = `${input.value.slice(0, start)}${tag}${input.value.slice(end)}`.slice(0, SUBJECT_MAX);
		setValues((current) => ({ ...current, subject }));
		requestAnimationFrame(() => {
			input.focus();
			input.setSelectionRange(start + tag.length, start + tag.length);
		});
	}

	const updateBody = useCallback((body) => setValues((current) => ({ ...current, body })), []);

	const sendAction =
		sending.choice === "now"
			? {
					label: isWebOnly ? "Publish now" : "Send now",
					icon: isWebOnly ? Globe : Send,
					reason: "send",
					title: isWebOnly ? "Before you publish" : "Before you send",
					run: () => sending.setIsConfirmOpen(true),
				}
			: { label: "Schedule", icon: CalendarClock, reason: "schedule", title: "Before you schedule", run: sending.schedule };
	const action = {
		write: { label: "Next: review", icon: ArrowRight, isIconAfter: true, onClick: () => goToStep("review") },
		review: { label: "Next: send", icon: ArrowRight, isIconAfter: true, onClick: () => goToStep("send") },
		// A team's members write drafts: the newsletter's admins send them.
		send: canSend
			? {
					label: sendAction.label,
					icon: sendAction.icon,
					onClick: () => (hasPlan ? sendAction.run() : paywall.open(sendAction.reason)),
					problems: sending.problems,
					problemsTitle: sendAction.title,
					isPending: sending.isPending,
				}
			: { label: "Admins send it", icon: Send, onClick: () => toast.message(SEND_BY_ADMIN), problems: [], isPending: false },
	}[step];

	// Saved shows for a moment after each save, first in every step so a step change doesn't replay it. In the top bar its
	// place stays taken: where the bar is tight, the steps would shift each time it shows.
	function renderStatus() {
		if (error) return <ButtonRetrySave error={error} onRetry={flush} />;
		const saved = (
			<>
				<StackCollaborators presence={presence} />
				<span className="lg:flex lg:min-w-14 lg:justify-end">
					<StatusSaved savedAt={savedAt} />
				</span>
			</>
		);
		if (step !== "write") return saved;
		return (
			<>
				{saved}
				<Button
					variant="outline"
					onClick={(event) => openPreview(event.currentTarget)}
					aria-label="Preview"
					className="max-sm:w-9 max-sm:px-0"
				>
					<Eye data-icon="inline-start" />
					<span className="max-sm:sr-only">Preview</span>
				</Button>
			</>
		);
	}

	const title = <TitleCampaign title={values.subject} newsletter={newsletter} status={campaign.status} />;
	const menu = (
		<MenuMore
			isWorking={isWorking}
			isTestDisabled={isTestDisabled}
			onTest={openTest}
			onPreview={openPreview}
			onName={campaign.status === "draft" || canSend ? openName : null}
			onDuplicate={duplicate}
			onDiscard={() => setIsDiscardOpen(true)}
		/>
	);

	return (
		<div ref={rootRef} data-campaign-steps className="pb-(--step-bar-space) lg:pb-0">
			{/* Phones and tablets: the title and the menu first, then the steps, which stick under the top bar. */}
			<div className="mb-4 flex items-center gap-2 animate-enter lg:hidden">
				{title}
				{menu}
			</div>
			<header className="sticky top-[calc(var(--plan-bar-height)+3.5rem)] z-20 -mx-4 mb-6 border-b border-border/60 bg-background/80 px-4 py-2 backdrop-blur-md md:top-(--plan-bar-height) md:-mx-10 md:px-10 lg:-mt-10 lg:mb-8 lg:grid lg:h-16 lg:grid-cols-[minmax(0,1fr)_auto_minmax(max-content,1fr)] lg:items-center lg:gap-6 lg:border-b-0 lg:py-0">
				<div className="hidden min-w-0 lg:flex">{title}</div>
				<NavSteps step={step} onStep={goToStep} />
				<div className="hidden min-w-0 items-center justify-end gap-2 lg:flex">
					<BarAction action={action} status={renderStatus()} onEdit={editField} />
					{menu}
				</div>
			</header>

			<div className="mx-auto w-full max-w-2xl">
				{step !== "write" && accountProblems.length > 0 && (
					<NoticeSendProblems
						problems={accountProblems}
						renderFix={({ fix }) => fix && <ButtonFix fix={fix} onEdit={editField} />}
						className="mb-6 animate-enter"
					/>
				)}

				<section ref={writeRef} aria-label="Write" hidden={step !== "write"} className="relative">
					<div className="overflow-hidden rounded-xl bg-card shadow-border animate-enter">
						<div className="divide-y divide-border/60 border-b border-border/60">
							<RowCampaign label="Subject">
								<div className="flex min-w-0 items-center gap-1">
									<input
										ref={subjectRef}
										value={values.subject}
										onChange={update("subject")}
										onSelect={(event) => (subjectSelectionRef.current = [event.target.selectionStart, event.target.selectionEnd])}
										placeholder="Subject"
										aria-label="Subject"
										maxLength={SUBJECT_MAX}
										className="h-11 w-full min-w-0 bg-transparent text-sm font-medium outline-none placeholder:font-normal placeholder:text-muted-foreground"
									/>
									<ButtonInsertTag contactFields={contactFields} onInsert={insertTag} />
								</div>
							</RowCampaign>
							<RowCampaign label="Preview text">
								<input
									ref={previewTextRef}
									value={values.previewText}
									onChange={update("previewText")}
									placeholder="Shown after the subject in inboxes"
									aria-label="Preview text"
									maxLength={300}
									className="h-11 w-full min-w-0 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
								/>
							</RowCampaign>
							<RowCampaign label="Author">
								<PickerAuthor ref={authorRef} {...authorPicker} />
							</RowCampaign>
						</div>
						{isHtml ? (
							<div className="relative">
								<span className="pointer-events-none absolute top-3 right-4 text-xs text-muted-foreground">HTML</span>
								<textarea
									value={values.body}
									onChange={update("body")}
									placeholder="<html>"
									spellCheck={false}
									aria-label="Content"
									className="block min-h-[560px] w-full resize-none bg-transparent px-4 py-4 font-mono text-[13px] leading-6 outline-none [field-sizing:content] placeholder:text-muted-foreground"
								/>
							</div>
						) : (
							<>
								<EditorRich
									ref={editorRef}
									gutterRef={writeRef}
									content={initialBody}
									onChange={updateBody}
									contactFields={contactFields}
									onContactFieldsChange={setEditedFields}
									newsletter={newsletter}
									sections={sections.context}
								/>
								{!isWebOnly && <FooterEmail newsletter={newsletter} />}
							</>
						)}
					</div>
					{collaboration && <OverlayCollaborators presence={presence} rootRef={writeRef} editorRef={editorRef} fieldRefs={fieldRefs} />}
				</section>

				<section aria-label="Review" hidden={step !== "review"} className="flex flex-col gap-6">
					<ListChecks
						checks={reviewChecks.filter(({ isAccount }) => !isAccount)}
						renderFix={({ fix }) =>
							fix && (
								<ButtonFix fix={fix} onEdit={editField} onTest={openTest} isTestDisabled={isTestDisabled} />
							)
						}
					/>
					{tips.length > 0 && <CardTips tips={tips} renderFix={(tip) => <ButtonFix fix={getTipFix(tip)} onEdit={editField} />} />}
					<p role="status" className="sr-only">
						{tips.length > 0 ? `${formatCount(tips.length, "tip")} for more opens` : ""}
					</p>
					<CardSettings title="Test and preview" stagger={1}>
						<ButtonRow
							icon={FlaskConical}
							title="Send a test email"
							description={isTestDisabled ? "Sending is off" : `Goes to ${describeTestRecipients(testRecipients)}`}
							onClick={(event) => openTest(event.currentTarget)}
							isDisabled={isTestDisabled}
						/>
						<ButtonRow
							icon={Eye}
							title="Preview"
							description="On desktop and mobile, at their real width"
							onClick={(event) => openPreview(event.currentTarget)}
						/>
					</CardSettings>
				</section>

				<section aria-label="Send" hidden={step !== "send"}>
					<PanelSend
						sending={sending}
						campaign={campaign}
						newsletter={newsletter}
						subject={values.subject}
						previewText={deferredValues.previewText}
						body={deferredValues.body}
						format={format}
						contactFields={contactFields}
						otherPictures={otherPictures}
						onBeforeSave={persist}
						everyoneCount={everyoneCount}
						segments={segments}
						isSegmentDeleted={isSegmentDeleted}
						pace={pace}
						newContacts={newContacts}
						earlierNewContacts={earlierNewContacts}
						gmailShare={gmailShare}
						isSharedSender={isSharedSender}
						chatPath={chatPath}
						archiveUrlBase={archiveUrlBase}
						publishTo={publishTo}
						onPublishToChange={changePublishTo}
						isChangingPublishTo={isChangingPublishTo}
						websiteHref={getCheckFix({ id: "website" }, { newsletterId: newsletter._id })?.href}
						domainNudge={domainNudge}
						onEdit={editField}
					/>
				</section>
			</div>

			{/* Below lg the step's button floats at the bottom like a save bar, clear of the support chat's button, and the
			    get-started pill steps aside for it (app/globals.css). */}
			<div
				data-save-bar={isCompact ? "" : undefined}
				data-shown={isCompact ? "" : undefined}
				className="fixed right-(--dock-right) bottom-(--dock-bottom) left-4 z-30 flex h-12 items-center rounded-xl bg-card p-1.5 pl-4 shadow-float transition-[left] duration-250 ease-drawer motion-reduce:transition-none md:left-[calc(var(--sidebar-width)+1rem)] lg:hidden"
			>
				<BarAction action={action} status={renderStatus()} onEdit={editField} side="top" className="w-full" />
			</div>

			<DialogCampaignName
				id={campaign._id}
				internalName={campaign.internalName}
				isOpen={isNameOpen}
				onOpenChange={setIsNameOpen}
				onCloseAutoFocus={returnDialogFocus}
			/>
			<DialogPreviewEmail
				isOpen={isPreviewOpen}
				onOpenChange={setIsPreviewOpen}
				onCloseAutoFocus={returnDialogFocus}
				html={previewHtml}
				sender={newsletter}
				subject={deferredValues.subject}
				previewText={deferredValues.previewText}
				newsletterId={newsletter._id}
				contactFields={contactFields}
				sections={sectionPreview}
			/>
			<DialogSendTest
				isOpen={isTestOpen}
				onOpenChange={setIsTestOpen}
				onCloseAutoFocus={returnDialogFocus}
				newsletterId={newsletter._id}
				defaultRecipients={testRecipients}
				description="Sends this draft as it is now, with [Test] before its subject."
				contactHint={
					isWithSections
						? "The email as this contact gets it: their first name, fields and sections."
						: "The email as this contact gets it, with their first name and fields."
				}
				onSend={sendTest}
			/>
			<DialogSegment {...sections.dialog} newsletterId={newsletter._id} />
			<DialogDiscardCampaign
				id={campaign._id}
				name={getCampaignName({ internalName: campaign.internalName, subject: values.subject })}
				scheduledAt={scheduledAt}
				timeZone={campaign.timeZone ?? newsletter.timeZone ?? null}
				isOpen={isDiscardOpen}
				onOpenChange={setIsDiscardOpen}
				redirectTo="/campaigns"
			/>
		</div>
	);
}

function TitleCampaign({ title, newsletter, status }) {
	return (
		<div className="flex min-w-0 flex-1 items-center gap-2">
			<Link
				href="/campaigns"
				aria-label="Back"
				className="-ml-2 grid size-9 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground"
			>
				<ChevronLeft className="size-5" />
			</Link>
			<AvatarNewsletter newsletter={newsletter} size={24} />
			<h1 className="truncate text-lg font-semibold tracking-tight lg:text-base">{title || "Untitled"}</h1>
			<BadgeStatus status={status} />
		</div>
	);
}

// The subject's merge tags: the first name in one click, or with the account's own fields, a menu of them all that ends
// on how to add them. Once one is picked, the subject keeps the focus onInsert gives it, instead of the menu's button.
function ButtonInsertTag({ contactFields, onInsert }) {
	const isInsertingRef = useRef(false);
	const className = "-mr-2 shrink-0 text-muted-foreground";

	if (contactFields.length === 0) {
		return (
			<Button
				type="button"
				variant="ghost"
				size="icon-sm"
				onMouseDown={(event) => event.preventDefault()}
				onClick={() => onInsert(firstNameTag())}
				aria-label="Insert first name"
				title="Insert first name"
				className={className}
			>
				<UserRound />
			</Button>
		);
	}

	function insert(tag) {
		isInsertingRef.current = true;
		onInsert(tag);
	}

	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button
					type="button"
					variant="ghost"
					size="icon-sm"
					aria-label="Insert a first name or a field"
					title="Insert a first name or a field"
					className={className}
				>
					<UserRound />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent
				align="end"
				className="w-56"
				onCloseAutoFocus={(event) => {
					if (isInsertingRef.current) event.preventDefault();
					isInsertingRef.current = false;
				}}
			>
				<DropdownMenuItem onSelect={() => insert(firstNameTag())}>
					<UserRound />
					First name
				</DropdownMenuItem>
				<DropdownMenuSeparator />
				<DropdownMenuLabel>Your fields</DropdownMenuLabel>
				{contactFields.map((field) => (
					<DropdownMenuItem key={field.key} onSelect={() => insert(fieldTag(field.key))}>
						<IconField type={field.type} />
						<span className="min-w-0 truncate">{field.label}</span>
					</DropdownMenuItem>
				))}
				<DropdownMenuSeparator />
				<DropdownMenuItem asChild className="gap-2 text-xs text-muted-foreground">
					<LinkHelpFields />
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

// The menu item is gone once the dialog opens. Let the dialog take focus and return it to the menu button on close.
function MenuMore({ isWorking, isTestDisabled, onTest, onPreview, onName, onDuplicate, onDiscard }) {
	const triggerRef = useRef(null);
	const isOpeningDialogRef = useRef(false);

	function openDialog(open) {
		isOpeningDialogRef.current = true;
		open();
	}

	function keepDialogFocus(event) {
		if (!isOpeningDialogRef.current) return;
		isOpeningDialogRef.current = false;
		event.preventDefault();
	}

	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button ref={triggerRef} variant="ghost" size="icon" aria-label="More" disabled={isWorking}>
					<MoreHorizontal />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" onCloseAutoFocus={keepDialogFocus} className="w-52">
				<DropdownMenuItem onSelect={() => openDialog(() => onTest(triggerRef.current))} disabled={isTestDisabled}>
					<FlaskConical />
					Send a test email
				</DropdownMenuItem>
				<DropdownMenuItem onSelect={() => openDialog(() => onPreview(triggerRef.current))}>
					<Eye />
					Preview
				</DropdownMenuItem>
				<DropdownMenuSeparator />
				{onName && (
					<DropdownMenuItem onSelect={() => openDialog(() => onName(triggerRef.current))}>
						<Pencil />
						Set internal name
					</DropdownMenuItem>
				)}
				<DropdownMenuItem onSelect={onDuplicate}>
					<Copy />
					Duplicate
				</DropdownMenuItem>
				<DropdownMenuItem variant="destructive" onSelect={() => openDialog(onDiscard)}>
					<Trash2 />
					Discard
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

// The step's one button, with the step's status next to it; the width doesn't change from a step to the next. What
// stops it shows when it's pressed, each with its fix. A fix keeps the focus it moves; otherwise it goes back to the button.
function BarAction({ action, status, onEdit, side = "bottom", className }) {
	const [isOpen, setIsOpen] = useState(false);
	const buttonRef = useRef(null);
	const isFixingRef = useRef(false);
	const Icon = action.icon;
	const problems = action.problems ?? [];

	function fix(field, words, problem) {
		isFixingRef.current = true;
		setIsOpen(false);
		onEdit(field, words, problem);
	}

	function returnFocus(event) {
		event.preventDefault();
		if (!isFixingRef.current) buttonRef.current?.focus();
		isFixingRef.current = false;
	}

	return (
		<div className={cn("flex min-w-0 items-center gap-2", className)}>
			<div className="flex min-w-0 flex-1 items-center justify-start gap-1 lg:justify-end">{status}</div>
			<Popover open={isOpen && problems.length > 0} onOpenChange={setIsOpen}>
				<PopoverAnchor asChild>
					<Button
						ref={buttonRef}
						onClick={() => (problems.length > 0 ? setIsOpen(true) : action.onClick())}
						disabled={action.isPending}
						aria-haspopup={problems.length > 0 ? "dialog" : undefined}
						className="min-w-32"
					>
						{action.isPending ? (
							<Loader2 className="animate-spin" />
						) : action.isIconAfter ? (
							<>
								{action.label}
								<Icon data-icon="inline-end" />
							</>
						) : (
							<>
								<Icon data-icon="inline-start" />
								{action.label}
							</>
						)}
					</Button>
				</PopoverAnchor>
				<PopoverContent side={side} align="end" onCloseAutoFocus={returnFocus} className="w-80 p-0">
					<p className="px-4 pt-3.5 pb-1 text-sm font-medium">{action.problemsTitle}</p>
					<ListSendProblems
						problems={problems}
						renderFix={(problem) => problem.fix && <ButtonFix fix={problem.fix} onEdit={fix} />}
						className="px-4 pb-2"
					/>
				</PopoverContent>
			</Popover>
		</div>
	);
}

function ButtonFix({ fix, onEdit, onTest, isTestDisabled }) {
	if (fix.href) {
		return (
			<Button asChild variant="outline" size="sm">
				<Link href={fix.href}>{fix.label}</Link>
			</Button>
		);
	}
	if (fix.action === "test") {
		return (
			<Button variant="outline" size="sm" onClick={(event) => onTest(event.currentTarget)} disabled={isTestDisabled} className="min-w-24">
				{fix.label}
			</Button>
		);
	}
	return (
		<Button variant="outline" size="sm" onClick={() => onEdit(fix.field, fix.words, fix.problem)}>
			{fix.label}
		</Button>
	);
}

function ButtonRow({ icon: Icon, title, description, onClick, isDisabled = false }) {
	return (
		<button
			type="button"
			onClick={onClick}
			disabled={isDisabled}
			className="group/row flex w-full items-center gap-3 px-4 py-3 text-left outline-none transition-colors duration-150 hover:bg-muted/40 focus-visible:bg-muted/40 disabled:pointer-events-none disabled:opacity-50"
		>
			<span className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
				<Icon className="size-4" aria-hidden="true" />
			</span>
			<span className="min-w-0 flex-1">
				<span className="block text-sm font-medium">{title}</span>
				<span className="block truncate text-sm text-muted-foreground">{description}</span>
			</span>
			<ArrowRight className="size-4 shrink-0 text-muted-foreground transition-transform duration-150 group-hover/row:translate-x-0.5" />
		</button>
	);
}

// What the editor's sections pick from (components/BlockSection.jsx): the newsletter's segments, with one made here
// until the page brings it back; every tag and segment with how many of the draft's readers each picks, null when
// that can't be read; how many of them a tag or a segment picks, or everyone without one, null for a segment the
// newsletter doesn't have; and the segment editor, whose new segment the section picks.
function useSections({ campaignId, segments }) {
	const router = useRouter();
	const [made, setMade] = useState([]);
	const [picking, setPicking] = useState(null);
	const all = useMemo(() => [...segments, ...made.filter(({ id }) => !segments.some((segment) => segment.id === id))], [segments, made]);

	const countAll = useCallback(async () => {
		const result = await countAllSectionReaders(campaignId).catch(() => null);
		return result && !result.error ? result : null;
	}, [campaignId]);

	const countReaders = useCallback(
		async (group) => {
			const result = await countSectionReaders(campaignId, group ? [group] : []).catch(() => null);
			const readers = group ? result?.groups?.[0]?.readers : result?.readers;
			return result && !result.error && typeof readers === "number" ? { readers: result.readers, count: readers } : null;
		},
		[campaignId]
	);

	const context = useMemo(
		() => ({ segments: all, countAll, countReaders, newSegment: (onSaved) => setPicking({ onSaved }) }),
		[all, countAll, countReaders]
	);

	return {
		context,
		segments: all,
		dialog: {
			open: Boolean(picking),
			onOpenChange: (open) => !open && setPicking(null),
			onSaved: (id, name) => {
				setMade((current) => [...current, { id, name, description: "" }]);
				picking?.onSaved(id);
				router.refresh();
			},
		},
	};
}

// Stays until a save goes through, unlike Saved.
function ButtonRetrySave({ error, onRetry }) {
	return (
		<button type="button" onClick={onRetry} title={error} className="flex items-center gap-1.5 text-xs text-destructive hover:underline">
			<CircleAlert className="size-3.5" />
			Not saved, retry
		</button>
	);
}
