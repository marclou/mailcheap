import "server-only";
import { createHash } from "node:crypto";
import { after } from "next/server";
import Papa from "papaparse";
import sharp from "sharp";
import { scopedNewsletter } from "@/lib/account-scope";
import { getAccountSendProblem, getBlockedMessage, isBlocked } from "@/lib/account-state";
import { storeImage } from "@/lib/actions/uploads";
import { revalidateArchive } from "@/lib/archive-data";
import { getArchiveUrls } from "@/lib/archive-hosts";
import { uniqueArchiveSlug } from "@/lib/archive-slugs";
import { findDefaultAuthorId } from "@/lib/authors";
import {
	BeehiivError,
	downloadExport,
	getExport,
	getPost,
	listCustomFields,
	listPosts,
	listPublications,
	listSubscribers,
	startExport,
} from "@/lib/beehiiv-api";
import { convertBeehiivHtml } from "@/lib/beehiiv-html";
import { extendPlan, toExportRow } from "@/lib/beehiiv-rows";
import { BEEHIIV_POSTS_PER_HOUR } from "@/lib/beehiiv-rules";
import { getAppUrl } from "@/lib/config";
import { cleanTags } from "@/lib/contact-fields";
import { addContactField } from "@/lib/contacts";
import { REVIEW_CODES, REVIEW_PAUSE_CODE } from "@/lib/content-review-codes";
import { decryptSecret, encryptSecret } from "@/lib/credentials";
import { labelFromColumn, mapColumns, normalizeImportRow, readColumnPlan, splitImportChunks } from "@/lib/csv-import";
import { connectDb } from "@/lib/db";
import { detectImageType } from "@/lib/image-files";
import { getImageStorageProblem } from "@/lib/image-storage";
import { addImportRows, finishReading, startImport, stopReading, toImportView } from "@/lib/import-jobs";
import { notifyPostsImported } from "@/lib/notifications";
import { isRateLimited } from "@/lib/rate-limit";
import { fetchRemoteImage } from "@/lib/remote-image";
import { SENDER_CODES, SENDER_REJECTED_PAUSE_CODE } from "@/lib/sender-review-codes";
import { publishJob, queueCampaign } from "@/lib/sending";
import { ARCHIVE_SLUG_PATTERN, slugify } from "@/lib/slug";
import { firstImageUrl } from "@/lib/thumbnail";
import { MAX_UPLOAD_BYTES, getDisplaySize } from "@/lib/upload-image";
import { getBodySizeProblem } from "@/lib/validation";
import { getVideoHtml } from "@/lib/video-links";
import { drawVideoThumbnail } from "@/lib/video-thumbnails";
import { isWebImage } from "@/lib/web-page";
import Account from "@/models/Account";
import BeehiivImport from "@/models/BeehiivImport";
import Campaign from "@/models/Campaign";
import ContactImport from "@/models/ContactImport";
import Newsletter from "@/models/Newsletter";

