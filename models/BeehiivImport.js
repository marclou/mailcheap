import mongoose from "mongoose";
import { accountScoped } from "../lib/account-scope.js";

const counter = { type: Number, default: 0 };

export const BEEHIIV_IMPORT_STATUSES = ["processing", "done", "failed"];
// What it does next: ask beehiiv for its export, read that file or, without one, the list, then find its posts and
// publish them one by one.
export const BEEHIIV_IMPORT_STEPS = ["export", "file", "list", "find-posts", "posts"];

// A newsletter coming over from beehiiv with its owner's API key (lib/beehiiv-import.js), a background job at a time. Its
// subscribers go in as a ContactImport, with the same checks as a CSV's.
const beehiivImportSchema = new mongoose.Schema(
	{
		newsletterId: { type: mongoose.Schema.Types.ObjectId, ref: "Newsletter", required: true },
		userId: { type: mongoose.Schema.Types.ObjectId },
		apiKeyId: { type: mongoose.Schema.Types.ObjectId },
		// beehiiv's key, encrypted (lib/credentials.js), for as long as the import runs: gone once it ends.
		secret: { type: String, select: false },
		publicationId: { type: String, required: true },
		publicationName: { type: String, trim: true, maxlength: 150 },
		withSubscribers: { type: Boolean, default: false },
		withPosts: { type: Boolean, default: false },
		// Tags for everyone it brings.
		tags: { type: [String], default: undefined },
		status: { type: String, enum: BEEHIIV_IMPORT_STATUSES, default: "processing" },
		step: { type: String, enum: BEEHIIV_IMPORT_STEPS, required: true },
		error: { type: String, maxlength: 300 },
		// A run holds it until lockedUntil; the next one is due at runAt (lib/beehiiv-import.js mendBeehiivImports).
		lockedUntil: { type: Date },
		runAt: { type: Date },
		// Runs in a row that failed.
		attempts: counter,
		startedAt: { type: Date },
		finishedAt: { type: Date },

		contactImportId: { type: mongoose.Schema.Types.ObjectId, ref: "ContactImport" },
		exportId: { type: String },
		exportAskedAt: { type: Date },
		// The export's rows read so far, and where the list's next page starts.
		rowsRead: counter,
		cursor: { type: String },
		// beehiiv's kind for each of its custom fields: [{ name, kind }].
		customFields: { type: [{ _id: false, name: String, kind: String }], default: undefined },
		// Where each column goes (lib/beehiiv-rows.js extendPlan).
		columns: { type: [{ _id: false, column: String, target: String }], default: undefined },

		// The publication's own address, whose links its posts carry.
		siteHost: { type: String },
		postPage: { type: Number },
		posts: { type: [{ _id: false, id: String, slug: String }], default: undefined },
		// The next of them to bring over, and how they went.
		nextPost: counter,
		published: counter,
		held: counter,
		drafts: counter,
		skipped: counter,
		// The first post waits for the review of who sends this newsletter (lib/sender-review.js) since then.
		waitingSince: { type: Date },
	},
	{ timestamps: true }
);

beehiivImportSchema.plugin(accountScoped);
beehiivImportSchema.index({ accountId: 1, newsletterId: 1, createdAt: -1 });
// One at a time for each newsletter.
beehiivImportSchema.index({ newsletterId: 1 }, { unique: true, partialFilterExpression: { status: "processing" }, name: "newsletter_processing" });
// The hourly look for those whose job was lost.
beehiivImportSchema.index({ runAt: 1 }, { partialFilterExpression: { status: "processing" }, name: "processing_due" });

export default mongoose.models.BeehiivImport || mongoose.model("BeehiivImport", beehiivImportSchema);
