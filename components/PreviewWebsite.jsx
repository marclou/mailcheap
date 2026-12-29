import { Rss } from "lucide-react";
import AvatarNewsletter from "@/components/AvatarNewsletter";
import BadgeDate from "@/components/BadgeDate";
import LinksSocial from "@/components/LinksSocial";
import { ScopeTheme } from "@/components/PreviewTheme";
import { CardConfirmEmail, StatusSubscribed } from "@/components/StatusSubscribe";
import { getReaderTexts, getTextUnderForm, hasPendingHint } from "@/lib/reader-texts";
import { cn } from "@/lib/utils";
import { readWebsiteFirstName } from "@/lib/website-signup";

// The Website editor's preview of the website's home page (app/archive/[slug]), with the draft's description, social
// links, signup texts and first name field before they're saved, in the site's own blocks and order: header, hero, issues, footer. Its
// layout follows the preview's width, as the site's follows the screen's. view: the signup form (home), what it turns
// into once someone signs up (subscribed) or while they still have to confirm (pending). readers: shown from
// MIN_READERS_SHOWN, as on the site. issues: the latest ones the site lists, each with its picture in light and dark;
// without any, samples. mode: light or dark, as theme's appearance or the editor's picker gives it.
export default function PreviewWebsite({ theme, mode, newsletter, draft, view = "home", readers = 0, issues = [] }) {
	const texts = getReaderTexts(draft.texts);
	const asksFirstName = readWebsiteFirstName(draft) !== "off";
	const description = draft.description.trim();
	const [latest, ...rest] = issues.length > 0 ? issues : SAMPLE_ISSUES;
	const shownMode = mode ?? theme.mode;

	return (
		<ScopeTheme theme={theme} mode={mode} className="@container theme-transitions flex min-h-full flex-col">
			<header className="sticky top-0 z-10 border-b border-border/60 bg-background/80 backdrop-blur-md">
				<div className="flex h-12 items-center justify-between gap-3 px-5">
					<span className="flex min-w-0 items-center gap-2 text-sm font-medium tracking-tight [font-family:var(--theme-font-heading)]">
						<AvatarNewsletter newsletter={newsletter} size={24} />
						<span className="truncate">{newsletter.name}</span>
					</span>
					<ButtonMock className="h-7 px-3 text-xs">{texts.subscribe}</ButtonMock>
				</div>
			</header>

			<section className="relative isolate">
				<div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-80 bg-dots" />
				<div className="mx-auto flex max-w-lg flex-col items-center px-5 pt-12 pb-12 text-center @2xl:pt-16">
					<AvatarNewsletter newsletter={newsletter} size={56} className="rounded-2xl shadow-[0_8px_24px_-8px_rgb(0_0_0/0.25)]" />
					<p className="mt-5 text-3xl font-theme-heading text-balance @2xl:text-4xl">{newsletter.name}</p>
					{description && <p className="mt-3 text-muted-foreground text-balance">{description}</p>}
					<div className="mt-7 w-full max-w-sm">
						{view === "subscribed" ? (
							<StatusSubscribed texts={texts} />
						) : view === "pending" ? (
							<CardConfirmEmail email="you@example.com" texts={texts} hasHint={hasPendingHint(draft.texts)} />
						) : (
							<div className="flex flex-col gap-2">
								{asksFirstName && (
									<div className="flex h-11 items-center rounded-xl bg-background p-1.5 shadow-border">
										<span className="min-w-0 flex-1 truncate px-2.5 text-left text-sm text-muted-foreground">{texts.firstName}</span>
									</div>
								)}
								<div className="flex items-center gap-1.5 rounded-xl bg-background p-1.5 shadow-border">
									<span className="min-w-0 flex-1 truncate px-2.5 text-left text-sm text-muted-foreground">you@example.com</span>
									<ButtonMock className="h-8 min-w-20 px-4 text-sm">{texts.subscribe}</ButtonMock>
								</div>
							</div>
						)}
					</div>
					<div className="mt-4 flex flex-col items-center gap-4">
						<p className="text-sm text-muted-foreground tabular-nums text-balance">{getTextUnderForm(texts, readers)}</p>
						<LinksSocial links={draft.socialLinks} />
					</div>
				</div>
			</section>

			<section className="px-5 pb-12">
				<h2 className="mb-4 text-sm font-medium text-muted-foreground">Latest issue</h2>
				<CardIssueMock issue={latest} mode={shownMode} isFeatured />
			</section>
			{rest.length > 0 && (
				<section className="px-5 pb-12">
					<h2 className="mb-6 border-b border-border/60 pb-4 text-sm font-medium text-muted-foreground">All issues</h2>
					<ol className="grid gap-x-6 gap-y-10 @lg:grid-cols-2">
						{rest.map((issue) => (
							<li key={issue.id}>
								<CardIssueMock issue={issue} mode={shownMode} />
							</li>
						))}
					</ol>
				</section>
			)}

			<footer className="mt-auto border-t border-border/60">
				<div className="grid gap-5 px-5 pt-8 pb-5 @lg:grid-cols-[minmax(0,1fr)_auto] @lg:items-end">
					<div className="flex flex-col gap-2.5">
						<span className="flex items-center gap-2 text-sm font-medium tracking-tight [font-family:var(--theme-font-heading)]">
							<AvatarNewsletter newsletter={newsletter} size={24} />
							{newsletter.name}
						</span>
						{description && <p className="max-w-sm text-sm text-muted-foreground text-pretty">{description}</p>}
					</div>
					<LinksSocial links={draft.socialLinks} className="-ml-2.5 @lg:-mr-2.5 @lg:ml-0" />
				</div>
				<div className="flex flex-wrap items-center gap-x-4 px-5 pb-8 text-xs text-muted-foreground">
					<p className="tabular-nums">© {new Date().getFullYear()} {newsletter.name}</p>
					<span className="inline-flex items-center gap-1.5 font-medium">
						<Rss className="size-3.5" aria-hidden="true" />
						RSS
					</span>
				</div>
			</footer>
		</ScopeTheme>
	);
}

