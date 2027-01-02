import assert from "node:assert/strict";
import { test } from "node:test";
import {
	SECTION_FIELDS,
	SETTINGS_SECTIONS,
	getFieldPath,
	isSectionPagePath,
	readSettingsForm,
} from "../lib/newsletter-sections.js";
import { getDesignSummary, getSettingsSummary } from "../lib/settings-summary.js";

// Every field the settings pages send, as FormNewsletter names them.
function fullForm(section) {
	const form = new FormData();
	const fields = {
		id: "n1",
		name: "Field notes",
		slug: "field-notes",
		imageUrl: "https://cdn.example.com/logo.png",
		language: "he",
		fromName: "Jane",
		fromEmail: "jane@example.com",
		replyTo: "reply@example.com",
		postalAddress: "1 Main St, Paris",
		archiveEnabled: "on",
		description: "One idea a week.",
		authorBio: "I write.",
		authorImageUrl: "https://cdn.example.com/jane.png",
		socialLinks: "https://x.com/jane\nhttps://youtube.com/@jane",
		googleAnalytics: "G-PSW1MY7HB4",
		googleTagManager: "",
		metaPixel: " 123456789012345 ",
		customCode: '<script async src="https://static.example.com/101234567.js"></script>\n',
		"texts.subscribe": " Suscribirme ",
		"texts.firstName": "Nombre",
		websiteFirstName: "optional",
		"texts.join": "",
		"texts.free": "",
		"texts.subscribed": "¡Ya estás dentro!",
		"texts.subscribedText": "",
		"texts.pending": "",
		"texts.pendingText": "",
		requireConfirmation: "on",
		cleanupEnabled: "on",
		cleanupIssues: "8",
		cleanupDays: "",
		welcomeEnabled: "on",
		welcomeSubject: "Welcome",
		welcomePreviewText: "",
		welcomeFormat: "rich",
		welcomeContent: "<p>Hi</p>",
		confirmationSubject: "Confirm",
		confirmationPreviewText: "",
		confirmationFormat: "rich",
		confirmationContent: "<p>Click</p>",
		lastChanceSubject: "Still reading?",
		lastChancePreviewText: "",
		lastChanceFormat: "rich",
		lastChanceContent: "<p>Keep it coming</p>",
	};
	for (const [key, value] of Object.entries(fields)) form.set(key, value);
	if (section) form.set("section", section);
	return form;
}

test("a section's page sends its own fields only, so saving it leaves the other sections as they are", () => {
	assert.deepEqual(readSettingsForm(fullForm("general")), {
		name: "Field notes",
		slug: "field-notes",
		description: "One idea a week.",
		imageUrl: "https://cdn.example.com/logo.png",
		language: "he",
	});
	const openSinceBefore = fullForm("general");
	openSinceBefore.delete("description");
	assert.equal("description" in readSettingsForm(openSinceBefore), false, "a page without the field leaves it as it was");
	assert.deepEqual(readSettingsForm(fullForm("sender")), {
		fromName: "Jane",
		fromEmail: "jane@example.com",
		postalAddress: "1 Main St, Paris",
	});
	assert.deepEqual(readSettingsForm(fullForm("cleanup")), {
		cleanup: { enabled: true, issues: 8, days: null },
		lastChance: { subject: "Still reading?", previewText: "", format: "rich", content: "<p>Keep it coming</p>" },
	});
	assert.deepEqual(readSettingsForm(fullForm("website")), {
		description: "One idea a week.",
		socialLinks: ["https://x.com/jane", "https://youtube.com/@jane"],
		texts: {
			subscribe: "Suscribirme",
			firstName: "Nombre",
			join: null,
			free: null,
			subscribed: "¡Ya estás dentro!",
			subscribedText: null,
			pending: null,
			pendingText: null,
		},
		websiteFirstName: "optional",
	});
	assert.deepEqual(readSettingsForm(fullForm("website-settings")), {
		archiveEnabled: true,
		analytics: { googleAnalytics: "G-PSW1MY7HB4", googleTagManager: "", metaPixel: "123456789012345" },
		customCode: '<script async src="https://static.example.com/101234567.js"></script>',
	});
	// Older clients that still send author bio and photo keep them on the newsletter until migrate.
	const withAuthor = fullForm("website");
	assert.deepEqual(readSettingsForm(withAuthor).author, undefined, "the website editor no longer sends them");
	withAuthor.set("section", "");
	assert.deepEqual(readSettingsForm(withAuthor).author, {
		bio: "I write.",
		imageUrl: "https://cdn.example.com/jane.png",
	});
	// Double opt-in and the welcome email, on here, also turn the other off.
	const linked = { signups: ["welcome"], welcome: ["requireConfirmation"] };
	for (const { id } of SETTINGS_SECTIONS) {
		assert.deepEqual(Object.keys(readSettingsForm(fullForm(id))).sort(), [...SECTION_FIELDS[id], ...(linked[id] ?? [])].sort(), id);
	}
	assert.deepEqual(Object.keys(readSettingsForm(fullForm("website-settings"))).sort(), [...SECTION_FIELDS["website-settings"]].sort());
});

