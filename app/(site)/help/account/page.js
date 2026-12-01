import Link from "next/link";
import ArticleHelp from "@/components/ArticleHelp";
import LinkApp from "@/components/LinkApp";
import { DELETION_GRACE_DAYS } from "@/lib/account-deletion";
import { isGoogleEnabled } from "@/lib/auth";
import { isCloud } from "@/lib/config";
import { getHelpHref, getHelpPageMetadata } from "@/lib/help";

export const metadata = getHelpPageMetadata("account");

export default function AccountPage() {
	return (
		<ArticleHelp slug="account">
			<h2 id="sign-in">Signing in</h2>
			<p>
				You sign in {isGoogleEnabled() ? "with Google, or " : ""}with a code MailCheap emails to your address. The address can&apos;t
				be changed. Your name and photo are on the <LinkApp href="/account">Account page</LinkApp>, opened from the menu at the bottom
				of the sidebar, along with
				{isCloud() ? " your plan and" : ""} the deletion of your account.
				{isCloud() ? " Without a name, your account takes the one on the card you pay with." : ""} Without a photo, the dashboard shows
				your Gravatar, or else the logo of your email&apos;s domain, as it does for your contacts.
			</p>
			<p>
				Apps you connected with your sign-in, like ChatGPT or Claude, are on the <LinkApp href="/api-keys">API keys page</LinkApp>,
				where you can disconnect each one.{" "}
				<Link href={getHelpHref("api-and-ai")}>API and AI assistants</Link>
			</p>

			{isCloud() && (
				<p>
					Summary emails aren&apos;t set here but for each newsletter, on its{" "}
					<LinkApp href="/newsletters/notifications">Notifications page</LinkApp>.{" "}
					<Link href={getHelpHref("newsletters", "notifications")}>Notifications</Link>
				</p>
			)}

			{isCloud() && (
				<>
					<h2 id="dpa">Data processing agreement</h2>
					<p>
						If you need a signed GDPR Article 28 agreement for your subscribers (with EU standard contractual clauses, module 2),
						open the <LinkApp href="/account">Account page</LinkApp> and use Data processing agreement, or read it at{" "}
						<a href="/dpa">mailcheap.ai/dpa</a>. Using MailCheap means you agree to it.
					</p>
				</>
			)}

			<h2 id="delete">Deleting your account</h2>
			<p>
				Two things come first, and the <LinkApp href="/account">Account page</LinkApp> shows them when they apply:
			</p>
			<ul>
				{isCloud() && (
					<li>
						<strong>Cancel your plan</strong> with <LinkApp href="/billing/cancel">Cancel plan</LinkApp> on the billing page:
						deleting your account doesn&apos;t stop its billing. You can delete it once the plan has ended.
					</li>
				)}
				<li>
					<strong>Stop your campaigns</strong>: pause the ones sending and unschedule the scheduled ones.
				</li>
			</ul>
			<p>
				Then click Delete account and type the code MailCheap emails you. Your account stops at once: you&apos;re signed out
				everywhere, your API keys are revoked, connected apps are disconnected, nothing is sent, and your websites go offline.
			</p>

			<h2 id="restore">Restoring it</h2>
			<p>
				For {DELETION_GRACE_DAYS} days, signing in restores your account as it was. Your API keys and connected apps stay off: create
				new ones once it&apos;s back. After {DELETION_GRACE_DAYS} days, its newsletters, contacts, campaigns and images are deleted for
				good, along with their teams, you leave the teams of newsletters shared with you, and it can&apos;t be restored.
			</p>
		</ArticleHelp>
	);
}
