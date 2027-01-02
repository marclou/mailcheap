import "server-only";
import { openRemoteFile } from "@/lib/remote-image";

// beehiiv's API (developers.beehiiv.com), read with the key a customer pastes to bring their newsletter over
// (lib/beehiiv-import.js). The key only ever goes to this host, in a header: never log it, nor what a request answered.
const API_URL = "https://api.beehiiv.com/v2";
const TIMEOUT_MS = 30_000;
const MAX_RETRY_MS = 5 * 60 * 1000;
const DEFAULT_RETRY_MS = 30_000;
const PAGE_SIZE = 100;
// What beehiiv's keys are made of: letters, digits, dashes and underscores. Nothing else may reach a header.
export const BEEHIIV_KEY_PATTERN = /^[A-Za-z0-9_-]{16,200}$/;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;

// code: "key" (refused), "scope" (the key or the plan doesn't allow this), "not_found", "busy" (too many requests) or
// "preparing" (not ready yet), both to try again after retryMs, "refused" or "down".
export class BeehiivError extends Error {
	constructor(code, message, { retryMs = null } = {}) {
		super(message);
		this.name = "BeehiivError";
		this.code = code;
		this.retryMs = retryMs;
	}
}

// Seconds from now (Retry-After), or the time the window resets at, in Unix seconds (RateLimit-Reset).
export function readRetryMs(headers, now = Date.now()) {
	const after = Number(headers.get("retry-after"));
	if (after > 0) return Math.min(after * 1000, MAX_RETRY_MS);
	const reset = Number(headers.get("ratelimit-reset"));
	if (reset > 0) {
		const wait = reset > 1e9 ? reset * 1000 - now : reset * 1000;
		return Math.min(Math.max(wait, 1000), MAX_RETRY_MS);
	}
	return DEFAULT_RETRY_MS;
}

async function request(apiKey, path, { method = "GET", query = {}, body } = {}) {
	const url = new URL(`${API_URL}${path}`);
	for (const [name, value] of Object.entries(query)) {
		for (const item of [value].flat()) if (item !== undefined && item !== null) url.searchParams.append(name, String(item));
	}
	let response;
	try {
		response = await fetch(url, {
			method,
			redirect: "error",
			signal: AbortSignal.timeout(TIMEOUT_MS),
			headers: { authorization: `Bearer ${apiKey}`, accept: "application/json", ...(body && { "content-type": "application/json" }) },
			...(body && { body: JSON.stringify(body) }),
		});
	} catch {
		throw new BeehiivError("down", "beehiiv took too long to answer");
	}
	if (response.status === 401) throw new BeehiivError("key", "beehiiv refused this key");
	if (response.status === 402 || response.status === 403) throw new BeehiivError("scope", "This beehiiv key can't read this");
	if (response.status === 404) throw new BeehiivError("not_found", "beehiiv doesn't have this anymore");
	// beehiiv renders a post's content as it's asked for.
	if (response.status === 202) throw new BeehiivError("preparing", "beehiiv is still preparing this", { retryMs: readRetryMs(response.headers) });
	if (response.status === 429) throw new BeehiivError("busy", "beehiiv asked to wait", { retryMs: readRetryMs(response.headers) });
	if (!response.ok) throw new BeehiivError(response.status >= 500 ? "down" : "refused", `beehiiv answered ${response.status}`);
	try {
		return await response.json();
	} catch {
		throw new BeehiivError("down", "beehiiv's answer couldn't be read");
	}
}

function publicationPath(publicationId, rest = "") {
	if (!ID_PATTERN.test(publicationId)) throw new BeehiivError("not_found", "beehiiv doesn't have this publication");
	return `/publications/${publicationId}${rest}`;
}

function list(answer) {
	return Array.isArray(answer?.data) ? answer.data : [];
}

