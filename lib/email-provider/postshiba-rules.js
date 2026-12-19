import { createHash } from "node:crypto";
import { BULK_MESSAGE_KINDS } from "../sending-rules.js";
import { SEND_OUTCOMES, providerError } from "./outcomes.js";

// A send's issues and last-chance emails go out on the bulk cluster, and so do automations' emails: last-chance emails
// reach the least engaged contacts and automations are marketing, so they stay off the transactional IP that welcome,
// confirmation and test emails use.
export function isBulkKind(kind) {
	return BULK_MESSAGE_KINDS.includes(kind);
}

// PostShiba sends an email with this header from the pool's own IPs, on any cluster the pool is attached to.
export const POOL_HEADER = "X-Capsule-Pool";
const POOL_NAME = /^[a-z0-9_-]{1,63}$/;
const POOL_KINDS = new Set(["campaign", "automation"]);

// The account's IP pool (Account.postshiba.ipPool) for this email, or null: its issues and automations' emails to a share
// of its readers, each address always in or out and a larger share keeping a smaller one's, so the pool's IPs warm up on
// the same people. Last-chance emails, to the readers who open least, and first emails, to addresses it never sent to,
// stay off it.
export function getPoolName({ pool, message, to }) {
	if (!POOL_NAME.test(pool?.name ?? "") || !(pool.share > 0)) return null;
	if (!POOL_KINDS.has(message.kind) || message.firstSend) return null;
	const place = createHash("sha256").update(getAddress(String(to)).trim().toLowerCase()).digest().readUInt32BE(0) % 100;
	return place < pool.share ? pool.name : null;
}

const DOMAIN_STATUSES = { verified: "SUCCESS", pending: "PENDING", failed: "FAILED" };

// A PostShiba sending domain in the shape lib/domains.js stores: statuses in the SES words the Domains page
// already knows, and the two records to add.
export function toDomainStatus(domain) {
	const dkim = domain.dkim_manual
		? { purpose: "dkim", type: "TXT", name: domain.dkim_cname_host, value: domain.dkim_txt }
		: { purpose: "dkim", type: "CNAME", name: domain.dkim_cname_host, value: domain.dkim_cname_target };
	const returnPath = { purpose: "mail-from", type: "CNAME", name: domain.return_path_host, value: domain.return_path_target };
	return {
		verified: Boolean(domain.sending_allowed),
		dkimStatus: DOMAIN_STATUSES[domain.dkim_status] ?? "PENDING",
		mailFromStatus: DOMAIN_STATUSES[domain.return_path_status] ?? "PENDING",
		records: [dkim, returnPath].filter(({ name, value }) => name && value),
		lastError: domain.last_verification_error ?? null,
	};
}

// RFC 2047 for non-ASCII header text, in encoded words of at most 75 characters.
export function encodeHeader(value) {
	const text = String(value ?? "");
	if (/^[\x20-\x7e]*$/.test(text)) return text;
	const words = [];
	let chunk = "";
	for (const character of text) {
		if (Buffer.byteLength(chunk + character) > 45) {
			words.push(chunk);
			chunk = "";
		}
		chunk += character;
	}
	if (chunk) words.push(chunk);
	return words.map((word) => `=?UTF-8?B?${Buffer.from(word, "utf8").toString("base64")}?=`).join(" ");
}

function getAddress(from) {
	return /<([^<>]+)>\s*$/.exec(from)?.[1] ?? from;
}

// HTTP inject. Bodies and headers would be Jinja templates otherwise: "Static" keeps a {{ in an issue as written.
// The To header comes from the recipient.
export function buildInjectMessage({ email, uniqueArgs }) {
	return {
		envelope_sender: getAddress(email.from),
		content: {
			text_body: email.text,
			html_body: email.html,
			headers: {
				From: email.from,
				Subject: encodeHeader(email.subject),
				...(email.replyTo && { "Reply-To": email.replyTo }),
				...email.headers,
				"X-Capsule-Unique-Args": JSON.stringify(uniqueArgs),
			},
		},
		recipients: [{ email: email.to }],
		template_dialect: "Static",
	};
}

// POST /sends on the transactional cluster.
export function buildSend({ tenantId, email, uniqueArgs }) {
	return {
		tenant: tenantId,
		from: email.from,
		to: [email.to],
		...(email.replyTo && { reply_to: email.replyTo }),
		subject: email.subject,
		html: email.html,
		text: email.text,
		headers: email.headers,
		unique_args: uniqueArgs,
	};
}

// Unique args come back on every webhook event: 32 scalar keys at most.
export function getUniqueArgs(message) {
	return {
		account_id: String(message.accountId),
		message_id: String(message._id),
		kind: message.kind,
		...(message.campaignId && { campaign_id: String(message.campaignId) }),
		// What Tatami, which watches PostShiba's events, groups its reports by.
		category: message.kind,
	};
}

