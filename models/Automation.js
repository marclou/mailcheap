import mongoose from "mongoose";
import { accountScoped } from "../lib/account-scope.js";
import {
	ACTION_STATS,
	ACTION_TYPES,
	AUTOMATION_STATUSES,
	BRANCHES,
	CHECK_STATS,
	CHECK_TYPES,
	EMAIL_STATS,
	STEP_TYPES,
	TRIGGER_TYPES,
	WAIT_UNITS,
} from "../lib/automation-rules.js";
import { contentReviewSchema } from "../lib/content-review-schema.js";

const counter = { type: Number, default: 0 };
const stepStats = Object.fromEntries([...EMAIL_STATS, ...CHECK_STATS, ...ACTION_STATS].map((name) => [name, counter]));

// An email (subject, preview text and its body as the editor writes it, rich HTML), a wait before the next step, a
// condition whose check sends each person down its yes or no branch, or an action that changes their contact: a tag, or
// a field's value as the field's type keeps it (lib/contact-fields.js). Each step is under the condition and branch it's in
// (parentId and branch), none at the top of the path. The people on their way point at their next stop by its _id
// (models/AutomationRun.js), so an edit keeps it.
const stepSchema = new mongoose.Schema({
	type: { type: String, enum: STEP_TYPES, required: true },
	parentId: { type: mongoose.Schema.Types.ObjectId },
	branch: { type: String, enum: BRANCHES },
	amount: { type: Number },
	unit: { type: String, enum: WAIT_UNITS },
	subject: { type: String },
	previewText: { type: String },
	html: { type: String },
	check: {
		type: { type: String, enum: CHECK_TYPES },
		tag: { type: String, trim: true, lowercase: true },
		segmentId: { type: mongoose.Schema.Types.ObjectId, ref: "Segment" },
	},
	action: {
		type: { type: String, enum: ACTION_TYPES },
		tag: { type: String, trim: true, lowercase: true },
		field: { type: String },
		value: { type: mongoose.Schema.Types.Mixed },
	},
	stats: stepStats,
});

// A step taken out of the path, by its _id, with its counts: put back under that _id, as the canvas's undo does, it keeps
// them.
const removedStepSchema = new mongoose.Schema({ type: { type: String, enum: STEP_TYPES }, stats: stepStats });

// A newsletter's automation (lib/automation-rules.js): who enters it, and its steps. Only people whose trigger happens
// while it's on enter it, each once. Off, nobody new enters and the people in it wait where they are.
const automationSchema = new mongoose.Schema(
	{
		newsletterId: { type: mongoose.Schema.Types.ObjectId, ref: "Newsletter", required: true },
		name: { type: String, trim: true, default: "" },
		status: { type: String, enum: AUTOMATION_STATUSES, default: "off" },
		trigger: {
			type: { type: String, enum: TRIGGER_TYPES, default: "joined" },
			tag: { type: String, trim: true, lowercase: true },
			// A clicked trigger's link (lib/automation-rules.js cleanLink): only clicks on links that start with it.
			link: { type: String, trim: true },
			// Only the contacts this segment picks enter, its conditions read as they do.
			segmentId: { type: mongoose.Schema.Types.ObjectId, ref: "Segment" },
		},
		steps: { type: [stepSchema], default: [] },
		// The last steps taken out, newest last (lib/actions/automations.js).
		removedSteps: { type: [removedStepSchema], select: false },
		// Why it turned itself off, which its owner reads, and a code for what did it (lib/automations.js).
		pauseReason: { type: String },
		pauseCode: { type: String },
		onAt: { type: Date },
		// Its emails to contacts the account never emailed go in steps (lib/automations.js): since when they count, how many of
		// them it may send before the next step, the steps that went, when the next check reads what came back, and from when
		// the account's other new contacts count with its first step (accountSince). resumedAt: its owner turned it back on
		// after a step over the pause level, so each step is judged on its own emails.
		firstSend: {
			since: { type: Date },
			allowed: { type: Number },
			step: { type: Number },
			checkAt: { type: Date },
			accountSince: { type: Date },
			resumedAt: { type: Date },
		},
		// The run of its job QStash has next (lib/automations.js scheduleRun).
		nextRunAt: { type: Date },
		stats: { entered: counter, finished: counter, exited: counter },
		// The content check of each email (lib/automation-review.js), by its step's _id, of the content it read.
		reviews: { type: Map, of: contentReviewSchema, select: false },
		// Kept with deletedAt, like segments: its emails' messages still point at it.
		deletedAt: { type: Date },
	},
	{ timestamps: true }
);

automationSchema.plugin(accountScoped);
automationSchema.index({ accountId: 1, newsletterId: 1, createdAt: -1 });
// The live automations a signup or a tag starts, for its newsletter.
automationSchema.index({ newsletterId: 1, status: 1, "trigger.type": 1 });

export default mongoose.models.Automation || mongoose.model("Automation", automationSchema);
