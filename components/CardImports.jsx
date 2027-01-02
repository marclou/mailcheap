"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, Check, ChevronDown, Loader2, X } from "lucide-react";
import { getImports } from "@/app/(app)/contacts/actions";
import ListLeftOut from "@/components/ListLeftOut";
import { formatNumber } from "@/lib/format";
import { DROP_REASONS } from "@/lib/import-checks";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

const POLL_MS = 2500;
// A finished import stays on the page this long, unless dismissed.
const RECENT_MS = 24 * 60 * 60 * 1000;
const DISMISSED_KEY = "mailcheap:dismissed-imports";
const DISMISSED_EVENT = "mailcheap:dismissed-imports";

// The newsletter's imports going on in the background, and the ones that just finished: counts as the rows go in, a
// toast when one finishes. imports: lib/import-jobs.js toImportView, newest first; the page sends new ones on refresh.
// beehiivImport: the latest from beehiiv (lib/beehiiv-import.js toBeehiivView), whose posts have a line of their own.
export default function CardImports({ newsletterId, imports: initialImports, beehiivImport: initialBeehiiv = null }) {
	const router = useRouter();
	const [state, setState] = useState({ from: initialImports, imports: initialImports, beehiiv: initialBeehiiv });
	if (state.from !== initialImports) setState({ from: initialImports, imports: initialImports, beehiiv: initialBeehiiv });
	const { imports, beehiiv } = state;
	const dismissedValue = useSyncExternalStore(subscribeDismissed, readDismissedValue, () => "[]");
	const dismissed = useMemo(() => parseDismissed(dismissedValue), [dismissedValue]);
	const statuses = useRef(new Map(initialImports.map((item) => [item.importId, item.status])));
	const isRunning = beehiiv?.status === "processing" || imports.some((item) => item.status === "processing");

	useEffect(() => {
		if (!isRunning) return;
		let isCancelled = false;
		const timer = setInterval(async () => {
			const result = await getImports(newsletterId);
			if (!isCancelled && Array.isArray(result?.imports)) setState((current) => ({ ...current, imports: result.imports, beehiiv: result.beehiiv }));
		}, POLL_MS);
		return () => {
			isCancelled = true;
			clearInterval(timer);
		};
	}, [isRunning, newsletterId]);

	// An import this page saw running that just finished: a toast, and the list shows its contacts.
	useEffect(() => {
		let hasFinished = false;
		for (const item of imports) {
			if (statuses.current.get(item.importId) === "processing" && item.status !== "processing") {
				notifyFinished(item);
				hasFinished = true;
			}
		}
		statuses.current = new Map(imports.map((item) => [item.importId, item.status]));
		if (hasFinished) router.refresh();
	}, [imports, router]);

	function dismiss(importId) {
		try {
			localStorage.setItem(DISMISSED_KEY, JSON.stringify([...dismissed, importId].slice(-20)));
		} catch {}
		window.dispatchEvent(new Event(DISMISSED_EVENT));
	}

	const isShown = (item) => item.status === "processing" || (isRecent(item) && !dismissed.includes(item.importId));
	const shown = imports.filter(isShown);
	const hasPosts = Boolean(beehiiv) && isShown(beehiiv) && hasPostsToShow(beehiiv);
	if (shown.length === 0 && !hasPosts) return null;
	return (
		<div className="flex flex-col gap-2">
			{shown.map((item) => (
				<RowImport key={item.importId} item={item} onDismiss={() => dismiss(item.importId)} />
			))}
			{hasPosts && <RowPosts item={beehiiv} onDismiss={() => dismiss(beehiiv.importId)} />}
		</div>
	);
}

