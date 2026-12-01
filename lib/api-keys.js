import "server-only";
import { getTeamAccess, scoped } from "@/lib/account-scope";
import { isDeletionPending } from "@/lib/account-state";
import { findUser, isUserAllowed } from "@/lib/accounts";
import { getKeyLevel, hashApiKey, readBearerToken, shouldTouchLastUsed } from "@/lib/api-key-tokens";
import { isCloud } from "@/lib/config";
import { connectDb } from "@/lib/db";
import { openAsMember } from "@/lib/team-access";
import Account from "@/models/Account";
import ApiKey from "@/models/ApiKey";

export { generateApiKey, getKeyLevel, hashApiKey } from "@/lib/api-key-tokens";

// The key decides the account: requests only ever reach that account's data, at the key's level. A team member's key
// works on their newsletter alone, with their role there, as them (user), while they're on its team.
export async function authenticateRequest(request) {
	const key = readBearerToken(request.headers.get("authorization"));
	if (!key) return null;

	await connectDb();
	const apiKey = await ApiKey.findOne({ hash: hashApiKey(key), revokedAt: null }).setOptions({ crossAccount: true }).lean();
	if (!apiKey) return null;
	const account = await Account.findById(apiKey.accountId).lean();
	if (!account || isDeletionPending(account)) return null;
	// On a self-hosted server, an owner taken off the allowlist takes their keys with them.
	if (!isCloud() && !isUserAllowed(await findUser(account.ownerId))) return null;
	const opened = apiKey.memberId
		? await openAsMember(account, { memberId: apiKey.memberId, userId: apiKey.userId, since: apiKey.createdAt })
		: { account, user: null };
	if (!opened) return null;

	const now = new Date();
	if (shouldTouchLastUsed(apiKey.lastUsedAt, now.getTime())) {
		await ApiKey.updateOne(scoped(account, { _id: apiKey._id }), { $set: { lastUsedAt: now } }).catch((error) =>
			console.error("[api-keys] Could not update lastUsedAt:", error.message)
		);
	}
	return { apiKey, account: opened.account, user: opened.user, level: getKeyLevel(apiKey) };
}

// The owner sees every key of the account, their team's included; a team member, their own.
export function listApiKeys(account) {
	const team = getTeamAccess(account);
	return ApiKey.find(scoped(account, team ? { memberId: team.memberId } : {}))
		.sort({ createdAt: -1 })
		.select("-hash")
		.lean();
}
