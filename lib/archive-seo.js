import { isBlocked, isPaidStatus } from "./account-state.js";
import { getArchiveAuthor } from "./archive-author.js";
import { getArchiveUrls } from "./archive-hosts.js";
import { getIssueDate } from "./archive-issues.js";
import { getAppUrl, isCloud } from "./config.js";
import { SENDER_PASSED_STATUSES } from "./sender-review-codes.js";
import { getSocialPlatform } from "./social.js";
import { getPreset, getPresetMode, resolveTheme } from "./themes.js";

export const SHARE_IMAGE_SIZE = { width: 1200, height: 630 };

// Search engines index a website on its own domain from its first issue: that domain is its owner's. On MailCheap's
// (<slug>.<shared domain>), once its account pays for a plan (on MailCheap Cloud) and it has sent this many issues to
// this many people or more each. Before that it's mostly tests and lists starting out, which search engines count
// against every site on the domain. Never while MailCheap's review of who sends it waits or rejected it.
export const INDEXED_WEBSITE = { issues: 2, readers: 10 };

// newsletter: with its senderReview's status. account: hasActiveSubscription's fields (lib/account-state.js) and its
// status. issuesSent: how many of the newsletter's issues reached INDEXED_WEBSITE.readers, counted up to
// INDEXED_WEBSITE.issues.
export function isWebsiteIndexed({ newsletter, account, issuesSent }) {
	if (!account || isBlocked(account)) return false;
	if (newsletter.senderReview && !SENDER_PASSED_STATUSES.has(newsletter.senderReview.status)) return false;
	if (newsletter.archiveHost) return true;
	if (isCloud() && (!isPaidStatus(account.subscriptionStatus) || account.pendingPlan?.since)) return false;
	return issuesSent >= INDEXED_WEBSITE.issues;
}

function absoluteUrl(url, appUrl) {
	return url?.startsWith("/") ? `${appUrl}${url}` : url;
}

function getXHandle(socialLinks = []) {
	const link = socialLinks.find((url) => getSocialPlatform(url)?.id === "x");
	const handle = link && new URL(link).pathname.split("/").find(Boolean);
	return handle ? `@${handle}` : undefined;
}

// A theme's colors paint the card, and name it: new colors make a new URL, past the cached one. So does an issue's page
// edited after it went out, whose card has its new title. mode: the card in another mode than the theme's, which link
// previews show, for the website's readers in that mode. Without m, the card is in the mode the preset is made for: the
// URL of a card in one mode stays the same whatever the appearance, MailCheap's own colors included, which name none.
export function getShareCardUrl(newsletter, issue, appUrl = getAppUrl(), mode) {
	const theme = resolveTheme(newsletter.theme);
	const shownMode = mode ?? theme.mode;
	const colors = theme.isAdaptive ? "" : Object.values(theme.modes[shownMode].colors).map((color) => color.slice(1)).join("");
	const version = issue?.editedAt && new Date(issue.editedAt).getTime().toString(36);
	const query = [
		issue && `p=${encodeURIComponent(issue.archiveSlug)}`,
		shownMode !== getPresetMode(getPreset(theme.id)) && `m=${shownMode}`,
		colors && `t=${colors}`,
		version && `v=${version}`,
	]
		.filter(Boolean)
		.join("&");
	return `${appUrl}/archive/${newsletter.slug}/og${query ? `?${query}` : ""}`;
}

// The issue's first picture, or a generated card when it has none.
export function getShareImage(newsletter, issue, appUrl = getAppUrl()) {
	const alt = issue?.subject || newsletter.name;
	if (issue?.thumbnailUrl) return { url: absoluteUrl(issue.thumbnailUrl, appUrl), alt };
	return { url: getShareCardUrl(newsletter, issue, appUrl), ...SHARE_IMAGE_SIZE, alt };
}

// newsletter.isIndexed: from isArchiveIndexed (lib/archive-data.js). Without it, pages stay out of search.
function baseMetadata(newsletter, canonical, appUrl) {
	return {
		metadataBase: new URL(appUrl),
		alternates: { canonical, types: { "application/rss+xml": getArchiveUrls(newsletter, { appUrl }).rss } },
		icons: newsletter.imageUrl ? { icon: newsletter.imageUrl } : undefined,
		robots: { index: newsletter.isIndexed === true, follow: true },
	};
}

function twitterMetadata(newsletter, { title, description, image, card = "summary_large_image" }) {
	const handle = getXHandle(newsletter.socialLinks);
	return { card, title, description, images: [image], site: handle, creator: handle };
}

