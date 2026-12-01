import "server-only";
import sharp from "sharp";
import { fetchRemoteImage } from "@/lib/remote-image";
import { MAX_UPLOAD_BYTES } from "@/lib/upload-image";

const TIMEOUT_MS = 10_000;
const WIDTH = 1280;
const HEIGHT = 720;
const MAX_TITLE = 300;
const NOT_FOUND = "MailCheap couldn't find this video: check that it's public or unlisted";
// A round button, dark under a white arrow so it shows on any picture.
const PLAY_SIZE = 168;
const PLAY_BUTTON = Buffer.from(
	`<svg xmlns="http://www.w3.org/2000/svg" width="${PLAY_SIZE}" height="${PLAY_SIZE}" viewBox="0 0 168 168">` +
		'<circle cx="84" cy="84" r="80" fill="#000000" fill-opacity="0.62" stroke="#ffffff" stroke-opacity="0.9" stroke-width="5"/>' +
		'<path d="M68 52 L120 84 L68 116 Z" fill="#ffffff" stroke="#ffffff" stroke-width="6" stroke-linejoin="round"/>' +
		"</svg>"
);

function videoError(message) {
	return Object.assign(new Error(message), { code: "validation_failed" });
}

// The video's page as its oEmbed says, which knows private and deleted videos: they answer 401, 403 or 404.
async function readOembed(endpoint) {
	let response;
	try {
		response = await fetch(endpoint, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: "application/json" } });
	} catch {
		throw videoError("The video's site took too long to answer, try again");
	}
	if (!response.ok) throw videoError(NOT_FOUND);
	return response.json().catch(() => {
		throw videoError(NOT_FOUND);
	});
}

// YouTube's largest picture is missing on some videos; the one every video has is 4:3, its black bars cropped below.
async function readYoutube({ id, url }) {
	const oembed = await readOembed(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`);
	const pictures = [`https://i.ytimg.com/vi/${id}/maxresdefault.jpg`, `https://i.ytimg.com/vi/${id}/hqdefault.jpg`];
	for (const picture of pictures) {
		const bytes = await fetchRemoteImage(picture, { maxBytes: MAX_UPLOAD_BYTES }).catch(() => null);
		if (bytes) return { title: oembed.title, bytes };
	}
	throw videoError(NOT_FOUND);
}

async function readVimeo({ url }) {
	const oembed = await readOembed(`https://vimeo.com/api/oembed.json?width=${WIDTH}&url=${encodeURIComponent(url)}`);
	const picture = typeof oembed.thumbnail_url === "string" ? oembed.thumbnail_url : "";
	if (!/^https:\/\/i\.vimeocdn\.com\//.test(picture)) throw videoError(NOT_FOUND);
	return { title: oembed.title, bytes: await fetchRemoteImage(picture, { maxBytes: MAX_UPLOAD_BYTES }) };
}

// A video's picture with a play button on it, as a JPEG every email app shows, and its title.
export async function drawVideoThumbnail(video) {
	const { title, bytes } = await (video.provider === "youtube" ? readYoutube(video) : readVimeo(video));
	let jpeg;
	try {
		jpeg = await sharp(bytes)
			.resize(WIDTH, HEIGHT, { fit: "cover" })
			.composite([{ input: PLAY_BUTTON, gravity: "center" }])
			.jpeg({ quality: 82, mozjpeg: true })
			.toBuffer();
	} catch {
		throw videoError("MailCheap couldn't read this video's picture");
	}
	return { title: typeof title === "string" ? title.trim().slice(0, MAX_TITLE) : "", bytes: new Uint8Array(jpeg) };
}
