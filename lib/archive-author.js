import { pickDefaultAuthor } from "./authors.js";
import { MAX_AUTHORS } from "./author-rules.js";
import { slugify } from "./slug.js";
import Author from "../models/Author.js";

// Who the archive's author page is about: the newsletter's default author when it has one, else the From name, with
// the bio and photo that lived on the newsletter before authors had them. person: that author as stored, or null.
// Their own social links show on their page; the newsletter's stay on the site and in email footers.
export function getArchiveAuthor(newsletter, person = null) {
	const name = person?.name || newsletter.fromName || newsletter.name;
	return {
		name,
		slug: slugify(name, 60) || "author",
		bio: person?.bio || newsletter.author?.bio || "",
		imageUrl: person?.imageUrl || newsletter.author?.imageUrl || newsletter.imageUrl || "",
		socialLinks: person?.socialLinks?.length ? person.socialLinks : [],
	};
}

// The default author of an archive newsletter (cross-account), for its author page and its SEO.
export async function findArchivePerson(newsletter) {
	if (!newsletter?._id || !newsletter.accountId) return null;
	const authors = await Author.find({ accountId: newsletter.accountId, newsletterId: newsletter._id, deletedAt: null })
		.sort({ createdAt: 1, _id: 1 })
		.limit(MAX_AUTHORS)
		.lean();
	return pickDefaultAuthor(authors, newsletter.defaultAuthorId);
}

export async function loadArchiveAuthor(newsletter) {
	return getArchiveAuthor(newsletter, await findArchivePerson(newsletter));
}
