import { Send } from "lucide-react";
import ButtonNewCampaign from "@/components/ButtonNewCampaign";
import HeaderPage from "@/components/HeaderPage";
import ListSendingHolds from "@/components/ListSendingHolds";
import StateEmpty from "@/components/StateEmpty";
import TableCampaigns, { isPublishedOnWebOnly } from "@/components/TableCampaigns";
import ThumbnailCampaign from "@/components/ThumbnailCampaign";
import { getIssuePageUrl } from "@/lib/archive-data";
import { getCampaignName } from "@/lib/campaign-name";
import { findDiscardableHolds, listNewsletterCampaigns } from "@/lib/campaign-queries";
import { getSelectedNewsletter } from "@/lib/selected-newsletter";
import { findSendingHolds } from "@/lib/sending-holds";
import { OWNER_ROLE, hasRole } from "@/lib/team-rules";

export const metadata = { title: "Campaigns" };

export default async function CampaignsPage() {
	const { account, selected, role } = await getSelectedNewsletter();
	const [campaigns, holds] = await Promise.all([
		selected ? listNewsletterCampaigns(account, selected._id, 200) : [],
		findSendingHolds(account, selected).catch(() => null),
	]);
	const discardableHolds = hasRole(role, "admin") ? await findDiscardableHolds(account, campaigns) : null;
	const pageUrls = Object.fromEntries(
		campaigns
			.map((campaign) => [campaign._id.toString(), getIssuePageUrl({ campaign, newsletter: selected })])
			.filter(([, url]) => url)
	);

	return (
		<>
			<HeaderPage title="Campaigns">
				<ButtonNewCampaign
					newsletterId={selected ? String(selected._id) : null}
					campaigns={campaigns.map((campaign) => toCopyOption(campaign, selected))}
				/>
			</HeaderPage>

			<ListSendingHolds holds={holds} canAnswer={role === OWNER_ROLE} className="mb-6" />
			{campaigns.length === 0 ? (
				<StateEmpty icon={Send} title="No campaigns yet" />
			) : (
				<div className="animate-enter">
					<TableCampaigns campaigns={campaigns} newsletter={selected} hasActions pageUrls={pageUrls} discardableHolds={discardableHolds} />
				</div>
			)}
		</>
	);
}

// A campaign New can copy, with the date the table shows: when it goes out, went out, or was last edited.
function toCopyOption(campaign, newsletter) {
	const at = campaign.status === "scheduled" ? campaign.scheduledAt : campaign.sentAt || campaign.startedAt || campaign.updatedAt;
	return {
		id: campaign._id.toString(),
		name: getCampaignName(campaign),
		status: campaign.status,
		label: isPublishedOnWebOnly(campaign) ? "Published" : null,
		at: at?.toISOString() ?? null,
		thumbnail: <ThumbnailCampaign campaign={campaign} newsletter={newsletter} width={48} height={30} hasBadge={false} />,
	};
}
