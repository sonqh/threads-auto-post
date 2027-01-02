import mongoose, { Schema } from "mongoose";

export interface OperatorSessionData {
  _id: string; // A keyed hash of the cookie. The cookie itself is never stored.
  expiresAt: Date;
}

// REQ-ACC-001. MongoDB removes an expired session, but the check does not depend on that.
export const OperatorSession = mongoose.model<OperatorSessionData>("OperatorSession", new Schema<OperatorSessionData>({
  _id: { type: String, required: true },
  expiresAt: { type: Date, required: true, expires: 0 },
}, { versionKey: false }));
