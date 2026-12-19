"use client";

import { useId, useMemo, useRef, useState } from "react";
import { Check, ChevronsUpDown, Search } from "lucide-react";
import ImageFlag from "@/components/ImageFlag";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { getLanguage, searchLanguages } from "@/lib/languages";
import { cn } from "@/lib/utils";

// A touch screen's keyboard would cover the list it opens on, so there the search field waits for a tap.
const FINE_POINTER = "(pointer: fine)";
const MAX_QUERY_LENGTH = 40;

// A newsletter's language (lib/languages.js), found by its name in English or in its own words. The search field keeps
// the focus while the list is announced as its options. value: a language's code.
export default function PickerLanguage({ id, value, onChange }) {
	const listId = useId();
	const inputRef = useRef(null);
	const [isOpen, setIsOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [active, setActive] = useState(0);
	const picked = getLanguage(value);
	const options = useMemo(() => searchLanguages(query), [query]);
	const activeIndex = Math.min(active, options.length - 1);
	const optionId = (position) => `${listId}-option-${position}`;

	function changeOpen(next) {
		setIsOpen(next);
		if (!next) return;
		setQuery("");
		setActive(0);
	}

	function changeQuery(event) {
		setQuery(event.target.value);
		setActive(0);
	}

	function pick(option) {
		if (option && option.code !== picked.code) onChange(option.code);
		setIsOpen(false);
	}

	function moveActive(step) {
		if (options.length === 0) return;
		const next = (activeIndex + step + options.length) % options.length;
		setActive(next);
		document.getElementById(optionId(next))?.scrollIntoView({ block: "nearest" });
	}

	function onKeyDown(event) {
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			moveActive(event.key === "ArrowDown" ? 1 : -1);
		} else if (event.key === "Enter") {
			event.preventDefault();
			pick(options[activeIndex]);
		}
	}

	// Opens on the language picked, which Enter keeps until a search or the arrows move on.
	function showPicked(event) {
		event.preventDefault();
		const index = options.findIndex(({ code }) => code === picked.code);
		if (index >= 0) setActive(index);
		if (window.matchMedia(FINE_POINTER).matches) inputRef.current?.focus({ preventScroll: true });
		requestAnimationFrame(() => document.getElementById(optionId(index))?.scrollIntoView({ block: "center" }));
	}

	return (
		<Popover open={isOpen} onOpenChange={changeOpen} modal>
			<PopoverTrigger asChild>
				<button
					id={id}
					type="button"
					className="flex h-9 w-full min-w-0 items-center gap-2.5 rounded-lg border border-input bg-transparent px-2.5 text-left text-base outline-none transition-colors hover:bg-muted/50 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 data-[state=open]:border-ring md:text-sm dark:bg-input/30"
				>
					<ImageFlag country={picked.flag} width={20} />
					<span className="min-w-0 flex-1 truncate">
						{picked.nativeName}
						{picked.nativeName !== picked.name && <span className="text-muted-foreground"> · {picked.name}</span>}
					</span>
					<ChevronsUpDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
				</button>
			</PopoverTrigger>
			<PopoverContent
				align="start"
				collisionPadding={12}
				onOpenAutoFocus={showPicked}
				className="flex max-h-[min(24rem,var(--radix-popover-content-available-height))] w-(--radix-popover-trigger-width) min-w-[min(18rem,calc(100vw-1.5rem))] flex-col overflow-hidden p-0"
			>
				<div className="flex h-11 shrink-0 items-center gap-2 border-b px-3">
					<Search aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
					<input
						ref={inputRef}
						type="text"
						role="combobox"
						aria-label="Search languages"
						aria-autocomplete="list"
						aria-expanded="true"
						aria-controls={listId}
						aria-activedescendant={options[activeIndex] ? optionId(activeIndex) : undefined}
						placeholder="Search languages"
						autoComplete="off"
						autoCorrect="off"
						autoCapitalize="off"
						spellCheck={false}
						enterKeyHint="go"
						maxLength={MAX_QUERY_LENGTH}
						value={query}
						onChange={changeQuery}
						onKeyDown={onKeyDown}
						className="h-full min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground sm:text-sm"
					/>
				</div>
				<div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1">
					<div id={listId} role="listbox" aria-label="Language">
						{options.map((option, position) => (
							<div
								key={option.code}
								id={optionId(position)}
								role="option"
								aria-selected={activeIndex === position}
								aria-current={option.code === picked.code || undefined}
								onPointerMove={() => setActive(position)}
								onMouseDown={(event) => event.preventDefault()}
								onClick={() => pick(option)}
								className={cn("flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5", activeIndex === position && "bg-muted")}
							>
								<ImageFlag country={option.flag} width={20} />
								<span className="min-w-0 flex-1 truncate text-sm">
									<span lang={option.code} dir={option.dir}>
										{option.nativeName}
									</span>
									{option.nativeName !== option.name && <span className="text-muted-foreground"> · {option.name}</span>}
								</span>
								<Check aria-hidden="true" className={cn("size-4 shrink-0", option.code !== picked.code && "invisible")} />
							</div>
						))}
					</div>
					{options.length === 0 && (
						<p role="status" className="px-2 pt-2 pb-2.5 text-sm text-pretty text-muted-foreground">
							No language matches “{query.trim()}”
						</p>
					)}
				</div>
			</PopoverContent>
		</Popover>
	);
}
