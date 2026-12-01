import { NextResponse } from "next/server";
import { withQStashSignature } from "@/lib/qstash-route";
import { retrySenderCheck } from "@/lib/sender-check";
import { resumeRateLimited } from "@/lib/sending";

export const dynamic = "force-dynamic";
// No maxDuration: resuming publishes everything a send still has queued, so how long it may run is the host's to set, and
// one set here would override it. Vercel's default is 300 seconds.

// A send a rate limit paused, or one that waited for its newsletter's check (kind "sender-check"). Handled outcomes answer
// 200 so QStash doesn't retry them; a thrown error (database down) is retried.
async function handleResume(request) {
	const body = await request.json().catch(() => null);
	const job = { accountId: body?.accountId, campaignId: body?.campaignId };
	const result = body?.kind === "sender-check" ? await retrySenderCheck(job) : await resumeRateLimited(job);
	console.info(`[resume-send] ${JSON.stringify({ ...job, kind: body?.kind === "sender-check" ? body.kind : undefined, ...result })}`);
	return NextResponse.json(result);
}

export const POST = withQStashSignature(handleResume);
