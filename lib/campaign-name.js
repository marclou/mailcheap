export const MAX_INTERNAL_NAME_LENGTH = 200;
const COPY_SUFFIX = " (copy)";

// For the dashboard only. Emails and website pages have their own subject and title.
export function getCampaignName(campaign) {
	return campaign.internalName?.trim() || campaign.subject || "Untitled";
}

export function getCampaignCopyName(campaign) {
	// Leave room for the suffix without cutting an emoji in half.
	const name = getCampaignName(campaign).slice(0, MAX_INTERNAL_NAME_LENGTH - COPY_SUFFIX.length);
	return name.replace(/\p{Surrogate}$/u, "").trimEnd() + COPY_SUFFIX;
}
