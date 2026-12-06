import Link from "next/link";
import { Pencil } from "lucide-react";
import FormNewsletter from "@/components/FormNewsletter";
import HeaderPage from "@/components/HeaderPage";
import LayoutNarrow from "@/components/LayoutNarrow";
import { Button } from "@/components/ui/button";
import { getFieldOptions } from "@/lib/contact-fields";
import { SETTINGS_PARENT, WEBSITE_EDITOR_PATH, WEBSITE_SETTINGS_SECTION } from "@/lib/newsletter-sections";
import { getSettingsPage } from "@/lib/settings-page";
import { serialize } from "@/lib/serialize";

export const metadata = { title: "Website" };

// The newsletter's website: publishing it, its own domain, analytics and custom code, with Edit website for what
// readers read on it.
export default async function WebsitePage() {
	const page = await getSettingsPage({ section: WEBSITE_SETTINGS_SECTION });
	const { newsletter } = page;

	return (
		<LayoutNarrow>
			<HeaderPage title="Website" parent={SETTINGS_PARENT}>
				<Button asChild>
					<Link href={WEBSITE_EDITOR_PATH}>
						<Pencil />
						Edit website
					</Link>
				</Button>
			</HeaderPage>
			<FormNewsletter
				key={String(newsletter._id)}
				section={WEBSITE_SETTINGS_SECTION}
				newsletter={serialize(newsletter)}
				domains={serialize(page.domains)}
				sharedDomain={page.sharedDomain}
				appUrl={page.appUrl}
				hasArchiveHost={page.hasArchiveHost}
				websiteDomain={serialize(page.websiteDomain)}
				hasSentIssue={page.hasSentIssue}
				defaultPostalAddress={page.defaultPostalAddress}
				isSendingEnabled={page.isSendingEnabled}
				contactFields={getFieldOptions(page.account)}
				isCloud={page.isCloud}
			/>
		</LayoutNarrow>
	);
}
