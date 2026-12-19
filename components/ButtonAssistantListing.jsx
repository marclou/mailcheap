import { ArrowUpRight } from "lucide-react";
import IconBrand from "@/components/IconBrand";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

// MailCheap's page in an assistant's own directory (getAssistantListing in lib/docs/mcp-clients.js), in a new tab.
export default function ButtonAssistantListing({ listing, variant = "outline", size, className, iconClassName }) {
	return (
		<Button asChild variant={variant} size={size} className={className}>
			<a href={listing.href} target="_blank" rel="noopener">
				<IconBrand brand={listing.id} className={cn("size-5", iconClassName)} />
				Add to {listing.name}
				<ArrowUpRight data-icon="inline-end" className="opacity-60" />
			</a>
		</Button>
	);
}
