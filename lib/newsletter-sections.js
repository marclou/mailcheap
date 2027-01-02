import { READER_TEXT_KEYS } from "./reader-texts.js";
import { ANALYTICS_TOOLS } from "./website-analytics.js";

// The newsletter's settings: an overview at /newsletters, then a page for each section, /newsletters/<section>.
export const SETTINGS_PATH = "/newsletters";
// What a section's page is under, before its title: Settings / General.
export const SETTINGS_PARENT = { label: "Settings", href: SETTINGS_PATH };

// The pages of FormNewsletter's sections, in the overview's order. Design and the website's editor have their own pages.
export const SETTINGS_SECTIONS = [
	{ id: "general", label: "General" },
	{ id: "sender", label: "Sender" },
	{ id: "signups", label: "Confirm signups" },
	{ id: "welcome", label: "Welcome email" },
	{ id: "cleanup", label: "List cleanup" },
	{ id: "website", label: "Website" },
];
export const DESIGN_SECTION = { id: "design", label: "Design" };
// Website (/newsletters/website) publishes the site and holds its own domain, analytics and custom code: the
// website-settings section. Its editor over the whole page (FormWebsiteEditor) saves the website section, the
// description, the publication's social links, the signup texts and whether its forms ask for a first name. The editor keeps that id from when it was the
// Website page: one left open since then still saves only its own fields, never the publish switch.
export const WEBSITE_PATH = `${SETTINGS_PATH}/website`;
export const WEBSITE_EDITOR_PATH = `${WEBSITE_PATH}/editor`;
export const WEBSITE_SETTINGS_SECTION = "website-settings";
// The own domain card on Website (components/CardWebsiteDomain.jsx), which the page's other cards scroll to.
export const OWN_DOMAIN_ID = "own-domain";
// The signup form for the owner's own site (lib/signup-form.js), on its own page like Design.
export const FORM_SECTION = { id: "form", label: "Signup forms" };
// What MailCheap emails the owner about the newsletter, each choice saved as it's made. MailCheap Cloud's only.
export const NOTIFICATIONS_SECTION = { id: "notifications", label: "Notifications" };
export const NOTIFICATIONS_PATH = `${SETTINGS_PATH}/${NOTIFICATIONS_SECTION.id}`;
// Who works on the newsletter with its owner (lib/team.js), whom only the owner invites and removes.
export const TEAM_SECTION = { id: "team", label: "Team" };
export const TEAM_PATH = `${SETTINGS_PATH}/${TEAM_SECTION.id}`;

// What saving a section's page sends (readSettingsForm): its own fields, so it never blanks the other sections. Each
// switch only counts on its own page, where the form has it.
export const SECTION_FIELDS = {
	general: ["name", "slug", "description", "imageUrl", "language"],
	sender: ["fromName", "fromEmail", "postalAddress"],
	signups: ["requireConfirmation", "confirmation"],
	welcome: ["welcome"],
	cleanup: ["cleanup", "lastChance"],
	website: ["description", "socialLinks", "texts", "websiteFirstName"],
	"website-settings": ["archiveEnabled", "analytics", "customCode"],
};

// Links into the one-page settings that came before named a field: /newsletters#postal-address.
const FIELD_SECTIONS = { "postal-address": "sender" };

const SECTION_PAGE_PATTERN = new RegExp(
	`^${SETTINGS_PATH}/(${[...SETTINGS_SECTIONS, FORM_SECTION, DESIGN_SECTION, NOTIFICATIONS_SECTION, TEAM_SECTION].map(({ id }) => id).join("|")})$`
);

export function getSectionPath(id) {
	return `${SETTINGS_PATH}/${id}`;
}

export function getSection(id) {
	return SETTINGS_SECTIONS.find((section) => section.id === id) ?? null;
}

export function isSectionPagePath(pathname) {
	return SECTION_PAGE_PATTERN.test(pathname) || pathname === WEBSITE_EDITOR_PATH;
}

// The section's page, scrolled to the field. Null for a field no section has.
export function getFieldPath(field) {
	const section = FIELD_SECTIONS[field];
	return section ? `${getSectionPath(section)}#${field}` : null;
}

