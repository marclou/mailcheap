import { escapeHtml } from "./render-email.js";

export const VIDEO_LINK_ERROR = "Paste a YouTube or Vimeo link";
const YOUTUBE_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtube-nocookie.com", "www.youtube-nocookie.com"]);
const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const YOUTUBE_PATHS = /^\/(?:embed|shorts|live|v)\/([^/?#]+)/;
const VIMEO_HOSTS = new Set(["vimeo.com", "www.vimeo.com", "player.vimeo.com"]);
// vimeo.com/123, vimeo.com/123/abc (unlisted), vimeo.com/channels/staffpicks/123, player.vimeo.com/video/123?h=abc
const VIMEO_PATH = /^\/(?:video\/|channels\/[^/]+\/|groups\/[^/]+\/videos\/)?(\d{1,12})(?:\/([0-9a-f]{6,20}))?\/?$/i;
const VIMEO_HASH = /^[0-9a-f]{6,20}$/i;

// A YouTube or Vimeo link, from what people copy: the address bar, Share, an embed or a phone's link. url is the
// video's page, which the block links to; null for anything else.
export function readVideoLink(link) {
	let url;
	try {
		url = new URL(String(link ?? "").trim());
	} catch {
		return null;
	}
	if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.port) return null;
	const host = url.hostname.toLowerCase();
	if (host === "youtu.be" || YOUTUBE_HOSTS.has(host)) {
		const id = readYoutubeId(host, url);
		return YOUTUBE_ID.test(id ?? "") ? { provider: "youtube", id, url: `https://www.youtube.com/watch?v=${id}` } : null;
	}
	if (VIMEO_HOSTS.has(host)) {
		const match = VIMEO_PATH.exec(url.pathname);
		if (!match) return null;
		const hash = match[2] ?? url.searchParams.get("h");
		const id = match[1];
		return { provider: "vimeo", id, url: hash && VIMEO_HASH.test(hash) ? `https://vimeo.com/${id}/${hash}` : `https://vimeo.com/${id}` };
	}
	return null;
}

function readYoutubeId(host, url) {
	if (host === "youtu.be") return url.pathname.slice(1).split("/")[0];
	if (url.pathname === "/watch") return url.searchParams.get("v");
	return YOUTUBE_PATHS.exec(url.pathname)?.[1];
}

// What a video block is in an issue (lib/clean-html.js): its picture, the play button drawn on it, linking to the video.
export function getVideoHtml({ url, imageUrl, title = "" }) {
	return `<div data-video=""><a href="${escapeHtml(url)}"><img src="${escapeHtml(imageUrl)}" alt="${escapeHtml(title)}" width="600" height="338"></a></div>`;
}
