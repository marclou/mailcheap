import { Rss } from "lucide-react";
import AvatarNewsletter from "@/components/AvatarNewsletter";
import BadgeMadeWith from "@/components/BadgeMadeWith";
import LinksSocial from "@/components/LinksSocial";
import PickerMode from "@/components/PickerMode";
import { isCloud } from "@/lib/config";
import { currentYear } from "@/lib/format";
import { resolveTheme } from "@/lib/themes";

// Readers pick light or dark only where the theme's appearance leaves it to them.
export default function FooterArchive({ newsletter, indexHref, rssHref }) {
	const isModePicked = resolveTheme(newsletter.theme).appearance === "auto";
	return (
		<footer className="border-t border-border/60">
			<div className="mx-auto grid max-w-5xl gap-6 px-5 pt-10 pb-6 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
				<div className="flex flex-col gap-3">
					<a href={indexHref} className="flex items-center gap-2.5 font-medium tracking-tight [font-family:var(--theme-font-heading)]">
						<AvatarNewsletter newsletter={newsletter} size={28} />
						{newsletter.name}
					</a>
					{newsletter.description && (
						<p className="max-w-sm text-sm text-muted-foreground text-pretty">{newsletter.description}</p>
					)}
				</div>
				<LinksSocial links={newsletter.socialLinks} className="-ml-2.5 sm:-mr-2.5 sm:ml-0" />
			</div>
			<div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-x-4 gap-y-3 px-5 pb-10">
				<div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
					<p className="tabular-nums">© {currentYear()} {newsletter.name}</p>
					<a
						href={rssHref}
						type="application/rss+xml"
						className="inline-flex min-h-8 items-center gap-1.5 font-medium transition-colors hover:text-foreground"
					>
						<Rss className="size-3.5" aria-hidden="true" />
						RSS
					</a>
				</div>
				<div className="flex items-center gap-2">
					{isCloud() && <BadgeMadeWith slug={newsletter.slug} />}
					{isModePicked && <PickerMode />}
				</div>
			</div>
		</footer>
	);
}
