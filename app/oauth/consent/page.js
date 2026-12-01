import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { AppWindow, ArrowLeftRight, Check } from "lucide-react";
import { switchAccount } from "@/app/oauth/consent/actions";
import ButtonSignout from "@/components/ButtonSignout";
import FormConsent from "@/components/FormConsent";
import LogoMailcheap from "@/components/LogoMailcheap";
import { SiteAnalytics } from "@/components/SiteExtensions";
import { scoped } from "@/lib/account-scope";
import { hasActiveSubscription, isDeletionPending } from "@/lib/account-state";
import { getCurrentAccount } from "@/lib/auth";
import { isCloud } from "@/lib/config";
import { NEWSLETTER_COOKIE } from "@/lib/newsletters";
import { readOAuthRequest } from "@/lib/oauth";
import { OWN_ACCOUNT_CHOICE, getConsentAccess, isLoopbackRedirect, isOpenAiClient } from "@/lib/oauth-rules";
import { findSharedNewsletters } from "@/lib/team";
import { OWNER_ROLE, ROLE_LABELS } from "@/lib/team-rules";
import Newsletter from "@/models/Newsletter";

export const metadata = { title: "Connect an app" };

// Better Auth sends people here with the app's signed authorization request when it needs their consent (and
// for prompt=select_account, and every time for someone on a newsletter's team, who picks the newsletter it works on).
// The app gets the same access as a full access API key, but for what OpenAI's leave out, and a team member's role.
export default async function ConsentPage({ searchParams }) {
	const oauthRequest = await readOAuthRequest(await searchParams);
	if (!oauthRequest || oauthRequest.isExpired) return <Expired />;
	const current = await getCurrentAccount();
	if (!current) redirect(`/signin?${oauthRequest.query}`);
	if (isDeletionPending(current.account)) redirect("/restore");

	const { client, clientId, query, redirectUri, scopes } = oauthRequest;
	const redirectHost = getHost(redirectUri);
	const access = getConsentAccess({ clientId, scopes });
	const isOpenAi = isOpenAiClient(clientId);
	const hasPlan = hasActiveSubscription(current.account);
	const { choices, defaultChoice } = await findChoices(current);

	return (
		<main className="flex min-h-dvh items-center justify-center px-4 py-16">
			<div className="w-full max-w-sm animate-enter">
				<div className="mb-7 flex flex-col items-center gap-4 text-center">
					<div className="flex items-center gap-3 text-muted-foreground">
						<span className="grid size-10 place-items-center rounded-[9px] bg-muted shadow-border">
							<AppWindow className="size-5" />
						</span>
						<ArrowLeftRight className="size-4" />
						<LogoMailcheap className="size-10" />
					</div>
					<div className="flex flex-col gap-1">
						<h1 className="text-lg font-semibold tracking-tight text-balance">Connect {client.name} to MailCheap</h1>
						{client.host && client.host !== client.name && <p className="font-mono text-xs text-muted-foreground">{client.host}</p>}
					</div>
				</div>

				<div className="overflow-hidden rounded-xl shadow-border">
					<div className="flex flex-col gap-3 p-4">
						<p className="text-sm font-medium">{client.name} will be able to</p>
						<ul className="flex flex-col gap-2.5">
							{access.map((line) => (
								<li key={line} className="flex gap-2.5 text-sm text-pretty text-muted-foreground">
									<Check className="mt-0.5 size-4 shrink-0 text-foreground" />
									{line}
								</li>
							))}
						</ul>
						{!isOpenAi && <p className="text-xs text-muted-foreground">The same access as a full access API key.</p>}
					</div>
					<form action={switchAccount} className="flex items-center justify-between gap-3 border-t border-border/60 bg-muted/40 px-4 py-2.5">
						<input type="hidden" name="oauth_query" value={query} />
						<p className="min-w-0 truncate text-sm">
							<span className="text-muted-foreground">Signed in as </span>
							<span className="font-medium">{current.user.email}</span>
						</p>
						<ButtonSignout className="shrink-0">Switch</ButtonSignout>
					</form>
				</div>

				{isLoopbackRedirect(redirectUri) && (
					<p className="mt-4 text-center text-sm text-pretty text-amber-700 dark:text-amber-400">
						This app runs on your computer ({redirectHost}). Allow it only if you started this connection.
					</p>
				)}

				<div className="mt-6">
					<FormConsent
						oauthQuery={query}
						choices={choices}
						defaultChoice={defaultChoice}
						ownNote={
							isCloud() &&
							!hasPlan && (
								<p className="text-center text-sm text-pretty text-muted-foreground">
									Your account has no plan yet. {!isOpenAi && `${client.name} can open checkout for you, or `}
									<Link
										href="/billing"
										target="_blank"
										rel="noopener noreferrer"
										className="text-foreground underline decoration-foreground/30 underline-offset-4 hover:decoration-foreground"
									>
										{isOpenAi ? "Pick one here" : "pick one here"}
									</Link>
									.
								</p>
							)
						}
					/>
				</div>
				<p className="mt-4 text-center text-xs text-pretty text-muted-foreground">
					Then you go back to {redirectHost}. Disconnect it anytime on the API keys page.
				</p>
			</div>
			{SiteAnalytics && <SiteAnalytics />}
		</main>
	);
}

function Expired() {
	return (
		<main className="flex min-h-dvh items-center justify-center px-4 py-16">
			<div className="flex w-full max-w-xs flex-col items-center gap-3 text-center animate-enter">
				<LogoMailcheap className="size-10" />
				<h1 className="text-lg font-semibold tracking-tight">This request expired</h1>
				<p className="text-sm text-pretty text-muted-foreground">Go back to the app and connect MailCheap again.</p>
			</div>
			{SiteAnalytics && <SiteAnalytics />}
		</main>
	);
}

// The newsletters someone on a team can connect the app to: their own account's, then each shared with them, with
// their role. The one open in the dashboard comes picked. None for everyone else: the app works in their account.
async function findChoices(current) {
	const shared = await findSharedNewsletters(current.user.id, "name imageUrl");
	if (shared.length === 0) return { choices: [], defaultChoice: OWN_ACCOUNT_CHOICE };
	const [own, cookieStore] = await Promise.all([
		Newsletter.find(scoped(current.account)).sort({ createdAt: 1, _id: 1 }).select({ name: 1, imageUrl: 1 }).lean(),
		cookies(),
	]);
	const toNewsletter = ({ name, imageUrl }) => ({ name, imageUrl: imageUrl ?? null });
	const choices = [
		{
			value: OWN_ACCOUNT_CHOICE,
			name: own.length === 1 ? own[0].name : "Your account",
			detail: own.length > 1 ? `${own.length} newsletters · ${ROLE_LABELS[OWNER_ROLE]}` : ROLE_LABELS[OWNER_ROLE],
			newsletter: own.length === 1 ? toNewsletter(own[0]) : null,
		},
		...shared.map((newsletter) => ({
			value: String(newsletter._id),
			name: newsletter.name,
			detail: ROLE_LABELS[newsletter.team.role],
			note: `On ${newsletter.name}, it does only what you do there as ${newsletter.team.role === "admin" ? "an admin" : "a member"}.`,
			newsletter: toNewsletter(newsletter),
		})),
	];
	const savedId = cookieStore.get(NEWSLETTER_COOKIE)?.value;
	const fallback = own.length > 0 ? OWN_ACCOUNT_CHOICE : choices[1].value;
	return { choices, defaultChoice: choices.some(({ value }) => value === savedId) ? savedId : fallback };
}

function getHost(value) {
	try {
		return new URL(value).host;
	} catch {
		return "the app";
	}
}
