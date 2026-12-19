"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { runAccountAction, runDashboardAction, toFormError } from "@/lib/actions/dashboard";
import { FORM_SECTION, SETTINGS_PATH, getSectionPath, readSettingsForm } from "@/lib/newsletter-sections";
import { getSelectedNewsletter, saveSelectedNewsletter, switchNewsletter } from "@/lib/selected-newsletter";

function readText(formData, key) {
	return String(formData.get(key) ?? "").trim();
}

// The slug field asks as its value settles: available, or why not.
export async function checkSlug(slug, newsletterId) {
	const { output, failure } = await runDashboardAction("check_newsletter_slug", {
		slug: String(slug ?? ""),
		...(newsletterId && { id: String(newsletterId) }),
	});
	return failure ? toFormError(failure) : output;
}

// The overview's answers to the review's questions, in their order.
export async function answerReviewQuestions(newsletterId, answers) {
	const { failure } = await runDashboardAction("answer_review_questions", {
		id: String(newsletterId ?? ""),
		answers: (Array.isArray(answers) ? answers : []).map((answer) => String(answer ?? "")),
	});
	if (failure) return toFormError(failure);
	revalidatePath("/", "layout");
	return { ok: true };
}

// The test dialog (DialogSendTest), as for an issue's test (app/(app)/campaigns/actions.js).
export async function sendWelcomeTest(newsletterId, { to, contact, saveAsDefault } = {}) {
	const { failure } = await runDashboardAction("send_welcome_test_email", {
		id: String(newsletterId ?? ""),
		to,
		contact: contact ?? undefined,
		saveAsDefault,
	});
	if (!failure && saveAsDefault) revalidatePath(SETTINGS_PATH, "layout");
	return failure ? toFormError(failure) : { ok: true };
}

// A section's page saves only its section; the overview and the other pages show what it changed.
export async function saveNewsletter(_state, formData) {
	const id = readText(formData, "id");
	const settings = readSettingsForm(formData);
	const { output, failure } = id
		? await runDashboardAction("update_newsletter", { id, ...settings })
		: await runAccountAction("create_newsletter", settings);
	if (failure) return toFormError(failure);
	revalidatePath(SETTINGS_PATH, "layout");
	if (!id) redirect(`/newsletters/${output.id}`);
	return { ok: true, savedAt: Date.now() };
}

// The newsletter menu. Which newsletter the dashboard shows is its own state, a cookie: no action of the API runs.
export async function selectNewsletter(id, pathname) {
	return switchNewsletter(id, pathname);
}

// Add a newsletter: a name and a description, in the user's own account whichever newsletter is open. The sender's name
// and postal address are the open newsletter's when it's theirs, so it can send once its settings look right; without a
// shared domain, the form also asks for its address. language: the browser's, which its readers get MailCheap's words in.
export async function createNewsletter(_state, formData) {
	const name = readText(formData, "name");
	if (!name) return { error: "Name your newsletter" };
	const { selected } = await getSelectedNewsletter();
	const from = selected?.team ? null : selected;
	const fromEmail = readText(formData, "fromEmail");
	const { output, failure } = await runAccountAction("create_newsletter", {
		name,
		description: readText(formData, "description"),
		...(readText(formData, "language") && { language: readText(formData, "language") }),
		...(fromEmail && { fromEmail }),
		...(from?.fromName && { fromName: from.fromName }),
		...(from?.postalAddress && { postalAddress: from.postalAddress }),
	});
	if (failure) return toFormError(failure);
	await saveSelectedNewsletter(output.id);
	redirect("/newsletters");
}

// Signup forms (FormSignupForms): the switch and the sites, which every form follows.
export async function saveSignupForm(newsletterId, signupForm) {
	const { output, failure } = await runDashboardAction("update_newsletter", { id: String(newsletterId ?? ""), signupForm });
	if (failure) return toFormError(failure);
	revalidatePath(SETTINGS_PATH, "layout");
	return { ok: true, signupForm: output.signupForm };
}

// A signup form's page (FormEmbed): its name, where and when it shows, its text and its tag, all sent each time.
export async function saveSignupFormDesign(newsletterId, formId, form) {
	const { output, failure } = await runDashboardAction("update_signup_form", {
		id: String(newsletterId ?? ""),
		form: String(formId ?? ""),
		...form,
	});
	if (failure) return toFormError(failure);
	revalidatePath(SETTINGS_PATH, "layout");
	return { ok: true, form: output };
}

export async function createSignupForm(newsletterId) {
	const { output, failure } = await runDashboardAction("create_signup_form", { id: String(newsletterId ?? "") });
	if (failure) return toFormError(failure);
	revalidatePath(SETTINGS_PATH, "layout");
	redirect(`${getSectionPath(FORM_SECTION.id)}/${output.id}`);
}

export async function deleteSignupForm(newsletterId, formId) {
	const { failure } = await runDashboardAction("delete_signup_form", { id: String(newsletterId ?? ""), form: String(formId ?? "") });
	if (failure) return toFormError(failure);
	revalidatePath(SETTINGS_PATH, "layout");
	redirect(getSectionPath(FORM_SECTION.id));
}

// Design (FormTheme) and the get-started panel's design step (PickerTheme): a preset alone applies it as it comes; the
// customizer sends a theme's full values. The panel, on every page, moves on to its next step.
export async function saveTheme(newsletterId, theme) {
	const { output, failure } = await runDashboardAction("update_newsletter", { id: String(newsletterId ?? ""), theme });
	if (failure) return toFormError(failure);
	revalidatePath("/", "layout");
	return { ok: true, theme: output.theme };
}

// Notifications (CardSummaryEmail): each choice saves as it's made.
export async function saveNotifications(newsletterId, notifications) {
	const { output, failure } = await runDashboardAction("update_newsletter", { id: String(newsletterId ?? ""), notifications });
	if (failure) return toFormError(failure);
	revalidatePath(SETTINGS_PATH, "layout");
	return { ok: true, notifications: output.notifications };
}

export async function previewSummaryEmail(newsletterId) {
	const { output, failure } = await runDashboardAction("preview_summary_email", { newsletter: String(newsletterId ?? "") });
	return failure ? toFormError(failure) : { html: output.html, subject: output.subject, previewText: output.previewText };
}

// The inbox check at the dashboard's bottom right (CardInboxCheck): an email to the signed-in owner, to reply to.
export async function sendInboxCheck() {
	const { output, failure } = await runDashboardAction("send_inbox_check_email", {});
	return failure ? toFormError(failure) : { sentTo: output.sentTo };
}

// The website's own domain (CardWebsiteDomain). Each answer reloads the page, which shows the records and their status.
export async function setWebsiteDomain(newsletterId, host) {
	const { output, failure } = await runDashboardAction("set_website_domain", { id: String(newsletterId ?? ""), host: String(host ?? "") });
	revalidatePath(SETTINGS_PATH, "layout");
	return failure ? toFormError(failure) : { ok: true, live: output.live };
}

export async function checkWebsiteDomain(newsletterId) {
	const { output, failure } = await runDashboardAction("check_website_domain", { id: String(newsletterId ?? "") });
	revalidatePath(SETTINGS_PATH, "layout");
	return failure ? toFormError(failure) : { ok: true, live: output.live, pointed: output.pointed };
}

export async function removeWebsiteDomain(newsletterId) {
	const { output, failure } = await runDashboardAction("remove_website_domain", { id: String(newsletterId ?? "") });
	revalidatePath(SETTINGS_PATH, "layout");
	return failure ? toFormError(failure) : { ok: true, removed: output.removed };
}
