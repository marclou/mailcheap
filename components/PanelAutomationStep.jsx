"use client";

import { useId, useRef, useState } from "react";
import Link from "next/link";
import { CircleAlert, FlaskConical, Trash2, X } from "lucide-react";
import ButtonAddField from "@/components/ButtonAddField";
import DialogSendTest from "@/components/DialogSendTest";
import EditorEmail from "@/components/EditorEmail";
import InputTags from "@/components/InputTags";
import LinkHelp from "@/components/LinkHelp";
import { ACTION_ICONS, IconStep, PROBLEM_TONES, STEP_LOOKS, TRIGGER_ICONS } from "@/components/NodesAutomation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
	ACTION_LABELS,
	ACTION_TYPES,
	AUTOMATION_LIMITS,
	CHECK_LABELS,
	CHECK_TYPES,
	EMAILS_PER_PERSON_PER_DAY,
	MIN_GAP_HOURS,
	TRIGGER_LABELS,
	TRIGGER_TYPES,
} from "@/lib/automation-rules";
import { MAX_FIELD_TEXT } from "@/lib/contact-fields";
import { formatNumber, formatRate } from "@/lib/format";
import { isHtmlDocument } from "@/lib/render-email";
import { REVIEW_REPLY } from "@/lib/review-reply";
import { usePaywall } from "@/lib/use-paywall";
import { cn } from "@/lib/utils";

const WAIT_PRESETS = [
	{ amount: 1, unit: "hours", label: "1 hour" },
	{ amount: 1, unit: "days", label: "1 day" },
	{ amount: 2, unit: "days", label: "2 days" },
	{ amount: 3, unit: "days", label: "3 days" },
	{ amount: 7, unit: "days", label: "1 week" },
];

const CHECK_HINTS = {
	opened: "The email right before it on their way, since it went out",
	clicked: "A link in the email right before it on their way",
	tagged: "A tag they have when they reach it",
	segment: "One of your segments, as they are when they reach it",
};

const ACTION_HINTS = {
	add_tag: "Gives them a tag, which can start another automation",
	remove_tag: "Takes a tag off them",
	set_field: "Gives one of your fields a value",
};
const FIELD_INPUT_TYPES = { text: "text", number: "number", date: "date" };

// What the canvas's selected node edits (components/CanvasAutomation.jsx), docked on its right: who enters, a wait, a
// condition, an action, or an email in the campaign editor. Every change saves as it's made.
export default function PanelAutomationStep({ selection, revision, onClose, ...props }) {
	const look = selection.type === "trigger" ? { icon: TRIGGER_ICONS[props.trigger.type], label: "Trigger" } : STEP_LOOKS[selection.type];
	const title = selection.type === "email" ? `Email ${selection.number}` : look.label;
	return (
		<aside
			aria-label={title}
			className="absolute inset-y-0 right-0 z-20 flex w-full flex-col border-l border-border/60 bg-background shadow-float duration-200 animate-in slide-in-from-right-8 fade-in-0 sm:max-w-xl motion-reduce:animate-none"
		>
			<header className="flex h-14 shrink-0 items-center gap-3 border-b border-border/60 px-4">
				<IconStep icon={look.icon} className="size-8 rounded-lg [&_svg]:size-4" />
				<h2 className="font-medium">{title}</h2>
				<Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close" className="ml-auto">
					<X />
				</Button>
			</header>
			<div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain p-4">
				{selection.type === "trigger" && <EditTrigger key={revision} {...props} />}
				{selection.type === "wait" && <EditWait key={`${selection.step.id}:${revision}`} selection={selection} {...props} />}
				{selection.type === "condition" && <EditCondition key={`${selection.step.id}:${revision}`} selection={selection} {...props} />}
				{selection.type === "action" && <EditAction key={`${selection.step.id}:${revision}`} selection={selection} {...props} />}
				{selection.type === "email" && <EditEmail key={`${selection.step.id}:${revision}`} selection={selection} {...props} />}
			</div>
		</aside>
	);
}

