import "server-only";
import mongoose from "mongoose";
import { sendAlert } from "@/lib/alerts";
import { LIMITS, isCloud } from "@/lib/config";
import { connectDb } from "@/lib/db";
import { formatNumber } from "@/lib/format";
import { gravatarHash } from "@/lib/gravatar";
import { REVIEW_REPLY } from "@/lib/review-reply";
import { removeContacts } from "@/lib/contacts";
import { SIGNUP_MESSAGE_KINDS } from "@/lib/sending-rules";
import { releaseWaitingSignups } from "@/lib/signup-holds";
import Account from "@/models/Account";
import Contact from "@/models/Contact";
import Message from "@/models/Message";
import Newsletter from "@/models/Newsletter";

// A bot typing made-up addresses into a newsletter's signup form gets each one a welcome or confirmation email that
// bounces. Those bounces don't block the account (lib/rate-levels.js), since its owner can't stop strangers typing, but
// they cost the reputation every sender shares: once a newsletter's emails to its form signups bounce past
// LIMITS.signupBounces, the next ones wait (signupHold, lib/signup-holds.js) until an admin sends them or deletes those
// signups. New signups still join. Its owner reads why on the overview, by email and in the dashboard's notifications. Only on
// MailCheap Cloud: a self-hosted server's admins are its senders.

const LISTED = 10;

function toObjectId(id) {
	return new mongoose.Types.ObjectId(String(id));
}

// After a bounce of a form signup's welcome or confirmation email (lib/email-events.js): holds the newsletter's next ones
// when its last hours' are over the limit. { sent, bounced } once it holds them, else null.
export async function checkSignupBounces({ accountId, newsletterId }, now = new Date()) {
	if (!isCloud()) return null;
	await connectDb();
	const newsletter = await Newsletter.findOne({ accountId, _id: newsletterId }).select({ name: 1, slug: 1, signupHold: 1, signupHoldEndedAt: 1 }).lean();
	if (!newsletter || newsletter.signupHold?.at) return null;
	const { hours, minBounces, rate } = LIMITS.signupBounces;
	const dayAgo = new Date(now.getTime() - hours * 60 * 60 * 1000);
	const since = newsletter.signupHoldEndedAt > dayAgo ? newsletter.signupHoldEndedAt : dayAgo;
	const [counts] = await Message.aggregate([
		{
			$match: {
				accountId: toObjectId(accountId),
				newsletterId: newsletter._id,
				sentAt: { $gte: since },
				kind: { $in: SIGNUP_MESSAGE_KINDS },
				recentSignup: true,
			},
		},
		{ $group: { _id: null, sent: { $sum: 1 }, bounced: { $sum: { $cond: [{ $ifNull: ["$bouncedAt", false] }, 1, 0] } } } },
	]);
	const { sent = 0, bounced = 0 } = counts ?? {};
	if (bounced < minBounces || bounced / sent <= rate) return null;

	const { modifiedCount } = await Newsletter.updateOne(
		{ accountId, _id: newsletter._id, "signupHold.at": null },
		{ $set: { signupHold: { at: now, sent, bounced } } }
	);
	if (!modifiedCount) return null;
	const share = `${formatNumber(bounced)} of the last ${formatNumber(sent)} confirmation and welcome emails to people who signed up on ${newsletter.name}'s forms bounced`;
	await sendAlert({
		accountId,
		key: `signup-emails-held:${newsletter.slug}`,
		title: "Signup emails in review",
		detail: `${share}, which is what a bot typing made-up addresses into a form looks like. New signups are still added, and their emails wait until a person at MailCheap takes a look. ${REVIEW_REPLY}.`,
		path: "/",
		isUrgent: true,
	});
	await sendAlert({
		accountId: null,
		key: `signup-bounces:${newsletter._id}`,
		title: "Signup emails held after bounces",
		detail: `Account ${accountId}: ${share}. Its form signups' emails wait for you.`,
		action: "Look at the addresses that wait on the newsletter's admin page: send their emails if people typed them, delete them if a script did.",
		path: `/admin/newsletters/${newsletter._id}`,
		cooldownMinutes: 60,
	});
	return { sent, bounced };
}

