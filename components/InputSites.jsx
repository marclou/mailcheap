"use client";

import { useState } from "react";
import { Plus, X } from "lucide-react";
import ImageFavicon from "@/components/ImageFavicon";
import { normalizeDomain } from "@/lib/signup-form";
import { cn } from "@/lib/utils";

// Sites as chips with their favicons: Enter, a comma, a space or leaving the field adds what's typed, kept as its domain
// (https://www.example.com/blog is example.com), and Backspace in the empty field takes the last one off. Under it, the
// account's own domains it doesn't list yet, a click each. onProblem: what's typed isn't a site, or null again.
export default function InputSites({ value, onChange, suggestions = [], max, onProblem, label = "Your sites" }) {
	const [text, setText] = useState("");
	const isFull = value.length >= max;
	const shown = isFull ? [] : suggestions.filter((domain) => !value.includes(domain));

	function add(...raws) {
		const typed = raws.map((raw) => raw.trim()).filter(Boolean);
		const domains = typed.map(normalizeDomain);
		const wrong = typed.find((_, index) => !domains[index]);
		const next = [...new Set([...value, ...domains.filter(Boolean)])].slice(0, Math.max(max, value.length));
		if (next.length > value.length) onChange(next);
		onProblem?.(wrong ? `${wrong} isn't a site's address. Use one like example.com` : null);
		setText(wrong ?? "");
		return typed.length > 0;
	}

	function remove(domain) {
		onChange(value.filter((item) => item !== domain));
	}

	function onKeyDown(event) {
		if ((event.key === "Enter" || event.key === ",") && text.trim()) {
			event.preventDefault();
			add(text);
		} else if (event.key === "Enter") event.preventDefault();
		else if (event.key === "Backspace" && !text && value.length > 0) remove(value.at(-1));
	}

	function onTextChange(event) {
		const next = event.target.value;
		onProblem?.(null);
		if (next.trim() && /[\s,]/.test(next)) return void add(...next.split(/[\s,]+/));
		setText(next);
	}

	return (
		<div className="flex flex-col gap-3">
			<div
				className={cn(
					"flex min-h-9 flex-wrap items-center gap-1 rounded-lg bg-background px-1.5 py-1 shadow-border transition-shadow duration-150",
					"focus-within:ring-3 focus-within:ring-ring/50"
				)}
			>
				{value.map((domain) => (
					<span key={domain} className="inline-flex h-6 max-w-full items-center gap-1.5 rounded-md bg-muted pr-0.5 pl-1.5 text-xs text-foreground animate-enter">
						<ImageFavicon domain={domain} size={14} className="rounded-[3px]" />
						<span className="truncate">{domain}</span>
						<button
							type="button"
							onClick={() => remove(domain)}
							aria-label={`Remove ${domain}`}
							className="grid size-5 place-items-center rounded text-muted-foreground transition-colors duration-150 hover:bg-background hover:text-foreground"
						>
							<X className="size-3" />
						</button>
					</span>
				))}
				<input
					value={text}
					onChange={onTextChange}
					onKeyDown={onKeyDown}
					onBlur={() => text.trim() && add(text)}
					placeholder={isFull ? "" : value.length > 0 ? "Add another" : "Any site. Type one, like example.com"}
					aria-label={label}
					disabled={isFull}
					inputMode="url"
					autoCapitalize="none"
					autoCorrect="off"
					spellCheck={false}
					maxLength={253}
					className="h-6 min-w-24 flex-1 bg-transparent px-1 text-sm outline-none placeholder:text-muted-foreground"
				/>
				{text.trim() && (
					<kbd aria-hidden="true" className="mr-0.5 shrink-0 rounded-md px-1.5 py-0.5 font-sans text-[11px] text-muted-foreground shadow-border animate-fade-in">
						Enter ↵
					</kbd>
				)}
			</div>
			{shown.length > 0 && (
				<div className="flex flex-wrap items-center gap-1.5">
					<span className="text-xs text-muted-foreground">Your domains</span>
					{shown.map((domain) => (
						<button
							key={domain}
							type="button"
							onClick={() => add(domain)}
							className="inline-flex h-6 max-w-full items-center gap-1.5 rounded-md pr-2 pl-1.5 text-xs text-foreground shadow-border transition-colors duration-150 animate-fade-in hover:bg-muted"
						>
							<Plus aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
							<ImageFavicon domain={domain} size={14} className="rounded-[3px]" />
							<span className="truncate">{domain}</span>
						</button>
					))}
				</div>
			)}
		</div>
	);
}
