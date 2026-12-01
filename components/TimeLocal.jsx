"use client";

import { readTimeZone, timeZoneLabel } from "@/lib/time-zone";
import { useIsClient } from "@/lib/use-is-client";

// In timeZone, else the browser's. isZoneShown: with its offset then, like GMT-6.
export default function TimeLocal({ value, options, timeZone = null, isZoneShown = false }) {
	const isClient = useIsClient();
	const date = new Date(value);
	const zone = isClient ? (readTimeZone(timeZone) ?? undefined) : undefined;
	const text = isClient && `${date.toLocaleString("en-US", { ...options, timeZone: zone })}${isZoneShown ? ` ${timeZoneLabel(zone, date)}` : ""}`;

	return <time dateTime={date.toISOString()}>{text || null}</time>;
}
