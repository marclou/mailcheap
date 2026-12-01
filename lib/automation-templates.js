import "server-only";
import { Types } from "mongoose";
import { scoped } from "@/lib/account-scope";
import { getArchiveUrls } from "@/lib/archive-hosts";
import { AUTOMATION_TEMPLATES, BLANK_TEMPLATE } from "@/lib/automation-rules";
import { firstNameTag } from "@/lib/merge-tags";
import { hasEmailBody, htmlButton, htmlParagraph, readEmail, toEditorHtml } from "@/lib/newsletter-emails";
import Campaign from "@/models/Campaign";

const GREETING = `Hi ${firstNameTag("there")},`;
// The issues "Start here" and the welcome series link to: the most opened of those on the newsletter's website.
const TOP_ISSUES = 3;

function email(subject, previewText, paragraphs) {
	return { _id: new Types.ObjectId(), type: "email", subject, previewText, html: paragraphs.join("") };
}

function wait(amount, unit = "days") {
	return { _id: new Types.ObjectId(), type: "wait", amount, unit };
}

// A condition and its branches' steps, each under it, as the steps are stored (lib/automation-rules.js).
function condition(check, { yes = [], no = [] }) {
	const _id = new Types.ObjectId();
	const under = (branch) => (step) => ({ ...step, parentId: _id, branch });
	return [{ _id, type: "condition", check }, ...yes.map(under("yes")), ...no.map(under("no"))];
}

function escapeText(text) {
	return String(text ?? "")
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}

function linkParagraph(href, text) {
	return `<p><a href="${escapeText(href)}">${escapeText(text)}</a></p>`;
}

// The newsletter's most opened issues on its website, newest first among equals, as { url, subject }.
async function findTopIssues(newsletter) {
	if (!newsletter.archiveEnabled) return [];
	const issues = await Campaign.find(
		scoped({ _id: newsletter.accountId }, {
			newsletterId: newsletter._id,
			status: "sent",
			archiveListed: { $ne: false },
			publishTo: { $ne: "email" },
			archiveSlug: { $type: "string" },
		})
	)
		.sort({ "stats.opened": -1, sentAt: -1 })
		.limit(TOP_ISSUES)
		.select({ subject: 1, archiveSlug: 1 })
		.lean();
	const urls = getArchiveUrls(newsletter);
	return issues.filter(({ subject }) => subject?.trim()).map(({ subject, archiveSlug }) => ({ url: urls.absolutePost(archiveSlug), subject: subject.trim() }));
}

function issueLinks(issues) {
	return issues.map(({ url, subject }) => linkParagraph(url, subject));
}

function signOff(newsletter) {
	return htmlParagraph(newsletter.fromName || newsletter.name);
}

// The welcome email the newsletter already has, in the editor's HTML: the series starts from it.
function readWelcome(newsletter) {
	const welcome = readEmail(newsletter.welcome);
	if (!welcome.subject.trim() || !hasEmailBody(welcome)) return null;
	return { subject: welcome.subject.trim(), previewText: welcome.previewText.trim(), html: toEditorHtml(welcome) };
}

const BUILDERS = {
	welcome: async (newsletter) => {
		const own = readWelcome(newsletter);
		const issues = issueLinks(await findTopIssues(newsletter));
		const first = own
			? { _id: new Types.ObjectId(), type: "email", ...own }
			: email(`Welcome to ${newsletter.name}`, "Here's what to expect", [
					htmlParagraph(GREETING),
					htmlParagraph(`Thanks for joining ${newsletter.name}. ${newsletter.description?.trim() || "Each new issue lands right here in your inbox."}`),
					htmlParagraph("One thing before you go: reply to this email and tell me what brought you here. I read every answer."),
					signOff(newsletter),
				]);
		return {
			trigger: { type: "joined" },
			steps: [
				first,
				wait(2),
				...(issues.length > 0
					? [
							email("A few issues to start with", "What readers liked most", [
								htmlParagraph(GREETING),
								htmlParagraph("While the next issue gets ready, here are a few readers liked most:"),
								...issues,
								signOff(newsletter),
							]),
							wait(3),
						]
					: []),
				email("What would you like to read?", "Your answer shapes the next issues", [
					htmlParagraph(GREETING),
					htmlParagraph(`You've been reading ${newsletter.name} for a few days now. What would you like more of?`),
					htmlParagraph("Reply and tell me: every answer helps shape the next issues."),
					htmlParagraph("Thanks for being here,"),
					signOff(newsletter),
				]),
			],
		};
	},
	"lead-magnet": async (newsletter) => ({
		trigger: { type: "tagged", tag: "guide" },
		steps: [
			email("Here's your guide", "As promised", [
				htmlParagraph(GREETING),
				htmlParagraph("Here's the guide you asked for:"),
				htmlButton("", "Download the guide"),
				htmlParagraph("Any questions? Reply to this email."),
				signOff(newsletter),
			]),
			wait(2),
			...condition(
				{ type: "opened" },
				{
					yes: [
						email("Did you get a chance to read it?", "I'd love to hear what you think", [
							htmlParagraph(GREETING),
							htmlParagraph("A couple of days ago, you got the guide. What did you think of it?"),
							htmlParagraph("Reply and let me know: I read every answer."),
							signOff(newsletter),
						]),
					],
					no: [
						email("Your guide is waiting for you", "In case you missed it", [
							htmlParagraph(GREETING),
							htmlParagraph("You asked for the guide a couple of days ago. Here it is again:"),
							htmlButton("", "Download the guide"),
							signOff(newsletter),
						]),
					],
				}
			),
		],
	}),
	course: async () => ({
		trigger: { type: "joined" },
		steps: [1, 2, 3, 4, 5].flatMap((number) => [
			...(number > 1 ? [wait(1)] : []),
			email(`Lesson ${number} of 5`, "", [htmlParagraph(GREETING)]),
		]),
	}),
	"start-here": async (newsletter) => {
		const issues = issueLinks(await findTopIssues(newsletter));
		return {
			trigger: { type: "joined" },
			steps: [
				wait(1),
				issues.length > 0
					? email("Start here: our most-read issues", "Where new readers begin", [
							htmlParagraph(GREETING),
							htmlParagraph(`Welcome again to ${newsletter.name}. If you're wondering where to begin, these are the issues readers come back to most:`),
							...issues,
							signOff(newsletter),
						])
					: email("Your first issue is on its way", "And a question while you wait", [
							htmlParagraph(GREETING),
							htmlParagraph(`Welcome again to ${newsletter.name}. Your first issue is on its way.`),
							htmlParagraph("Until then, reply and tell me what you'd like to read about: I read every answer."),
							signOff(newsletter),
						]),
			],
		};
	},
	blank: async () => ({ trigger: { type: "joined" }, steps: [email("", "", [])] }),
};

// A template's name, trigger and steps for this newsletter: its name, its own welcome email and its best issues in them.
export async function buildTemplate(templateId, newsletter) {
	const template = AUTOMATION_TEMPLATES.find(({ id }) => id === templateId) ?? BLANK_TEMPLATE;
	return { name: template.name, ...(await BUILDERS[template.id](newsletter)) };
}
