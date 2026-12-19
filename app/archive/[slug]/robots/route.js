import { getArchiveNewsletter, isArchiveIndexed } from "@/lib/archive-data";
import { getArchiveUrls } from "@/lib/archive-hosts";

// Served as /robots.txt on the newsletter's own domain (see proxy.js).
export async function GET(_request, { params }) {
	const newsletter = await getArchiveNewsletter((await params).slug);
	if (!newsletter) return new Response("Not found", { status: 404 });

	const { siteIndex } = getArchiveUrls(newsletter);
	// The newsletter's own domain serves the sitemap as /sitemap.xml; without one it stays under /archive.
	const sitemap = siteIndex.endsWith("/") ? new URL("/sitemap.xml", siteIndex) : `${siteIndex}/sitemap`;
	// Crawlers still read a website search engines don't index: its pages' noindex takes the ones they found before out.
	const lines = ["User-agent: *", "Allow: /", ...((await isArchiveIndexed(newsletter)) ? ["", `Sitemap: ${sitemap}`] : [])];
	return new Response(`${lines.join("\n")}\n`, {
		headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, s-maxage=86400" },
	});
}
