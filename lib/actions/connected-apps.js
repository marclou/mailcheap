import "server-only";
import * as z from "zod";
import { MemberSchema, toMember } from "@/lib/actions/api-keys";
import { defineAction } from "@/lib/actions/define-action";
import { dateOutput, idInput, toIso } from "@/lib/actions/shared";
import { listConnectedApps, revokeConnectedApp } from "@/lib/oauth";
import { describeMembers } from "@/lib/team-access";

const GROUP = "API keys";

const ConnectedAppSchema = z.object({
	id: z.string(),
	name: z.string().describe("The name the app gives itself"),
	host: z.string().nullable().describe("Where the app is: the host of its client ID URL or of its redirect URL"),
	member: MemberSchema,
	createdAt: dateOutput,
	lastUsedAt: dateOutput,
	isCurrent: z.boolean().describe("The app making this request"),
});

function toConnectedApp(app, { connection, members }) {
	return {
		id: app.id,
		name: app.name,
		host: app.host,
		member: toMember(members, app.memberId),
		createdAt: toIso(app.createdAt),
		lastUsedAt: toIso(app.lastUsedAt),
		isCurrent: connection?.id === app.id,
	};
}

export const connectedAppActions = [
	defineAction({
		name: "list_connected_apps",
		tryWithoutPlan: true,
		title: "List connected apps",
		group: GROUP,
		role: "member",
		description:
			"Lists the apps connected to the account with OAuth, such as ChatGPT, Claude and Grok Bot, with who on the team connected them and when they were connected and last used. Each one has full access, like a full access API key; a team member's works on their newsletter with their role there, and they see their own.",
		http: { method: "GET", path: "/connected-apps" },
		readOnly: true,
		output: z.object({ connectedApps: z.array(ConnectedAppSchema) }),
		handler: async ({ account, connection }) => {
			const apps = await listConnectedApps(account);
			const members = await describeMembers(account, apps.map(({ memberId }) => memberId));
			return { connectedApps: apps.map((app) => toConnectedApp(app, { connection, members })) };
		},
	}),
	defineAction({
		name: "revoke_connected_app",
		tryWithoutPlan: true,
		title: "Disconnect an app",
		group: GROUP,
		role: "member",
		description:
			"Disconnects an app connected with OAuth: its tokens stop working at once, and it has to ask for access again to come back. An app can disconnect itself. The owner disconnects any of the account's, a team member their own.",
		http: { method: "DELETE", path: "/connected-apps/{id}" },
		destructive: true,
		idempotent: true,
		whileBlocked: true,
		input: z.object({ id: idInput("connected app") }),
		output: z.object({ id: z.string(), revoked: z.literal(true) }),
		handler: async ({ account, input }) => ({ id: await revokeConnectedApp(account, input.id), revoked: true }),
	}),
];
