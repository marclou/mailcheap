import "server-only";
import { NextResponse } from "next/server";
import { verifySignatureAppRouter } from "@upstash/qstash/nextjs";
import { maskEmails } from "@/lib/alert-rules";
import { sendAlert } from "@/lib/alerts";

// QStash retries a failed job 3 times by default (Upstash-Retried counts them): the third try failing alerts. A job that
// answers 503 asks to be tried again later, like a batch the email provider couldn't take yet: only its last try failing
// does, as it's left in the dead letter queue.
const ALERT_AFTER_RETRIES = 2;
const LAST_RETRY = 3;

async function alertIfRepeated(request, problem, afterRetries = ALERT_AFTER_RETRIES) {
	const retried = Number.parseInt(request.headers.get("upstash-retried") ?? "", 10);
	if (!(retried >= afterRetries)) return;
	const path = new URL(request.url).pathname;
	await sendAlert({
		accountId: null,
		key: `job-failing:${path}`,
		title: "Background job failing",
		detail: `${path} failed ${retried + 1} times in a row: ${maskEmails(problem).slice(0, 300)}.`,
		action: "After its last try QStash keeps it in the dead letter queue: check the logs, then retry it there.",
		link: "https://console.upstash.com/qstash",
	});
}

// The error a job answered with, else its status.
async function describeAnswer(response) {
	const body = await response.clone().json().catch(() => null);
	return typeof body?.error === "string" && body.error ? body.error : `it answered ${response.status}`;
}

// Jobs only run when QStash signed the request. There's no QStash locally, so dev runs them unsigned.
export function withQStashSignature(handler, { verify = verifySignatureAppRouter } = {}) {
	let verifiedHandler;
	return async function POST(request) {
		if (process.env.NODE_ENV === "development") return handler(request);
		if (!process.env.QSTASH_CURRENT_SIGNING_KEY || !process.env.QSTASH_NEXT_SIGNING_KEY) {
			return NextResponse.json({ error: "QStash is not configured" }, { status: 503 });
		}
		// Created on first use: verifySignatureAppRouter throws right away when signing keys are missing. Off, dev mode
		// keeps QSTASH_DEV from swapping the signing keys for QStash's public development ones.
		verifiedHandler ??= verify(handler, { devMode: false });
		let response;
		// A signature that doesn't verify throws, and it's anyone's request, not the server failing.
		try {
			response = await verifiedHandler(request);
		} catch (error) {
			if (error?.name === "SignatureError") return NextResponse.json({ error: "Invalid signature" }, { status: 403 });
			await alertIfRepeated(request, error?.message ?? error);
			throw error;
		}
		if (response.status >= 500) {
			await alertIfRepeated(request, await describeAnswer(response), response.status === 503 ? LAST_RETRY : ALERT_AFTER_RETRIES);
		}
		return response;
	};
}
