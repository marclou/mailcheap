import "server-only";
import { scoped, withTeamAccess } from "@/lib/account-scope";
import { findUser, isUserAllowed } from "@/lib/accounts";
import { isCloud } from "@/lib/config";
import { isObjectIdString } from "@/lib/validation";
import Newsletter from "@/models/Newsletter";
import TeamMember, { byUser } from "@/models/TeamMember";

// The owner's account as a team member's API key or connected app opens it, with the user it acts as: while that user
// is still on the newsletter's team, with the role they have there now (lib/account-scope.js withTeamAccess). since:
// when the key was created, so one from before they last joined (removed, then invited again) stays off. Null once
// they're not on the team, or on a self-hosted server, off the allowlist.
export async function openAsMember(account, { memberId, userId, since = null }) {
	if (![memberId, userId].every((id) => isObjectIdString(String(id ?? "")))) return null;
	const member = await TeamMember.findOne(scoped(account, { _id: memberId, userId, joinedAt: { $ne: null }, removedAt: null }))
		.select({ newsletterId: 1, role: 1, joinedAt: 1 })
		.lean();
	if (!member || (since && member.joinedAt > since)) return null;
	const user = await findUser(userId);
	if (!user || (!isCloud() && !isUserAllowed(user))) return null;
	return {
		account: withTeamAccess(account, { newsletterId: member.newsletterId, role: member.role, memberId: member._id }),
		user: { id: String(user._id), email: user.email },
	};
}

// The team members behind keys and connected apps, by membership ID, with the newsletter each works on: those removed
// since too, for their revoked keys.
export async function describeMembers(account, memberIds) {
	const ids = [...new Set(memberIds.filter(Boolean).map(String))].filter(isObjectIdString);
	if (ids.length === 0) return new Map();
	const members = await TeamMember.find(scoped(account, { _id: { $in: ids } }))
		.select({ name: 1, email: 1, role: 1, userId: 1, newsletterId: 1 })
		.lean();
	const newsletters = await Newsletter.find(scoped(account, { _id: { $in: members.map(({ newsletterId }) => newsletterId) } }))
		.select({ name: 1, slug: 1 })
		.lean();
	const byId = new Map(newsletters.map((newsletter) => [String(newsletter._id), newsletter]));
	return new Map(members.map((member) => [String(member._id), { ...member, newsletter: byId.get(String(member.newsletterId)) ?? null }]));
}

// Someone on a newsletter's team picks, each time they connect an app, which newsletter it works on.
export async function hasMemberships(userId) {
	if (!isObjectIdString(String(userId ?? ""))) return false;
	return Boolean(await TeamMember.exists({ userId: byUser(userId), joinedAt: { $ne: null }, removedAt: null }).setOptions({ crossAccount: true }));
}
