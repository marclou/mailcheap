import { REVIEW_REPLY } from "./review-reply.js";

// The review of who sends a newsletter (lib/sender-review.js), shared with the pages that show it. What its owner reads
// never says why: the review's reasons are for admins only.
export const SENDER_REVIEW_PAUSE_CODE = "sender_review";
// The questions an admin asks its owner at most, each answered on the overview.
export const MAX_REVIEW_QUESTIONS = 3;
export const SENDER_REJECTED_PAUSE_CODE = "sender_rejected";
// A send that waits while its review is tried again (lib/sender-check.js).
export const SENDER_CHECK_PAUSE_CODE = "sender_check";
export const SENDER_CODES = new Set([SENDER_REVIEW_PAUSE_CODE, SENDER_REJECTED_PAUSE_CODE, SENDER_CHECK_PAUSE_CODE]);

// review: waits for an admin. questions: waits for its owner's answers. answered: waits for an admin again. clear: the
// review found nothing. approved and rejected: an admin decided. checking: the review couldn't run yet, and the send waits
// while it's tried again. error: it still couldn't, and sends went on.
export const SENDER_REVIEW_STATUSES = ["clear", "review", "questions", "answered", "approved", "rejected", "checking", "error"];
export const SENDER_PENDING_STATUSES = new Set(["review", "questions", "answered"]);
// It sends: an admin can send it back to review or reject it.
export const SENDER_PASSED_STATUSES = new Set(["clear", "approved", "error"]);

// What happens to signup emails while a newsletter waits for its review (lib/signup-holds.js), as its owner reads it.
export const SIGNUPS_MEANWHILE =
	"People who sign up on your forms still get their welcome and confirmation emails, and contacts added by hand or through the API get theirs once it's approved.";

export const SENDER_PAUSE_REASONS = {
	review: `In review: a person at MailCheap looks at this newsletter before its next issues go out. ${REVIEW_REPLY}`,
	questions: "In review: MailCheap has a few questions about this newsletter, on your overview",
	answered: `In review: a person at MailCheap reads your answers. ${REVIEW_REPLY}`,
	rejected: "This newsletter can't send for now",
	checking: "Being checked: a quick look at this newsletter before it goes out, which usually takes a few minutes",
};

// What a send its newsletter's review holds says, by its pause code.
export function getSenderPauseReason(code) {
	if (code === SENDER_REJECTED_PAUSE_CODE) return SENDER_PAUSE_REASONS.rejected;
	return code === SENDER_CHECK_PAUSE_CODE ? SENDER_PAUSE_REASONS.checking : SENDER_PAUSE_REASONS.review;
}
