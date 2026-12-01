"use server";

import { redirect } from "next/navigation";
import { runAccountAction, toBillingError } from "@/lib/actions/dashboard";

// The billing page says it itself when the input was wrong or billing is off on this server.
const BILLING_PAGE_CODES = new Set(["validation_failed", "billing_off"]);

// Without a paid plan: Stripe Checkout. With one: Stripe's page to confirm the change.
export async function choosePlan(formData) {
	const interval = formData.get("interval") === "year" ? "year" : "month";
	const { output, failure } = await runAccountAction("change_plan", { plan: String(formData.get("plan") ?? ""), interval });
	if (BILLING_PAGE_CODES.has(failure?.code)) redirect("/billing");
	redirect(failure ? `/billing?interval=${interval}&error=${toBillingError(failure)}` : output.url);
}

export async function openBillingPortal() {
	const { output, failure } = await runAccountAction("open_billing_portal", {});
	if (failure) redirect(failure.code === "conflict" || BILLING_PAGE_CODES.has(failure.code) ? "/billing" : `/billing?error=${toBillingError(failure)}`);
	redirect(output.url);
}

// The cancel page's button: the plan runs until the end of what was paid for, and the page then says so.
export async function cancelPlan(formData) {
	const { failure } = await runAccountAction("cancel_plan", readCancelForm(formData));
	if (failure?.code === "billing_off" || failure?.code === "conflict") redirect("/billing");
	redirect(failure ? `/billing/cancel?error=${toCancelError(failure)}` : "/billing/cancel");
}

// Once it's canceled, the reason its owner skipped, in one tap.
export async function giveCancelReason(formData) {
	const { failure } = await runAccountAction("cancel_plan", readCancelForm(formData));
	redirect(failure ? `/billing/cancel?error=${toCancelError(failure)}` : "/billing/cancel?reason=thanks");
}

export async function keepPlan() {
	const { failure } = await runAccountAction("keep_plan", {});
	if (BILLING_PAGE_CODES.has(failure?.code)) redirect("/billing");
	redirect(failure ? `/billing?error=${failure.code === "conflict" ? "ended" : toBillingError(failure)}` : "/billing?plan=kept");
}

export async function remindBeforeRenewal() {
	const { failure } = await runAccountAction("remind_before_renewal", {});
	if (BILLING_PAGE_CODES.has(failure?.code) || failure?.code === "conflict") redirect("/billing");
	redirect(failure ? `/billing/cancel?error=${toBillingError(failure)}` : "/billing?reminder=set");
}

// Empty fields are left out: the action takes each one only when there's something in it.
function readCancelForm(formData) {
	const fields = ["reason", "tool", "comment"].map((name) => [name, String(formData.get(name) ?? "").trim()]);
	return Object.fromEntries(fields.filter(([, value]) => value));
}

function toCancelError(failure) {
	return failure.code === "validation_failed" ? "invalid" : toBillingError(failure);
}
