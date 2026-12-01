import { cleanTag } from "./contact-fields.js";
import { getHelpHref } from "./help.js";
import { FORM_SECTION, getSectionPath } from "./newsletter-sections.js";
import { getEmailTheme, resolveTheme } from "./themes.js";

// Signup forms for the newsletter's own sites, off until its owner turns them on. Its first form is signupForm, whose ID
// is the newsletter's, so the code pasted before there were several keeps working; the others are in signupForms. The
// switch and the sites they work on are signupForm's, for all of them. Two ways to paste one: a script that adds it in a
// frame, in the newsletter's theme (/embed/<form id>), where it sits or as a popup or slide-in, or a plain HTML form that
// works without JavaScript, for an inline form while no sites are listed. Both post to /api/embed/<form id>, and its
// contacts come in with the source "embed", the site's host and the form's tag.
export const SIGNUP_FORM_LAYOUTS = ["inline", "card"];
export const SIGNUP_FORM_DISPLAYS = ["inline", "popup", "slide-in"];
export const SIGNUP_FORM_TRIGGERS = ["delay", "scroll", "exit"];
export const SIGNUP_FORM_DEFAULTS = {
	name: "Main form",
	display: "inline",
	trigger: "delay",
	layout: "inline",
	buttonText: "Subscribe",
	placeholder: "you@example.com",
};
export const SIGNUP_FORM_LIMITS = { name: 60, buttonText: 30, placeholder: 60, headline: 80, subheadline: 200, domains: 10, forms: 20 };
// When a popup or slide-in opens (public/embed.js): after delaySeconds on the page, once the reader scrolled scrollShare
// of it, or as their pointer leaves the page, which phones don't have, so they get scroll's. Closed, it stays away
// snoozeDays on that browser; after a signup, for good.
export const SIGNUP_FORM_TRIGGER_RULES = { delaySeconds: 5, scrollShare: 0.5, snoozeDays: 7 };
export const SIGNUP_FORM_TRIGGER_LABELS = { delay: "After 5 seconds", scroll: "Halfway down", exit: "When leaving" };
export const FIRST_NAME_PLACEHOLDER = "First name";
export const EMBED_SOURCE = "embed";
export const EMBED_SCRIPT_PATH = "/embed.js";
// Vercel BotID's browser code, for the framed form (app/embed/botid/route.js).
export const EMBED_BOTID_PATH = "/embed/botid";
// Signups per visitor and per address, whichever newsletters ask, and per newsletter (app/api/embed/[id]/route.js).
// Past its newsletter's limit, the form refuses signups until the rate drops: a flood costs the form a few minutes,
// never strangers' inboxes. perNewsletter is Starter's, which bigger plans multiply (lib/plans.js getSignupScale); the
// plain HTML form, which no browser check covers, gets a much smaller share, the same on every plan.
// The framed form's token signs up one address, and as long as it lives (MAX_FORM_AGE_MS); a visitor loads the frame a
// bounded number of times, so a script can't stock up on tokens from one network.
export const SIGNUP_FORM_RATE_LIMITS = {
	perIp: { name: "embed-ip", limit: 5, window: "10 m" },
	perEmail: { name: "embed-email", limit: 3, window: "1 d" },
	perNewsletter: { name: "embed-newsletter", limit: 300, window: "10 m" },
	perNewsletterPlain: { name: "embed-newsletter-plain", limit: 20, window: "10 m" },
	perNewsletterPlainDaily: { name: "embed-newsletter-plain-day", limit: 200, window: "1 d" },
	perToken: { name: "embed-form-token", limit: 1, window: "1 d" },
	frameLoads: { name: "embed-frame", limit: 60, window: "10 m" },
};

const HOST_PATTERN = /^(?=.{1,253}$)(?:localhost|(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63})$/;

export function getSignupFormPaths(formId) {
	const id = String(formId);
	return { frame: `/embed/${id}`, endpoint: `/api/embed/${id}`, done: `/embed/${id}/done` };
}

