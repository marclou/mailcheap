import { notFound, redirect } from "next/navigation";
import CanvasAutomation from "@/components/CanvasAutomation";
import { scoped } from "@/lib/account-scope";
import { runAction } from "@/lib/actions/run-action";
import { isSendingEnabled } from "@/lib/config";
import { getFieldOptions } from "@/lib/contact-fields";
import { listContactTags } from "@/lib/contacts";
import { readLanguage } from "@/lib/languages";
import { getPostalAddress } from "@/lib/postal-address";
import { listLiveSegments } from "@/lib/segment-queries";
import { findInNewsletters, getSelectedNewsletter, openNewsletter } from "@/lib/selected-newsletter";
import { serialize } from "@/lib/serialize";
import { siteExtensions } from "@/lib/site-extensions";
import { hasRole } from "@/lib/team-rules";
import { findDefaultTestRecipients } from "@/lib/test-recipients";
import { isObjectIdString } from "@/lib/validation";
import Automation from "@/models/Automation";
import Newsletter from "@/models/Newsletter";

export const metadata = { title: "Automation" };

// An automation of any newsletter the user can open, on its canvas: the page opens its newsletter first.
export default async function AutomationPage({ params }) {
	const [{ id }, view] = await Promise.all([params, getSelectedNewsletter()]);
	if (!isObjectIdString(id)) notFound();
	const found = await findInNewsletters(view, Automation, id);
	if (!found || found.deletedAt) notFound();
	openNewsletter(view, found.newsletterId, `/automations/${id}`);
	if (!found.newsletterId.equals(view.selected._id)) notFound();
	if (!hasRole(view.role, "admin")) redirect("/");

	const { user, account } = view;
	const [automation, stored] = await Promise.all([
		runAction("get_automation", { account, user, input: { id }, via: "dashboard" }),
		Newsletter.findOne(scoped(account, { _id: found.newsletterId })).lean(),
	]);
	if (!stored) notFound();
	const [segments, tags, testRecipients] = await Promise.all([
		listLiveSegments(account, stored._id),
		listContactTags(account, stored._id),
		findDefaultTestRecipients({ account, user }),
	]);
	const postalAddress = getPostalAddress(stored, siteExtensions.defaultPostalAddress);
	// What the editor, its previews and test emails need of the newsletter, and nothing else of it.
	const newsletter = serialize({
		_id: stored._id,
		name: stored.name,
		slug: stored.slug,
		fromName: stored.fromName ?? "",
		fromEmail: stored.fromEmail,
		imageUrl: stored.imageUrl ?? "",
		theme: stored.theme ?? null,
		postalAddress,
		language: readLanguage(stored.language),
	});

	return (
		<CanvasAutomation
			automation={automation}
			newsletter={newsletter}
			previewNewsletter={{ name: newsletter.name, postalAddress, language: newsletter.language, theme: newsletter.theme }}
			sender={{ name: newsletter.name, fromName: newsletter.fromName, fromEmail: newsletter.fromEmail, imageUrl: newsletter.imageUrl }}
			segments={segments.map(({ _id, name }) => ({ id: String(_id), name }))}
			tags={tags}
			contactFields={getFieldOptions(account)}
			testRecipients={testRecipients}
			isSendingEnabled={isSendingEnabled()}
			confirms={Boolean(stored.requireConfirmation)}
		/>
	);
}
