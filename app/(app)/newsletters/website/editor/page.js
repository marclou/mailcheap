import FormWebsiteEditor from "@/components/FormWebsiteEditor";
import { countReaders, listArchiveIssues } from "@/lib/archive-data";
import { getIssueDate } from "@/lib/archive-issues";
import { getShareCardUrl } from "@/lib/archive-seo";
import { findNewsletterAuthors, toAuthorView } from "@/lib/authors";
import { gravatarHash } from "@/lib/gravatar";
import { getWebsiteAddress } from "@/lib/newsletter-form";
import { getSettingsPage } from "@/lib/settings-page";
import { getSettingsSummary } from "@/lib/settings-summary";
import { serialize } from "@/lib/serialize";
import { THEME_FONTS, getFontFaceCss } from "@/lib/theme-fonts";
import { THEME_MODES } from "@/lib/themes";

export const metadata = { title: "Website editor" };

// Every preset's fonts load here for the preview; the dashboard has Geist already.
const FONT_FACES = getFontFaceCss(THEME_FONTS.filter((font) => font.id !== "geist"));
// The preview's latest issue and the two after it.
const PREVIEW_ISSUES = 3;

// What readers read on the website beside a live preview of its home page, with its latest issues and its reader count
// as the site shows them, over the whole page until Exit goes back to Website. The site's address while it's live.
export default async function WebsiteEditorPage() {
	const page = await getSettingsPage({ section: "website" });
	const { newsletter } = page;
	const [{ defaultAuthor }, readers, issues] = await Promise.all([
		findNewsletterAuthors(page.account, newsletter._id),
		countReaders(newsletter),
		listArchiveIssues(newsletter, { limit: PREVIEW_ISSUES }),
	]);
	const author = defaultAuthor ? { ...toAuthorView(defaultAuthor), gravatarHash: gravatarHash(defaultAuthor.email) } : null;
	const isLive = getSettingsSummary(page).website.tone === "on";

	return (
		<>
			<style dangerouslySetInnerHTML={{ __html: FONT_FACES }} />
			<FormWebsiteEditor
				key={String(newsletter._id)}
				newsletter={serialize(newsletter)}
				defaultAuthor={author}
				sharedDomain={page.sharedDomain}
				defaultPostalAddress={page.defaultPostalAddress}
				isCloud={page.isCloud}
				address={isLive ? getWebsiteAddress(newsletter, page) : null}
				readers={readers}
				issues={issues.map((issue) => toPreviewIssue(newsletter, issue, page.appUrl))}
			/>
		</>
	);
}

// What the preview shows of an issue, as the site's card (components/CardIssue.jsx): its own picture, else the card
// its link previews use, in each mode.
function toPreviewIssue(newsletter, issue, appUrl) {
	const date = getIssueDate(issue);
	return {
		id: String(issue._id),
		subject: issue.subject,
		previewText: issue.previewText ?? "",
		date: date ? new Date(date).toISOString() : null,
		images: Object.fromEntries(
			THEME_MODES.map((mode) => [mode, issue.thumbnailUrl || getShareCardUrl(newsletter, issue, appUrl, mode)])
		),
	};
}