function RowImport({ item, onDismiss }) {
	const [isOpen, setIsOpen] = useState(false);
	const dropped = Object.entries(item.dropped).filter(([, count]) => count > 0);
	const droppedTotal = dropped.reduce((sum, [, count]) => sum + count, 0);
	const isRunning = item.status === "processing";
	const name = item.source === "beehiiv" ? `subscribers from ${item.fileName || "beehiiv"}` : item.fileName || "contacts";
	return (
		<div className="rounded-xl px-4 py-3 shadow-border animate-enter">
			<div className="flex items-center gap-3">
				<IconStatus status={item.status} />
				<div className="min-w-0 flex-1">
					<p className="truncate text-sm font-medium">
						{isRunning ? `Importing ${name}` : item.status === "failed" ? `Import of ${name} stopped` : `Imported ${name}`}
					</p>
					<p className="truncate text-xs text-muted-foreground tabular-nums">{describeProgress(item, droppedTotal)}</p>
				</div>
				{!isRunning && (droppedTotal > 0 || isOpen) && (
					<button
						type="button"
						onClick={() => setIsOpen((open) => !open)}
						aria-expanded={isOpen}
						className="flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
					>
						Left out
						<ChevronDown className={cn("size-3.5 transition-transform duration-200", isOpen && "rotate-180")} aria-hidden="true" />
					</button>
				)}
				{!isRunning && <ButtonDismiss onClick={onDismiss} />}
			</div>
			{isRunning && <BarProgress share={getShare(item)} />}
			{isOpen && (
				<div className="mt-3 flex flex-col gap-3 border-t border-border/60 pt-3">
					{dropped.length > 0 && (
						<ul className="flex flex-col gap-1 text-xs text-muted-foreground">
							{dropped.map(([reason, count]) => (
								<li key={reason} className="flex justify-between gap-4">
									<span>{DROP_REASONS[reason] ?? reason}</span>
									<span className="text-foreground tabular-nums">{formatNumber(count)}</span>
								</li>
							))}
						</ul>
					)}
					<ListLeftOut importId={item.importId} />
				</div>
			)}
		</div>
	);
}

// Its contacts first, then its posts: until they're counted there's nothing to say of them, and an import that stopped
// before them says so on its contacts' line.
function hasPostsToShow({ status, contacts, posts }) {
	if (!posts) return false;
	if (status === "failed") return contacts?.status !== "failed";
	return posts.total !== null || contacts?.status !== "processing";
}

function RowPosts({ item, onDismiss }) {
	const { status, publication, posts } = item;
	const isRunning = status === "processing";
	const title = isRunning
		? `Importing posts from ${publication}`
		: status === "failed"
			? `Import of posts from ${publication} stopped`
			: posts.total > 0
				? `Imported ${formatNumber(posts.published)} ${posts.published === 1 ? "post" : "posts"} from ${publication}`
				: `No new posts from ${publication}`;
	const detail = describePosts(item);
	return (
		<div className="rounded-xl px-4 py-3 shadow-border animate-enter">
			<div className="flex items-center gap-3">
				<IconStatus status={status} />
				<div className="min-w-0 flex-1">
					<p className="truncate text-sm font-medium">{title}</p>
					{detail && <p className="text-xs text-pretty text-muted-foreground tabular-nums">{detail}</p>}
				</div>
				{posts.published > 0 && (
					<Link
						href="/campaigns"
						className="shrink-0 rounded-md px-1.5 py-1 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
					>
						See them
					</Link>
				)}
				{!isRunning && <ButtonDismiss onClick={onDismiss} />}
			</div>
			{isRunning && !posts.isInReview && <BarProgress share={posts.total ? countPosts(posts) / posts.total : 0} />}
		</div>
	);
}

function countPosts({ published, held, drafts, skipped }) {
	return published + held + drafts + skipped;
}

function describePosts({ status, error, posts }) {
	const counts = [
		posts.held > 0 && `${formatNumber(posts.held)} being checked`,
		posts.drafts > 0 && `${formatNumber(posts.drafts)} kept as ${posts.drafts === 1 ? "a draft" : "drafts"}`,
		posts.skipped > 0 && `${formatNumber(posts.skipped)} left out`,
	];
	if (status === "processing") {
		if (posts.total === null) return "Finding them";
		if (posts.isInReview) return "They go on your website once MailCheap has reviewed your newsletter";
		counts.unshift(`${formatNumber(countPosts(posts))} of ${formatNumber(posts.total)}`);
	}
	if (status === "failed") counts.unshift(error);
	return counts.filter(Boolean).join(" · ");
}

