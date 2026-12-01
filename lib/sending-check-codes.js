import { REVIEW_REPLY } from "./review-reply.js";

// A send, or every send of an account, that MailCheap Cloud's checks during a send hold for an admin (lib/sending-checks.js):
// only an admin's release lets it go on. What its owner reads never says why.
export const SEND_HOLD_PAUSE_CODE = "send_review";
export const ACCOUNT_HOLD_PAUSE_CODE = "account_review";
export const HOLD_PAUSE_CODES = new Set([SEND_HOLD_PAUSE_CODE, ACCOUNT_HOLD_PAUSE_CODE]);
export const SEND_HOLD_REASON = `In review: a person at MailCheap takes a look before the rest goes out. ${REVIEW_REPLY}`;
export const ACCOUNT_HOLD_REASON = `In review: a person at MailCheap takes a look before your next emails go out. ${REVIEW_REPLY}`;
