import "server-only";
import { codedError, isTrustedAccount } from "@/lib/account-state";
import { reviewTestContent } from "@/lib/content-review";
import { ensureSenderReview, isSenderReviewOn, loadSenderReview, reviewBeforeSignupEmails } from "@/lib/sender-review";
import { SENDER_PENDING_STATUSES } from "@/lib/sender-review-codes";
import { TEST_CONTENT_REFUSED_MESSAGE } from "@/lib/test-email-rules";
import { hasApprovedSender } from "@/lib/test-recipients";

// Before any test email goes out: the content check a send runs, for every account, refuses rather than holding. Until
// a sender is approved, the sender review a send runs refuses too while it would wait for a person. Same content
// checked before isn't paid for again (lib/content-review.js runReview).
export async function assertTestAllowed({ account, content, newsletter, campaign = null }) {
	if (!(await hasApprovedSender(account))) await assertSenderAllowsTest({ account, newsletter, campaign });
	const { blocked } = await reviewTestContent({ account, content, newsletter, campaign });
	if (blocked) throw refuseReview();
}

async function assertSenderAllowsTest({ account, newsletter, campaign }) {
	if (!(await isSenderReviewOn()) || isTrustedAccount(account)) return;
	const stored = await loadSenderReview(newsletter);
	if (isSenderHolding(stored)) throw refuseReview();
	if (campaign) {
		try {
			const { held } = await ensureSenderReview({ account, campaign, newsletter });
			if (held) throw refuseReview();
		} catch (error) {
			if (error?.code === "conflict") throw refuseReview();
			throw error;
		}
		return;
	}
	// Welcome and automation tests have no campaign to pause: run the same look signups get, and refuse while it waits.
	const status = await reviewBeforeSignupEmails({ account, newsletter });
	if (status === "rejected" || status === "checking" || SENDER_PENDING_STATUSES.has(status)) throw refuseReview();
}

function isSenderHolding(review) {
	return review?.status === "rejected" || review?.status === "checking" || SENDER_PENDING_STATUSES.has(review?.status);
}

function refuseReview() {
	return codedError({ code: "conflict", message: TEST_CONTENT_REFUSED_MESSAGE });
}
