import { CONFIRM_URL_PLACEHOLDER } from "./action-links.js";
import { formatSentence } from "./format.js";
import { fillText, getTexts } from "./languages.js";
import { htmlButton, htmlParagraph, isSameEmail, readEmail, toEmailContent } from "./newsletter-emails.js";
import { renderEmail } from "./render-email.js";

export { CONFIRM_URL_PLACEHOLDER };
const CONFIRM_LINK = `href="${CONFIRM_URL_PLACEHOLDER}"`;
export const CONFIRM_BUTTON_TEXT = getTexts().confirmButton;

// The built-in email, in the newsletter's language, and where a newsletter's own version starts, in the editor's HTML.
// Kept short: one job, one button.
function getDefaultConfirmation(newsletter) {
	const texts = getTexts(newsletter?.language);
	const name = newsletter?.name?.trim() || texts.theNewsletter;
	const description = formatSentence(newsletter?.description);
	const intro = fillText(texts.confirmIntro, { name });
	return {
		subject: fillText(texts.confirmSubject, { name }),
		previewText: fillText(texts.confirmPreview, { name }),
		format: "rich",
		html: [
			htmlParagraph(texts.confirmLead, { isBold: true }),
			...(description
				? [htmlParagraph(`${intro} ${description}`), htmlParagraph(texts.confirmNext)]
				: [htmlParagraph(`${intro} ${texts.confirmNext}`)]),
			htmlButton(CONFIRM_URL_PLACEHOLDER, texts.confirmButton),
			htmlParagraph(texts.confirmIgnore),
		].join(""),
	};
}

export function isDefaultConfirmation(confirmation, ...newsletters) {
	return newsletters.some((newsletter) => isSameEmail(confirmation, getDefaultConfirmation(newsletter)));
}

// Markdown links encode the braces (%7B%7B), so in Markdown only an HTML link keeps the placeholder; in the editor, a
// button or a link to it does.
export function getConfirmationProblem(confirmation) {
	if (!confirmation?.subject?.trim()) return "Confirmation email needs a subject";
	if (!renderEmail(toEmailContent(confirmation)).html.includes(CONFIRM_LINK)) {
		return `Confirmation email needs its button: a link to ${CONFIRM_URL_PLACEHOLDER}, which becomes each subscriber's own link`;
	}
	return null;
}

// The newsletter's own confirmation email, or null without one that keeps its button.
export function getOwnConfirmation(newsletter) {
	const custom = newsletter?.confirmation && readEmail(newsletter.confirmation);
	return custom && !getConfirmationProblem(custom) ? toEmailContent(custom) : null;
}

// What a new subscriber gets when their newsletter asks them to confirm. It's the only email they get,
// so a newsletter can write its own; without one, if it lost its button, or while the content check holds it
// (builtIn), the built-in one goes out.
export function getConfirmationContent(newsletter, { builtIn = false } = {}) {
	return (!builtIn && getOwnConfirmation(newsletter)) || toEmailContent(getDefaultConfirmation(newsletter));
}
