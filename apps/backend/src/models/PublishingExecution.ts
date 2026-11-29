import { model, Schema, type HydratedDocument, type Types } from "mongoose";

export type PublishingState = "QUEUED" | "RUNNING" | "SUCCEEDED" | "FAILED" | "REVIEW" | "CANCELLED";

export interface PublishingExecutionData {
  _id: string;
  postId: Types.ObjectId;
  accountId?: string;
  source: "manual" | "schedule";
  occurrenceAt?: Date;
  revision: Date;
  backoffMs?: number;
  legacy?: boolean;
  snapshot: {
    content: string;
    mediaUrls: string[];
    videoUrl?: string;
    comment?: string;
  };
  state: PublishingState;
  queuedAt?: Date;
  leaseId?: string;
  leaseUntil?: Date;
  containerId?: string;
  sendStartedAt?: Date;
  platformPostId?: string;
  finishedAt?: Date;
  projectedAt?: Date;
  error?: string;
}

const snapshot = new Schema<PublishingExecutionData["snapshot"]>({
  content: { type: String, required: true },
  mediaUrls: { type: [String], default: [] },
  videoUrl: String,
  comment: String,
}, { _id: false });

// REQ-PUB-001
const publishingExecution = new Schema<PublishingExecutionData>({
  _id: { type: String, required: true },
  postId: { type: Schema.Types.ObjectId, required: true, index: true },
  accountId: String,
  source: { type: String, enum: ["manual", "schedule"], required: true },
  occurrenceAt: Date,
  revision: { type: Date, required: true },
  backoffMs: Number,
  legacy: Boolean,
  snapshot: { type: snapshot, required: true },
  state: { type: String, enum: ["QUEUED", "RUNNING", "SUCCEEDED", "FAILED", "REVIEW", "CANCELLED"], required: true },
  queuedAt: Date,
  leaseId: String,
  leaseUntil: Date,
  containerId: String,
  sendStartedAt: Date,
  platformPostId: String,
  finishedAt: Date,
  projectedAt: Date,
  error: String,
}, { timestamps: true });

publishingExecution.index({ state: 1, queuedAt: 1, leaseUntil: 1 });
publishingExecution.index({ state: 1, projectedAt: 1, finishedAt: 1 });

export type PublishingExecutionDocument = HydratedDocument<PublishingExecutionData>;
export const PublishingExecution = model("PublishingExecution", publishingExecution);
