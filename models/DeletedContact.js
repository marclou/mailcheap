import mongoose from "mongoose";
import { accountScoped } from "../lib/account-scope.js";

// What stays of a contact deleted after it unsubscribed, bounced or complained (lib/contacts.js): its email as a keyed
// hash and its status, so the address added to the newsletter again, by import, the API or a signup, is never emailed.
// A contact deleted while its account was blocked leaves "dormant" for a while (expiresAt): imports leave it out, and it
// comes back dormant, or pending its confirmation from a signup (lib/block-cleanup.js).
const deletedContactSchema = new mongoose.Schema(
	{
		newsletterId: { type: mongoose.Schema.Types.ObjectId, ref: "Newsletter", required: true },
		emailHash: { type: String, required: true },
		status: { type: String, enum: ["unsubscribed", "bounced", "complained", "dormant"], required: true },
		blockCleanupAt: { type: Date },
		expiresAt: { type: Date },
	},
	{ timestamps: true }
);

deletedContactSchema.plugin(accountScoped);
// The upsert's whole filter, so MongoDB retries two deletes of the same contact instead of failing one.
deletedContactSchema.index({ accountId: 1, newsletterId: 1, emailHash: 1 }, { unique: true });
deletedContactSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0, partialFilterExpression: { expiresAt: { $exists: true } } });

export default mongoose.models.DeletedContact || mongoose.model("DeletedContact", deletedContactSchema);