// A newsletter coming over from beehiiv with the API key its owner pasted: its subscribers go through a contact import,
// with the checks of a CSV's (lib/import-jobs.js), and its published posts go on the newsletter's website, with the
// checks of any issue (lib/sending.js). A background job takes it a step at a time and keeps where it is, so each run
// goes on from the last, and one run twice brings nothing twice.
const JOB_URL = "/api/jobs/import-beehiiv";
// Longer than a run can last (maxDuration), so it's only taken back from a run that died.
const LOCK_MS = 6 * 60 * 1000;
// A run starts nothing new after this, with room left for what it's on.
const RUN_BUDGET_MS = 100 * 1000;
const POST_BUDGET_MS = 90 * 1000;
const LOST_JOB_MS = 5 * 60 * 1000;
// Tries in a row before giving up: on an error, and on beehiiv asking to wait.
const MAX_ATTEMPTS = 5;
const MAX_WAITS = 40;
// A post that keeps failing is left out, and the others go on.
const MAX_POST_ATTEMPTS = 3;
const MAX_POST_WAITS = 10;
const RETRY_MS = 30 * 1000;
// Past this, beehiiv's list is read instead of waiting for its export.
const EXPORT_WAIT_MS = 15 * 60 * 1000;
const EXPORT_POLL_MS = 10 * 1000;
const ROWS_PER_CHUNK = 1000;
const MAX_ROWS = 1_000_000;
const MAX_POSTS = 2000;
const MAX_TITLE = 200;
const MAX_PREVIEW = 300;
const POSTS_PER_HOUR = { name: "beehiiv-posts", limit: BEEHIIV_POSTS_PER_HOUR, window: "1 h" };
// Past this, a post's pictures keep their address on beehiiv.
const PICTURES_PER_HOUR = { name: "beehiiv-pictures", limit: 3000, window: "1 h" };
const PACE_WAIT_MS = 10 * 60 * 1000;
// This many posts held by the content check, and the rest wait for a person's word on them.
const MAX_HELD = 5;
const REVIEW_POLL_MS = 30 * 60 * 1000;
const MAX_REVIEW_WAIT_MS = 7 * 24 * 60 * 60 * 1000;

const STOPPED = "Something went wrong: start it again, what's already here stays as it is";
const ERROR_MESSAGES = {
	key: "beehiiv refused this key: create a new one and start again",
	busy: "beehiiv kept asking to wait: start it again later",
	preparing: "beehiiv kept asking to wait: start it again later",
	down: "beehiiv isn't answering: start it again later",
};

class ImportStop extends Error {}

function describeError(error) {
	return String(error?.code ?? error?.name ?? "error");
}

// The key is encrypted like any credential kept here. A server without CREDENTIALS_ENCRYPTION_KEY, which only PostShiba
// and Postmaster Tools need, uses one made from the secret every server has.
function getSecretEnv(env = process.env) {
	if (env.CREDENTIALS_ENCRYPTION_KEY) return env;
	if (!env.BETTER_AUTH_SECRET) throw new Error("BETTER_AUTH_SECRET is not set");
	return { CREDENTIALS_ENCRYPTION_KEY: createHash("sha256").update(`beehiiv-import:${env.BETTER_AUTH_SECRET}`).digest("hex") };
}

function secretContext(accountId) {
	return `beehiiv-import:${accountId}`;
}

// What a key reaches, before anything starts: its publications, the one to bring (the only one by default), and that it
// can read what's asked of it.
export async function checkBeehiivKey(apiKey, { publicationId, withSubscribers, withPosts }) {
	const publications = await listPublications(apiKey);
	const publication = publicationId ? publications.find(({ id }) => id === publicationId) : publications.length === 1 ? publications[0] : null;
	if (!publication) return { publications, publication: null };
	const denied = (what) => (error) => {
		if (error.code === "scope") throw new BeehiivError("scope", `This beehiiv key can't read ${what}: create one with Read only access`);
		throw error;
	};
	if (withSubscribers) await listSubscribers(apiKey, publication.id).catch(denied("subscribers"));
	if (withPosts) await listPosts(apiKey, publication.id).catch(denied("posts"));
	return { publications, publication };
}

export async function startBeehiivImport({ account, userId, apiKeyId, newsletterId, secret, publication, withSubscribers, withPosts, tags = [], consent }) {
	await connectDb();
	let job;
	try {
		job = await BeehiivImport.create({
			accountId: account._id,
			newsletterId,
			userId,
			apiKeyId,
			secret: encryptSecret(secret, { context: secretContext(account._id) }, getSecretEnv()),
			publicationId: publication.id,
			publicationName: publication.name,
			withSubscribers,
			withPosts,
			...(tags.length > 0 && { tags: cleanTags(tags) }),
			step: withSubscribers ? "export" : "find-posts",
			runAt: new Date(),
		});
	} catch (error) {
		if (error?.code === 11000) return { error: "This newsletter is already importing from beehiiv" };
		throw error;
	}
	if (withSubscribers) {
		const started = await startImport({ account, userId, apiKeyId, newsletterId, consent, source: "beehiiv", fileName: publication.name, isReading: true });
		if (started.error) {
			await BeehiivImport.deleteOne({ accountId: account._id, _id: job._id });
			return { error: started.error };
		}
		await BeehiivImport.updateOne({ accountId: account._id, _id: job._id }, { $set: { contactImportId: started.contactImport._id } });
	}
	await queueRun(job);
	return { job: await BeehiivImport.findOne({ accountId: account._id, _id: job._id }).lean() };
}

