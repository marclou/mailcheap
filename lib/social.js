export const MAX_SOCIAL_LINKS = 8;
const MAX_URL_LENGTH = 300;

// Host → how a typed profile becomes one https:// URL. path: first path segment after optional @.
const PROFILE_HOSTS = {
	"x.com": { id: "x", path: (handle) => `https://x.com/${handle}`, handle: /^[\w]{1,15}$/ },
	"twitter.com": { id: "x", path: (handle) => `https://x.com/${handle}`, handle: /^[\w]{1,15}$/ },
	"instagram.com": { id: "instagram", path: (user) => `https://www.instagram.com/${user}`, handle: /^[\w.]{1,30}$/ },
	"tiktok.com": { id: "tiktok", path: (user) => `https://www.tiktok.com/@${user}`, handle: /^[\w.]{2,24}$/ },
	"threads.net": { id: "threads", path: (user) => `https://www.threads.net/@${user}`, handle: /^[\w.]{1,30}$/ },
	"threads.com": { id: "threads", path: (user) => `https://www.threads.net/@${user}`, handle: /^[\w.]{1,30}$/ },
	"github.com": { id: "github", path: (user) => `https://github.com/${user}`, handle: /^[\w-]{1,39}$/ },
	"linkedin.com": { id: "linkedin" },
	"youtube.com": { id: "youtube" },
	"youtu.be": { id: "youtube" },
	"facebook.com": { id: "facebook" },
	"fb.com": { id: "facebook" },
};

