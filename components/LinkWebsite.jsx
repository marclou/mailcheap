import { ArrowUpRight } from "lucide-react";
import ImageFavicon from "@/components/ImageFavicon";
import { cn } from "@/lib/utils";

// A website in a new tab, which learns nothing of the page that opened it: its favicon, its address without https:// and
// an arrow. Nothing for an address that isn't http(s), or that carries a username or password.
export default function LinkWebsite({ href, className }) {
	const url = toWebUrl(href);
	if (!url) return null;
	return (
		<a
			href={url.href}
			target="_blank"
			rel="noopener noreferrer"
			className={cn(
				"inline-flex max-w-full items-center gap-1.5 align-bottom underline decoration-foreground/30 underline-offset-4 transition-colors duration-150 hover:decoration-foreground",
				className
			)}
		>
			<ImageFavicon domain={url.hostname} size={14} />
			<span className="truncate">{`${url.host}${url.pathname}`.replace(/\/$/, "")}</span>
			<ArrowUpRight className="size-3.5 shrink-0" aria-hidden="true" />
		</a>
	);
}

function toWebUrl(href) {
	try {
		const url = new URL(href);
		return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url : null;
	} catch {
		return null;
	}
}
