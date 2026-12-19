"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { runDashboardAction, toFormError } from "@/lib/actions/dashboard";
import { gravatarHash } from "@/lib/gravatar";

function refresh(id) {
	revalidatePath("/automations");
	if (id) revalidatePath(`/automations/${id}`);
}

// A new automation from a template (lib/automation-rules.js AUTOMATION_TEMPLATES), opened on its canvas.
export async function createAutomation(newsletterId, template) {
	const { output, failure } = await runDashboardAction("create_automation", {
		newsletter: String(newsletterId ?? ""),
		...(template && { template: String(template) }),
	});
	if (failure) return toFormError(failure);
	revalidatePath("/automations");
	redirect(`/automations/${output.id}`);
}

// The canvas saves as it changes: its name, who enters it and its steps. The answer has what the server knows of them:
// their problems, the content check and the people waiting for each email.
export async function saveAutomation(id, values) {
	const { output, failure } = await runDashboardAction("update_automation", {
		id: String(id),
		name: String(values?.name ?? ""),
		trigger: values?.trigger,
		steps: values?.steps,
	});
	if (failure) return toFormError(failure);
	revalidatePath("/automations");
	return { automation: output };
}

export async function turnOnAutomation(id) {
	const { output, failure } = await runDashboardAction("turn_on_automation", { id: String(id) });
	if (failure) return toFormError(failure);
	refresh(id);
	return { automation: output };
}

export async function turnOffAutomation(id) {
	const { output, failure } = await runDashboardAction("turn_off_automation", { id: String(id) });
	if (failure) return toFormError(failure);
	refresh(id);
	return { automation: output };
}

export async function deleteAutomation(id) {
	const { failure } = await runDashboardAction("delete_automation", { id: String(id) });
	if (failure) return toFormError(failure);
	revalidatePath("/automations");
	redirect("/automations");
}

export async function sendAutomationTest(id, stepId, { to, contact, saveAsDefault } = {}) {
	const { failure } = await runDashboardAction("send_automation_test_email", {
		id: String(id),
		email: String(stepId ?? ""),
		to,
		contact: contact ?? undefined,
		saveAsDefault,
	});
	return failure ? toFormError(failure) : { ok: true };
}

// A page of its people, each with the hash their picture comes from (components/AvatarContact.jsx).
export async function loadAutomationPeople(id, { status, cursor } = {}) {
	const { output, failure } = await runDashboardAction("list_automation_people", {
		id: String(id),
		...(status && { status: String(status) }),
		...(cursor && { cursor: String(cursor) }),
	});
	if (failure) return toFormError(failure);
	return {
		people: output.people.map((person) => ({ ...person, gravatarHash: person.contact ? gravatarHash(person.contact.email) : null })),
		nextCursor: output.nextCursor,
	};
}

// From a contact's page: into one of the live automations that start when someone is added to them.
export async function addToAutomation(id, contactId) {
	const { output, failure } = await runDashboardAction("add_to_automation", { id: String(id), contact: String(contactId ?? "") });
	if (failure) return toFormError(failure);
	refresh(id);
	revalidatePath(`/contacts/${contactId}`);
	return { added: output.added };
}

export async function removeFromAutomation(id, contactId) {
	const { failure } = await runDashboardAction("remove_from_automation", { id: String(id), contact: String(contactId ?? "") });
	if (failure) return toFormError(failure);
	refresh(id);
	revalidatePath(`/contacts/${contactId}`);
	return { ok: true };
}

// The newsletter's tags whose name has what's typed, for the tag picker once it has more than the page loaded.
export async function searchTags(newsletterId, search) {
	const { output, failure } = await runDashboardAction("list_contact_tags", {
		newsletter: String(newsletterId ?? ""),
		search: String(search ?? ""),
	});
	return failure ? toFormError(failure) : { tags: output.tags };
}
