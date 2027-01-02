import { NextResponse } from "next/server";
import { runBeehiivImport } from "@/lib/beehiiv-import";
import { withQStashSignature } from "@/lib/qstash-route";
import { isObjectIdString } from "@/lib/validation";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// The import keeps where it is and queues its next run itself, so a handled failure answers 200. The log has ids and
// counts, never the key or what beehiiv answered.
async function handleBeehiivImport(request) {
	const body = await request.json().catch(() => null);
	const job = { accountId: String(body?.accountId ?? ""), importId: String(body?.importId ?? "") };
	if (!isObjectIdString(job.accountId) || !isObjectIdString(job.importId)) return NextResponse.json({ skipped: "invalid job" });
	const result = await runBeehiivImport(job);
	console.info(`[beehiiv] ${JSON.stringify({ importId: job.importId, ...result })}`);
	return NextResponse.json(result);
}

export const POST = withQStashSignature(handleBeehiivImport);