// QStash runs it; without QStash (development, or a server that has none) it runs here until it's over.
async function queueRun({ accountId, _id }, waitMs = 0) {
	const body = { accountId: String(accountId), importId: String(_id) };
	if (process.env.QSTASH_TOKEN) {
		await publishJob({ url: `${getAppUrl()}${JOB_URL}`, body, ...(waitMs > 0 && { delay: Math.ceil(waitMs / 1000) }) });
		return;
	}
	after(async () => {
		let wait = waitMs;
		while (wait !== undefined) {
			if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
			wait = (await runBeehiivImport(body, { queue: async () => {} })).waitMs;
		}
	});
}

const STEPS = { export: askForExport, file: readFile, list: readList, "find-posts": findPosts, posts: publishPosts };

// One job: step after step while time is left, then the rest goes to a new job, once the wait beehiiv asked for is over.
export async function runBeehiivImport({ accountId, importId }, { budgetMs = RUN_BUDGET_MS, now = Date.now, queue = queueRun } = {}) {
	await connectDb();
	const started = now();
	const filter = { accountId, _id: importId, status: "processing" };
	const job = await BeehiivImport.findOneAndUpdate(
		{ ...filter, $or: [{ lockedUntil: null }, { lockedUntil: { $lte: new Date(started) } }] },
		{ $set: { lockedUntil: new Date(started + LOCK_MS) }, $min: { startedAt: new Date(started) } },
		{ returnDocument: "before" }
	)
		.select("+secret")
		.lean();
	if (!job) return { skipped: "not waiting for a run" };
	// The run before never let go of it: it died on what it was doing, which counts as a failed try.
	const isAfterCrash = Boolean(job.lockedUntil);
	if (isAfterCrash) {
		job.attempts = (job.attempts ?? 0) + 1;
		await BeehiivImport.updateOne(filter, { $set: { attempts: job.attempts } });
	}

	const context = {
		job,
		now,
		isOver: () => now() - started > budgetMs,
		skipsPost: isAfterCrash && job.step === "posts" && job.attempts >= MAX_POST_ATTEMPTS,
		// Where it is, kept as it goes: progress also clears the failed tries before it.
		async save(set, { inc } = {}) {
			await BeehiivImport.updateOne(filter, { $set: { ...set, attempts: 0, lockedUntil: new Date(now() + LOCK_MS) }, ...(inc && { $inc: inc }) });
			Object.assign(job, set, { attempts: 0 });
			for (const [key, count] of Object.entries(inc ?? {})) job[key] = (job[key] ?? 0) + count;
		},
	};
	async function goOn(waitMs, set = {}) {
		await BeehiivImport.updateOne(filter, { $set: { ...set, runAt: new Date(now() + waitMs) }, $unset: { lockedUntil: 1 } });
		await queue(job, waitMs);
		return { step: job.step, waitMs };
	}

	try {
		if (isAfterCrash && !context.skipsPost && job.attempts >= MAX_ATTEMPTS) throw new ImportStop(STOPPED);
		context.account = await Account.findById(job.accountId).lean();
		if (!context.account) throw new ImportStop("The account is gone");
		if (isBlocked(context.account)) throw new ImportStop(getBlockedMessage(context.account));
		const problem = getAccountSendProblem(context.account);
		if (problem) throw new ImportStop(problem.message);
		context.newsletter = await Newsletter.findOne({ accountId: job.accountId, _id: job.newsletterId }).lean();
		if (!context.newsletter) throw new ImportStop("The newsletter is gone");
		context.apiKey = decryptSecret(job.secret, { context: secretContext(job.accountId) }, getSecretEnv());
		for (;;) {
			const { next, waitMs } = await STEPS[job.step](context);
			if (next === null) {
				await finish(job, { status: "done" });
				return { done: true };
			}
			if (next) await context.save({ step: next });
			if (waitMs || context.isOver()) return await goOn(waitMs ?? 0);
		}
	} catch (error) {
		const attempts = (job.attempts ?? 0) + 1;
		const isWait = ["busy", "preparing"].includes(error?.code) && error instanceof BeehiivError;
		const isFinal = error instanceof ImportStop || ["key", "scope"].includes(error?.code);
		if (!isFinal && attempts < (isWait ? MAX_WAITS : MAX_ATTEMPTS)) {
			if (!(error instanceof BeehiivError)) console.error(`[beehiiv] ${importId} ${job.step} failed: ${describeError(error)}`);
			return goOn(error?.retryMs ?? RETRY_MS * attempts, { attempts });
		}
		const message = error instanceof ImportStop || error?.code === "scope" ? error.message : (ERROR_MESSAGES[error?.code] ?? STOPPED);
		await finish(job, { status: "failed", error: message.slice(0, 300) });
		return { failed: describeError(error) };
	}
}

