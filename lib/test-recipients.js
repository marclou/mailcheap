import "server-only";
import { randomUUID } from "node:crypto";
import { getTeamAccess, scoped } from "@/lib/account-scope";
import { findOwnerEmail } from "@/lib/accounts";
import { ERROR_CODES, hasActiveSubscription, isTrustedAccount } from "@/lib/account-state";
import { actionError } from "@/lib/actions/errors";
import { FINAL_STATUSES, findDeletedStatuses, getSignupProblem } from "@/lib/contacts";
import { getCanonicalEmail } from "@/lib/email-aliases";
import { formatNumber } from "@/lib/format";
import { getSignupScale } from "@/lib/plans";
import { isRateLimited } from "@/lib/rate-limit";
import { isSenderReviewOn } from "@/lib/sender-review";
import { hasRole } from "@/lib/team-rules";
import {
	FREE_TEST_CAP_MESSAGE,
	OUTSIDE_TEST_ADDRESSES_PER_DAY,
	PAID_TEST_CAP_MESSAGE,
	TESTS_PER_FREE_ACCOUNT_PER_DAY,
	TESTS_PER_OUTSIDE_ADDRESS_PER_DAY,
	TESTS_PER_PAID_ACCOUNT_PER_DAY,
	UNAPPROVED_TEST_RECIPIENT_MESSAGE,
} from "@/lib/test-email-rules";
import { normalizeEmail } from "@/lib/validation";
import Account from "@/models/Account";
import Contact from "@/models/Contact";
import Message from "@/models/Message";
import Newsletter from "@/models/Newsletter";
import Suppression from "@/models/Suppression";
import TeamMember from "@/models/TeamMember";

const TESTS_PER_OUTSIDE_INBOX = { name: "test-emails-inbox", limit: TESTS_PER_OUTSIDE_ADDRESS_PER_DAY, window: "1 d" };
const FREE_ACCOUNT_TESTS = { name: "free-account-test-emails", limit: TESTS_PER_FREE_ACCOUNT_PER_DAY, window: "1 d" };
const PAID_ACCOUNT_TESTS = { name: "paid-account-test-emails", limit: TESTS_PER_PAID_ACCOUNT_PER_DAY, window: "1 d" };
const DAY_MS = 24 * 60 * 60 * 1000;
// A newsletter whose sender review cleared it or an admin approved it: the account may then send tests outside its team.
const APPROVED_SENDER_STATUSES = ["clear", "approved"];

// Where someone's tests go when they don't name addresses: the ones they saved, else their own address, the owner's
// when an API key asks. The owner's are saved on the account, a team member's on their membership.
export async function findDefaultTestRecipients({ account, user }) {
	const team = getTeamAccess(account);
	const saved = team
		? (await TeamMember.findOne(scoped(account, { _id: team.memberId })).select({ testRecipients: 1 }).lean())?.testRecipients
		: account.testRecipients;
	if (saved?.length > 0) return saved;
	const own = user?.email ?? (await findOwnerEmail(account._id));
	return own ? [own] : [];
}

async function saveDefaultTestRecipients(account, emails) {
	const team = getTeamAccess(account);
	if (team) await TeamMember.updateOne(scoped(account, { _id: team.memberId }), { $set: { testRecipients: emails } });
	else await Account.updateOne({ _id: account._id }, { $set: { testRecipients: emails } });
}

// True once any of the account's newsletters has been cleared by the sender review or approved by an admin, or when
// that review isn't on (self-hosted, switched off, or an account an admin trusts): tests may then leave the team.
export async function hasApprovedSender(account) {
	if (isTrustedAccount(account)) return true;
	if (!(await isSenderReviewOn())) return true;
	return Boolean(await Newsletter.exists({ accountId: account._id, "senderReview.status": { $in: APPROVED_SENDER_STATUSES } }));
}

