import { getCleanupSettings } from "./cleanup.js";
import { getWebsiteAddress } from "./newsletter-form.js";
import { getPostalAddress } from "./postal-address.js";
import { isOnSharedDomain } from "./sender-rules.js";
import { toSignupFormSettings } from "./signup-form.js";
import { getSummaryFrequency } from "./summary.js";
import { MAX_TEAM_MEMBERS } from "./team-rules.js";

// What the settings overview's cards say about each section, at a glance. tone: on and off show a dot, warning asks for
// a look, none is plain. defaultPostalAddress: the server's (lib/postal-address.js). isWelcomePaused: the month's
// emails are used up, so welcome emails are skipped. hasPlan: a website only goes online with one, and the form for the
// owner's site only takes signups with one.
export function getSettingsSummary({
	newsletter,
	domains = [],
	sharedDomain = null,
	appUrl,
	defaultPostalAddress = null,
	hasSentIssue = false,
	hasPlan = true,
	isWelcomePaused = false,
	isCloud = false,
}) {
	return {
		general: { text: `${newsletter.name} · ${newsletter.slug}`, tone: "none" },
		sender: getSenderSummary({ newsletter, domains, sharedDomain, defaultPostalAddress }),
		signups: newsletter.requireConfirmation ? { text: "Double opt-in on", tone: "on" } : { text: "Double opt-in off", tone: "off" },
		welcome: getWelcomeSummary(newsletter, isWelcomePaused),
		cleanup: getCleanupSummary(newsletter, isCloud),
		website: getWebsiteSummary({ newsletter, sharedDomain, appUrl, hasSentIssue, hasPlan }),
		form: getSignupFormSummary(newsletter, hasPlan),
		notifications: getNotificationsSummary(newsletter),
	};
}

// The Team card: who works on the newsletter besides its owner, joined or still invited.
export function getTeamSummary(members) {
	if (members.length === 0) return { text: `Just you · invite up to ${MAX_TEAM_MEMBERS} people`, tone: "none" };
	const joined = members.filter(({ joinedAt }) => joinedAt).length;
	const invited = members.length - joined;
	const parts = [joined > 0 && `${joined} ${joined === 1 ? "person" : "people"}`, invited > 0 && `${invited} invited`];
	return { text: parts.filter(Boolean).join(" · "), tone: "none" };
}

function getNotificationsSummary(newsletter) {
	const frequency = getSummaryFrequency(newsletter);
	if (frequency === "off") return { text: "Summary off", tone: "off" };
	return { text: frequency === "daily" ? "Daily summary" : "Weekly summary", tone: "on" };
}

function getSignupFormSummary(newsletter, hasPlan) {
	const { enabled, allowedDomains } = toSignupFormSettings(newsletter.signupForm);
	if (!enabled) return { text: "Off", tone: "off" };
	if (!hasPlan) return { text: "Needs a plan", tone: "warning" };
	const [first, ...others] = allowedDomains;
	if (!first) return { text: "On · any site", tone: "on" };
	return { text: `On · ${first}${others.length ? ` +${others.length}` : ""}`, tone: "on" };
}

// design: { name, isCustomized, colors: { background, text, accent } }, the newsletter's theme.
export function getDesignSummary({ name, isCustomized, colors }) {
	return {
		text: isCustomized ? `${name} · Customized` : name,
		tone: "none",
		swatches: [colors.background, colors.text, colors.accent],
	};
}

function getSenderSummary({ newsletter, domains, sharedDomain, defaultPostalAddress }) {
	const fromEmail = newsletter.fromEmail ?? "";
	if (!getPostalAddress(newsletter, defaultPostalAddress)) return { text: "Add a postal address to send", tone: "warning" };
	const domain = fromEmail.split("@")[1];
	if (isOnSharedDomain(fromEmail, sharedDomain)) return { text: `Shared address · ${fromEmail}`, tone: "none" };
	const current = domains.find((item) => item.domain === domain);
	if (current?.dnsProblems?.length > 0) return { text: `${domain}'s DNS records need a fix`, tone: "warning" };
	return current && !current.verified ? { text: `${domain} isn't verified yet`, tone: "warning" } : { text: fromEmail, tone: "none" };
}

// The confirmation email takes the welcome email's place while signups confirm (lib/sending-rules.js).
function getWelcomeSummary(newsletter, isWelcomePaused) {
	if (newsletter.requireConfirmation) return { text: "Replaced by the confirmation email", tone: "none" };
	if (!newsletter.welcome?.enabled) return { text: "Off", tone: "off" };
	return isWelcomePaused ? { text: "Paused", tone: "warning" } : { text: "On", tone: "on" };
}

// Always on MailCheap Cloud.
function getCleanupSummary(newsletter, isCloud) {
	const { enabled, issues } = getCleanupSettings(newsletter, { isAlwaysOn: isCloud });
	return enabled ? { text: `On · after ${issues} ignored issues`, tone: "on" } : { text: "Off", tone: "off" };
}

function getWebsiteSummary({ newsletter, sharedDomain, appUrl, hasSentIssue, hasPlan }) {
	if (!newsletter.archiveEnabled) return { text: "Off", tone: "off" };
	if (!hasSentIssue) return { text: "Goes live after your first issue", tone: "none" };
	if (!hasPlan) return { text: "Needs a plan", tone: "warning" };
	const address = getWebsiteAddress(newsletter, { sharedDomain, appUrl }).replace(/^https?:\/\//, "");
	return { text: `Live · ${address}`, tone: "on" };
}