// The key goes with the import's end, however it ends.
async function finish(job, { status, error }) {
	const { modifiedCount } = await BeehiivImport.updateOne(
		{ accountId: job.accountId, _id: job._id, status: "processing" },
		{ $set: { status, finishedAt: new Date(), ...(error && { error }) }, $unset: { secret: 1, lockedUntil: 1, runAt: 1, cursor: 1, columns: 1, customFields: 1 } }
	);
	if (modifiedCount !== 1) return;
	if (error && job.contactImportId) await stopReading({ accountId: job.accountId, importId: job.contactImportId, error });
	if (job.withPosts && job.posts?.length > 0) await notifyPostsImported({ ...job, status, error });
}

// beehiiv's export has the dates its list leaves out: last opens, last clicks and unsubscribes. Its free plan and some
// keys can't make one, and then the list it is.
async function askForExport({ job, apiKey, save, now }) {
	try {
		if (!job.exportId) {
			const { id } = await startExport(apiKey, job.publicationId);
			if (!id) return { next: "list" };
			await save({ exportId: id, exportAskedAt: new Date(now()) });
		}
		const { status, url } = await getExport(apiKey, job.publicationId, job.exportId);
		if (status === "completed" && url) return { next: "file" };
		const isLate = now() - new Date(job.exportAskedAt).getTime() > EXPORT_WAIT_MS;
		if (isLate || !["pending", "preparing", "processing"].includes(status)) return { next: "list" };
		return { waitMs: EXPORT_POLL_MS };
	} catch (error) {
		if (["key", "busy", "down"].includes(error?.code) && (job.attempts ?? 0) < MAX_ATTEMPTS - 1) throw error;
		if (error instanceof BeehiivError && error.code !== "key") return { next: "list" };
		throw error;
	}
}

async function loadKinds({ job, apiKey, save }) {
	if (!job.customFields) {
		const fields = await listCustomFields(apiKey, job.publicationId).catch((error) => {
			if (error.code === "scope" || error.code === "not_found") return [];
			throw error;
		});
		await save({ customFields: fields });
	}
	return Object.fromEntries(job.customFields.map(({ name, kind }) => [name, kind]));
}

