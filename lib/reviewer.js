import "server-only";
import { siteExtensions } from "@/lib/site-extensions";

// What follows "a person at MailCheap" on the dashboard's cards and in the review emails while something waits for one:
// MailCheap Cloud's word on who that is (siteExtensions.reviewerAside), in parentheses, or nothing.
export function getReviewerAside() {
	const aside = siteExtensions.reviewerAside?.trim();
	return aside ? ` (${aside})` : "";
}
