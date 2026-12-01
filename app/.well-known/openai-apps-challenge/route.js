// Read on every request: the token changes with each submission, without a new build.
export const dynamic = "force-dynamic";

// OpenAI's check that whoever submits the ChatGPT app owns this domain: the token its portal shows, in
// OPENAI_APPS_CHALLENGE, as plain text. Not found when it isn't set.
export function GET() {
	const token = String(process.env.OPENAI_APPS_CHALLENGE ?? "").trim();
	const headers = { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" };
	return token ? new Response(token, { headers }) : new Response("Not found", { status: 404, headers });
}