// Options as cards, the one picked with a dark ring, each with its icon, name and what it means.
function CardsChoice({ legend, name, value, options, onChange }) {
	return (
		<fieldset className="flex flex-col gap-2">
			<legend className="mb-2 text-sm font-medium">{legend}</legend>
			{options.map((option) => (
				<label
					key={option.value}
					className={cn(
						"flex cursor-pointer items-center gap-3 rounded-xl p-3 shadow-border transition-[background-color,box-shadow] duration-150 hover:bg-muted/40 has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
						value === option.value && "bg-muted/60 ring-2 ring-foreground"
					)}
				>
					<input type="radio" name={name} value={option.value} checked={value === option.value} onChange={() => onChange(option.value)} className="sr-only" />
					{option.icon && <IconStep icon={option.icon} className="size-8 rounded-lg [&_svg]:size-4" />}
					<span className="flex min-w-0 flex-col">
						<span className="text-sm font-medium">{option.label}</span>
						<span className="text-xs text-pretty text-muted-foreground">{option.hint}</span>
					</span>
				</label>
			))}
		</fieldset>
	);
}

// One tag, picked from the ones the newsletter's contacts have or typed.
function PickerTag({ value, onChange, tags }) {
	return (
		<InputTags
			value={value ? [value] : []}
			onChange={(picked) => onChange(picked[0] ?? "")}
			suggestions={tags}
			max={1}
			label="Tag"
			placeholder="Pick a tag below, or type one"
			suggestionsLabel="Your tags"
		/>
	);
}

