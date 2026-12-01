import { Fragment } from "react";
import Link from "next/link";

// The issues a hold keeps, on one line of its card (components/CardHold.jsx), each linking to its page. label: what
// happens to them, like "Waiting".
export default function ListHeldIssues({ label, campaigns }) {
	if (campaigns.length === 0) return null;

	return (
		<p className="truncate text-sm">
			<span className="text-muted-foreground">{label}: </span>
			{campaigns.map(({ id, subject }, index) => (
				<Fragment key={id}>
					{index > 0 && ", "}
					<Link href={`/campaigns/${id}`} className="font-medium underline decoration-foreground/30 underline-offset-4 hover:decoration-foreground">
						{subject || "Untitled"}
					</Link>
				</Fragment>
			))}
		</p>
	);
}
