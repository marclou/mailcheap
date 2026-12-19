import mongoose from "mongoose";
import { accountScoped } from "../lib/account-scope.js";

// A domain an account sends campaigns from, and how its Gmail emails are paced (lib/sender-warmup.js): Gmail judges each
// domain by its own history, whichever of the account's newsletters sends from it. startedAt: its first send. startAt: the
// Gmail emails an admin started it at, with why and who, for a domain moving from another platform. resetAt: when an admin
// started it over, its days before forgotten. restartAt and restartCap: its Gmail day starts again then, from that many
// emails, after a back-off (backoffAt, lib/send-backoff.js) or a day the inbox answered badly (restartWhy). dayStart: the
// minute of the UTC day its Gmail days start at, the time of day the send that set it started (00:00 UTC before any did).
// yahooBackoffAt: Yahoo's back-off, which only pauses. firstDay and days are kept from before restarts were.
const senderDomainSchema = new mongoose.Schema(
	{
		domain: { type: String, required: true, lowercase: true, trim: true },
		startedAt: { type: Date },
		startAt: { type: Number, min: 1 },
		startNote: { type: String, trim: true },
		startBy: { type: String, trim: true },
		startSetAt: { type: Date },
		resetAt: { type: Date },
		restartAt: { type: Date },
		restartCap: { type: Number, min: 1 },
		restartWhy: { type: String, enum: ["backoff", "check"] },
		backoffAt: { type: Date },
		dayStart: { type: Number, min: 0, max: 24 * 60 - 1 },
		yahooBackoffAt: { type: Date },
		firstDay: { type: Number },
		days: { type: Number, min: 0 },
	},
	{ timestamps: true }
);

senderDomainSchema.plugin(accountScoped);
senderDomainSchema.index({ accountId: 1, domain: 1 }, { unique: true });

export default mongoose.models.SenderDomain || mongoose.model("SenderDomain", senderDomainSchema);
