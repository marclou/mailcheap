import mongoose from "mongoose";
import { EXIT_REASONS, RUN_STATUSES, TRIGGER_TYPES } from "../lib/automation-rules.js";
import { accountScoped } from "../lib/account-scope.js";

// One person's way through an automation (models/Automation.js), once: a contact never enters the same automation twice.
const automationRunSchema = new mongoose.Schema(
	{
		newsletterId: { type: mongoose.Schema.Types.ObjectId, ref: "Newsletter", required: true },
		automationId: { type: mongoose.Schema.Types.ObjectId, ref: "Automation", required: true },
		contactId: { type: mongoose.Schema.Types.ObjectId, ref: "Contact", required: true },
		trigger: { type: String, enum: TRIGGER_TYPES },
		status: { type: String, enum: RUN_STATUSES, default: "active" },
		// The stop it waits for, an email or a condition, by its step's _id, and when it's due. While messageId is set, that
		// email is on its way and dueAt is when the job looks at it again if nothing moved it on.
		stepId: { type: mongoose.Schema.Types.ObjectId },
		dueAt: { type: Date },
		messageId: { type: mongoose.Schema.Types.ObjectId },
		// When it last passed a stop (entered, got an email, or went down a condition's branch): its next stop's waits count
		// from there. Older runs without it count from lastSentAt, or enteredAt.
		passedAt: { type: Date },
		// Since when it waits to be a reader (lib/automation-rules.js READERS_FROM_EMAIL).
		readerWaitSince: { type: Date },
		sentStepIds: { type: [mongoose.Schema.Types.ObjectId], default: undefined },
		lastSentAt: { type: Date },
		enteredAt: { type: Date, default: Date.now },
		endedAt: { type: Date },
		exitReason: { type: String, enum: EXIT_REASONS },
	},
	{ timestamps: true }
);

automationRunSchema.plugin(accountScoped);
automationRunSchema.index({ automationId: 1, contactId: 1 }, { unique: true });
// An automation's job reads the people due, the earliest first, and its page lists them, the newest first.
automationRunSchema.index({ automationId: 1, status: 1, dueAt: 1 });
automationRunSchema.index({ automationId: 1, enteredAt: -1, _id: -1 });
// The hourly check finds runs whose job didn't come, in every account.
automationRunSchema.index({ dueAt: 1 }, { partialFilterExpression: { status: "active" } });
// A contact's page lists the automations it's in.
automationRunSchema.index({ accountId: 1, contactId: 1 });

export default mongoose.models.AutomationRun || mongoose.model("AutomationRun", automationRunSchema);