function SelectSegment({ value, onChange, segments, placeholder = "Pick a segment" }) {
	if (segments.length === 0) {
		return (
			<p className="rounded-xl bg-muted/50 p-3 text-xs text-pretty text-muted-foreground">
				You have no segments yet.{" "}
				<Link href="/contacts/segments" className="font-medium text-foreground underline decoration-foreground/30 underline-offset-4 hover:decoration-foreground">
					Create one
				</Link>{" "}
				from your contacts&apos; filters.
			</p>
		);
	}
	return (
		<Select value={value ?? ""} onValueChange={onChange}>
			<SelectTrigger className="w-full">
				<SelectValue placeholder={placeholder} />
			</SelectTrigger>
			<SelectContent>
				{segments.map(({ id, name }) => (
					<SelectItem key={id} value={id}>
						{name}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

function Note({ children }) {
	return <p className="rounded-xl bg-muted/50 p-3 text-xs text-pretty text-muted-foreground">{children}</p>;
}

const TRIGGER_HINTS = {
	joined: (confirms) => (confirms ? "Signs up and confirms their address" : "Signs up on your website, your form or through the API"),
	tagged: () => "Gets a tag, one contact at a time: a lead magnet, a purchase",
	clicked: () => "Clicks a link in one of your issues, any link or one you pick",
	added: () => "You add them from their page, or an app adds them through the API",
};

function EditTrigger({ trigger, onTriggerChange, segments, tags, confirms }) {
	const linkId = useId();
	const [isNarrowed, setIsNarrowed] = useState(Boolean(trigger.segment));

	function narrow(value) {
		setIsNarrowed(value);
		onTriggerChange({ segment: value ? (trigger.segment ?? segments[0]?.id ?? null) : null });
	}
	return (
		<>
			<CardsChoice
				legend="Starts when someone"
				name="trigger"
				value={trigger.type}
				onChange={(type) => onTriggerChange({ type })}
				options={TRIGGER_TYPES.map((type) => ({ value: type, icon: TRIGGER_ICONS[type], label: TRIGGER_LABELS[type], hint: TRIGGER_HINTS[type](confirms) }))}
			/>
			{trigger.type === "tagged" && (
				<div className="flex flex-col gap-2">
					<span className="text-sm font-medium">The tag</span>
					<PickerTag value={trigger.tag} onChange={(tag) => onTriggerChange({ tag })} tags={tags} />
					<p className="text-xs text-pretty text-muted-foreground">
						Give one contact the tag on their page, or through the API, like your site does when someone asks for a guide. Tagging many contacts at
						once, or an import, never starts it.
					</p>
				</div>
			)}
			{trigger.type === "clicked" && (
				<div className="flex flex-col gap-2">
					<label htmlFor={linkId} className="text-sm font-medium">
						The link <span className="font-normal text-muted-foreground">(optional)</span>
					</label>
					<Input
						id={linkId}
						value={trigger.link ?? ""}
						maxLength={AUTOMATION_LIMITS.link}
						placeholder="example.com/guide"
						onChange={(event) => onTriggerChange({ link: event.target.value })}
					/>
					<p className="text-xs text-pretty text-muted-foreground">
						Only clicks on links that start with it, like a product page or a guide. Empty, any link in any of your issues starts it.
					</p>
				</div>
			)}
			{trigger.type === "added" && (
				<Note>
					Add someone from their page on Contacts, in About, or through the API with add_to_automation. Only one contact at a time, and only
					people who asked for it.
				</Note>
			)}
			<div className="flex flex-col gap-2">
				<span className="text-sm font-medium">Who gets it</span>
				<div className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1">
					{[
						{ value: false, label: "Everyone" },
						{ value: true, label: "People in a segment" },
					].map(({ value, label }) => (
						<button
							key={label}
							type="button"
							onClick={() => narrow(value)}
							className={cn(
								"h-8 rounded-lg text-sm transition-[background-color,color,box-shadow] duration-150",
								isNarrowed === value ? "bg-background font-medium text-foreground shadow-border" : "text-muted-foreground hover:text-foreground"
							)}
						>
							{label}
						</button>
					))}
				</div>
				{isNarrowed && <SelectSegment value={trigger.segment} onChange={(segment) => onTriggerChange({ segment })} segments={segments} />}
			</div>
			<Note>
				Only people whose trigger happens while it&apos;s on enter it, and each of them once. People already on your list don&apos;t get it.{" "}
				<LinkHelp article="automations" section="triggers" />
			</Note>
		</>
	);
}

function EditWait({ selection, onStepChange }) {
	const { step, anchor } = selection;
	const amountId = useId();
	const max = AUTOMATION_LIMITS.maxWait[step.unit] ?? AUTOMATION_LIMITS.maxWait.days;
	const counts = {
		enter: "Counts from when each person enters.",
		condition: "Counts from when each person reaches the condition before it.",
		action: "Counts from when each person reaches the action before it.",
		email: `Counts from the email before. Emails go at least ${MIN_GAP_HOURS} hour apart, and each person gets ${EMAILS_PER_PERSON_PER_DAY} automation emails a day at most.`,
	}[anchor];
	return (
		<>
			<div className="flex flex-col gap-2">
				<label htmlFor={amountId} className="text-sm font-medium">
					Wait for
				</label>
				<div className="flex gap-2">
					<Input
						id={amountId}
						type="number"
						inputMode="numeric"
						min={1}
						max={max}
						value={step.amount ?? ""}
						onChange={(event) => onStepChange(step.id, { amount: event.target.value === "" ? 0 : Math.min(max, Math.max(0, Math.round(Number(event.target.value)))) })}
						className="w-28 tabular-nums"
					/>
					<Select value={step.unit} onValueChange={(unit) => onStepChange(step.id, { unit, amount: Math.min(step.amount || 1, AUTOMATION_LIMITS.maxWait[unit]) })}>
						<SelectTrigger className="w-32">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="hours">{step.amount === 1 ? "hour" : "hours"}</SelectItem>
							<SelectItem value="days">{step.amount === 1 ? "day" : "days"}</SelectItem>
						</SelectContent>
					</Select>
				</div>
			</div>
			<div className="flex flex-wrap gap-1.5">
				{WAIT_PRESETS.map((preset) => {
					const isCurrent = preset.amount === step.amount && preset.unit === step.unit;
					return (
						<button
							key={preset.label}
							type="button"
							onClick={() => onStepChange(step.id, { amount: preset.amount, unit: preset.unit })}
							className={cn(
								"h-7 rounded-full px-3 text-xs shadow-border transition-[background-color,color,scale] duration-150 hover:bg-muted active:scale-95",
								isCurrent ? "bg-foreground text-background hover:bg-foreground" : "text-muted-foreground"
							)}
						>
							{preset.label}
						</button>
					);
				})}
			</div>
			<Note>
				{counts} <LinkHelp article="automations" section="timing" />
			</Note>
		</>
	);
}

function EditCondition({ selection, onStepChange, onRemove, segments, tags }) {
	const { step, problem, branches, waiting } = selection;
	const check = step.check ?? {};
	const total = (branches?.yes ?? 0) + (branches?.no ?? 0);

	function changeCheck(changes) {
		onStepChange(step.id, { check: { ...check, ...changes } });
	}

	return (
		<>
			{problem && <Notice>{problem}</Notice>}
			{total > 0 && (
				<ListStats
					items={[
						{ label: "Yes", value: formatNumber(branches.yes) },
						{ label: "No", value: formatNumber(branches.no) },
						{ label: "Waiting", value: formatNumber(waiting) },
					]}
				/>
			)}
			<CardsChoice
				legend="If they"
				name={`check-${step.id}`}
				value={check.type}
				onChange={(type) => changeCheck({ type })}
				options={CHECK_TYPES.map((type) => ({ value: type, label: CHECK_LABELS[type], hint: CHECK_HINTS[type] }))}
			/>
			{check.type === "tagged" && (
				<div className="flex flex-col gap-2">
					<span className="text-sm font-medium">The tag</span>
					<PickerTag value={check.tag} onChange={(tag) => changeCheck({ tag })} tags={tags} />
				</div>
			)}
			{check.type === "segment" && (
				<div className="flex flex-col gap-2">
					<span className="text-sm font-medium">The segment</span>
					<SelectSegment value={check.segment} onChange={(segment) => changeCheck({ segment })} segments={segments} />
				</div>
			)}
			<Note>
				Each person who reaches it goes down Yes when it&apos;s true for them, and down No otherwise. Each branch goes on with its own steps. An
				empty branch ends their path. <LinkHelp article="automations" section="conditions" />
			</Note>
			<div className="flex justify-end">
				<Button type="button" variant="ghost" size="sm" onClick={() => onRemove(step.id)} className="text-muted-foreground">
					<Trash2 />
					Delete condition
				</Button>
			</div>
		</>
	);
}

function EditAction({ selection, onStepChange, onRemove, tags, contactFields }) {
	const { step, problem, done, waiting } = selection;
	const action = step.action ?? {};
	const field = contactFields.find(({ key }) => key === action.field) ?? null;
	const valueId = useId();

	function changeAction(changes) {
		onStepChange(step.id, { action: { ...action, ...changes } });
	}

	return (
		<>
			{problem && <Notice>{problem}</Notice>}
			{done + waiting > 0 && (
				<ListStats
					items={[
						{ label: "Done", value: formatNumber(done) },
						{ label: "Waiting", value: formatNumber(waiting) },
					]}
				/>
			)}
			<CardsChoice
				legend="Then"
				name={`action-${step.id}`}
				value={action.type}
				onChange={(type) => changeAction({ type })}
				options={ACTION_TYPES.map((type) => ({ value: type, icon: ACTION_ICONS[type], label: ACTION_LABELS[type], hint: ACTION_HINTS[type] }))}
			/>
			{(action.type === "add_tag" || action.type === "remove_tag") && (
				<div className="flex flex-col gap-2">
					<span className="text-sm font-medium">The tag</span>
					<PickerTag value={action.tag} onChange={(tag) => changeAction({ tag })} tags={tags} />
				</div>
			)}
			{action.type === "set_field" &&
				(contactFields.length === 0 ? (
					<div className="flex flex-col items-start gap-2 rounded-xl bg-muted/50 p-3">
						<p className="text-xs text-pretty text-muted-foreground">You have no fields yet.</p>
						<ButtonAddField className="-ml-2" />
					</div>
				) : (
					<>
						<div className="flex flex-col gap-2">
							<span className="text-sm font-medium">The field</span>
							<Select value={field?.key ?? ""} onValueChange={(key) => changeAction({ field: key, value: "" })}>
								<SelectTrigger className="w-full">
									<SelectValue placeholder="Pick a field" />
								</SelectTrigger>
								<SelectContent>
									{contactFields.map(({ key, label }) => (
										<SelectItem key={key} value={key}>
											{label}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</div>
						{field && (
							<div className="flex flex-col gap-2">
								<label htmlFor={valueId} className="text-sm font-medium">
									Its new value
								</label>
								<Input
									id={valueId}
									type={FIELD_INPUT_TYPES[field.type] ?? "text"}
									value={action.value ?? ""}
									maxLength={field.type === "text" ? MAX_FIELD_TEXT : undefined}
									placeholder="Empty clears it"
									onChange={(event) => changeAction({ value: event.target.value })}
								/>
							</div>
						)}
					</>
				))}
			<Note>
				Each person who reaches it gets the change on their contact, then goes on to the next step.{" "}
				<LinkHelp article="automations" section="actions" />
			</Note>
			<div className="flex justify-end">
				<Button type="button" variant="ghost" size="sm" onClick={() => onRemove(step.id)} className="text-muted-foreground">
					<Trash2 />
					Delete action
				</Button>
			</div>
		</>
	);
}

function EditEmail({ selection, automationId, onStepChange, onRemove, newsletter, previewNewsletter, sender, contactFields, testRecipients, isSendingEnabled, onSendTest }) {
	const { step, number, stats, review, problem, waiting } = selection;
	const paywall = usePaywall();
	const hasPlan = paywall?.hasPlan ?? true;
	const [isTestOpen, setIsTestOpen] = useState(false);
	const testButtonRef = useRef(null);
	// A complete HTML email, from the API, goes out as it is: its HTML is what there is to edit, while it's open.
	const [format] = useState(() => (isHtmlDocument(step.content) ? "html" : "rich"));
	const email = { subject: step.subject ?? "", previewText: step.previewText ?? "", format, content: step.content ?? "" };

	function change(changes) {
		onStepChange(step.id, {
			...("subject" in changes && { subject: changes.subject }),
			...("previewText" in changes && { previewText: changes.previewText }),
			...("content" in changes && { content: changes.content }),
		});
	}

	function openTest() {
		if (!hasPlan) return paywall.open("test");
		setIsTestOpen(true);
	}

	return (
		<>
			{review && (
				<Notice isStopped={review.status === "rejected"}>
					{review.status === "rejected"
						? `This email can't be sent${review.note ? `: ${review.note}` : ""}. The people who reach it wait until you change it.`
						: `In review: a person at MailCheap checks this email before it goes out. ${REVIEW_REPLY}. The people who reach it wait meanwhile.`}{" "}
					<LinkHelp article="sending" section="content-check" />
				</Notice>
			)}
			{!review && problem && <Notice>{problem}</Notice>}
			{stats?.sent > 0 && (
				<ListStats
					items={[
						{ label: "Sent", value: formatNumber(stats.sent) },
						{ label: "Opened", value: formatRate(stats.opened, stats.sent, 1) },
						{ label: "Clicked", value: formatRate(stats.clicked, stats.sent, 1) },
						{ label: "On the way", value: formatNumber(waiting) },
					]}
				/>
			)}
			<section className="divide-y divide-border/60 overflow-hidden rounded-xl bg-card shadow-border">
				<EditorEmail
					name={`email-${step.id}`}
					email={email}
					onChange={change}
					newsletter={newsletter}
					previewNewsletter={previewNewsletter}
					sender={sender}
					contactFields={contactFields}
					isSubjectRequired
				>
					<Button ref={testButtonRef} type="button" variant="outline" size="sm" onClick={openTest} disabled={hasPlan && !isSendingEnabled}>
						<FlaskConical />
						Send test
					</Button>
				</EditorEmail>
			</section>
			<div className="flex items-center justify-between gap-3">
				<p className="text-xs text-muted-foreground">Email {number} saves as you write.</p>
				<Button type="button" variant="ghost" size="sm" onClick={() => onRemove(step.id)} className="text-muted-foreground">
					<Trash2 />
					Delete email
				</Button>
			</div>
			<DialogSendTest
				isOpen={isTestOpen}
				onOpenChange={setIsTestOpen}
				onCloseAutoFocus={(event) => {
					event.preventDefault();
					testButtonRef.current?.focus();
				}}
				newsletterId={newsletter._id}
				defaultRecipients={testRecipients}
				description="Sends this email as it's saved, with [Test] before its subject."
				contactHint="This email as this contact would get it, with their first name and fields."
				onSend={(values) => onSendTest(automationId, step.id, values)}
			/>
		</>
	);
}

function ListStats({ items }) {
	return (
		<dl className={cn("grid divide-x divide-border/60 rounded-xl bg-card shadow-border", { 2: "grid-cols-2", 4: "grid-cols-4" }[items.length] ?? "grid-cols-3")}>
			{items.map(({ label, value }) => (
				<div key={label} className="flex flex-col gap-0.5 px-3 py-2.5">
					<dt className="text-xs text-muted-foreground">{label}</dt>
					<dd className="font-medium tabular-nums">{value}</dd>
				</div>
			))}
		</dl>
	);
}

// What keeps a step from going out, or what holds it: in words, in amber, red for what stops it.
function Notice({ isStopped = false, children }) {
	return (
		<p role="status" className={cn("flex items-start gap-2 rounded-xl px-3 py-2.5 text-sm text-pretty", PROBLEM_TONES[isStopped ? "stopped" : "warning"])}>
			<CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
			<span>{children}</span>
		</p>
	);
}

