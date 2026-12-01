// The pages an email's link opens with its token, the confirmation's (app/confirm) and the last chance's (app/keep), act
// once their script runs, so a link scanner that only loads them changes nothing. The script posts the token to their
// route (app/api/confirm, app/api/keep) on the page's own host, whichever the newsletter's links use: its website's
// domain, its address on the shared domain or the app's. A route, not a server action: Next.js answers a server action
// posted with Origin: null with an error, where these routes refuse it themselves.
const MAX_BODY_LENGTH = 1_000;

// In the browser: the route's answer, or { error: "failed" } when it gave none.
export async function postLinkToken(path, token) {
	try {
		const response = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) });
		return await response.json();
	} catch {
		return { error: "failed" };
	}
}

// Whether a post comes from a page on the host it was sent to, as its Origin says: Next.js's check of a server action.
// Browsers send the page's origin with it; Origin: null, from a page in a sandbox like the ones mail security scanners
// open links in, and no Origin at all, from a script, aren't the page, so they never act for the reader.
export function isFromPage(headers) {
	const origin = headers.get("origin");
	const host = headers.get("x-forwarded-host")?.split(",")[0].trim() || headers.get("host");
	if (!origin || !host || !URL.canParse(origin)) return false;
	return new URL(origin).host === host.toLowerCase();
}

// A refused post's Origin, which anyone can write, as a log says it.
export function describeOrigin(headers) {
	const origin = headers.get("origin");
	return origin === null ? "no Origin" : `Origin ${origin.slice(0, 100)}`;
}

// The token the page posted, or null.
export async function readLinkToken(request) {
	const text = await request.text();
	if (text.length > MAX_BODY_LENGTH) return null;
	try {
		const token = JSON.parse(text)?.token;
		return typeof token === "string" ? token : null;
	} catch {
		return null;
	}
}

export function answerPage(body, status = 200) {
	return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
