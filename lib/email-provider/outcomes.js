// What a failed send means for MailCheap, whatever the provider said. lib/sending-rules.js turns each into
// an action: retry the batch later, skip the address, pause the campaign or fail the one email.
export const SEND_OUTCOMES = {
	// The provider's capacity or request budget is used up for now: nothing was sent.
	throttled: "throttled",
	// The provider didn't answer or couldn't take it, and nothing was sent.
	unavailable: "unavailable",
	// The provider won't mail this address for the account (a bounce, complaint or unsubscribe it recorded).
	suppressed: "suppressed",
	// The from domain isn't verified, or is paused, at the provider.
	domainUnverified: "domain_unverified",
	// The provider paused the account's tenant. With hold set, its abuse team did, and the account is blocked too.
	tenantPaused: "tenant_paused",
	// The provider hasn't approved production sending yet.
	approvalPending: "approval_pending",
	// MailCheap's own setup at the provider is wrong: a key, a cluster or a credential.
	misconfigured: "misconfigured",
	// The provider refused the account's own login, its SMTP credential, maybe only for a moment: nothing was sent, and
	// only this account's sends are refused.
	credentialRefused: "credential_refused",
	// This one email can't go.
	failed: "failed",
};

export function providerError(outcome, message, fields = {}) {
	return Object.assign(new Error(message), { name: "ProviderError", outcome, ...fields });
}

// HTTP's own "try again later": a gateway that couldn't reach the provider, or the provider out of service for now.
const UNAVAILABLE_STATUSES = new Set([502, 503, 504]);

// A call the provider didn't answer, or couldn't take for now, rather than refused: PostShiba timing out or out of reach
// (lib/postshiba.js), a 502, 503 or 504 from PostShiba or AWS. The same call may well pass a little later; whatever else
// it answers, a 500 included, may be about the call itself.
export function isProviderOutage(error) {
	const status = error?.status ?? error?.$metadata?.httpStatusCode;
	if (status) return UNAVAILABLE_STATUSES.has(status);
	return error?.name === "PostshibaError" || error?.name === "TimeoutError";
}
