// The same links as lib/tracking.js tracks the clicks of.
const LINK_PATTERN = /(<a\b[^>]*?\shref\s*=\s*)(["'])(https?:\/\/[^"'\s]+)\2/gi;

// Medium email, the value Google Analytics files under its Email channel.
function getUtmQuery({ source, campaign }) {
	if (!source) return "";
	return [
		["utm_source", source],
		["utm_medium", "email"],
		["utm_campaign", campaign],
	]
		.filter(([, value]) => value)
		.map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
		.join("&amp;");
}

// A link with a query string stays as written: its own utm_ or ref says how its visits count, and a signed link (a
// download, a meeting) breaks with parameters added. Appended as text, so an href's merge tags stay as they are.
export function withUtm(html, utm) {
	const query = utm ? getUtmQuery(utm) : "";
	if (!query || !html) return html;
	return html.replace(LINK_PATTERN, (link, start, quote, href) => {
		const hashAt = href.indexOf("#");
		const base = hashAt === -1 ? href : href.slice(0, hashAt);
		if (base.includes("?")) return link;
		return `${start}${quote}${base}?${query}${href.slice(base.length)}${quote}`;
	});
}
