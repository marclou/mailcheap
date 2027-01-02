import "server-only";
import * as z from "zod";
import { scoped } from "@/lib/account-scope";
import { ERROR_CODES, hasActiveSubscription } from "@/lib/account-state";
import { defineAction } from "@/lib/actions/define-action";
import { actionError } from "@/lib/actions/errors";
import { afterCursor, dateOutput, encodeCursor, toIso } from "@/lib/actions/shared";
import { decodeBase64Image, detectImageType } from "@/lib/image-files";
import { deleteImages, getImageStorageProblem, putImage } from "@/lib/image-storage";
import { isRateLimited } from "@/lib/rate-limit";
import { fetchRemoteImage } from "@/lib/remote-image";
import { slugify } from "@/lib/slug";
import { IMAGE_TYPES, MAX_UPLOAD_BYTES } from "@/lib/upload-image";
import { VIDEO_LINK_ERROR, getVideoHtml, readVideoLink } from "@/lib/video-links";
import { drawVideoThumbnail } from "@/lib/video-thumbnails";
import Upload from "@/models/Upload";

const GROUP = "Images";
// base64 grows a file by a third, and requests stop at 4.5 MB.
const MAX_BASE64_LENGTH = Math.ceil(MAX_UPLOAD_BYTES / 3) * 4 + 100;
// Enough to try the editor without a plan, not enough to host images on MailCheap for free.
const TRIAL_UPLOADS = { name: "upload-trial", limit: 20, window: "1 d" };
const SORT = { createdAt: -1, _id: -1 };

const ImageSchema = z.object({
	id: z.string(),
	url: z.string().describe("Permanent: sent emails keep pointing at it"),
	contentType: z.enum(IMAGE_TYPES),
	bytes: z.number().int(),
	createdAt: dateOutput,
});

function toImage(upload) {
	return {
		id: String(upload._id),
		url: upload.url,
		contentType: upload.contentType,
		bytes: upload.bytes,
		createdAt: toIso(upload.createdAt),
	};
}

