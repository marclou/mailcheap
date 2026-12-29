import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { Globe } from "lucide-react";
import CardNotice from "@/components/CardNotice";
import StyleTheme from "@/components/StyleTheme";
import { ACCESS_FIELDS, isBlocked } from "@/lib/account-state";
import { getIssuePageUrl } from "@/lib/archive-data";
import { connectDb } from "@/lib/db";
import { resolveArchiveHost } from "@/lib/host-routing";
import { findNewsletterAnywhere } from "@/lib/public-newsletters";
import { isObjectIdString } from "@/lib/validation";
import Account from "@/models/Account";
import Campaign from "@/models/Campaign";

export const metadata = {
	title: "Not online yet",
	robots: { index: false, follow: false },
};

// Where Read online leads in the test email of an issue that has no page yet (lib/sending-rules.js getTestWebUrl): says
// so until the issue goes out, then opens its page. It never shows anything of a draft.
export default async function TestLinkPage({ params }) {
	const { newsletter, pageUrl } = await findIssue((await params).id);
	if (pageUrl) redirect(pageUrl);

	return (
		<main className="flex min-h-dvh items-center justify-center bg-background px-4 py-16">
			<StyleTheme theme={newsletter?.theme} />
			<CardNotice icon={Globe} title="This issue isn't online yet">
				You opened it from a test email. Its page goes live when the issue is sent, and this link opens it from then on.
			</CardNotice>
		</main>
	);
}

async function findIssue(id) {
	if (!isObjectIdString(id)) return {};
	await connectDb();
	const campaign = await Campaign.findOne({ _id: id })
		.setOptions({ crossAccount: true })
		.select("accountId newsletterId status publishTo pauseCode startedAt archiveSlug")
		.lean();
	const newsletter = campaign && (await findNewsletterAnywhere({ accountId: campaign.accountId, _id: campaign.newsletterId }));
	if (!newsletter) return {};
	return { newsletter, pageUrl: (await canRedirect(newsletter)) ? getIssuePageUrl({ campaign, newsletter }) : null };
}

// Neither MailCheap's domain nor another newsletter's sends people to a blocked account's pages, and a newsletter's own
// host only opens its own issues.
async function canRedirect(newsletter) {
	const [account, { isArchiveHost, slug }] = await Promise.all([
		Account.findById(newsletter.accountId).select({ ...ACCESS_FIELDS, status: 1 }).lean(),
		resolveArchiveHost((await headers()).get("host")),
	]);
	return Boolean(account) && !isBlocked(account) && (!isArchiveHost || slug === newsletter.slug);
}
