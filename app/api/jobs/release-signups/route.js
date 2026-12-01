import { NextResponse } from "next/server";
import { withQStashSignature } from "@/lib/qstash-route";
import { releaseSignupEmails } from "@/lib/signup-holds";

export const dynamic = "force-dynamic";

// Handled outcomes answer 200 so QStash doesn't retry them; a thrown error (database down) is retried.
async function handleRelease(request) {
	const body = await request.json().catch(() => null);
	const result = await releaseSignupEmails({ accountId: body?.accountId, newsletterId: body?.newsletterId });
	console.info(`[signup-holds] ${JSON.stringify({ newsletterId: body?.newsletterId, ...result })}`);
	return NextResponse.json(result);
}

export const POST = withQStashSignature(handleRelease);