test("double opt-in turned on turns the welcome email off in the same save, and the reverse", () => {
	assert.deepEqual(readSettingsForm(fullForm("signups")).welcome, { enabled: false });
	assert.equal(readSettingsForm(fullForm("welcome")).requireConfirmation, false);

	const welcomeOff = fullForm("welcome");
	welcomeOff.delete("welcomeEnabled");
	assert.equal("requireConfirmation" in readSettingsForm(welcomeOff), false, "a welcome email turned off leaves double opt-in");
	const signupsOff = fullForm("signups");
	signupsOff.delete("requireConfirmation");
	assert.equal("welcome" in readSettingsForm(signupsOff), false, "double opt-in turned off leaves the welcome email");
});

test("a switch only counts on its own page: off there, untouched elsewhere", () => {
	const websiteSettings = fullForm("website-settings");
	websiteSettings.delete("archiveEnabled");
	assert.equal(readSettingsForm(websiteSettings).archiveEnabled, false);
	assert.equal("archiveEnabled" in readSettingsForm(fullForm("website")), false, "the editor does not send publish");

	const general = fullForm("general");
	for (const key of ["archiveEnabled", "requireConfirmation", "cleanupEnabled", "welcomeEnabled"]) general.delete(key);
	assert.deepEqual(Object.keys(readSettingsForm(general)), ["name", "slug", "description", "imageUrl", "language"]);
});

test("a collapsed email section sends nothing of it, so what it saved stays", () => {
	const fieldsOf = (name) => ["Subject", "PreviewText", "Format", "Content"].map((field) => `${name}${field}`);
	const signupsOff = fullForm("signups");
	signupsOff.delete("requireConfirmation");
	for (const key of fieldsOf("confirmation")) signupsOff.delete(key);
	assert.deepEqual(readSettingsForm(signupsOff), { requireConfirmation: false });

	const welcomeCollapsed = fullForm("welcome");
	for (const key of ["welcomeEnabled", ...fieldsOf("welcome")]) welcomeCollapsed.delete(key);
	assert.deepEqual(readSettingsForm(welcomeCollapsed), {});

	const cleanupOff = fullForm("cleanup");
	for (const key of ["cleanupEnabled", ...fieldsOf("lastChance")]) cleanupOff.delete(key);
	assert.deepEqual(readSettingsForm(cleanupOff), { cleanup: { enabled: false, issues: 8, days: null } }, "the last-chance email shows while the cleanup is on");

	assert.deepEqual(readSettingsForm(fullForm("welcome")), {
		welcome: { enabled: true, subject: "Welcome", previewText: "", format: "rich", content: "<p>Hi</p>" },
		requireConfirmation: false,
	});
});