// New subscribers get the confirmation email or the welcome email: a page that turns one on turns the other off in the
// same save, once it has said so (update_newsletter refuses a change that would leave both on).
const LINKED_SWITCHES = {
	signups: ({ requireConfirmation }) => (requireConfirmation ? { welcome: { enabled: false } } : {}),
	welcome: ({ welcome }) => (welcome?.enabled ? { requireConfirmation: false } : {}),
};

// What a settings form sends: its section's fields, every field without a section, and none for a section that has no
// fields here. A collapsed email section sends no fields, and what it had saved stays as it is. Without a section, as on
// the one-page settings, double opt-in on keeps the welcome email off.
export function readSettingsForm(formData) {
	const settings = readAllSettings(formData);
	const section = String(formData.get("section") ?? "");
	if (!section) return settings.requireConfirmation ? { ...settings, welcome: { ...settings.welcome, enabled: false } } : settings;
	const fields = SECTION_FIELDS[section] ?? [];
	const own = Object.fromEntries(fields.filter((key) => key in settings).map((key) => [key, settings[key]]));
	return { ...own, ...LINKED_SWITCHES[section]?.(own) };
}

function readAllSettings(formData) {
	return {
		name: readText(formData, "name"),
		slug: readText(formData, "slug"),
		imageUrl: readText(formData, "imageUrl"),
		...(formData.has("language") && { language: readText(formData, "language") }),
		fromName: readText(formData, "fromName"),
		fromEmail: readText(formData, "fromEmail"),
		// The newsletter's authors took its place (lib/authors.js): what it had saved stays.
		...(formData.has("replyTo") && { replyTo: readText(formData, "replyTo") }),
		postalAddress: readText(formData, "postalAddress"),
		archiveEnabled: formData.get("archiveEnabled") === "on",
		// On General and in the website's editor: a page open since before one had it leaves it as it was.
		...(formData.has("description") && { description: readText(formData, "description") }),
		// Author bio and photo moved to the Author model (lib/authors.js); leftover API/form fields still land here.
		...(formData.has("authorBio") || formData.has("authorImageUrl")
			? { author: { bio: readText(formData, "authorBio"), imageUrl: readText(formData, "authorImageUrl") } }
			: {}),
		socialLinks: readText(formData, "socialLinks").split(/[\s,]+/).filter(Boolean),
		...(formData.has("googleAnalytics") && {
			analytics: Object.fromEntries(ANALYTICS_TOOLS.map(({ key }) => [key, readText(formData, key)])),
		}),
		...(formData.has("customCode") && { customCode: readText(formData, "customCode") }),
		...(formData.has("texts.subscribe") && {
			texts: Object.fromEntries(READER_TEXT_KEYS.map((key) => [key, readText(formData, `texts.${key}`) || null])),
		}),
		...(formData.has("websiteFirstName") && { websiteFirstName: readText(formData, "websiteFirstName") }),
		requireConfirmation: formData.get("requireConfirmation") === "on",
		cleanup: {
			enabled: formData.get("cleanupEnabled") === "on",
			issues: readNumber(formData, "cleanupIssues"),
			days: readNumber(formData, "cleanupDays"),
		},
		...(formData.has("welcomeSubject") && {
			welcome: { enabled: formData.get("welcomeEnabled") === "on", ...readEmailFields(formData, "welcome") },
		}),
		...(formData.has("confirmationSubject") && { confirmation: readEmailFields(formData, "confirmation") }),
		...(formData.has("lastChanceSubject") && { lastChance: readEmailFields(formData, "lastChance") }),
	};
}

// One of the newsletter's own emails as its editor sends it (components/EditorEmail.jsx): its body in the editor's HTML
// once it's edited there, else as it was saved, Markdown included.
function readEmailFields(formData, name) {
	return {
		subject: readText(formData, `${name}Subject`),
		previewText: readText(formData, `${name}PreviewText`),
		format: formData.get(`${name}Format`) === "rich" ? "rich" : "markdown",
		content: String(formData.get(`${name}Content`) ?? ""),
	};
}

function readText(formData, key) {
	return String(formData.get(key) ?? "").trim();
}

// Empty stays unset, so the newsletter's default applies.
function readNumber(formData, key) {
	const text = readText(formData, key);
	return text ? Number(text) : null;
}
