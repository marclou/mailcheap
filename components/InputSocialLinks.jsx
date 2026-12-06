"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Globe, Plus, X } from "lucide-react";
import ImageFavicon from "@/components/ImageFavicon";
import { Input } from "@/components/ui/input";
import { MAX_SOCIAL_LINKS, getSocialPlatform, sanitizeSocialLink } from "@/lib/social";
import { cn } from "@/lib/utils";

function rowsFrom(value) {
	return value.length > 0 ? value.map(String) : [""];
}

function cleanedFrom(drafts) {
	const cleaned = [];
	for (const draft of drafts) {
		const result = sanitizeSocialLink(draft);
		if (result.link) cleaned.push(result.link);
	}
	return [...new Set(cleaned)].slice(0, MAX_SOCIAL_LINKS);
}

// Social profiles one row each: the platform's mark (or the site's favicon) before the field, Plus for another, up to
// MAX_SOCIAL_LINKS. value: the saved https:// links. onChange gets the cleaned list; onProblem a row's error, or null.
// ref.commitAll() sanitizes every row (for Save without blur) and returns { links, error }.
const InputSocialLinks = forwardRef(function InputSocialLinks(
	{ value = [], onChange, onProblem, name, label = "Social links" },
	ref
) {
	const saved = Array.isArray(value) ? value.filter(Boolean) : [];
	const savedKey = saved.join("\n");
	const [drafts, setDrafts] = useState(() => rowsFrom(saved));
	const [errors, setErrors] = useState(() => rowsFrom(saved).map(() => null));
	const hiddenRef = useRef(null);
	// The row Add a link made takes the focus as it appears.
	const [addedIndex, setAddedIndex] = useState(null);
	// Skip one sync after we push cleaned links up ourselves (add/remove/commit), so an empty new row stays.
	const skipSyncRef = useRef(false);

	useEffect(() => {
		if (skipSyncRef.current) {
			skipSyncRef.current = false;
			return;
		}
		const next = rowsFrom(savedKey ? savedKey.split("\n") : []);
		setDrafts(next);
		setErrors(next.map(() => null));
	}, [savedKey]);

	function emit(nextDrafts, nextErrors) {
		setDrafts(nextDrafts);
		setErrors(nextErrors);
		const cleaned = cleanedFrom(nextDrafts);
		if (hiddenRef.current) hiddenRef.current.value = cleaned.join("\n");
		skipSyncRef.current = true;
		onChange?.(cleaned);
		onProblem?.(nextErrors.find(Boolean) ?? null);
		return { links: cleaned, error: nextErrors.find(Boolean) ?? null };
	}

	function commit(index) {
		const typed = drafts[index] ?? "";
		if (!typed.trim()) {
			return emit(
				drafts.length > 1 ? drafts.map((draft, i) => (i === index ? "" : draft)) : [""],
				errors.map((error, i) => (i === index ? null : error))
			);
		}
		const result = sanitizeSocialLink(typed);
		if (result.error) {
			const nextErrors = errors.map((error, i) => (i === index ? result.error : error));
			setErrors(nextErrors);
			onProblem?.(result.error);
			return { links: cleanedFrom(drafts), error: result.error };
		}
		return emit(
			drafts.map((draft, i) => (i === index ? result.link : draft)),
			errors.map((error, i) => (i === index ? null : error))
		);
	}

	function commitAll() {
		const nextDrafts = [];
		const nextErrors = [];
		for (const draft of drafts) {
			if (!draft.trim()) {
				nextDrafts.push("");
				nextErrors.push(null);
				continue;
			}
			const result = sanitizeSocialLink(draft);
			if (result.error) {
				nextDrafts.push(draft);
				nextErrors.push(result.error);
			} else {
				nextDrafts.push(result.link);
				nextErrors.push(null);
			}
		}
		const kept = nextDrafts.some(Boolean) ? nextDrafts : [""];
		const keptErrors = nextDrafts.some(Boolean) ? nextErrors : [null];
		return emit(kept, keptErrors);
	}

	useImperativeHandle(ref, () => ({ commitAll }));

	function setDraft(index, text) {
		setDrafts((current) => current.map((draft, i) => (i === index ? text : draft)));
		setErrors((current) => current.map((error, i) => (i === index ? null : error)));
		onProblem?.(null);
	}

	function add() {
		if (drafts.length >= MAX_SOCIAL_LINKS) return;
		setAddedIndex(drafts.length);
		emit([...drafts, ""], [...errors, null]);
	}

	function remove(index) {
		const next = drafts.filter((_, i) => i !== index);
		const nextErrors = errors.filter((_, i) => i !== index);
		emit(next.length > 0 ? next : [""], nextErrors.length > 0 ? nextErrors : [null]);
	}

	return (
		<div className="flex flex-col gap-2">
			{name && <input ref={hiddenRef} type="hidden" name={name} value={saved.join("\n")} readOnly />}
			{drafts.map((draft, index) => (
				<RowLink
					key={index}
					value={draft}
					error={errors[index]}
					label={index === 0 ? label : `${label} ${index + 1}`}
					canRemove={drafts.length > 1 || Boolean(draft.trim())}
					isAdded={index === addedIndex}
					onChange={(text) => setDraft(index, text)}
					onCommit={() => commit(index)}
					onRemove={() => remove(index)}
				/>
			))}
			{drafts.length < MAX_SOCIAL_LINKS && (
				<button
					type="button"
					onClick={add}
					className="inline-flex h-9 w-fit cursor-pointer items-center gap-1.5 rounded-lg px-2 text-sm text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground"
				>
					<Plus aria-hidden="true" className="size-4" />
					Add a link
				</button>
			)}
		</div>
	);
});