// Brand marks from Simple Icons (CC0), drawn on a 24×24 grid.
const PLATFORMS = [
	{
		id: "x",
		label: "X",
		hosts: ["x.com", "twitter.com"],
		share: (url, text) => `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`,
		path: "M14.234 10.162 22.977 0h-2.072l-7.591 8.824L7.251 0H.258l9.168 13.343L.258 24H2.33l8.016-9.318L16.749 24h6.993zm-2.837 3.299-.929-1.329L3.076 1.56h3.182l5.965 8.532.929 1.329 7.754 11.09h-3.182z",
	},
	{
		id: "linkedin",
		label: "LinkedIn",
		hosts: ["linkedin.com"],
		share: (url) => `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(url)}`,
		path: "M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433c-1.144 0-2.063-.926-2.063-2.065 0-1.138.92-2.063 2.063-2.063 1.14 0 2.064.925 2.064 2.063 0 1.139-.925 2.065-2.064 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z",
	},
	{
		id: "youtube",
		label: "YouTube",
		hosts: ["youtube.com", "youtu.be"],
		path: "M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z",
	},
	{
		id: "tiktok",
		label: "TikTok",
		hosts: ["tiktok.com"],
		path: "M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07z",
	},
	{
		id: "instagram",
		label: "Instagram",
		hosts: ["instagram.com"],
		path: "M7.0301.084c-1.2768.0602-2.1487.264-2.911.5634-.7888.3075-1.4575.72-2.1228 1.3877-.6652.6677-1.075 1.3368-1.3802 2.127-.2954.7638-.4956 1.6365-.552 2.914-.0564 1.2775-.0689 1.6882-.0626 4.947.0062 3.2586.0206 3.6671.0825 4.9473.061 1.2765.264 2.1482.5635 2.9107.308.7889.72 1.4573 1.388 2.1228.6679.6655 1.3365 1.0743 2.1285 1.38.7632.295 1.6361.4961 2.9134.552 1.2773.056 1.6884.069 4.9462.0627 3.2578-.0062 3.668-.0207 4.9478-.0814 1.28-.0607 2.147-.2652 2.9098-.5633.7889-.3086 1.4578-.72 2.1228-1.3881.665-.6682 1.0745-1.3378 1.3795-2.1284.2957-.7632.4966-1.636.552-2.9124.056-1.2809.0692-1.6898.063-4.948-.0063-3.2583-.021-3.6668-.0817-4.9465-.0607-1.2797-.264-2.1487-.5633-2.9117-.3084-.7889-.72-1.4568-1.3876-2.1228C21.2982 1.33 20.628.9208 19.8378.6165 19.074.321 18.2017.1197 16.9244.0645 15.6471.0093 15.236-.005 11.977.0014 8.718.0076 8.31.0215 7.0301.0839m.1402 21.6932c-1.17-.0509-1.8053-.2453-2.2287-.408-.5606-.216-.96-.4771-1.3819-.895-.422-.4178-.6811-.8186-.9-1.378-.1644-.4234-.3624-1.058-.4171-2.228-.0595-1.2645-.072-1.6442-.079-4.848-.007-3.2037.0053-3.583.0607-4.848.05-1.169.2456-1.805.408-2.2282.216-.5613.4762-.96.895-1.3816.4188-.4217.8184-.6814 1.3783-.9003.423-.1651 1.0575-.3614 2.227-.4171 1.2655-.06 1.6447-.072 4.848-.079 3.2033-.007 3.5835.005 4.8495.0608 1.169.0508 1.8053.2445 2.228.408.5608.216.96.4754 1.3816.895.4217.4194.6816.8176.9005 1.3787.1653.4217.3617 1.056.4169 2.2263.0602 1.2655.0739 1.645.0796 4.848.0058 3.203-.0055 3.5834-.061 4.848-.051 1.17-.245 1.8055-.408 2.2294-.216.5604-.4763.96-.8954 1.3814-.419.4215-.8181.6811-1.3783.9-.4224.1649-1.0577.3617-2.2262.4174-1.2656.0595-1.6448.072-4.8493.079-3.2045.007-3.5825-.006-4.848-.0608M16.953 5.5864A1.44 1.44 0 1 0 18.39 4.144a1.44 1.44 0 0 0-1.437 1.4424M5.8385 12.012c.0067 3.4032 2.7706 6.1557 6.173 6.1493 3.4026-.0065 6.157-2.7701 6.1506-6.1733-.0065-3.4032-2.771-6.1565-6.174-6.1498-3.403.0067-6.156 2.771-6.1496 6.1738M8 12.0077a4 4 0 1 1 4.008 3.9921A3.9996 3.9996 0 0 1 8 12.0077",
	},
	{
		id: "github",
		label: "GitHub",
		hosts: ["github.com"],
		path: "M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12",
	},
	{
		id: "threads",
		label: "Threads",
		hosts: ["threads.net", "threads.com"],
		path: "M18.263 11.097c-.03-3.486-1.92-5.586-5.111-5.586-2.13 0-3.922.963-4.863 2.499l2.062 1.438c.535-.843 1.272-1.543 2.628-1.543 1.528 0 2.318.85 2.544 2.431a15 15 0 0 0-2.236-.173c-4.125 0-6.068 1.867-6.068 4.336s1.943 3.99 4.804 3.99c3.139 0 5.013-2.115 5.781-4.735.798.361 1.348 1.204 1.348 2.47 0 3.387-3.907 5.232-7.22 5.232-4.885 0-8.077-3.207-8.077-8.424 0-6.392 4.223-10.487 9.9-10.487 3.808 0 5.69 1.671 6.97 3.914l2.108-1.475C21.44 2.078 18.331 0 13.663 0 6.227 0 1.168 5.277 1.168 12.934c0 7 4.953 11.066 10.856 11.066 4.878 0 9.809-2.846 9.809-7.716 0-2.545-1.46-4.231-3.569-5.187m-6.33 4.855c-1.077 0-2.026-.512-2.026-1.453 0-1.483 1.822-1.934 3.606-1.934.678 0 1.34.045 1.927.173-.422 1.927-1.671 3.215-3.508 3.214Z",
	},
	{
		id: "facebook",
		label: "Facebook",
		hosts: ["facebook.com", "fb.com"],
		path: "M9.101 23.691v-7.98H6.627v-3.667h2.474v-1.58c0-4.085 1.848-5.978 5.858-5.978.401 0 .955.042 1.468.103a8.68 8.68 0 0 1 1.141.195v3.325a8.623 8.623 0 0 0-.653-.036 26.805 26.805 0 0 0-.733-.009c-.707 0-1.259.096-1.675.309a1.686 1.686 0 0 0-.679.622c-.258.42-.374.995-.374 1.752v1.297h3.919l-.386 2.103-.287 1.564h-3.246v8.245C19.396 23.238 24 18.179 24 12.044c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.628 3.874 10.35 9.101 11.647Z",
	},
];

const SHARE_PLATFORMS = PLATFORMS.filter((platform) => platform.share);

export function hostnameOf(url) {
	try {
		return new URL(url).hostname.toLowerCase().replace(/^(www|m)\./, "");
	} catch {
		return null;
	}
}

// Unknown sites keep their hostname, shown with the site's favicon.
export function getSocialPlatform(url) {
	const hostname = hostnameOf(url);
	if (!hostname) return null;
	const platform = PLATFORMS.find(({ hosts }) =>
		hosts.some((host) => hostname === host || hostname.endsWith(`.${host}`))
	);
	return platform
		? { id: platform.id, label: platform.label, path: platform.path }
		: { id: "website", label: hostname, domain: hostname };
}