async function readFile(context) {
	const { job, apiKey, isOver, save } = context;
	const kinds = await loadKinds(context);
	const { url } = await getExport(apiKey, job.publicationId, job.exportId).catch((error) => {
		if (error.code === "not_found" || error.code === "scope") return {};
		throw error;
	});
	const source = url && (await downloadExport(url).catch(() => null));
	if (!source) return { next: "list" };

	const parser = Papa.parse(Papa.NODE_STREAM_INPUT, { header: true, skipEmptyLines: true });
	source.on("error", (error) => parser.destroy(error));
	const rows = [];
	let index = 0;
	try {
		for await (const row of source.pipe(parser)) {
			if (index === 0 && !mapColumns(Object.keys(row)).email) return { next: "list" };
			if (index++ < job.rowsRead) continue;
			rows.push(row);
			if (rows.length < ROWS_PER_CHUNK) continue;
			await addRows(context, rows, { kinds });
			await save({}, { inc: { rowsRead: rows.length } });
			rows.length = 0;
			if (isOver()) return {};
		}
	} finally {
		source.destroy();
	}
	if (rows.length > 0) {
		await addRows(context, rows, { kinds });
		await save({}, { inc: { rowsRead: rows.length } });
	}
	return endSubscribers(job);
}

async function readList(context) {
	const { job, apiKey, isOver, save } = context;
	const kinds = await loadKinds(context);
	for (;;) {
		const rows = [];
		let cursor = job.cursor;
		let isLast = false;
		while (rows.length < ROWS_PER_CHUNK && !isLast) {
			const page = await listSubscribers(apiKey, job.publicationId, { cursor }).catch((error) => {
				// What the pages before had goes in first: the next run starts after them.
				if (rows.length > 0 && error.code !== "key") return null;
				throw error;
			});
			if (!page) break;
			rows.push(...page.subscribers.map(toExportRow));
			isLast = !page.nextCursor || page.nextCursor === cursor;
			cursor = page.nextCursor;
		}
		if (rows.length > 0) await addRows(context, rows, { kinds, isList: true });
		if (isLast) return endSubscribers(job);
		await save({ cursor });
		if (isOver()) return {};
	}
}

async function endSubscribers(job) {
	await finishReading({ accountId: job.accountId, importId: job.contactImportId });
	return { next: job.withPosts ? "find-posts" : null };
}

// What the import dialog does with a file's rows: columns go where it would suggest, new fields are made for the
// writer's own, and rows with an invalid address go in too, to be counted.
async function addRows({ job, account, save }, rows, source) {
	const fields = account.contactFields ?? [];
	const plan = extendPlan(job.columns ?? [], rows, { fields, ...source });
	if (plan.length > (job.columns?.length ?? 0)) {
		for (const item of plan.slice(job.columns?.length ?? 0)) {
			if (!item.target.startsWith("new:")) continue;
			const { field } = await addContactField(account, { label: labelFromColumn(item.column), type: item.target.slice("new:".length) });
			if (field) fields.push(field);
			item.target = field ? `field:${field.key}` : "skip";
		}
		account.contactFields = fields;
		await save({ columns: plan });
	}
	const { columns, profile } = readColumnPlan(plan, fields);
	const contacts = rows.map((row) => {
		const contact = normalizeImportRow(row, columns, { profile });
		if (!contact) return { email: String(row[columns.email] ?? "").slice(0, 254), status: "active" };
		return job.tags?.length > 0 ? { ...contact, tags: cleanTags([...(contact.tags ?? []), ...job.tags]) } : contact;
	});
	for (const chunk of splitImportChunks(contacts)) {
		const { error } = await addImportRows({ account, importId: String(job.contactImportId), newsletterId: job.newsletterId, rows: chunk, maxRows: MAX_ROWS });
		if (error) throw new ImportStop(error);
	}
}

// Posts free readers can open on the publication's site. What's email only, for paying readers or not out yet stays
// there: here, everyone would read it.
export function isPublicPost(post, now = Date.now()) {
	const at = Number(post?.publish_date) * 1000;
	return (
		post?.status === "confirmed" &&
		["web", "both"].includes(post.platform) &&
		["free", "both", "all"].includes(post.audience) &&
		Number.isFinite(at) &&
		at > 0 &&
		at <= now
	);
}

