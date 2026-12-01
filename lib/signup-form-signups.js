import "server-only";
import mongoose from "mongoose";
import { EMBED_SOURCE } from "@/lib/signup-form";
import Contact from "@/models/Contact";

// The people each of a newsletter's forms brought, by form ID, the ones who never confirmed left out. Signups from before
// contacts kept their form count for its first form, the only one there was.
export async function countSignupFormSignups({ accountId, newsletterId }) {
	const toId = (id) => new mongoose.Types.ObjectId(String(id));
	const rows = await Contact.aggregate([
		{ $match: { accountId: toId(accountId), newsletterId: toId(newsletterId), source: EMBED_SOURCE, status: { $ne: "pending" } } },
		{ $group: { _id: { $ifNull: ["$sourceFormId", "$newsletterId"] }, count: { $sum: 1 } } },
	]);
	return Object.fromEntries(rows.map(({ _id, count }) => [String(_id), count]));
}