test("an email the editor never changed comes back in the Markdown it was saved in", () => {
	const untouched = fullForm("welcome");
	untouched.set("welcomeFormat", "markdown");
	untouched.set("welcomeContent", "Thanks for joining.");
	assert.deepEqual(readSettingsForm(untouched).welcome, { enabled: true, subject: "Welcome", previewText: "", format: "markdown", content: "Thanks for joining." });
	untouched.delete("welcomeFormat");
	assert.equal(readSettingsForm(untouched).welcome.format, "markdown");
});

test("without a section the form sends every field, as the one-page settings did; a section with no fields here sends none", () => {
	const settings = readSettingsForm(fullForm());
	assert.equal(settings.name, "Field notes");
	assert.equal(settings.replyTo, "reply@example.com");
	const withoutReplyTo = fullForm();
	withoutReplyTo.delete("replyTo");
	assert.equal("replyTo" in readSettingsForm(withoutReplyTo), false, "the authors took its place: a form without it keeps it");
	assert.equal(settings.postalAddress, "1 Main St, Paris");
	assert.equal(settings.cleanup.enabled, true);
	assert.equal(settings.welcome.subject, "Welcome");
	assert.equal(settings.welcome.enabled, false, "double opt-in on keeps the welcome email off");

	for (const section of ["design", "unknown"]) assert.deepEqual(readSettingsForm(fullForm(section)), {}, section);
});

test("links to a field of the one-page settings open its section's page, and settings pages are known by path", () => {
	assert.equal(getFieldPath("postal-address"), "/newsletters/sender#postal-address");
	assert.equal(getFieldPath("unknown"), null);
	assert.equal(getFieldPath(""), null);
	for (const path of ["/newsletters/general", "/newsletters/website", "/newsletters/website/editor", "/newsletters/design", "/newsletters/notifications"]) {
		assert.equal(isSectionPagePath(path), true, path);
	}
	for (const path of ["/newsletters", "/newsletters/new", "/newsletters/6a1b2c3d4e5f60718293a4b5", "/newsletters/sender/x", "/newsletters/website/x"]) {
		assert.equal(isSectionPagePath(path), false, path);
	}
});

const newsletter = {
	name: "Field notes",
	slug: "field-notes",
	fromEmail: "hello@field-notes.mailcheap.ai",
	postalAddress: "1 Main St, Paris",
	requireConfirmation: true,
	welcome: { enabled: true },
	cleanup: { enabled: true, issues: 8 },
	archiveEnabled: true,
};
const context = { sharedDomain: "mailcheap.ai", appUrl: "https://mailcheap.ai", hasSentIssue: true, hasPlan: true };

test("the overview says where each section stands", () => {
	assert.deepEqual(getSettingsSummary({ newsletter, ...context }), {
		general: { text: "Field notes · field-notes", tone: "none" },
		sender: { text: "Shared address · hello@field-notes.mailcheap.ai", tone: "none" },
		signups: { text: "Double opt-in on", tone: "on" },
		welcome: { text: "Replaced by the confirmation email", tone: "none" },
		cleanup: { text: "On · after 8 ignored issues", tone: "on" },
		website: { text: "Live · field-notes.mailcheap.ai", tone: "on" },
		form: { text: "Off", tone: "off" },
		notifications: { text: "Weekly summary", tone: "on" },
	});

	const plain = { ...newsletter, requireConfirmation: false, welcome: { enabled: false }, cleanup: { enabled: false }, archiveEnabled: false };
	const summary = getSettingsSummary({ newsletter: plain, ...context });
	assert.deepEqual(summary.signups, { text: "Double opt-in off", tone: "off" });
	assert.deepEqual(summary.welcome, { text: "Off", tone: "off" });
	assert.deepEqual(summary.cleanup, { text: "Off", tone: "off" });
	assert.deepEqual(summary.website, { text: "Off", tone: "off" });

	const cleanupDefaults = getSettingsSummary({ newsletter: { ...newsletter, cleanup: { enabled: true } }, ...context });
	assert.equal(cleanupDefaults.cleanup.text, "On · after 6 ignored issues", "the default count without one saved");
});