// Who a test of the newsletter goes to: to, else the sender's default. Every account shares a daily cap on how many
// tests it sends (free vs paid). Until a sender is approved, only the owner's login email and the people who joined
// this newsletter's team get them. Once approved, the account's own people always get them; a member sends to the
// newsletter's team alone; anyone else gets a few a day at most, and nobody who left, bounced or complained.
export async function sendToTestRecipients({ account, user, newsletterId, input }, send) {
	const emails = input.to?.length > 0 ? readAddresses(input.to) : await findDefaultTestRecipients({ account, user });
	if (emails.length === 0) throw actionError("validation_failed", "to: add the address the test goes to");
	await claimAccountTestCap(account, emails.length);
	const external = await checkTestAccess({ account, user, newsletterId, emails });
	const deliver = () => send(emails);
	const [first] = external ? await withOutsideTestLimit(account, external, deliver) : await deliver();
	if (input.saveAsDefault) await saveDefaultTestRecipients(account, emails);
	return { sentTo: emails.join(", "), messageId: first.messageId };
}

async function checkTestAccess({ account, user, newsletterId, emails }) {
	if (!(await hasApprovedSender(account))) {
		const allowed = await findUnapprovedInboxes(account, newsletterId, user);
		const outsider = emails.find((email) => !allowed.has(getCanonicalEmail(email)));
		if (outsider) throw actionError("forbidden", UNAPPROVED_TEST_RECIPIENT_MESSAGE);
		return null;
	}
	const team = await findTeamInboxes(account, newsletterId, user);
	const role = getTeamAccess(account)?.role;
	const notOnTeam = emails.find((email) => !team.newsletter.has(getCanonicalEmail(email)));
	if (role && !hasRole(role, "admin") && notOnTeam) {
		throw actionError("forbidden", `Only the newsletter's admins send tests outside its team, and ${notOnTeam} isn't on it`);
	}
	const outside = emails.filter((email) => !team.account.has(getCanonicalEmail(email)));
	if (outside.length === 0) return null;
	for (const email of outside) {
		const problem = await getOutsideProblem(account, newsletterId, email);
		if (problem) throw actionError("validation_failed", `${email}: ${problem}`);
	}
	return { outside, teamInboxes: team.account };
}

// Claimed once per address, so parallel API or MCP calls can't slip past a count-then-send race.
async function claimAccountTestCap(account, count) {
	const isPaid = hasActiveSubscription(account);
	const options = { ...(isPaid ? PAID_ACCOUNT_TESTS : FREE_ACCOUNT_TESTS), key: String(account._id) };
	for (let index = 0; index < count; index++) {
		if (await isRateLimited(options)) {
			if (isPaid) throw actionError("rate_limited", PAID_TEST_CAP_MESSAGE);
			throw actionError(ERROR_CODES.subscriptionRequired, FREE_TEST_CAP_MESSAGE);
		}
	}
}

// The owner's login email and whoever joined this newsletter's team (they proved the address by signing in).
async function findUnapprovedInboxes(account, newsletterId, user) {
	const [ownerEmail, members] = await Promise.all([
		findOwnerEmail(account._id),
		TeamMember.find(scoped(account, { newsletterId, joinedAt: { $ne: null }, removedAt: null }))
			.select({ email: 1 })
			.lean(),
	]);
	return toInboxes([ownerEmail, user?.email, ...members.map(({ email }) => email)]);
}

function readAddresses(to) {
	const emails = [];
	for (const value of to) {
		const email = normalizeEmail(value);
		if (!email) throw actionError("validation_failed", `to: ${JSON.stringify(String(value).slice(0, 100))} isn't an email address`);
		if (!emails.includes(email)) emails.push(email);
	}
	return emails;
}