async function findPosts({ job, apiKey, account, save, now, isOver }) {
	const { posts, hasMore } = await listPosts(apiKey, job.publicationId, { page: job.postPage ?? 1 });
	const found = new Map((job.posts ?? []).map((post) => [post.id, post]));
	for (const post of posts.filter((item) => isPublicPost(item, now()))) {
		if (found.size < MAX_POSTS) found.set(String(post.id), { id: String(post.id), slug: String(post.slug ?? "") });
	}
	const siteHost = job.siteHost ?? posts.map(({ web_url: url }) => readHost(url)).find(Boolean);
	await save({ posts: [...found.values()], postPage: (job.postPage ?? 1) + 1, ...(siteHost && { siteHost }) });
	if (hasMore && found.size < MAX_POSTS) return isOver() ? {} : { next: "find-posts" };

	const here = await Campaign.distinct("imported.postId", {
		accountId: account._id,
		newsletterId: job.newsletterId,
		status: { $nin: ["draft", "canceled"] },
		"imported.postId": { $in: [...found.keys()] },
	});
	for (const id of here) found.delete(id);
	await save({ posts: [...found.values()] });
	return { next: found.size > 0 ? "posts" : null };
}

function readHost(link) {
	try {
		return new URL(link).host;
	} catch {
		return null;
	}
}

async function publishPosts(context) {
	const { job, now, isOver, save } = context;
	// The same picture, like a header, is often in every post: a run copies it once.
	context.pictures ??= new Map();
	await stopIfHeld(job);
	while (job.nextPost < job.posts.length) {
		const post = job.posts[job.nextPost];
		let outcome;
		try {
			outcome = context.skipsPost ? "skipped" : await publishPost(context, post);
			context.skipsPost = false;
		} catch (error) {
			const isOwnProblem = !["key", "scope", "busy"].includes(error?.code) && !(error instanceof ImportStop);
			const tries = error?.code === "preparing" ? MAX_POST_WAITS : MAX_POST_ATTEMPTS;
			if (!isOwnProblem || (job.attempts ?? 0) + 1 < tries) throw error;
			console.error(`[beehiiv] ${job._id} post ${post.id} left out: ${describeError(error)}`);
			outcome = "skipped";
		}
		if (outcome === "paced") return { waitMs: PACE_WAIT_MS };
		if (outcome === "waiting") {
			const since = job.waitingSince ?? new Date(now());
			if (now() - new Date(since).getTime() > MAX_REVIEW_WAIT_MS) throw new ImportStop("Its posts waited too long for the review: import them again once your newsletter is approved");
			await save({ waitingSince: since });
			return { waitMs: REVIEW_POLL_MS };
		}
		await save({ nextPost: job.nextPost + 1, waitingSince: null }, { inc: { [outcome]: 1 } });
		if (outcome === "published") revalidateArchive();
		if (outcome === "held" && job.nextPost < job.posts.length) await stopIfHeld(job);
		if (isOver()) return {};
	}
	return { next: null };
}

// Those of the imports before count too: starting another one doesn't add to what people check.
async function stopIfHeld({ accountId, newsletterId }) {
	const held = await Campaign.countDocuments({
		accountId,
		newsletterId,
		"imported.postId": { $exists: true },
		status: "paused",
		pauseCode: REVIEW_PAUSE_CODE,
	});
	if (held >= MAX_HELD) throw new ImportStop(`MailCheap is checking ${held} of these posts: import the rest once they're on your website`);
}

// "published", "held" (the content check waits for a person), "drafts" (it can't go out as it is), "skipped" (no content
// to bring), "waiting" (for the review of who sends this newsletter) or "paced".
async function publishPost(context, { id }) {
	const { job } = context;
	const filter = { accountId: job.accountId, newsletterId: job.newsletterId, "imported.postId": id, status: { $ne: "canceled" } };
	let campaign = await Campaign.findOne(filter).lean();
	if (campaign && campaign.status !== "draft") return readOutcome(campaign);
	// A draft left by an import before, which someone set to go out by email since.
	if (campaign && campaign.publishTo !== "web") return "drafts";
	if (await isRateLimited({ ...POSTS_PER_HOUR, key: String(job.accountId) })) return "paced";
	campaign ??= await createCampaign(context, id);
	if (!campaign) return "skipped";
	try {
		await queueCampaign({ accountId: job.accountId, campaignId: String(campaign._id), isWebOnly: true });
	} catch (error) {
		if (["send_check_failed", "sends_email"].includes(error?.code)) return "drafts";
		throw error;
	}
	return readOutcome(await Campaign.findOne(filter).lean());
}

