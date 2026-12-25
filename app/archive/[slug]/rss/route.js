import { getArchiveNewsletter, listPublishedIssues } from "@/lib/archive-data";
import { getArchiveUrls } from "@/lib/archive-hosts";
import { RSS_ISSUE_LIMIT, getIssueDate } from "@/lib/archive-issues";
import { getClientIp, isRateLimited } from "@/lib/rate-limit";
import { escapeHtml } from "@/lib/render-email";

// Feed readers can poll many newsletters from one address. Only cache misses reach these limits.
const PER_IP = { name: "rss-ip", limit: 120, window: "1 m" };
const PER_NEWSLETTER = { name: "rss-newsletter", limit: 600, window: "1 m" };

function tooManyRequests() {
	return new Response("Too many requests", { status: 429, headers: { "Retry-After": "60", "Cache-Control": "no-store" } });
}

// One character outside XML 1.0's range in a subject would break the whole feed.
function escapeXml(value) {
	return escapeHtml(value).replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "");
}

function item(issue, urls) {
	const date = getIssueDate(issue);
	// Readers render the description as HTML after decoding the XML. Keep the preview plain text in both.
	const description = issue.previewText ? `<description>${escapeXml(escapeHtml(issue.previewText))}</description>` : "";
	return [
		"<item>",
		`<title>${escapeXml(issue.subject) || "Untitled"}</title>`,
		`<link>${escapeXml(urls.absolutePost(issue.archiveSlug))}</link>`,
		`<guid isPermaLink="false">mailcheap:${issue._id}</guid>`,
		date && `<pubDate>${date.toUTCString()}</pubDate>`,
		description,
		"</item>",
	].filter(Boolean).join("\n");
}

export async function GET(request, { params }) {
	if (await isRateLimited({ ...PER_IP, key: getClientIp(request.headers) })) return tooManyRequests();
	const newsletter = await getArchiveNewsletter((await params).slug);
	if (!newsletter) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
	if (await isRateLimited({ ...PER_NEWSLETTER, key: newsletter.slug })) return tooManyRequests();

	const urls = getArchiveUrls(newsletter);
	const issues = await listPublishedIssues(newsletter, { limit: RSS_ISSUE_LIMIT });
	const title = escapeXml(newsletter.name) || newsletter.slug;
	const xml = [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
		"<channel>",
		`<title>${title}</title>`,
		`<link>${escapeXml(urls.siteIndex)}</link>`,
		`<description>${escapeXml(newsletter.description) || title}</description>`,
		`<atom:link href="${escapeXml(urls.rss)}" rel="self" type="application/rss+xml" />`,
		...issues.map((issue) => item(issue, urls)),
		"</channel>",
		"</rss>",
	].join("\n");

	return new Response(xml, {
		headers: {
			"Content-Type": "application/rss+xml; charset=utf-8",
			"Cache-Control": "public, max-age=0, s-maxage=300, stale-while-revalidate=60",
			"X-Robots-Tag": "noindex",
		},
	});
}
