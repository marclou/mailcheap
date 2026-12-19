import Link from "next/link";
import ArticleHelp from "@/components/ArticleHelp";
import LinkApp from "@/components/LinkApp";
import { MAX_ACTIVE_API_KEYS, MAX_MEMBER_API_KEYS } from "@/lib/actions/api-keys";
import { LIMITS, isCloud } from "@/lib/config";
import { getAssistantListing } from "@/lib/docs/mcp-clients";
import { formatNumber, formatPercent } from "@/lib/format";
import { getHelpHref, getHelpPageMetadata } from "@/lib/help";
import { REVIEW_REPLY_HOURS } from "@/lib/review-reply";

const { confirmationRates } = LIMITS;

export const metadata = getHelpPageMetadata("api-and-ai");

export default function ApiAndAiPage() {
	const claudeListing = getAssistantListing("claude");

	return (
		<ArticleHelp slug="api-and-ai">
			<h2 id="same-actions">The same actions, from anywhere</h2>
			<p>
				Everything you do in the dashboard also works from code, through the REST API, and from AI assistants, through the MCP server:
				writing drafts, with <Link href={getHelpHref("writing", "sections")}>sections</Link> for some readers, previewing them as one
				of your contacts, sending tests, scheduling, adding contacts with their first name, tags and fields, tagging them, seeing the
				emails each one got, building segments, setting up <Link href={getHelpHref("automations")}>automations</Link>, reading
				reports. Each action runs the same checks
				and limits as in the dashboard.{isCloud() && " Both need a plan."} The <Link href="/docs">API and MCP docs</Link> have the setup
				and every endpoint.
			</p>

			<h2 id="ai-assistants">AI assistants</h2>
			<p>
				ChatGPT, Claude and Grok Bot connect with your sign-in: add MailCheap in the assistant, then approve it on MailCheap&apos;s
				page.
				{claudeListing && (
					<>
						{" "}
						Claude lists MailCheap in its connectors directory:{" "}
						<a href={claudeListing.href} target="_blank" rel="noopener">
							add MailCheap to Claude
						</a>
						.
					</>
				)}{" "}
				Claude Code, Codex and Cursor connect with an API key. Your assistant can then write drafts, send you tests, schedule issues
				and read your stats. Sending to your list can&apos;t be undone, so it asks you first, and most assistants also ask before
				changing or deleting something. In ChatGPT, OpenAI lets apps make changes only on its Business, Enterprise and Edu plans. When
				ChatGPT or Codex connects with your sign-in, your plan, API keys and contact exports stay in the dashboard.{" "}
				<Link href="/docs/mcp">See the setup for each assistant</Link>.
			</p>
			<p>
				Apps connected with your sign-in are listed on the <LinkApp href="/api-keys">API keys page</LinkApp>, with when they last did
				something. Each one has full access,
				like a full access key, until you disconnect it.
			</p>

			<h2 id="api-keys">API keys</h2>
			<p>
				Create keys on the <LinkApp href="/api-keys">API keys page</LinkApp>. A key is shown once: copy it then, since MailCheap only
				keeps a fingerprint of it.
			</p>
			<ul>
				<li>
					<strong>Full access</strong>: everything the dashboard does, for your scripts and AI assistants.
				</li>
				<li>
					<strong>Signups only</strong>: can only add contacts, so it&apos;s safe in your website&apos;s code, for a signup form of
					your own.
				</li>
			</ul>
			<p>
				An account has up to {MAX_ACTIVE_API_KEYS} active keys. Revoking one stops it at once, for good. The{" "}
				<Link href="/docs/authentication">authentication page</Link> lists the rate limits.
			</p>

			{isCloud() && (
				<>
					<h2 id="api-signups">Signups through the API</h2>
					<p>
						Add only people who asked for your newsletter, like those who sign up in your app. On a newsletter that asks new
						subscribers to confirm, each one you add gets a confirmation email, and people who never signed up almost never confirm.
						So until {formatNumber(confirmationRates.minSent)} people have had {confirmationRates.judgeAfterHours} hours to confirm,
						these emails go out {formatNumber(confirmationRates.minSent)} an hour at most, and the rest wait their turn. When fewer
						than {formatPercent(confirmationRates.minRate)} of the last people confirmed, overall or at one inbox provider like
						Gmail, the next ones wait for a person at MailCheap. New contacts are still added meanwhile, your{" "}
						<LinkApp href="/">overview</LinkApp> says so and you get an email. We typically reply within {REVIEW_REPLY_HOURS} hours,
						and your issues aren&apos;t affected.
					</p>
				</>
			)}

			<h2 id="team">On a newsletter shared with you</h2>
			<p>
				When someone added you to their newsletter&apos;s <Link href={getHelpHref("team")}>team</Link>, your keys and assistants work
				on it too, with your role there: an admin&apos;s do what admins do, a member&apos;s write drafts and add contacts, without
				sending. Open the newsletter in the dashboard, then create a key on the <LinkApp href="/api-keys">API keys page</LinkApp>:
				it reaches that newsletter alone. You have up to {MAX_MEMBER_API_KEYS} active keys on each newsletter shared with you.
			</p>
			<p>
				An assistant you connect with your sign-in asks which newsletter it works on: your own account, or one shared with you. It
				works on one at a time; to switch, connect it again and pick the other.
			</p>
			<p>
				The newsletter&apos;s owner sees every key and app on it, with who made it, on their API keys page, gets a notification for
				each new one, and can revoke any. Once you&apos;re off the team, they stop.
			</p>
		</ArticleHelp>
	);
}
