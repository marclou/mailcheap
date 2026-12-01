"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { isDeletionPending } from "@/lib/account-state";
import { notifyActivity } from "@/lib/alerts";
import { getAuth, getCurrentAccount } from "@/lib/auth";
import { notifyMemberAccess } from "@/lib/notifications";
import { answerConsent, findClientName, setConnectionTeam } from "@/lib/oauth";
import { OWN_ACCOUNT_CHOICE, isExpiredOAuthQuery, readOAuthQuery, readOAuthQueryField } from "@/lib/oauth-rules";
import { findSharedNewsletters } from "@/lib/team";

const EXPIRED_MESSAGE = "This request expired. Go back to the app and connect MailCheap again.";

// Allow or Cancel: either way the browser goes back to the app, with a code or with access_denied. Someone on a
// newsletter's team picks the newsletter it works on (newsletter): their own account's, or one shared with them.
export async function answerConsentRequest(_state, formData) {
	const query = readOAuthQueryField(formData.get("oauth_query"));
	if (!query) return { error: EXPIRED_MESSAGE };
	const current = await getCurrentAccount();
	if (!current) redirect(`/signin?${query}`);
	if (isDeletionPending(current.account)) redirect("/restore");
	const accept = formData.get("decision") === "allow";
	const choice = String(formData.get("newsletter") ?? OWN_ACCOUNT_CHOICE);
	let team = null;
	if (accept && choice !== OWN_ACCOUNT_CHOICE) {
		team = (await findSharedNewsletters(current.user.id, "_id")).find(({ _id }) => String(_id) === choice)?.team;
		if (!team) return { error: "This newsletter isn't shared with you anymore. Pick another one." };
	}
	const { clientId } = readOAuthQuery(query);
	let url;
	try {
		url = await answerConsent({ query, accept });
		if (url && accept) await setConnectionTeam({ userId: current.user.id, clientId, team });
	} catch (error) {
		if (isExpiredOAuthQuery(error)) return { error: EXPIRED_MESSAGE };
		console.error("[oauth] Consent failed:", error?.message);
		return { error: "Couldn't answer the app. Go back to it and connect MailCheap again." };
	}
	if (!url) return { error: EXPIRED_MESSAGE };
	if (accept) {
		await notifyActivity(["App connected", clientId], { accountId: team?.accountId ?? current.account._id });
		if (team) {
			await notifyMemberAccess({
				accountId: team.accountId,
				memberId: team.memberId,
				key: `app:${team.memberId}:${clientId}`,
				title: `connected ${await findClientName(clientId)}`,
			});
		}
	}
	redirect(url);
}

// Signs out and back to the sign-in page with the same request, to connect another account.
export async function switchAccount(formData) {
	const query = readOAuthQueryField(formData.get("oauth_query"));
	await (await getAuth()).api.signOut({ headers: await headers() });
	redirect(query ? `/signin?${query}` : "/signin");
}