// Search engines tie every issue to one person, whose page lists the profiles that are theirs. person: from
// loadArchiveAuthor when the page has it; else the newsletter's leftover author fields.
function getPerson(newsletter, appUrl, person = null) {
	const author = person ?? getArchiveAuthor(newsletter);
	const sameAs = author.socialLinks?.length ? author.socialLinks : newsletter.socialLinks;
	return {
		"@type": "Person",
		name: author.name,
		url: getArchiveUrls(newsletter, { appUrl }).absoluteAuthor(author.slug),
		...(author.imageUrl && { image: absoluteUrl(author.imageUrl, appUrl) }),
		...(author.bio && { description: author.bio }),
		...(sameAs?.length > 0 && { sameAs }),
	};
}

// An issue's own author, when its page shows them (lib/authors.js findWebAuthor), has no page: their name and photo.
function getIssuePerson(newsletter, issue, appUrl, person = null) {
	if (!issue.author) return getPerson(newsletter, appUrl, person);
	const { name, imageUrl } = issue.author;
	return { "@type": "Person", name, ...(imageUrl && { image: absoluteUrl(imageUrl, appUrl) }) };
}

export function getIssueSeo(newsletter, issue, appUrl = getAppUrl(), person = null) {
	const urls = getArchiveUrls(newsletter, { appUrl });
	const url = urls.absolutePost(issue.archiveSlug);
	const title = issue.subject;
	const description = issue.previewText || newsletter.description;
	const image = getShareImage(newsletter, issue, appUrl);
	const author = getIssuePerson(newsletter, issue, appUrl, person);
	// updatedAt moves with stats and pins: a page's words only change when it's edited after it went out (editedAt).
	const publishedAt = getIssueDate(issue)?.toISOString();
	const modifiedAt = issue.editedAt ? new Date(issue.editedAt).toISOString() : publishedAt;

	return {
		metadata: {
			...baseMetadata(newsletter, url, appUrl),
			title: { absolute: title },
			description,
			authors: [{ name: author.name, ...(author.url && { url: author.url }) }],
			openGraph: {
				type: "article",
				siteName: newsletter.name,
				locale: "en_US",
				url,
				title,
				description,
				publishedTime: publishedAt,
				...(issue.editedAt && { modifiedTime: modifiedAt }),
				authors: [author.url ?? author.name],
				images: [image],
			},
			twitter: twitterMetadata(newsletter, { title, description, image }),
		},
		jsonLd: {
			"@context": "https://schema.org",
			"@type": "BlogPosting",
			headline: issue.subject,
			description,
			url,
			mainEntityOfPage: { "@type": "WebPage", "@id": url },
			image: [image.url],
			datePublished: publishedAt,
			dateModified: modifiedAt,
			author,
			publisher: {
				"@type": "Organization",
				name: newsletter.name,
				...(newsletter.imageUrl && { logo: { "@type": "ImageObject", url: absoluteUrl(newsletter.imageUrl, appUrl) } }),
			},
			isPartOf: { "@type": "Blog", name: newsletter.name, url: urls.siteIndex },
		},
	};
}

export function getHomeSeo(newsletter, appUrl = getAppUrl(), person = null) {
	const { siteIndex: url } = getArchiveUrls(newsletter, { appUrl });
	const title = newsletter.name;
	const description = newsletter.description;
	const image = getShareImage(newsletter, null, appUrl);

	return {
		metadata: {
			...baseMetadata(newsletter, url, appUrl),
			title: { absolute: title },
			description,
			openGraph: { type: "website", siteName: title, locale: "en_US", url, title, description, images: [image] },
			twitter: twitterMetadata(newsletter, { title, description, image }),
		},
		jsonLd: {
			"@context": "https://schema.org",
			"@type": "Blog",
			name: title,
			description,
			url,
			...(newsletter.imageUrl && { image: absoluteUrl(newsletter.imageUrl, appUrl) }),
			author: getPerson(newsletter, appUrl, person),
		},
	};
}

// The photo shares as a square card; without one, the archive's card stands in. person: from loadArchiveAuthor.
export function getAuthorSeo(newsletter, appUrl = getAppUrl(), person = null) {
	const author = getPerson(newsletter, appUrl, person);
	const description = author.description || newsletter.description;
	const image = author.image ? { url: author.image, alt: author.name } : getShareImage(newsletter, null, appUrl);

	return {
		metadata: {
			...baseMetadata(newsletter, author.url, appUrl),
			title: { absolute: author.name },
			description,
			openGraph: {
				type: "profile",
				siteName: newsletter.name,
				locale: "en_US",
				url: author.url,
				title: author.name,
				description,
				images: [image],
			},
			twitter: twitterMetadata(newsletter, {
				title: author.name,
				description,
				image,
				card: author.image ? "summary" : "summary_large_image",
			}),
		},
		jsonLd: { "@context": "https://schema.org", "@type": "ProfilePage", url: author.url, mainEntity: author },
	};
}
