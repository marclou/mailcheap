import { NextResponse } from "next/server";
import { runAutomation } from "@/lib/automations";
import { withQStashSignature } from "@/lib/qstash-route";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Handled outcomes answer 200 so QStash doesn't retry them; a thrown error (database down) is retried.
async function handleRun(request) {
	const body = await request.json().catch(() => null);
	const result = await runAutomation({ accountId: body?.accountId, automationId: body?.automationId });
	console.info(`[automations] ${JSON.stringify({ automationId: body?.automationId, ...result })}`);
	return NextResponse.json(result);
}

export const POST = withQStashSignature(handleRun);
