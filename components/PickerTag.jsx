"use client";

import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { Check, ChevronDown, Plus, Search, Tag } from "lucide-react";
import InputTags from "@/components/InputTags";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { MAX_TAG_LENGTH } from "@/lib/contact-fields";
import { formatNumber } from "@/lib/format";
import { MAX_LISTED_TAGS, cleanSearch, filterTags, listTagOptions, moveActive } from "@/lib/tag-search";
import { cn } from "@/lib/utils";

const SEARCH_DELAY_MS = 200;

// One tag, picked from the newsletter's or typed. tags: [{ name, contacts }], the most used first, as the page loaded them.
// When the page loaded as many as it lists, there are more: onSearch(search) finds them on the server.
export default function PickerTag({ value, onChange, tags = [], onSearch, placeholder = "Pick a tag", label = "Tag" }) {
	const listId = useId();
	const inputRef = useRef(null);
	const listRef = useRef(null);
	const [isOpen, setIsOpen] = useState(false);
	const [search, setSearch] = useState("");
	const [activeIndex, setActiveIndex] = useState(0);
	const { found, isLoading, query } = useTagSearch(tags, search, onSearch);
	const options = listTagOptions(found, search);
	const active = options[activeIndex];

	useEffect(() => {
		listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
	}, [activeIndex]);

	function open(next) {
		setIsOpen(next);
		setSearch("");
		setActiveIndex(0);
	}

	function pick(name) {
		onChange(name);
		open(false);
	}

	function onKeyDown(event) {
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			setActiveIndex(moveActive(activeIndex, event.key, options.length));
		} else if (event.key === "Enter") {
			event.preventDefault();
			if (active) pick(active.name);
		}
	}

	return (
		<Popover open={isOpen} onOpenChange={open}>
			<PopoverTrigger
				aria-label={value ? `${label}: ${value}` : label}
				className={cn(
					"flex h-9 w-full items-center gap-2 rounded-lg border border-input bg-transparent pr-2 pl-2.5 text-left text-sm outline-none transition-colors",
					"focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30 dark:hover:bg-input/50"
				)}
			>
				<Tag aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
				<span className={cn("min-w-0 flex-1 truncate", !value && "text-muted-foreground")}>{value || placeholder}</span>
				<ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
			</PopoverTrigger>
			<PopoverContent
				align="start"
				aria-label={label}
				onOpenAutoFocus={(event) => {
					event.preventDefault();
					inputRef.current?.focus();
				}}
				className="flex w-(--radix-popover-trigger-width) min-w-64 flex-col overflow-hidden p-0"
			>
				<div className="flex h-10 shrink-0 items-center gap-2 border-b border-border/60 px-3">
					<Search aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
					<input
						ref={inputRef}
						type="text"
						role="combobox"
						aria-label="Search tags"
						aria-autocomplete="list"
						aria-expanded="true"
						aria-controls={listId}
						aria-activedescendant={active ? `${listId}-${activeIndex}` : undefined}
						placeholder="Search tags"
						autoComplete="off"
						spellCheck={false}
						maxLength={MAX_TAG_LENGTH}
						value={search}
						onChange={(event) => {
							setSearch(event.target.value);
							setActiveIndex(0);
						}}
						onKeyDown={onKeyDown}
						className="h-full min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
					/>
				</div>
				<div className="max-h-64 min-h-0 overflow-y-auto overscroll-contain p-1">
					{found.length === 0 && (
						<p role="status" className="px-2 py-3 text-center text-sm text-muted-foreground">
							{isLoading ? "Searching…" : query ? "No tags match" : "No tags yet"}
						</p>
					)}
					<ul ref={listRef} id={listId} role="listbox" aria-label="Tags">
						{options.map(({ name, contacts, isNew }, index) => (
							<li
								key={isNew ? `new:${name}` : name}
								id={`${listId}-${index}`}
								role="option"
								aria-selected={index === activeIndex}
								onMouseDown={(event) => event.preventDefault()}
								onMouseMove={() => index !== activeIndex && setActiveIndex(index)}
								onClick={() => pick(name)}
								className={cn(
									"flex h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-sm select-none",
									index === activeIndex && "bg-muted",
									isNew && "text-muted-foreground"
								)}
							>
								{isNew ? (
									<>
										<Plus aria-hidden="true" className="size-3.5 shrink-0" />
										<span className="min-w-0 flex-1 truncate">
											Use &ldquo;<span className="text-foreground">{name}</span>&rdquo;
										</span>
									</>
								) : (
									<>
										<Check aria-hidden="true" className={cn("size-3.5 shrink-0", name !== value && "invisible")} />
										<span className="min-w-0 flex-1 truncate">{name}</span>
										<span className="text-xs text-muted-foreground tabular-nums">{formatNumber(contacts)}</span>
									</>
								)}
							</li>
						))}
					</ul>
				</div>
			</PopoverContent>
		</Popover>
	);
}

// In a form with a Save button, the draft also holds the text that hasn't become a chip yet.
export function PickerTagInline({ value, onChange, tags = [], onSearch, inputValue, ...props }) {
	const { found } = useTagSearch(tags, inputValue, onSearch);
	return (
		<InputTags
			{...props}
			inputValue={inputValue}
			value={value ? [value] : []}
			onChange={(picked) => onChange(picked[0] ?? "")}
			suggestions={found}
			max={1}
			label="Tag"
			suggestionsLabel="Your tags"
		/>
	);
}

function useTagSearch(tags, search, onSearch) {
	const [remote, setRemote] = useState(null);
	const searchServer = useEffectEvent((text) => onSearch(text));
	const isRemote = Boolean(onSearch) && tags.length >= MAX_LISTED_TAGS;
	const query = cleanSearch(search);
	const found = isRemote && query ? (remote?.query === query ? remote.tags : filterTags(tags, query)) : filterTags(tags, query);
	const isLoading = isRemote && Boolean(query) && remote?.query !== query;

	useEffect(() => {
		if (!isRemote || !query) return;
		let isCurrent = true;
		const timer = setTimeout(async () => {
			const result = await searchServer(query);
			if (isCurrent) setRemote({ query, tags: result?.tags ?? [] });
		}, SEARCH_DELAY_MS);
		return () => {
			isCurrent = false;
			clearTimeout(timer);
		};
	}, [isRemote, query]);

	return { found, isLoading, query };
}