function readOutcome(campaign) {
	if (!campaign) return "skipped";
	if (campaign.status === "draft") return "drafts";
	if (campaign.status !== "paused") return "published";
	if (campaign.pauseCode === SENDER_REJECTED_PAUSE_CODE) throw new ImportStop("MailCheap couldn't approve this newsletter: its posts stay off the website");
	if (SENDER_CODES.has(campaign.pauseCode)) return "waiting";
	return REVIEW_CODES.has(campaign.pauseCode) ? "held" : "published";
}

async function createCampaign(context, id) {
	const { job, account, newsletter, apiKey, now } = context;
	const post = await getPost(apiKey, job.publicationId, id);
	const title = String(post.title ?? "").trim().slice(0, MAX_TITLE);
	const source = post.content?.free?.rss;
	if (!title || !source || !isPublicPost(post, now())) return null;

	const deadline = now() + POST_BUDGET_MS;
	const copy = (link) => copyPicture(context, link, deadline);
	const urls = getArchiveUrls(newsletter);
	const html = await convertBeehiivHtml(source, {
		site: { host: job.siteHost, slugs: new Set(job.posts.map(({ slug }) => slug)), getPostUrl: (slug) => urls.absolutePost(slug) },
		storeImage: copy,
		makeVideo: (video) => (now() < deadline ? drawVideo(account, video) : null),
	});
	if (!html || getBodySizeProblem(html)) return null;
	const publishedAt = new Date(Number(post.publish_date) * 1000);
	const slug = String(post.slug ?? "").toLowerCase();
	// A post without a picture of its own carries the publication's logo.
	const hasPicture = /^https:\/\//.test(post.thumbnail_url ?? "") && !/\/publication\/(?:logo|thumbnail)\//.test(post.thumbnail_url);
	const pictureUrl = hasPicture ? ((await copy(post.thumbnail_url))?.url ?? post.thumbnail_url) : null;
	const picture = pictureUrl && isWebImage(pictureUrl) ? pictureUrl : null;
	const authorId = await findDefaultAuthorId(account, newsletter._id);
	const campaign = await Campaign.create({
		accountId: account._id,
		newsletterId: newsletter._id,
		subject: title,
		previewText: String(post.subtitle ?? "").trim().slice(0, MAX_PREVIEW),
		format: "rich",
		html,
		thumbnailUrl: firstImageUrl({ format: "rich", html }) ?? undefined,
		...(picture && { web: { image: picture } }),
		publishTo: "web",
		archiveSlug: await uniqueArchiveSlug(ARCHIVE_SLUG_PATTERN.test(slug) ? slug : slugify(title, 80) || "issue"),
		archiveListed: post.hidden_from_feed !== true,
		...(authorId && { authorId }),
		imported: { platform: "beehiiv", postId: id, slug, publishedAt },
		source: "import",
	});
	return campaign.toObject();
}

// On MailCheap's own storage, so it stays once the beehiiv account is gone. Null for one that can't be copied, which
// keeps its address there.
async function copyPicture({ account, pictures, now }, link, deadline) {
	if (pictures.has(link)) return pictures.get(link);
	if (getImageStorageProblem() || now() > deadline || !link.startsWith("https://")) return null;
	if (await isRateLimited({ ...PICTURES_PER_HOUR, key: String(account._id) })) return null;
	let picture = null;
	try {
		const bytes = await fetchRemoteImage(getPictureUrl(link), { maxBytes: MAX_UPLOAD_BYTES });
		const type = detectImageType(bytes);
		if (type) {
			const { width, height } = await sharp(bytes).metadata();
			const name = slugify(decodeURIComponent(new URL(link).pathname.split("/").pop()).replace(/\.[a-z0-9]+$/i, ""), 60) || "image";
			const { url } = await storeImage(account, { name, bytes, type });
			picture = { url, ...(width > 0 && height > 0 && getDisplaySize({ width, height })) };
		}
	} catch {
		picture = null;
	}
	pictures.set(link, picture);
	return picture;
}