// The inboxes of the account's own people: its owner, whoever asks, and the members who joined its newsletters'
// teams (account), or this newsletter's (newsletter).
async function findTeamInboxes(account, newsletterId, user) {
	const [ownerEmail, members] = await Promise.all([
		findOwnerEmail(account._id),
		TeamMember.find(scoped(account, { joinedAt: { $ne: null }, removedAt: null })).select({ email: 1, newsletterId: 1 }).lean(),
	]);
	const own = [ownerEmail, user?.email];
	const isOnNewsletter = (member) => String(member.newsletterId) === String(newsletterId);
	return {
		account: toInboxes([...own, ...members.map(({ email }) => email)]),
		newsletter: toInboxes([...own, ...members.filter(isOnNewsletter).map(({ email }) => email)]),
	};
}

function toInboxes(emails) {
	return new Set(emails.map(getCanonicalEmail).filter(Boolean));
}

async function getOutsideProblem(account, newsletterId, email) {
	const [isSuppressed, contact, deleted] = await Promise.all([
		Suppression.exists(scoped(account, { email })),
		Contact.findOne(scoped(account, { newsletterId, email })).select({ status: 1 }).lean(),
		findDeletedStatuses({ accountId: account._id, newsletterId, emails: [email] }),
	]);
	if (isSuppressed || FINAL_STATUSES.includes(contact?.status) || deleted.size > 0) return "This address unsubscribed, bounced or complained before";
	return getSignupProblem(email);
}

async function reserveOutsideTestInboxes(account, outside, teamInboxes) {
	const id = randomUUID();
	const inboxes = [...toInboxes(outside)];
	const cap = OUTSIDE_TEST_ADDRESSES_PER_DAY * getSignupScale(account);
	for (;;) {
		const now = new Date();
		const since = new Date(now.getTime() - DAY_MS);
		// Read reservations first. A send that finishes afterwards was either in this snapshot or
		// changed its revision. Looking at Messages next also includes sends from before the rollout.
		const state = await Account.findById(account._id)
			.select({ testRecipientRevision: 1, testRecipientReservations: 1 })
			.read("primary")
			.lean();
		if (!state) throw actionError("not_found", "Account not found");
		const pending = (state.testRecipientReservations ?? []).filter((claim) => claim.at > since);
		const emails = await Message.distinct("email", scoped(account, { kind: "test", createdAt: { $gte: since } })).read("primary");
		const reached = toInboxes(emails);
		for (const inbox of pending.flatMap((claim) => claim.inboxes)) reached.add(inbox);
		for (const inbox of inboxes) reached.add(inbox);
		for (const inbox of teamInboxes) reached.delete(inbox);
		const unchanged = { _id: account._id, testRecipientRevision: state.testRecipientRevision ?? null };
		if (reached.size > cap) {
			if (!(await Account.exists(unchanged).read("primary"))) continue;
			throw actionError("rate_limited", `Your tests reach ${formatNumber(cap)} addresses outside your team a day. Try again tomorrow.`);
		}
		const reserved = await Account.updateOne(
			unchanged,
			{ $set: { testRecipientReservations: [...pending, { _id: id, at: now, inboxes }] }, $inc: { testRecipientRevision: 1 } }
		);
		if (reserved.matchedCount) return id;
	}
}

async function withOutsideTestLimit(account, { outside, teamInboxes }, send) {
	const id = await reserveOutsideTestInboxes(account, outside, teamInboxes);
	try {
		for (const email of outside) {
			if (await isRateLimited({ ...TESTS_PER_OUTSIDE_INBOX, key: getCanonicalEmail(email) })) {
				throw actionError("rate_limited", `${email} got enough test emails today. Try again tomorrow.`);
			}
		}
		return await send();
	} finally {
		// Messages now count the recipients actually attempted. A crashed worker's reservation ages out;
		// if cleanup fails after delivery, reporting a failed send would invite a duplicate retry.
		await Account.updateOne(
			{ _id: account._id, "testRecipientReservations._id": id },
			{ $pull: { testRecipientReservations: { _id: id } }, $inc: { testRecipientRevision: 1 } }
		).catch((error) => console.error("[test-recipients] Could not release reservation:", error.name));
	}
}