// An issue as the site's cards show it (components/CardIssue.jsx), in the preview's mode.
function CardIssueMock({ issue, mode, isFeatured = false }) {
	const image = issue.images?.[mode];
	return (
		<div className={cn("flex flex-col gap-4", isFeatured && "@2xl:grid @2xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] @2xl:items-center @2xl:gap-8")}>
			<div className="relative aspect-[1200/630] overflow-hidden rounded-xl bg-muted outline -outline-offset-1 outline-foreground/10">
				{image ? (
					// eslint-disable-next-line @next/next/no-img-element -- the issue's own picture, or its generated card, as the site shows it
					<img src={image} alt="" loading="lazy" className="absolute inset-0 size-full object-cover" />
				) : (
					<span
						aria-hidden="true"
						className="absolute inset-0 bg-[linear-gradient(135deg,var(--primary),color-mix(in_oklab,var(--primary)_30%,var(--background)))]"
					/>
				)}
			</div>
			<div className="flex flex-col gap-2">
				{issue.date && (
					<p className="text-sm text-muted-foreground">
						<BadgeDate date={issue.date} />
					</p>
				)}
				<h3 className={cn("font-theme-heading text-balance", isFeatured ? "text-2xl" : "text-lg leading-snug")}>{issue.subject}</h3>
				{issue.previewText && (
					<p className={cn("text-muted-foreground text-pretty", !isFeatured && "line-clamp-2")}>{issue.previewText}</p>
				)}
			</div>
		</div>
	);
}

function ButtonMock({ className, children }) {
	return (
		<span
			className={cn(
				"inline-flex shrink-0 items-center justify-center rounded-md bg-primary font-medium whitespace-nowrap text-primary-foreground",
				className
			)}
		>
			{children}
		</span>
	);
}

const SAMPLE_ISSUES = [
	{ id: "sample-1", subject: "Notes from the road", previewText: "Here's what I found this week, in five minutes or less." },
	{ id: "sample-2", subject: "What I'd do again", previewText: "One thing that worked, and one I'd skip next time." },
	{ id: "sample-3", subject: "The long way round", previewText: "Why the slower path was the right one this month." },
];
