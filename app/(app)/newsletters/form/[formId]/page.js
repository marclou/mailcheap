import { notFound, redirect } from "next/navigation";
import FormEmbed from "@/components/FormEmbed";
import HeaderPage from "@/components/HeaderPage";
import LayoutNarrow from "@/components/LayoutNarrow";
import { scoped } from "@/lib/account-scope";
import { getAppUrl } from "@/lib/config";
import { listContactTags } from "@/lib/contacts";
import { FORM_SECTION, getSectionPath } from "@/lib/newsletter-sections";
import { ADD_NEWSLETTER_PATH } from "@/lib/newsletters";
import { requireRole } from "@/lib/selected-newsletter";
import { serialize } from "@/lib/serialize";
import { getSignupForm } from "@/lib/signup-form";
import Newsletter from "@/models/Newsletter";

export const metadata = { title: FORM_SECTION.label };

export default async function SignupFormPage({ params }) {
	const { formId } = await params;
	const { account, selected } = await requireRole("admin");
	if (!selected) redirect(ADD_NEWSLETTER_PATH);
	const [newsletter, tags] = await Promise.all([
		Newsletter.findOne(scoped(account, { _id: selected._id }))
			.select({ name: 1, description: 1, theme: 1, texts: 1, requireConfirmation: 1, signupForm: 1, signupForms: 1, createdAt: 1 })
			.lean(),
		listContactTags(account, selected._id),
	]);
	const form = getSignupForm(newsletter, formId);
	// Another newsletter's form: the dashboard switched newsletters since.
	if (!form) notFound();

	return (
		<LayoutNarrow>
			<HeaderPage title={form.name} parent={{ label: FORM_SECTION.label, href: getSectionPath(FORM_SECTION.id) }} />
			<FormEmbed
				key={form.id}
				newsletter={serialize({ ...newsletter, signupForm: undefined, signupForms: undefined })}
				form={serialize(form)}
				tags={tags}
				appUrl={getAppUrl()}
			/>
		</LayoutNarrow>
	);
}