// The hourly cap frees up at the next hour, the 24-hour cap as the oldest sends roll off.
export function getRetryAfter(text, now = new Date()) {
	if (/24-hour|daily/i.test(text)) return 3600;
	if (/hour/i.test(text)) return 3600 - (now.getUTCMinutes() * 60 + now.getUTCSeconds()) + 60;
	return 300;
}

// A batch whose login PostShiba refused goes again this much later; lib/sending.js decides how many times.
const CREDENTIAL_RETRY_SECONDS = 600;

const REST_OUTCOMES = {
	throttled: SEND_OUTCOMES.throttled,
	rate_limited: SEND_OUTCOMES.throttled,
	idempotency_in_progress: SEND_OUTCOMES.throttled,
	suppressed: SEND_OUTCOMES.suppressed,
	domain_unverified: SEND_OUTCOMES.domainUnverified,
	domain_suspended: SEND_OUTCOMES.domainUnverified,
	dbl_listed: SEND_OUTCOMES.domainUnverified,
	kyc_required: SEND_OUTCOMES.approvalPending,
	operator_hold: SEND_OUTCOMES.tenantPaused,
	cluster_not_ready: SEND_OUTCOMES.misconfigured,
	credential_missing: SEND_OUTCOMES.misconfigured,
	team_suspended: SEND_OUTCOMES.misconfigured,
	forbidden: SEND_OUTCOMES.misconfigured,
	inject_unavailable: SEND_OUTCOMES.unavailable,
	idempotency_unavailable: SEND_OUTCOMES.unavailable,
};

const MESSAGES = {
	[SEND_OUTCOMES.approvalPending]: "PostShiba hasn't approved production sending yet (kyc_required)",
	[SEND_OUTCOMES.suppressed]: "PostShiba suppresses this address for the account",
};

function retryAfterFor(error, text) {
	if (error.retryAfter) return error.retryAfter;
	if (error.providerCode === "rate_limited") return 60;
	if (error.providerCode === "idempotency_in_progress") return 15;
	return getRetryAfter(text);
}

function toProviderError(outcome, error, text) {
	const message = MESSAGES[outcome] ?? error.message;
	return providerError(outcome, message, {
		...(outcome === SEND_OUTCOMES.throttled && { retryAfter: retryAfterFor(error, text) }),
		...(/operator_hold/i.test(text) && { hold: "operator_hold" }),
		providerCode: error.providerCode ?? null,
	});
}

// POST /sends carries an Idempotency-Key, so whatever didn't certainly fail can go again: a retry replays
// the first answer. A cluster that may have queued it (inject_timeout_unknown) is never asked twice.
function getRestStatusOutcome(status) {
	if (status === 401 || status === 404) return SEND_OUTCOMES.misconfigured;
	if (status === 429) return SEND_OUTCOMES.throttled;
	if (!status || status >= 500) return SEND_OUTCOMES.unavailable;
	return SEND_OUTCOMES.failed;
}

export function getRestSendError(error) {
	const text = `${error.providerCode ?? ""} ${error.detail ?? ""} ${error.message ?? ""}`;
	const code = error.providerCode ?? "";
	let outcome = Object.hasOwn(REST_OUTCOMES, code) ? REST_OUTCOMES[code] : null;
	if (!outcome && code === "inject_failed") outcome = error.retryable ? SEND_OUTCOMES.unavailable : SEND_OUTCOMES.failed;
	if (!outcome && ["inject_timeout_unknown", "idempotency_outcome_unknown", "idempotency_conflict"].includes(code)) outcome = SEND_OUTCOMES.failed;
	if (!outcome && /suspend/i.test(code)) outcome = SEND_OUTCOMES.tenantPaused;
	return toProviderError(outcome ?? getRestStatusOutcome(error.status), error, text);
}

const INJECT_TEXT_OUTCOMES = [
	[/suppress/i, SEND_OUTCOMES.suppressed],
	[/kyc_required/i, SEND_OUTCOMES.approvalPending],
	[/operator_hold|sending disabled/i, SEND_OUTCOMES.tenantPaused],
	[/unverified domain|not aligned|domain_suspended|domain_unverified|dbl/i, SEND_OUTCOMES.domainUnverified],
	[/send limit|throttl/i, SEND_OUTCOMES.throttled],
	[/authentication|credential/i, SEND_OUTCOMES.misconfigured],
];

function getInjectTextOutcome(text) {
	for (const [pattern, outcome] of INJECT_TEXT_OUTCOMES) if (pattern.test(text)) return outcome;
	return null;
}