// One form's own settings with their defaults. The card's headline and the line under it are null while they follow the
// newsletter's name and description, and empty when hidden. tag: what its signups get, or null.
export function toSignupFormDesign(form, fallbackName = SIGNUP_FORM_DEFAULTS.name) {
	return {
		name: String(form?.name ?? "").trim() || fallbackName,
		display: SIGNUP_FORM_DISPLAYS.includes(form?.display) ? form.display : SIGNUP_FORM_DEFAULTS.display,
		trigger: SIGNUP_FORM_TRIGGERS.includes(form?.trigger) ? form.trigger : SIGNUP_FORM_DEFAULTS.trigger,
		layout: SIGNUP_FORM_LAYOUTS.includes(form?.layout) ? form.layout : SIGNUP_FORM_DEFAULTS.layout,
		headline: toOwnText(form?.headline),
		subheadline: toOwnText(form?.subheadline),
		askFirstName: Boolean(form?.askFirstName),
		buttonText: String(form?.buttonText ?? "").trim() || SIGNUP_FORM_DEFAULTS.buttonText,
		placeholder: String(form?.placeholder ?? "").trim() || SIGNUP_FORM_DEFAULTS.placeholder,
		tag: String(form?.tag ?? "").trim() || null,
	};
}

// The newsletter's signupForm with its defaults, as the dashboard, the API and the forms read them: the switch and the
// sites, which every form follows, and its first form's settings.
export function toSignupFormSettings(signupForm) {
	return {
		enabled: Boolean(signupForm?.enabled),
		...toSignupFormDesign(signupForm),
		allowedDomains: Array.isArray(signupForm?.allowedDomains) ? signupForm.allowedDomains : [],
	};
}

function toOwnText(value) {
	return typeof value === "string" ? value.trim() : null;
}

// Every form of a newsletter, its first one first: id, whether it's that first one, its settings and when it was made.
export function getSignupForms(newsletter) {
	const main = { id: String(newsletter._id), isMain: true, ...toSignupFormDesign(newsletter.signupForm), createdAt: newsletter.createdAt ?? null };
	const others = (newsletter.signupForms ?? []).map((form, index) => ({
		id: String(form._id),
		isMain: false,
		...toSignupFormDesign(form, `Form ${index + 2}`),
		createdAt: form.createdAt ?? null,
	}));
	return [main, ...others];
}

// One form with what every form follows, as its frame and endpoint read it. Null for a form the newsletter doesn't have.
export function getSignupForm(newsletter, formId) {
	const form = getSignupForms(newsletter).find(({ id }) => id === String(formId));
	if (!form) return null;
	const { enabled, allowedDomains } = toSignupFormSettings(newsletter.signupForm);
	return { ...form, enabled, allowedDomains };
}

// The stored shape of a form's own settings: the card's text as set (null follows the newsletter), the tag cleaned.
export function toSignupFormDocument(design) {
	const form = toSignupFormDesign(design);
	return { ...form, tag: form.tag ? cleanTag(form.tag) : null };
}

// What the card shows above the form; an empty one shows nothing.
export function getSignupFormHeading(settings, newsletter) {
	return {
		headline: settings.headline ?? newsletter?.name ?? "",
		subheadline: settings.subheadline ?? newsletter?.description ?? "",
	};
}