// beehiiv's image host scales pictures by its address: twice an issue's column is as sharp as they show.
function getPictureUrl(link) {
	const url = new URL(link);
	if (url.hostname !== "media.beehiiv.com" || /width=/.test(url.pathname)) return link;
	return link.replace("/cdn-cgi/image/fit=scale-down,", "/cdn-cgi/image/fit=scale-down,width=1200,");
}

async function drawVideo(account, video) {
	if (getImageStorageProblem()) return null;
	try {
		const { title, bytes } = await drawVideoThumbnail(video);
		const { url } = await storeImage(account, { name: `video-${slugify(video.id, 20)}`, bytes, type: { extension: "jpg", contentType: "image/jpeg" } });
		return getVideoHtml({ url: video.url, imageUrl: url, title });
	} catch {
		return null;
	}
}

// The newsletter's latest import from beehiiv, for the contacts page and the API. Looking at one also starts it again
// when its job was lost.
export async function getBeehiivImport(account, newsletterId) {
	const job = await BeehiivImport.findOne(scopedNewsletter(account, { newsletterId })).sort({ createdAt: -1 }).lean();
	if (!job) return null;
	if (isLost(job)) await restart(job);
	return toBeehiivView(job);
}

export async function toBeehiivView(job) {
	const contacts = job.contactImportId ? await ContactImport.findOne({ accountId: job.accountId, _id: job.contactImportId }).lean() : null;
	const { published = 0, held = 0, drafts = 0, skipped = 0 } = job;
	return {
		importId: String(job._id),
		status: job.status,
		publication: job.publicationName || "beehiiv",
		contacts: contacts ? toImportView(contacts) : null,
		posts: job.withPosts
			? { total: job.step === "posts" || job.status !== "processing" ? (job.posts?.length ?? 0) : null, published, held, drafts, skipped, isInReview: Boolean(job.waitingSince) && job.status === "processing" }
			: null,
		createdAt: new Date(job.createdAt).toISOString(),
		finishedAt: job.finishedAt ? new Date(job.finishedAt).toISOString() : null,
		error: job.error ?? null,
	};
}

function isLost(job, now = Date.now()) {
	if (job.status !== "processing" || (job.lockedUntil && new Date(job.lockedUntil).getTime() > now)) return false;
	return now - new Date(job.runAt ?? job.createdAt).getTime() > LOST_JOB_MS;
}

// Only one look starts it again: the next ones find a new runAt.
async function restart(job) {
	const { modifiedCount } = await BeehiivImport.updateOne(
		{ accountId: job.accountId, _id: job._id, status: "processing", runAt: job.runAt ?? null },
		{ $set: { runAt: new Date() } }
	);
	if (modifiedCount === 1) await queueRun(job);
	return modifiedCount === 1;
}

// Every hour (app/api/cron/hourly), for the ones nobody looks at. Never throws.
export async function mendBeehiivImports({ now = Date.now(), limit = 100 } = {}) {
	try {
		await connectDb();
		const jobs = await BeehiivImport.find({ status: "processing", runAt: { $lt: new Date(now - LOST_JOB_MS) } })
			.setOptions({ crossAccount: true })
			.sort({ runAt: 1 })
			.limit(limit)
			.lean();
		let resumed = 0;
		for (const job of jobs) if (isLost(job, now) && (await restart(job))) resumed++;
		return { checked: jobs.length, resumed };
	} catch (error) {
		console.error(`[beehiiv] Stalled imports not mended: ${describeError(error)}`);
		return { error: describeError(error) };
	}
}
