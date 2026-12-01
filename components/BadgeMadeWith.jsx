import LogoMailcheap from "@/components/LogoMailcheap";
import { getAppUrl } from "@/lib/config";

// At the bottom of a newsletter's website on MailCheap Cloud. The visits it brings count as the newsletter's.
export default function BadgeMadeWith({ slug }) {
	const query = new URLSearchParams({ utm_source: slug, utm_medium: "website", utm_campaign: "made-with" });
	return (
		<a
			href={`${getAppUrl()}/?${query}`}
			target="_blank"
			rel="noopener"
			className="group inline-flex h-8 items-center gap-2 rounded-full pr-3.5 pl-3 text-xs whitespace-nowrap text-muted-foreground inset-ring inset-ring-border transition-[color,background-color,scale] duration-150 ease-out outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 active:scale-[0.97]"
		>
			<LogoMailcheap className="size-4 transition-transform duration-200 ease-out group-hover:translate-x-0.5 group-hover:-translate-y-0.5 motion-reduce:transition-none" />
			<span>
				Made with <span className="font-semibold text-foreground">MailCheap</span>
			</span>
		</a>
	);
}