// The publications a key reaches, each with its active subscribers when beehiiv says.
export async function listPublications(apiKey) {
	const publications = [];
	for (let page = 1; page <= 10; page++) {
		const answer = await request(apiKey, "/publications", { query: { limit: PAGE_SIZE, page, "expand[]": "stats" } });
		publications.push(...list(answer));
		if (page >= (Number(answer.total_pages) || 1)) break;
	}
	return publications
		.filter(({ id }) => ID_PATTERN.test(String(id ?? "")))
		.map(({ id, name, stats }) => ({
			id,
			name: String(name ?? "").trim().slice(0, 150) || "Untitled",
			subscribers: Number.isInteger(stats?.active_subscriptions) ? stats.active_subscriptions : null,
		}));
}

// The publication's custom fields, each with the kind of its values: string, integer, boolean, date, datetime, list or
// double.
export async function listCustomFields(apiKey, publicationId) {
	const fields = [];
	for (let page = 1; page <= 10; page++) {
		const answer = await request(apiKey, publicationPath(publicationId, "/custom_fields"), { query: { limit: PAGE_SIZE, page } });
		fields.push(...list(answer));
		if (page >= (Number(answer.total_pages) || 1)) break;
	}
	return fields.map(({ display, kind }) => ({ name: String(display ?? "").trim(), kind: String(kind ?? "") })).filter(({ name }) => name);
}

// Every subscriber, whatever their status, a page at a time: cursor is the one the page before answered with.
export async function listSubscribers(apiKey, publicationId, { cursor } = {}) {
	const answer = await request(apiKey, publicationPath(publicationId, "/subscriptions"), {
		query: { limit: PAGE_SIZE, status: "all", cursor: cursor || undefined, "expand[]": ["stats", "custom_fields", "tags"] },
	});
	const paging = answer.pagination ?? answer;
	return { subscribers: list(answer), nextCursor: paging.has_more && paging.next_cursor ? String(paging.next_cursor) : null };
}

// The file beehiiv's own export makes, with the dates of last opens, last clicks and unsubscribes its list doesn't have.
// Only its paid plans and keys that can export make one: "scope" otherwise.
export async function startExport(apiKey, publicationId) {
	const answer = await request(apiKey, publicationPath(publicationId, "/exports/subscriptions"), { method: "POST", body: { variant: "full" } });
	return readExport(answer);
}

export async function getExport(apiKey, publicationId, exportId) {
	if (!ID_PATTERN.test(exportId)) throw new BeehiivError("not_found", "beehiiv doesn't have this export");
	return readExport(await request(apiKey, publicationPath(publicationId, `/exports/subscriptions/${exportId}`)));
}

function readExport({ data }) {
	return { id: String(data?.id ?? ""), status: String(data?.status ?? ""), url: typeof data?.download_url === "string" ? data.download_url : null };
}

// The export's CSV as it downloads. Its link isn't on beehiiv's own host, so it's fetched like any link a customer
// gives (lib/remote-image.js), and the key doesn't go with it.
export async function downloadExport(link) {
	try {
		return await openRemoteFile(link, { timeoutMs: TIMEOUT_MS });
	} catch {
		throw new BeehiivError("down", "beehiiv's export couldn't be downloaded");
	}
}

// The newest posts first, without their content.
export async function listPosts(apiKey, publicationId, { page = 1 } = {}) {
	const answer = await request(apiKey, publicationPath(publicationId, "/posts"), {
		query: { limit: PAGE_SIZE, page, status: "confirmed", order_by: "publish_date", direction: "desc" },
	});
	return { posts: list(answer), hasMore: page < (Number(answer.total_pages) || 1) };
}

// A post with its content as free readers see it, in the plain markup beehiiv's RSS feeds carry.
export async function getPost(apiKey, publicationId, postId) {
	if (!ID_PATTERN.test(postId)) throw new BeehiivError("not_found", "beehiiv doesn't have this post");
	const { data } = await request(apiKey, publicationPath(publicationId, `/posts/${postId}`), { query: { "expand[]": "free_rss_content" } });
	return data ?? {};
}
