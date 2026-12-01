"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Globe, Search } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { readTimeZone } from "@/lib/time-zone";
import { listTimeZones, searchTimeZones, sortTimeZones, toTimeZoneOption } from "@/lib/time-zone-list";
import { cn } from "@/lib/utils";

// A touch screen's keyboard would cover the list it opens on, so there the search field waits for a tap.
const FINE_POINTER = "(pointer: fine)";
const MAX_QUERY_LENGTH = 60;

// The time zone a send is scheduled in, found by its city, its name, its country or its offset. value: an IANA name.
// at: when it goes out, whose offsets the list shows, since daylight saving time can make them other than today's.
// browserZone: the browser's own, first in the list when it isn't the one picked. The search field keeps the focus
// while the list is announced as its options.
export default function PickerTimeZone({ value, at, browserZone, onChange }) {
	const listId = useId();
	const inputRef = useRef(null);
	const scrollRef = useRef(null);
	const [isOpen, setIsOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [active, setActive] = useState(0);
	const time = at.getTime();
	const picked = useMemo(() => toTimeZoneOption(value, new Date(time)), [value, time]);
	const ownZone = useMemo(() => readTimeZone(browserZone), [browserZone]);
	const all = useMemo(() => (isOpen ? withZones(listTimeZones(new Date(time)), [picked.id, ownZone], time) : []), [isOpen, time, picked.id, ownZone]);
	const found = useMemo(() => searchTimeZones(all, query), [all, query]);
	const own = !query.trim() && ownZone !== picked.id ? (all.find(({ id }) => id === ownZone) ?? null) : null;
	const options = own ? [own, ...found] : found;
	const activeIndex = Math.min(active, options.length - 1);
	const optionId = (position) => `${listId}-option-${position}`;

	// The list takes a moment to build the first time, done while the page is idle so it opens at once.
	useEffect(() => {
		const build = () => listTimeZones();
		if (window.requestIdleCallback) {
			const id = window.requestIdleCallback(build, { timeout: 3000 });
			return () => window.cancelIdleCallback(id);
		}
		const id = window.setTimeout(build, 500);
		return () => window.clearTimeout(id);
	}, []);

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
		if (option && option.id !== picked.id) onChange(option.id);
		setIsOpen(false);
	}

	function moveActive(step) {
		if (options.length === 0) return;
		const next = (activeIndex + step + options.length) % options.length;
		setActive(next);
		scrollToOption(next);
	}

	// Within the list only, so the page stays where it is.
	function scrollToOption(position, isCentered = false) {
		const list = scrollRef.current;
		const option = document.getElementById(optionId(position));
		if (!list || !option) return;
		const top = option.offsetTop - (isCentered ? (list.clientHeight - option.clientHeight) / 2 : 0);
		if (isCentered || top < list.scrollTop) list.scrollTop = top;
		else if (option.offsetTop + option.clientHeight > list.scrollTop + list.clientHeight) list.scrollTop = option.offsetTop + option.clientHeight - list.clientHeight;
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

	// Opens on the time zone picked, which Enter keeps until a search or the arrows move on. The list only has its height
	// once the popover is placed, in the room around it.
	function showPicked(event) {
		event.preventDefault();
		const index = options.findIndex(({ id }) => id === picked.id);
		if (index >= 0) setActive(index);
		if (window.matchMedia(FINE_POINTER).matches) inputRef.current?.focus({ preventScroll: true });
		requestAnimationFrame(() => requestAnimationFrame(() => scrollToOption(index, true)));
	}

	function renderOption(option, position) {
		return (
			<OptionTimeZone
				key={`${position === 0 && own ? "own" : "all"}-${option.id}`}
				id={optionId(position)}
				option={option}
				isActive={activeIndex === position}
				isPicked={option.id === picked.id}
				onPoint={() => setActive(position)}
				onPick={() => pick(option)}
			/>
		);
	}

	return (
		<Popover open={isOpen} onOpenChange={changeOpen} modal>
			<PopoverTrigger asChild>
				<button
					type="button"
					className="inline-flex h-7 max-w-full min-w-0 items-center gap-1.5 rounded-md bg-background px-2 align-middle text-sm font-medium shadow-border outline-none transition-[background-color,scale] duration-150 ease-out hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 active:scale-[0.97] data-[state=open]:bg-muted"
				>
					<Globe aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
					<span className="truncate">
						<span className="sr-only">Time zone: </span>
						{picked.title}
					</span>
					{picked.offset !== picked.title && <span className="shrink-0 text-muted-foreground tabular-nums">{picked.offset}</span>}
					<ChevronDown aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
				</button>
			</PopoverTrigger>
			<PopoverContent
				align="start"
				collisionPadding={12}
				onOpenAutoFocus={showPicked}
				className="flex max-h-[min(26rem,var(--radix-popover-content-available-height))] w-[min(22rem,calc(100vw-1.5rem))] flex-col overflow-hidden p-0"
			>
				<div className="flex h-11 shrink-0 items-center gap-2 border-b px-3">
					<Search aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
					<input
						ref={inputRef}
						type="text"
						role="combobox"
						aria-label="Search time zones"
						aria-autocomplete="list"
						aria-expanded="true"
						aria-controls={listId}
						aria-activedescendant={options[activeIndex] ? optionId(activeIndex) : undefined}
						placeholder="City, country or GMT offset"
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
				<div ref={scrollRef} className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain p-1">
					<div id={listId} role="listbox" aria-label="Time zone">
						{own ? (
							<>
								<GroupTimeZones id={`${listId}-own`} title="Your time zone">
									{renderOption(own, 0)}
								</GroupTimeZones>
								<GroupTimeZones id={`${listId}-all`} title="All time zones">
									{found.map((option, index) => renderOption(option, index + 1))}
								</GroupTimeZones>
							</>
						) : (
							found.map((option, index) => renderOption(option, index))
						)}
					</div>
					{isOpen && options.length === 0 && (
						<p role="status" className="px-2 pt-2 pb-2.5 text-sm text-pretty text-muted-foreground">
							No time zone matches “{query.trim()}”. Try a city, like Chicago, or an offset, like GMT-6.
						</p>
					)}
				</div>
			</PopoverContent>
		</Popover>
	);
}

function GroupTimeZones({ id, title, children }) {
	return (
		<div role="group" aria-labelledby={id}>
			<p id={id} className="px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground">
				{title}
			</p>
			{children}
		</div>
	);
}

function OptionTimeZone({ id, option, isActive, isPicked, onPoint, onPick }) {
	return (
		<div
			id={id}
			role="option"
			aria-selected={isActive}
			aria-current={isPicked || undefined}
			onPointerMove={onPoint}
			onMouseDown={(event) => event.preventDefault()}
			onClick={onPick}
			className={cn("flex cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5", isActive && "bg-muted")}
		>
			<span className="min-w-0 flex-1">
				<span className="block truncate text-sm font-medium">{option.title}</span>
				{option.name && <span className="block truncate text-xs text-muted-foreground">{option.name}</span>}
			</span>
			<span className="shrink-0 text-xs text-muted-foreground tabular-nums">{option.offset}</span>
			<Check aria-hidden="true" className={cn("size-4 shrink-0", !isPicked && "invisible")} />
		</div>
	);
}

// The list with the time zone picked and the browser's, which the browser's own list can leave out, like Etc/GMT+6.
function withZones(list, zones, time) {
	const missing = [...new Set(zones)].filter((zone) => zone && !list.some(({ id }) => id === zone));
	if (missing.length === 0) return list;
	return sortTimeZones([...list, ...missing.map((zone) => toTimeZoneOption(zone, new Date(time)))]);
}
