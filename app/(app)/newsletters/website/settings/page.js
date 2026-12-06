import { permanentRedirect } from "next/navigation";
import { WEBSITE_PATH } from "@/lib/newsletter-sections";

// Publish & domain, for a day its own page, is Website again.
export default function WebsiteSettingsPage() {
	permanentRedirect(WEBSITE_PATH);
}