test("the form for the owner's site says whether it's on, on which sites, and when it waits for a plan", () => {
	const withForm = (signupForm) => ({ ...newsletter, signupForm });
	assert.deepEqual(getSettingsSummary({ newsletter: withForm({ enabled: true }), ...context }).form, { text: "On · any site", tone: "on" });
	assert.deepEqual(getSettingsSummary({ newsletter: withForm({ enabled: true, allowedDomains: ["example.com"] }), ...context }).form, {
		text: "On · example.com",
		tone: "on",
	});
	assert.equal(
		getSettingsSummary({ newsletter: withForm({ enabled: true, allowedDomains: ["example.com", "blog.dev", "shop.io"] }), ...context }).form.text,
		"On · example.com +2"
	);
	assert.deepEqual(getSettingsSummary({ newsletter: withForm({ enabled: true }), ...context, hasPlan: false }).form, {
		text: "Needs a plan",
		tone: "warning",
	});
	assert.deepEqual(getSettingsSummary({ newsletter: withForm({ enabled: false }), ...context, hasPlan: false }).form, { text: "Off", tone: "off" });
});

test("notifications say how often the newsletter's own summary comes", () => {
	const withSummary = (summary) => getSettingsSummary({ newsletter: { ...newsletter, notifications: { summary } }, ...context }).notifications;
	assert.deepEqual(withSummary("daily"), { text: "Daily summary", tone: "on" });
	assert.deepEqual(withSummary("weekly"), { text: "Weekly summary", tone: "on" });
	assert.deepEqual(withSummary("off"), { text: "Summary off", tone: "off" });
});

test("the welcome email shows paused while the month's emails are used up", () => {
	const welcoming = { ...newsletter, requireConfirmation: false };
	assert.deepEqual(getSettingsSummary({ newsletter: welcoming, ...context }).welcome, { text: "On", tone: "on" });
	assert.deepEqual(getSettingsSummary({ newsletter: welcoming, ...context, isWelcomePaused: true }).welcome, { text: "Paused", tone: "warning" });
});

test("the sender asks for a look without a postal address or with an unverified domain", () => {
	const noAddress = { ...newsletter, postalAddress: "", postalAddressCleared: true };
	assert.deepEqual(getSettingsSummary({ newsletter: noAddress, ...context }).sender, { text: "Add a postal address to send", tone: "warning" });
	assert.equal(
		getSettingsSummary({ newsletter: { ...newsletter, postalAddress: "" }, ...context, defaultPostalAddress: "MailCheap, 1 Rue" }).sender.tone,
		"none",
		"the server's default address counts"
	);

	const own = { ...newsletter, fromEmail: "jane@own.dev" };
	const domains = [{ domain: "own.dev", verified: false }];
	assert.deepEqual(getSettingsSummary({ newsletter: own, ...context, domains }).sender, { text: "own.dev isn't verified yet", tone: "warning" });
	assert.deepEqual(getSettingsSummary({ newsletter: own, ...context, domains: [{ domain: "own.dev", verified: true }] }).sender, {
		text: "jane@own.dev",
		tone: "none",
	});
});

test("the website waits for its first issue and for a plan, and shows its own subdomain once live", () => {
	assert.deepEqual(getSettingsSummary({ newsletter, ...context, hasSentIssue: false }).website, {
		text: "Goes live after your first issue",
		tone: "none",
	});
	assert.deepEqual(getSettingsSummary({ newsletter, ...context, hasPlan: false }).website, { text: "Needs a plan", tone: "warning" });
	assert.equal(
		getSettingsSummary({ newsletter: { ...newsletter, archiveHost: "news.own.dev" }, ...context }).website.text,
		"Live · news.own.dev"
	);
});

test("the design card names the theme and shows its colors", () => {
	const colors = { background: "#ffffff", text: "#18181b", accent: "#e11d48" };
	assert.deepEqual(getDesignSummary({ name: "MailCheap", isCustomized: false, colors }), {
		text: "MailCheap",
		tone: "none",
		swatches: ["#ffffff", "#18181b", "#e11d48"],
	});
	assert.equal(getDesignSummary({ name: "Paper", isCustomized: true, colors }).text, "Paper · Customized");
});