// "https://www.Example.com/blog" and "*.example.com" are example.com, which covers its subdomains too. Null for anything
// that isn't a host name.
export function normalizeDomain(value) {
	let host = String(value ?? "")
		.trim()
		.toLowerCase();
	if (!host) return null;
	if (/^[a-z][a-z0-9+.-]*:\/\//.test(host)) {
		if (!URL.canParse(host)) return null;
		host = new URL(host).hostname;
	}
	host = host.replace(/^\*\./, "").replace(/^www\./, "").replace(/[/?#].*$/, "").replace(/:\d+$/, "").replace(/\.$/, "");
	return HOST_PATTERN.test(host) ? host : null;
}

// The domains as saved: valid ones only, without duplicates.
export function normalizeDomains(values) {
	return [...new Set((values ?? []).map(normalizeDomain).filter(Boolean))];
}

export function getSignupFormProblem(settings) {
	const { allowedDomains } = settings;
	const problem = getSignupFormDesignProblem(settings);
	if (problem) return problem;
	if (allowedDomains.length > SIGNUP_FORM_LIMITS.domains) return `List ${SIGNUP_FORM_LIMITS.domains} sites at most`;
	const invalid = allowedDomains.find((domain) => !normalizeDomain(domain));
	return invalid ? `${invalid} isn't a site's address. Use one like example.com` : null;
}

export function getSignupFormDesignProblem(settings) {
	const { name, display, trigger, layout, headline, subheadline, buttonText, placeholder, tag } = settings;
	if (name.length > SIGNUP_FORM_LIMITS.name) return `Keep the form's name under ${SIGNUP_FORM_LIMITS.name} characters`;
	if (!SIGNUP_FORM_DISPLAYS.includes(display)) return `The form shows ${SIGNUP_FORM_DISPLAYS.join(", ")}`;
	if (!SIGNUP_FORM_TRIGGERS.includes(trigger)) return `The form opens on ${SIGNUP_FORM_TRIGGERS.join(", ")}`;
	if (!SIGNUP_FORM_LAYOUTS.includes(layout)) return `The form's layout is ${SIGNUP_FORM_LAYOUTS.join(" or ")}`;
	if (tag && !cleanTag(tag)) return "That tag is too long";
	if (headline?.length > SIGNUP_FORM_LIMITS.headline) return `Keep the headline under ${SIGNUP_FORM_LIMITS.headline} characters`;
	if (subheadline?.length > SIGNUP_FORM_LIMITS.subheadline) {
		return `Keep the text under the headline under ${SIGNUP_FORM_LIMITS.subheadline} characters`;
	}
	if (buttonText.length > SIGNUP_FORM_LIMITS.buttonText) {
		return `Keep the button under ${SIGNUP_FORM_LIMITS.buttonText} characters`;
	}
	if (placeholder.length > SIGNUP_FORM_LIMITS.placeholder) {
		return `Keep the placeholder under ${SIGNUP_FORM_LIMITS.placeholder} characters`;
	}
	return null;
}

// A popup or slide-in floats over the page, so it's always a card.
export function isFloatingForm(settings) {
	return settings.display !== "inline";
}

export function hasCard(settings) {
	return isFloatingForm(settings) || settings.layout === "card";
}

// What the forms list says of one: where it shows, and when a popup or slide-in opens.
export function getSignupFormDescription(form) {
	if (form.display === "inline") return form.layout === "card" ? "Inline · card" : "Inline";
	return `${form.display === "popup" ? "Popup" : "Slide-in"} · ${SIGNUP_FORM_TRIGGER_LABELS[form.trigger].toLowerCase()}`;
}

// The host of a page's address or origin, lowercase. Null for "null" origins and anything else unreadable.
export function getHost(value) {
	if (!value || !URL.canParse(value)) return null;
	const { protocol, hostname } = new URL(value);
	return protocol === "http:" || protocol === "https:" ? hostname.toLowerCase() : null;
}

// Without a list, any site can hold the form. A listed domain covers its subdomains. Browsers name the site honestly;
// scripts name any, so the list only keeps the form off other sites' pages, and the endpoint's other checks stop scripts.
export function isAllowedHost(host, allowedDomains) {
	if (!allowedDomains?.length) return true;
	if (!host) return false;
	const bare = host.replace(/^www\./, "");
	return allowedDomains.some((domain) => bare === domain || bare.endsWith(`.${domain}`));
}

// With a list of sites, the browser itself keeps the frame off every other site: the site's usual policy with only those
// sites, and their subdomains, as its frame's parent. Null without a list, where next.config's frame-ancestors * applies.
export function getFramePolicy(allowedDomains) {
	if (!allowedDomains?.length) return null;
	const sites = allowedDomains.flatMap((domain) => [domain, `*.${domain}`]).join(" ");
	return `frame-ancestors ${sites}; object-src 'none'; base-uri 'self'; form-action 'self'; script-src-attr 'none'`;
}

export function escapeHtml(value) {
	return String(value ?? "")
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
}

// What the owner pastes on their site. The plain form takes the theme's colors and corners, and the site's own font; as a
// card, it sits in a box under its headline. newsletter: its name and description, which the headline follows by default.
// html is null with a list of sites, since a plain form can't prove which site it's on, and for a popup or slide-in,
// which only the script opens. The script names a popup or slide-in so it never shows in the page first; what the frame
// says wins, so a form changed since keeps up.
export function getEmbedCode({ appUrl, formId, settings, theme, newsletter }) {
	const display = isFloatingForm(settings) ? ` data-display="${settings.display}"` : "";
	const script = `<script src="${appUrl}${EMBED_SCRIPT_PATH}" data-form="${formId}"${display} async></script>`;
	if (settings.allowedDomains?.length || isFloatingForm(settings)) return { script, html: null };
	const paths = getSignupFormPaths(formId);
	const resolved = resolveTheme(theme);
	const email = getEmailTheme(resolved, "", resolved.mode);
	const radius = `${Math.min(email.radius.button, 12)}px`;
	const field = `min-width:0;box-sizing:border-box;padding:10px 12px;font:inherit;color:${email.text};background:${email.background};border:1px solid ${email.border};border-radius:${radius}`;
	const { headline, subheadline } = getSignupFormHeading(settings, newsletter);
	const heading =
		hasCard(settings)
			? [
					headline &&
						`<p style="margin:0;font-size:19px;font-weight:${email.headingWeight ?? 600};line-height:1.25;color:${email.heading}">${escapeHtml(headline)}</p>`,
					subheadline &&
						`<p style="margin:${headline ? "6px" : "0"} 0 0;font-size:15px;line-height:1.5;color:${email.muted}">${escapeHtml(subheadline)}</p>`,
				].filter(Boolean)
			: [];
	const form = [
		`<form action="${appUrl}${paths.endpoint}" method="post" style="display:flex;flex-wrap:wrap;gap:8px;max-width:440px;${heading.length ? "margin:16px 0 0;" : ""}font:inherit">`,
		settings.askFirstName &&
			`  <input type="text" name="first_name" autocomplete="given-name" placeholder="${FIRST_NAME_PLACEHOLDER}" aria-label="First name" style="flex:1 1 100%;${field}">`,
		`  <input type="email" name="email" required placeholder="${escapeHtml(settings.placeholder)}" aria-label="Email" style="flex:1 1 220px;${field}">`,
		`  <input type="text" name="website" tabindex="-1" autocomplete="off" aria-hidden="true" style="position:absolute;left:-9999px;width:1px;height:1px;opacity:0">`,
		`  <button type="submit" style="padding:10px 18px;font:inherit;font-weight:600;color:${email.buttonText};background:${email.button};border:0;border-radius:${radius};cursor:pointer">${escapeHtml(settings.buttonText)}</button>`,
		"</form>",
	].filter(Boolean);
	if (!hasCard(settings)) return { script, html: form.join("\n") };
	const card = `<div style="max-width:440px;box-sizing:border-box;padding:20px;color:${email.text};background:${email.background};border:1px solid ${email.border};border-radius:${Math.min(email.radius.box, 16)}px">`;
	return { script, html: [card, ...[...heading, ...form].map((line) => `  ${line}`), "</div>"].join("\n") };
}

// What the owner pastes in the AI agent that builds their site, which picks a version and adds the form: what MailCheap
// is, both codes and when each fits, where to read more, and what's left to do in MailCheap, which the agent reminds them
// of. The script adds the form right after its own tag, which a component in React, Next.js, Vue or Svelte doesn't
// leave where it sits, so the prompt gives the frame it adds too. code: getEmbedCode's. isOn and hasPlan: whether the
// form takes signups yet, as saved.
export function getAgentPrompt({ appUrl, formId, newsletter, settings, code, isOn = true, hasPlan = true }) {
	const formsPage = `${appUrl}${getSectionPath(FORM_SECTION.id)}`;
	const sites = settings.allowedDomains.join(", ");
	const fence = (html) => ["```html", html, "```"];
	const isFloating = isFloatingForm(settings);
	const opens = SIGNUP_FORM_TRIGGER_LABELS[settings.trigger].toLowerCase();
	return [
		`Add the signup form of my newsletter, ${newsletter.name}, to my website. Whoever signs up there joins my list on MailCheap (${appUrl}), the newsletter app I use.`,
		"",
		isFloating
			? `It's a ${settings.display === "popup" ? "popup" : "slide-in"} that opens on its own, ${opens}. Add it to the pages I ask for. If I didn't say, add it to every page, like in the site's layout, and tell me where it went.`
			: "Put it where I ask. If I didn't say, put it where readers will see it, like the footer or the end of a post, and tell me where it went.",
		"",
		code.html
			? "It comes in two versions: pick the one that fits my site."
			: isFloating
				? "Use the script: it opens the form over the page."
				: `It only works on the sites I listed in MailCheap (${sites}), so use the script: a plain HTML form can't prove which site it's on.`,
		"",
		"## Script",
		"",
		isFloating
			? "The form in my newsletter's design, in a frame the script opens over the page. What I change in MailCheap reaches the site on its own. Put this tag once in the page's HTML, like before </body>."
			: "The form in my newsletter's design, in a frame that fits its content. What I change in MailCheap reaches the site on its own. Put this tag in the page's HTML where the form goes: it adds the form right after itself.",
		"",
		...fence(code.script),
		"",
		...(isFloating
			? [
					"In React, Next.js, Vue or Svelte, add the tag once with the framework's own script component, like next/script in the root layout, or by appending it to document.body in an effect.",
				]
			: [
					"In React, Next.js, Vue or Svelte, a script tag in a component doesn't add the form where it sits. Render the frame it adds instead:",
					"",
					...fence(
						`<iframe src="${appUrl}${getSignupFormPaths(formId).frame}" title="Newsletter signup" scrolling="no" style="display:block;width:100%;max-width:480px;height:50px;border:0;background:transparent"></iframe>`
					),
					"",
					`Then set its height from the messages it posts to the page, { type: "mailcheap:height", height }, checking they come from ${new URL(appUrl).origin}.`,
				]),
		...(code.html
			? [
					"",
					"## HTML",
					"",
					'A plain form that works without JavaScript and takes my site\'s font. Restyle it to match the site, but keep its action, method and field names, and leave the hidden website field empty: only bots fill it in. After a signup, it opens a MailCheap page that says what happened, with a link back. To stay on the page instead, post the same fields with fetch and the header Accept: application/json. It answers { "ok": true, "pending": false }, where pending means the reader confirms by email first, or { "error": "..." } to show.',
					"",
					...fence(code.html),
				]
			: []),
		"",
		"## Docs",
		"",
		`- How the form works: ${appUrl}${getHelpHref("website", "form-on-your-site")}`,
		`- MailCheap's docs for AI agents: ${appUrl}/llms.txt`,
		"",
		"## When you're done, remind me to",
		"",
		...[
			!isOn && `- Turn on Take signups on your site at ${formsPage}, then save. Until then, the form says signups are closed.`,
			!hasPlan && `- Pick a plan at ${appUrl}/billing: the form takes signups once I have one.`,
			sites
				? `- Add my site under Your sites at ${formsPage} if it isn't one of ${sites}: the form only shows on the sites listed there.`
				: code.html
					? `- List my site under Your sites at ${formsPage} if you used the script, so the form only shows there. With the HTML form, leave that list empty: a plain form stops working once sites are listed.`
					: `- List my site under Your sites at ${formsPage}, so the form only shows there.`,
		].filter(Boolean),
	].join("\n");
}
