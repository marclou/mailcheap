import { redirect } from "next/navigation";
import FormSignupForms from "@/components/FormSignupForms";
import HeaderPage from "@/components/HeaderPage";
import LayoutNarrow from "@/components/LayoutNarrow";
import { scoped } from "@/lib/account-scope";
import { isBotIdEnabled } from "@/lib/bot-check";
import { rootDomain } from "@/lib/root-domain";
import { FORM_SECTION, SETTINGS_PARENT } from "@/lib/newsletter-sections";
import { ADD_NEWSLETTER_PATH } from "@/lib/newsletters";
import { requireRole } from "@/lib/selected-newsletter";
import { serialize } from "@/lib/serialize";
import { getSignupForms } from "@/lib/signup-form";
import { countSignupFormSignups } from "@/lib/signup-form-signups";
import Domain from "@/models/Domain";
import Newsletter from "@/models/Newsletter";

export const metadata = { title: FORM_SECTION.label };

export default async function SignupFormsPage() {
	const { account, selected } = await requireRole("admin");
	if (!selected) redirect(ADD_NEWSLETTER_PATH);
	const [newsletter, domains, signups] = await Promise.all([
		Newsletter.findOne(scoped(account, { _id: selected._id }))
			.select({ name: 1, requireConfirmation: 1, "welcome.enabled": 1, signupForm: 1, signupForms: 1, websiteDomain: 1, createdAt: 1 })
			.lean(),
		Domain.find(scoped(account, { verified: true })).select({ domain: 1 }).lean(),
		countSignupFormSignups({ accountId: account._id, newsletterId: selected._id }),
	]);
	const forms = getSignupForms(newsletter).map(({ id, name, display, trigger, layout, tag }) => ({
		id,
		name,
		display,
		trigger,
		layout,
		tag,
		signups: signups[id] ?? 0,
	}));

	return (
		<LayoutNarrow>
			<HeaderPage title={FORM_SECTION.label} parent={SETTINGS_PARENT} />
			<FormSignupForms
				key={String(newsletter._id)}
				newsletter={serialize({ ...newsletter, signupForms: undefined })}
				forms={forms}
				siteSuggestions={getSiteSuggestions(newsletter, domains)}
				hasBotCheck={isBotIdEnabled()}
			/>
		</LayoutNarrow>
	);
}

// The sites the account already owns, offered with a click: its verified sending domains and the newsletter's website
// domain, each as the domain a form's list keeps, which covers its subdomains.
function getSiteSuggestions(newsletter, domains) {
	const hosts = [...domains.map(({ domain }) => domain), newsletter.websiteDomain?.attachedAt && newsletter.websiteDomain.host];
	return [...new Set(hosts.filter(Boolean).map(rootDomain).filter(Boolean))].slice(0, 5);
}
