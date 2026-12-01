import { getErrorStatus, toActionError } from "@/lib/actions/errors";
import { runAction } from "@/lib/actions/run-action";
import { getCurrentAccount } from "@/lib/auth";
import { getSelectedNewsletter } from "@/lib/selected-newsletter";

// The editor's video blocks, through the same create_video_block action as the API, their pictures in the library of
// the newsletter the dashboard has open. Only the dashboard's own pages add them, as with uploads (app/api/uploads).
export async function POST(request) {
	const site = request.headers.get("sec-fetch-site");
	if (site && site !== "same-origin") return Response.json({ error: "Forbidden" }, { status: 403 });
	if (!(await getCurrentAccount())) return Response.json({ error: "Unauthorized" }, { status: 401 });
	const { user, account } = await getSelectedNewsletter();

	const body = await request.json().catch(() => ({}));
	try {
		const video = await runAction("create_video_block", {
			user,
			account,
			via: "dashboard",
			input: { url: typeof body?.url === "string" ? body.url.slice(0, 2000) : "" },
		});
		return Response.json(video);
	} catch (error) {
		const { code, message } = toActionError(error);
		return Response.json({ error: message, code }, { status: getErrorStatus(code) });
	}
}