// Held after few of the people added through the API confirmed (lib/confirmation-rates.js).
function isApiHold(hold) {
	return hold?.reason === "confirmations" && hold.from !== "form";
}

// What an admin reads of a newsletter's held signups: its latest waiting addresses, with when they signed up, on which kind
// of form and from which country, and how many wait. Null when nothing holds them.
export async function getSignupHoldForAdmin(newsletter) {
	if (!newsletter.signupHold?.at) return null;
	await connectDb();
	const filter = { accountId: newsletter.accountId, newsletterId: newsletter._id, signupHeldAt: { $exists: true } };
	const [count, latest] = await Promise.all([
		Contact.countDocuments(filter),
		Contact.find(filter).sort({ signupHeldAt: -1 }).limit(LISTED).select({ email: 1, signupHeldAt: 1, source: 1, country: 1 }).lean(),
	]);
	return {
		...newsletter.signupHold,
		waiting: count,
		latest: latest.map(({ email, signupHeldAt, source, country }) => ({
			email,
			gravatarHash: gravatarHash(email),
			at: signupHeldAt,
			source: source ?? null,
			country: country ?? null,
		})),
	};
}

// An admin's decision on a newsletter's held signups: send their emails (send), or delete them as a script's, since a made-up
// address left on the list would bounce the next issue. A contact from before the hold, whose address the script typed
// again, and a contact added through the API (lib/confirmation-rates.js) only stay without the email. Either ends the hold,
// and the emails before it no longer count toward the next one. Those that waited for the review of who sends it keep
// waiting for it.
export async function endSignupHold({ newsletterId, admin, send }) {
	await connectDb();
	const now = new Date();
	const newsletter = await Newsletter.findOneAndUpdate(
		{ _id: newsletterId, "signupHold.at": { $ne: null } },
		{ $set: { signupHoldEndedAt: now }, $unset: { signupHold: 1, confirmationRates: 1 } },
		{ projection: { accountId: 1, name: 1, slug: 1, signupHold: 1 } }
	)
		.setOptions({ crossAccount: true })
		.lean();
	if (!newsletter) return { error: "Nothing waits for a review here" };
	let deleted = 0;
	if (!send) {
		const account = await Account.findById(newsletter.accountId).lean();
		const held = { accountId: newsletter.accountId, newsletterId: newsletter._id, signupHeldAt: { $gte: newsletter.signupHold.at }, formSignupAt: { $ne: null } };
		deleted = (await removeContacts(account, { ...held, createdAt: { $gte: newsletter.signupHold.at } })).deleted;
		await Contact.updateMany(held, { $unset: { signupHeldAt: 1 } });
		if (isApiHold(newsletter.signupHold)) {
			await Contact.updateMany({ ...held, formSignupAt: null, status: "pending" }, { $unset: { signupHeldAt: 1 } });
		}
	}
	await releaseWaitingSignups(newsletter);
	console.info(`[admin] ${admin.email} ${send ? "sent the held signup emails" : `deleted ${deleted} held signups`} of newsletter ${newsletter._id}`);
	await sendAlert({
		accountId: newsletter.accountId,
		key: `signup-emails-released:${newsletter.slug}`,
		title: "Signup emails are back on",
		detail: send
			? `The confirmation and welcome emails that waited for ${newsletter.name}'s new signups go out now, and the next ones go as usual.`
			: isApiHold(newsletter.signupHold)
				? `The confirmation emails that waited for the people you added to ${newsletter.name} through the API won't go out: they stay on your list as pending and get no issues. Add only people who asked for your newsletter.`
				: `The signups that waited were addresses a bot typed into ${newsletter.name}'s forms, so they're off your list and get no email. The next signups get theirs as usual.`,
		path: "/",
		cooldownMinutes: 1,
	});
	return { ok: true, deleted };
}
