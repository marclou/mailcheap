"use client";

import { useLayoutEffect, useRef } from "react";
import CalendarMonth from "@/components/CalendarMonth";
import { fromDayKey, toDayKey } from "@/lib/calendar";
import { atDay, getDayTimes } from "@/lib/schedule";
import { minutesIn, shiftDateKey, toDateKey } from "@/lib/time-zone";
import { cn } from "@/lib/utils";

const MAX_DAYS_AHEAD = 365;

// A month to pick the day in, and that day's times beside it, on the clock of the time zone it's scheduled in, which
// can be another than the browser's: its today, its days and their times. Past days and times can't be picked, nor
// days over a year ahead.
export default function PickerSendTime({ value, timeZone, onChange }) {
	const now = new Date();
	const todayKey = toDateKey(now, timeZone);
	const dayKey = toDateKey(value, timeZone);
	const today = fromDayKey(todayKey);
	const listRef = useRef(null);
	const selectedMinutes = minutesIn(value, timeZone);
	const times = getDayTimes({ key: dayKey, value, timeZone, now: now.getTime() });

	// The day's list starts on its selected time.
	useLayoutEffect(() => {
		const list = listRef.current;
		const selected = list?.querySelector('[aria-checked="true"]');
		if (selected) list.scrollTop = selected.offsetTop - (list.clientHeight - selected.clientHeight) / 2;
	}, [dayKey, timeZone]);

	return (
		<div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_8.5rem] sm:gap-5">
			<CalendarMonth
				selected={fromDayKey(dayKey)}
				today={today}
				min={today}
				max={fromDayKey(shiftDateKey(todayKey, MAX_DAYS_AHEAD - 1))}
				onSelect={(day) => onChange(atDay(toDayKey(day), value, timeZone))}
			/>
			<div className="relative min-h-0">
				<div
					ref={listRef}
					role="radiogroup"
					aria-label="Time"
					className="relative grid max-h-52 grid-cols-3 content-start gap-1 overflow-y-auto overscroll-contain sm:absolute sm:inset-0 sm:max-h-none sm:grid-cols-1"
				>
					{times.map(({ minutes, at }) => {
						const isSelected = minutes === selectedMinutes;
						return (
							<button
								key={minutes}
								type="button"
								role="radio"
								aria-checked={isSelected}
								onClick={() => onChange(at)}
								className={cn(
									"h-9 shrink-0 rounded-lg text-sm tabular-nums outline-none transition-colors duration-150 focus-visible:ring-3 focus-visible:ring-ring/50",
									isSelected ? "bg-foreground font-medium text-background" : "hover:bg-muted"
								)}
							>
								{at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone })}
							</button>
						);
					})}
				</div>
			</div>
		</div>
	);
}
