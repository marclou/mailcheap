import "server-only";
import { maskEmails } from "@/lib/alert-rules";
import { sendAlert } from "@/lib/alerts";

// Tatami (tatamimonitor.com) watches the email provider's delivery events, blocklists and inbox placement, and opens
// an alert when one of its rules matches. It only notifies Slack or Discord, so the hourly cron
// (app/api/cron/hourly) brings its new alerts to the admins here, Telegram included.
const API_URL = "https://tatamimonitor.com/api/v1";
const TIMEOUT_MS = 10_000;
// Wider than the cron's hour, so a late run still brings them. Telegram takes an alert's key once every 6 hours
// (lib/alerts.js), so it gets each one once.
const LOOKBACK_HOURS = 2;
const RELAYED_SEVERITIES = new Set(["warning", "error"]);
const MAX_DETAIL_LENGTH = 600;

export function getTatamiConfig(env = process.env) {
	const apiKey = String(env.TATAMI_API_KEY ?? "").trim();
	const teamId = String(env.TATAMI_TEAM_ID ?? "").trim();
	return apiKey && /^\d+$/.test(teamId) ? { apiKey, teamId } : null;
}

// The active warnings and errors Tatami opened in the last hours, each once. Never throws.
export async function relayTatamiAlerts({ env = process.env, now = new Date() } = {}) {
	const config = getTatamiConfig(env);
	if (!config) return { skipped: "not configured" };
	let alerts;
	try {
		alerts = await listActiveAlerts(config);
	} catch (error) {
		console.error("[tatami]", error.message);
		return { error: error.message };
	}
	const since = now.getTime() - LOOKBACK_HOURS * 3_600_000;
	const recent = alerts.filter(
		(alert) => Number.isInteger(alert?.id) && RELAYED_SEVERITIES.has(alert.severity) && new Date(alert.created_at).getTime() >= since
	);
	for (const alert of recent) {
		await sendAlert({
			accountId: null,
			key: `tatami:${alert.id}`,
			title: `Tatami: ${String(alert.title || "an alert").slice(0, 120)}`,
			detail: maskEmails(String(alert.message ?? "")).slice(0, MAX_DETAIL_LENGTH),
			action: "Open Tatami to see what it matched, then dismiss it there once it's handled.",
			link: "https://tatamimonitor.com",
		});
	}
	return { relayed: recent.length };
}

async function listActiveAlerts({ apiKey, teamId }) {
	let response;
	try {
		response = await fetch(`${API_URL}/teams/${teamId}/alerts?status=active&limit=200`, {
			headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
	} catch (error) {
		throw new Error(`Tatami didn't answer (${error?.name ?? "Error"})`);
	}
	if (!response.ok) throw new Error(`Tatami answered ${response.status}`);
	const body = await response.json().catch(() => null);
	if (!Array.isArray(body?.alerts)) throw new Error("Tatami's answer has no alerts");
	return body.alerts;
}
