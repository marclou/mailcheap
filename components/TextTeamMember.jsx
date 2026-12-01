import AvatarUser from "@/components/AvatarUser";

// Who on a newsletter's team a key or a connected app is, on the owner's API keys page: with the newsletter it works on
// when the account has more than one.
export default function TextTeamMember({ member }) {
	return (
		<span className="flex min-w-0 items-center gap-1.5 text-xs font-normal text-muted-foreground">
			<AvatarUser name={member.name} email={member.email} image={member.image} gravatarHash={member.gravatarHash} size={14} />
			<span className="truncate">{member.newsletterName ? `${member.name} · ${member.newsletterName}` : member.name}</span>
		</span>
	);
}
