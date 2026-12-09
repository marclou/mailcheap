import mongoose from "mongoose";

// Shared by every public signup form. The ID is a keyed hash of the receiving inbox.
const signupInboxLimitSchema = new mongoose.Schema({
	_id: String,
	signups: [Date],
	expiresAt: { type: Date, expires: 0 },
});

export default mongoose.models.SignupInboxLimit || mongoose.model("SignupInboxLimit", signupInboxLimitSchema);