export const uploadActions = [
	defineAction({
		name: "list_images",
		role: "member",
		tryWithoutPlan: true,
		title: "List images",
		group: GROUP,
		description:
			"Lists the images uploaded to the account, newest first, 50 a page, so a campaign can use one again without uploading it twice. Pass nextCursor back as cursor for the next page.",
		http: { method: "GET", path: "/images" },
		readOnly: true,
		example: { limit: 20 },
		input: z.object({
			limit: z.number().int().min(1).max(100).optional().describe("Images per page, 50 by default, 100 at most"),
			cursor: z.string().max(200).optional().describe("nextCursor from the previous page"),
		}),
		output: z.object({
			images: z.array(ImageSchema),
			nextCursor: z.string().nullable().describe("null on the last page"),
		}),
		handler: async ({ account, input }) => {
			const limit = input.limit ?? 50;
			const filter = scoped(account, input.cursor ? afterCursor(input.cursor, "createdAt") : {});
			const uploads = await Upload.find(filter).sort(SORT).limit(limit + 1).lean();
			const page = uploads.slice(0, limit);
			const last = page.at(-1);
			return {
				images: page.map(toImage),
				nextCursor: uploads.length > limit ? encodeCursor(last.createdAt, last._id) : null,
			};
		},
	}),
	defineAction({
		name: "upload_image",
		role: "member",
		tryWithoutPlan: true,
		title: "Upload an image",
		group: GROUP,
		description:
			"Stores a PNG, JPEG, GIF or WebP image under 4 MB on MailCheap's CDN and returns its URL for campaign content. Send the file as base64 (under about 3 MB, since requests stop at 4.5 MB) or an https:// link MailCheap downloads. The URL never changes: sent emails keep pointing at it. list_images finds images uploaded before.",
		http: { method: "POST", path: "/images", status: 201 },
		additive: true,
		openWorld: true,
		rateLimit: { limit: 60, window: "1 h" },
		example: { url: "https://example.com/cover.png" },
		input: z.object({
			base64: z.string().max(MAX_BASE64_LENGTH).optional().describe("The image file, base64 encoded; a data: URL works too"),
			url: z.string().max(2000).optional().describe("An https:// link to the image"),
			fileName: z.string().max(200).optional().describe("Used in the stored file's name"),
			contentType: z.string().max(100).optional().describe("The file's type, checked against its first bytes"),
		}),
		output: ImageSchema,
		handler: async ({ account, input }) => {
			if (Boolean(input.base64) === Boolean(input.url)) throw actionError("validation_failed", "Send either base64 or url");
			if (input.contentType && !IMAGE_TYPES.includes(input.contentType)) {
				throw actionError("validation_failed", "Use a PNG, JPEG, GIF or WebP image");
			}
			const storageProblem = getImageStorageProblem();
			if (storageProblem) throw actionError("unavailable", storageProblem);
			if (!hasActiveSubscription(account) && (await isRateLimited({ ...TRIAL_UPLOADS, key: String(account._id) }))) {
				throw actionError(ERROR_CODES.subscriptionRequired, "Pick a plan to upload more images");
			}

			const bytes = input.url ? await fetchRemoteImage(input.url, { maxBytes: MAX_UPLOAD_BYTES }) : decodeBase64Image(input.base64);
			if (!bytes) throw actionError("validation_failed", "base64 isn't valid base64");
			if (bytes.length > MAX_UPLOAD_BYTES) throw actionError("validation_failed", "Images must be under 4 MB");
			const type = detectImageType(bytes);
			if (!type) throw actionError("validation_failed", "Use a PNG, JPEG, GIF or WebP image");
			if (input.contentType && input.contentType !== type.contentType) throw actionError("validation_failed", "This file isn't a valid image");

			const name = slugify(input.fileName?.replace(/\.[a-z0-9]+$/i, ""), 60) || "image";
			return toImage(await storeImage(account, { name, bytes, type }));
		},
	}),
	defineAction({
		name: "create_video_block",
		role: "member",
		tryWithoutPlan: true,
		title: "Create a video block",
		group: GROUP,
		description:
			"Turns a YouTube or Vimeo link into a video block for campaign content: the video's picture with a play button on it, stored on MailCheap's CDN like upload_image's, linking to the video. Emails can't play videos, so readers click through to watch it. Put html where the video goes in the campaign's HTML content. The video has to be public or unlisted.",
		http: { method: "POST", path: "/videos", status: 201 },
		additive: true,
		openWorld: true,
		rateLimit: { limit: 60, window: "1 h" },
		example: { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" },
		input: z.object({
			url: z.string().max(2000).describe("The video's YouTube or Vimeo link, as copied from the address bar or Share"),
		}),
		output: z.object({
			url: z.string().describe("The video's page, which the block links to"),
			title: z.string().describe("The video's title, the picture's alt text"),
			imageUrl: z.string().describe("The picture with its play button. Permanent: sent emails keep pointing at it"),
			html: z.string().describe("The block, to put in the campaign's HTML content"),
		}),
		handler: async ({ account, input }) => {
			const video = readVideoLink(input.url);
			if (!video) throw actionError("validation_failed", VIDEO_LINK_ERROR);
			const storageProblem = getImageStorageProblem();
			if (storageProblem) throw actionError("unavailable", storageProblem);
			if (!hasActiveSubscription(account) && (await isRateLimited({ ...TRIAL_UPLOADS, key: String(account._id) }))) {
				throw actionError(ERROR_CODES.subscriptionRequired, "Pick a plan to add more videos");
			}

			const { title, bytes } = await drawVideoThumbnail(video);
			const upload = await storeImage(account, { name: `video-${slugify(video.id, 20)}`, bytes, type: { extension: "jpg", contentType: "image/jpeg" } });
			return { url: video.url, title, imageUrl: upload.url, html: getVideoHtml({ url: video.url, imageUrl: upload.url, title }) };
		},
	}),
];

// The account's folder comes from the account, never from the request. The purge finds an account's files by their
// records, so a file without one would outlive the account.
export async function storeImage(account, { name, bytes, type }) {
	let stored;
	try {
		stored = await putImage(`accounts/${account._id}/images/${name}.${type.extension}`, bytes, type.contentType);
	} catch (error) {
		console.error("[uploads] Upload failed:", error);
		throw actionError("unavailable", "Upload failed, try again");
	}
	try {
		return await Upload.create({
			accountId: account._id,
			url: stored.url,
			pathname: stored.pathname,
			contentType: type.contentType,
			bytes: bytes.length,
		});
	} catch (error) {
		await deleteImages([stored]).catch((deleteError) => console.error(`[uploads] ${stored.pathname} stays without a record:`, deleteError));
		throw error;
	}
}
