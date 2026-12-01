import Link from "next/link";
import LinkWebsite from "@/components/LinkWebsite";
import { cn } from "@/lib/utils";

const TONES = { danger: "text-red-600 dark:text-red-400", muted: "text-muted-foreground" };

// A row's lines on an admin page, as siteExtensions.getSenderAdminRows gives them: { website, text, link: { href, label },
// tone }. website: a domain, linked to its home page ahead of the text.
export default function ListAdminItems({ items }) {
	if (items.length === 1 && !items[0].website && !items[0].link && !items[0].tone) return <span className="text-pretty">{items[0].text}</span>;
	return (
		<ul className="flex flex-col gap-0.5">
			{items.map(({ website, text, link, tone }, index) => (
				<li key={index} className={cn("text-pretty", TONES[tone])}>
					{website && <LinkWebsite href={`https://${website}`} />}
					{website && text && " · "}
					{text}
					{link && (
						<>
							{" "}
							<Link href={link.href} className="font-medium underline decoration-current/30 underline-offset-4">
								{link.label}
							</Link>
						</>
					)}
				</li>
			))}
		</ul>
	);
}