// HTTP inject has no idempotency: an answer that never came may still have queued the email, so only a
// clear "nothing was sent" goes again.
export function getInjectError(error) {
	const text = `${error.providerCode ?? ""} ${error.detail ?? ""}`;
	if (!error.status) {
		const outcome = error.isTimeout ? SEND_OUTCOMES.failed : SEND_OUTCOMES.unavailable;
		const message = error.isTimeout ? "PostShiba didn't answer in time; the email may have gone out" : error.message;
		return providerError(outcome, message, { providerCode: null });
	}
	if (error.status === 401) {
		return providerError(SEND_OUTCOMES.credentialRefused, "PostShiba refused the account's SMTP credential (401)", {
			providerCode: null,
			retryAfter: CREDENTIAL_RETRY_SECONDS,
		});
	}
	if (error.status === 429) return toProviderError(SEND_OUTCOMES.throttled, error, text);
	if (error.status === 503) return toProviderError(SEND_OUTCOMES.unavailable, error, text);
	return toInjectError(error, text);
}

// PostShiba refuses an email whose pool it can't send from (not attached to the cluster, or without IPs) instead of
// sending it from the cluster's own IPs: nothing went out. A hold, a suppression or a domain it names keeps its own outcome.
const POOL_REFUSAL = /X-Capsule-Pool/i;

function toInjectError(error, text) {
	const outcome = getInjectTextOutcome(text);
	if (!outcome && POOL_REFUSAL.test(text)) {
		return providerError(SEND_OUTCOMES.failed, error.message, { providerCode: error.providerCode ?? null, poolRefused: true });
	}
	return toProviderError(outcome ?? SEND_OUTCOMES.failed, error, text);
}

// An inject that answered 200 but didn't take the recipient.
export function getInjectFailure(result) {
	if (result?.success_count > 0 && !result.fail_count) return null;
	const text = (Array.isArray(result?.errors) ? result.errors.join("; ") : "") || "PostShiba didn't take the recipient";
	const error = { message: `PostShiba inject: ${text.slice(0, 200)}`, detail: text, providerCode: null };
	return toInjectError(error, text);
}

function listOf(value) {
	return Array.isArray(value) ? value : [];
}

// GET /teams/:id/status lists held tenants, as ids or as tenants.
export function getHeldTenantIds(status) {
	return listOf(status?.held_tenants)
		.map((tenant) => String(tenant?.id ?? tenant ?? ""))
		.filter(Boolean);
}

// Whether PostShiba lets a tenant send from a domain right now: the team sends, the tenant is neither held nor suspended,
// and the domain is the tenant's, verified, neither suspended nor held. tenant and domain: as PostShiba lists them, null
// when it lists none.
export function canSendFrom({ status, tenant, domain }) {
	if (!status || status.suspended || (status.kyc_status && status.kyc_status !== "approved")) return false;
	if (!tenant?.id || tenant.suspended || tenant.held || getHeldTenantIds(status).includes(String(tenant.id))) return false;
	return Boolean(domain && domain.tenant_id === tenant.id && domain.sending_allowed && !domain.suspended && !domain.operator_held);
}

// What the team's status says stops sending, as admin alerts. heldAccounts: each held tenant's account, by tenant id.
export function getTeamStatusAlerts(status, heldAccounts = new Map()) {
	const link = "https://app.postshiba.com";
	const alerts = [];
	if (status?.suspended) {
		alerts.push({ key: "postshiba-suspended", title: "PostShiba suspended the team", detail: "Nothing goes out: campaigns, signup emails and tests.", action: "Contact PostShiba's support.", link });
	}
	if (status?.kyc_status && status.kyc_status !== "approved") {
		alerts.push({
			key: `postshiba-kyc:${status.kyc_status}`,
			title: "PostShiba hasn't approved sending",
			detail: `The team's approval is ${status.kyc_status}: emails to anyone outside the team are refused (kyc_required).`,
			action: "Request approval on PostShiba's dashboard, or ask its support.",
			link,
		});
	}
	for (const cluster of listOf(status?.clusters_at_cap)) {
		alerts.push({
			key: `postshiba-cap:${cluster.id}`,
			title: "PostShiba cluster at its cap",
			detail: `${cluster.name ?? cluster.id}: ${cluster.hourly_remaining ?? 0} left this hour, ${cluster.daily_remaining ?? 0} in 24 hours, ${cluster.queued ?? 0} queued.`,
			action: "Sends wait for room. Resize the cluster or buy a boost if it keeps happening.",
			link,
		});
	}
	for (const tenantId of getHeldTenantIds(status)) {
		const accountId = heldAccounts.get(tenantId);
		alerts.push({
			key: `tenant-hold:${accountId ?? tenantId}`,
			title: "PostShiba holds a tenant",
			detail: `PostShiba's abuse team holds ${accountId ? `account ${accountId}'s tenant` : `tenant ${tenantId}`} (operator_hold): it can't send.`,
			action: "Ask PostShiba's support why. The account's next send blocks it.",
			path: "/admin",
		});
	}
	return alerts;
}