// One social profile as people type it: a full https:// URL, or a host without the scheme (x.com/jane,
// youtube.com/@jane). Known sites get a clean URL; a bare @handle needs the site. { link } or { error }.
export function sanitizeSocialLink(value) {
	const typed = String(value ?? "").trim();
	if (!typed) return { link: "" };
	if (typed.length > MAX_URL_LENGTH) return { error: "Keep the link under 300 characters" };
	if (/^@[\w.]{1,50}$/.test(typed)) return { error: "Add the full link, like https://x.com/jane" };
	// An email address typed in the wrong field.
	if (/^[^/@\s]+@[^/\s]+\.[^/\s]+$/.test(typed)) return { error: `${typed} is not an https:// link` };

	let candidate = typed.replace(/^\/\//, "");
	if (!/^https?:\/\//i.test(candidate)) {
		if (!/^[a-z0-9.-]+\.[a-z]{2,}/i.test(candidate)) return { error: `${typed} is not an https:// link` };
		candidate = `https://${candidate}`;
	} else if (/^http:\/\//i.test(candidate)) {
		candidate = `https://${candidate.slice("http://".length)}`;
	}

	let url;
	try {
		url = new URL(candidate);
	} catch {
		return { error: `${typed} is not an https:// link` };
	}
	if (url.protocol !== "https:" || !url.hostname.includes(".")) {
		return { error: `${typed} is not an https:// link` };
	}

	const host = url.hostname.toLowerCase().replace(/^(www|m|mobile)\./, "");
	const profile = PROFILE_HOSTS[host];
	if (profile?.path) {
		const segment = url.pathname.replace(/^\/+/, "").split("/")[0]?.replace(/^@/, "") ?? "";
		if (!profile.handle.test(segment)) {
			return { error: `Use a ${PLATFORMS.find(({ id }) => id === profile.id)?.label ?? "profile"} link like ${profile.path("jane")}` };
		}
		return { link: profile.path(segment) };
	}
	if (profile?.id === "youtube") {
		if (host === "youtu.be") return { error: "Use a YouTube channel like https://youtube.com/@jane" };
		const path = url.pathname.replace(/\/+$/, "") || "/";
		if (!/^\/(@[\w.-]+|channel\/[\w-]+|c\/[\w.-]+|user\/[\w.-]+)$/i.test(path)) {
			return { error: "Use a YouTube channel like https://youtube.com/@jane" };
		}
		return { link: `https://www.youtube.com${path}` };
	}
	if (profile?.id === "linkedin") {
		const parts = url.pathname.replace(/^\/+|\/+$/g, "").split("/");
		const [kind, slug] = parts;
		if (!["in", "company", "school"].includes(kind) || !slug) {
			return { error: "Use a LinkedIn profile like https://www.linkedin.com/in/jane" };
		}
		return { link: `https://www.linkedin.com/${kind}/${slug}` };
	}
	if (profile?.id === "facebook") {
		const slug = url.pathname.replace(/^\/+|\/+$/g, "").split("/")[0];
		if (!slug) return { error: "Use a Facebook page like https://www.facebook.com/jane" };
		return { link: `https://www.facebook.com/${slug}` };
	}

	return { link: url.href };
}

export function parseSocialLinks(value) {
	const raw = Array.isArray(value)
		? value.map((link) => String(link ?? "").trim()).filter(Boolean)
		: String(value ?? "")
				.split(/[\s,]+/)
				.map((link) => link.trim())
				.filter(Boolean);
	const links = [];
	for (const item of raw) {
		const result = sanitizeSocialLink(item);
		if (result.error) return { error: result.error };
		if (result.link) links.push(result.link);
	}
	if (links.length > MAX_SOCIAL_LINKS) return { error: `Add at most ${MAX_SOCIAL_LINKS} social links` };
	return { links: [...new Set(links)] };
}

// A website as people type it, like acme.com or http://acme.com/about: its https:// link, null when it isn't one. An
// @ before the path is an email address typed in the wrong field, or a link that hides where it goes.
export function toWebsiteLink(value) {
	const typed = String(value ?? "").trim().replace(/^https?:\/\//i, "");
	if (!typed || /^[^/]*@/.test(typed)) return null;
	return sanitizeSocialLink(`https://${typed}`).link || null;
}

export function getShareLinks({ url, text }) {
	return SHARE_PLATFORMS.map((platform) => ({
		id: platform.id,
		label: `Share on ${platform.label}`,
		path: platform.path,
		href: platform.share(url, text),
	}));
}