function BarProgress({ share }) {
	return (
		<div className="mt-3 h-1 overflow-hidden rounded-full bg-muted">
			<div className="h-full rounded-full bg-foreground transition-[width] duration-500" style={{ width: `${Math.max(share, 0.02) * 100}%` }} />
		</div>
	);
}

function ButtonDismiss({ onClick }) {
	return (
		<button
			type="button"
			onClick={onClick}
			aria-label="Dismiss"
			className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
		>
			<X className="size-4" />
		</button>
	);
}

function IconStatus({ status }) {
	if (status === "processing") return <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" aria-hidden="true" />;
	if (status === "failed") return <AlertTriangle className="size-4 shrink-0 text-amber-500" aria-hidden="true" />;
	return (
		<span className="grid size-5 shrink-0 place-items-center rounded-full bg-emerald-500 text-white" aria-hidden="true">
			<Check className="size-3" strokeWidth={3} />
		</span>
	);
}

// "Receiving the file: 8,000 of 20,000 rows", "12,000 of 20,000 rows · 11,800 added", "18,000 added · 300 already
// there · 200 left out".
function describeProgress(item, droppedTotal) {
	const counts = [
		`${formatNumber(item.created)} added`,
		item.existing > 0 && `${formatNumber(item.existing)} already there`,
		droppedTotal > 0 && `${formatNumber(droppedTotal)} left out`,
	].filter(Boolean);
	if (item.status === "failed") return [item.error, ...(item.processed > 0 ? counts : [])].filter(Boolean).join(" · ");
	if (item.status !== "processing") return counts.join(" · ");
	if (isReadingList(item)) return ["Reading your list", item.created > 0 && counts[0]].filter(Boolean).join(" · ");
	const total = item.total ?? item.received;
	const progress =
		item.total && item.received < item.total
			? `Receiving the file: ${formatNumber(item.received)} of ${formatNumber(item.total)} rows`
			: `${formatNumber(item.processed)} of ${formatNumber(total)} rows`;
	return [progress, item.processed > 0 && counts[0]].filter(Boolean).join(" · ");
}

// Its rows still come from beehiiv, which doesn't say how many there are.
function isReadingList(item) {
	return item.source === "beehiiv" && !item.total;
}

function getShare(item) {
	if (isReadingList(item)) return 0;
	const total = item.total ?? item.received;
	return total ? Math.min(1, item.processed / total) : 0;
}

export function notifyFinished(item) {
	const name = item.fileName || "contacts";
	if (item.status === "failed") return void toast.error(`Import of ${name} stopped`, { description: item.error });
	const droppedTotal = Object.values(item.dropped).reduce((sum, count) => sum + count, 0);
	toast.success(`Imported ${formatNumber(item.created)} new ${item.created === 1 ? "contact" : "contacts"}`, {
		description: [
			item.existing > 0 && `${formatNumber(item.existing)} already there`,
			droppedTotal > 0 && `${formatNumber(droppedTotal)} left out`,
		]
			.filter(Boolean)
			.join(" · ") || undefined,
	});
}

function isRecent(item) {
	return Boolean(item.finishedAt) && Date.now() - new Date(item.finishedAt).getTime() < RECENT_MS;
}

// Dismissed imports stay dismissed in this browser, in every tab.
function subscribeDismissed(onChange) {
	window.addEventListener("storage", onChange);
	window.addEventListener(DISMISSED_EVENT, onChange);
	return () => {
		window.removeEventListener("storage", onChange);
		window.removeEventListener(DISMISSED_EVENT, onChange);
	};
}

function readDismissedValue() {
	try {
		return localStorage.getItem(DISMISSED_KEY) ?? "[]";
	} catch {
		return "[]";
	}
}

function parseDismissed(value) {
	try {
		const ids = JSON.parse(value);
		return Array.isArray(ids) ? ids.filter((id) => typeof id === "string") : [];
	} catch {
		return [];
	}
}