export default InputSocialLinks;

function RowLink({ value, error, label, canRemove, isAdded, onChange, onCommit, onRemove }) {
	const preview = value.trim() ? sanitizeSocialLink(value) : null;
	const platform = preview?.link ? getSocialPlatform(preview.link) : null;

	function onKeyDown(event) {
		if (event.key === "Enter") {
			event.preventDefault();
			onCommit();
		}
	}

	return (
		<div className="flex flex-col gap-1">
			<div
				className={cn(
					"flex h-10 items-center gap-2 rounded-lg border border-input bg-transparent pr-1 pl-2.5 transition-colors duration-150 dark:bg-input/30",
					"focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50",
					error && "border-destructive focus-within:border-destructive focus-within:ring-destructive/20"
				)}
			>
				<span className="grid size-5 shrink-0 place-items-center text-muted-foreground">
					{platform?.path ? (
						<svg viewBox="0 0 24 24" aria-hidden="true" className="size-4 fill-current">
							<path d={platform.path} />
						</svg>
					) : platform?.domain ? (
						<ImageFavicon domain={platform.domain} size={16} />
					) : (
						<Globe aria-hidden="true" className="size-4" />
					)}
				</span>
				<Input
					value={value}
					onChange={(event) => onChange(event.target.value)}
					onBlur={onCommit}
					onKeyDown={onKeyDown}
					autoFocus={isAdded}
					placeholder="https://x.com/example"
					aria-label={label}
					aria-invalid={Boolean(error)}
					inputMode="url"
					autoCapitalize="none"
					autoCorrect="off"
					spellCheck={false}
					maxLength={300}
					className="h-9 flex-1 border-0 bg-transparent px-0 font-mono text-[13px] shadow-none focus-visible:ring-0 dark:bg-transparent"
				/>
				{canRemove && (
					<button
						type="button"
						onClick={onRemove}
						aria-label="Remove link"
						className="grid size-8 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground"
					>
						<X aria-hidden="true" className="size-4" />
					</button>
				)}
			</div>
			{error && (
				<p role="alert" className="text-xs text-pretty text-destructive">
					{error}
				</p>
			)}
		</div>
	);
}
