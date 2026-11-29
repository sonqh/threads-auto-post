import { randomUUID } from "node:crypto";
import { isAxiosError } from "axios";
import { ThreadsAdapter } from "../adapters/ThreadsAdapter.js";
import { log } from "../config/logger.js";
import { type IPost } from "../models/Post.js";
import {
  PublishingExecution, type PublishingExecutionData,
  type PublishingExecutionDocument, type PublishingState,
} from "../models/PublishingExecution.js";
import { CredentialStatus } from "../models/ThreadsCredential.js";
import { postQueue } from "../queue/postQueue.js";
import { threadsService } from "./ThreadsService.js";

const leaseMs = 15 * 60_000;

export interface PublishingAdapter {
  createPostContainer(snapshot: PublishingExecutionData["snapshot"]): Promise<string>;
  waitForContainerStatus(containerId: string): Promise<void>;
  sendContainerOnce(containerId: string): Promise<string>;
  checkContainerStatus(containerId: string): Promise<{
    status: string;
    platformPostId?: string;
  }>;
}

type AdapterFactory = (accountId?: string) => Promise<PublishingAdapter>;
type Enqueue = (execution: PublishingExecutionData) => Promise<void>;

export function publishingJobId(executionId: string): string {
  return `publish-${executionId}`;
}

async function accountAdapter(accountId?: string): Promise<PublishingAdapter> {
  if (!accountId) {
    const { THREADS_USER_ID: userId, THREADS_ACCESS_TOKEN: token } = process.env;
    if (userId && token) return new ThreadsAdapter(userId, token);
    throw new Error("Assign a Threads account to this post");
  }

  const credential = await threadsService.getCredentialById(accountId);
  const token = credential?.longLivedAccessToken || credential?.accessToken;
  if (!credential?.threadsUserId || credential.status !== CredentialStatus.ACTIVE || !token) {
    throw new Error("The selected Threads account is unavailable. Check Accounts.");
  }
  return new ThreadsAdapter(credential.threadsUserId, token);
}

async function enqueueExecution(execution: PublishingExecutionData): Promise<void> {
  const id = publishingJobId(execution._id);
  const existing = await postQueue.getJob(id);
  if (existing) {
    const state = await existing.getState();
    if (state !== "failed" && state !== "completed") return;
    await existing.remove();
  }
  const delay = Math.max(0, (execution.occurrenceAt?.getTime() ?? Date.now()) - Date.now());
  await postQueue.add("publish-execution", { executionId: execution._id, postId: String(execution.postId) }, {
    jobId: id,
    delay,
    ...(execution.backoffMs && { backoff: { type: "exponential", delay: execution.backoffMs } }),
  });
}

function message(error: unknown, fallback: string): string {
  if (isAxiosError<{ error?: { message?: string } }>(error)) {
    return error.response?.data?.error?.message ?? fallback;
  }
  return error instanceof Error ? error.message : fallback;
}

// REQ-PUB-001
export class PublishingService {
  constructor(
    private readonly adapterFor: AdapterFactory = accountAdapter,
    private readonly enqueue: Enqueue = enqueueExecution,
  ) {}

  async accept(post: IPost, options: {
    accountId?: string;
    occurrenceAt?: Date;
    backoffMs?: number;
  } = {}): Promise<PublishingExecutionDocument> {
    const { occurrenceAt, backoffMs } = options;
    const accountId = options.accountId ?? post.threadsAccountId?.toString();
    const postId = String(post._id);
    const source = occurrenceAt ? "schedule" : "manual";
    const id = occurrenceAt
      ? `${postId}-${accountId ?? "legacy"}-${occurrenceAt.getTime()}`
      : `${postId}-manual-${post.updatedAt.getTime()}`;
    const execution = await PublishingExecution.findOneAndUpdate(
      { _id: id },
      { $setOnInsert: {
        _id: id, postId, accountId, occurrenceAt, revision: post.updatedAt, backoffMs, source,
        state: "QUEUED",
        snapshot: {
          content: post.content,
          mediaUrls: post.imageUrls,
          videoUrl: post.videoUrl,
          comment: post.comment,
        },
      } },
      { upsert: true, new: true },
    );
    if (execution.accountId !== accountId) {
      throw new Error("This draft already has a publishing request for another account");
    }
    if (execution.state === "QUEUED" && !execution.queuedAt) await this.tryEnqueue(execution);
    return execution;
  }

  async recoverQueue(now = new Date()): Promise<void> {
    const pending = await PublishingExecution.find({
      $or: [
        { state: "QUEUED", $or: [{ queuedAt: null }, { queuedAt: { $lte: new Date(now.getTime() - 60_000) } }] },
        { state: "RUNNING", leaseUntil: { $lte: now } },
      ],
    }).sort({ queuedAt: 1 }).limit(50);
    await Promise.all(pending.map((execution) => this.tryEnqueue(execution)));
  }

  private async tryEnqueue(execution: PublishingExecutionData): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.enqueue(execution),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Queue unavailable")), 1_500);
        }),
      ]);
      await PublishingExecution.updateOne({ _id: execution._id }, { $set: { queuedAt: new Date() } });
    } catch {
      log.warn("Publishing request saved. Queue recovery will retry.", { executionId: execution._id });
    } finally {
      clearTimeout(timer);
    }
  }

  async process(executionId: string): Promise<PublishingExecutionDocument | null> {
    const now = new Date();
    const leaseId = randomUUID();
    const execution = await PublishingExecution.findOneAndUpdate({
      _id: executionId,
      $or: [{ state: "QUEUED" }, { state: "RUNNING", leaseUntil: { $lte: now } }],
    }, {
      $set: { state: "RUNNING", leaseId, leaseUntil: new Date(now.getTime() + leaseMs) },
    }, { new: true });
    if (!execution) return null;

    let adapter: PublishingAdapter;
    try {
      adapter = await this.adapterFor(execution.accountId);
    } catch (error: unknown) {
      return this.finish(execution, execution.sendStartedAt ? "REVIEW" : "FAILED",
        message(error, "Could not use the selected Threads account"));
    }

    if (execution.sendStartedAt) return this.reconcile(execution, adapter);
    let containerId = execution.containerId;
    try {
      if (!containerId) {
        containerId = await adapter.createPostContainer(execution.snapshot);
        if (!await this.checkpoint(execution, { containerId })) return null;
      }
      await adapter.waitForContainerStatus(containerId);
    } catch (error: unknown) {
      return this.finish(execution, "FAILED", message(error, "Threads could not prepare the post"));
    }

    if (!await this.checkpoint(execution, { sendStartedAt: new Date() })) return null;
    execution.containerId = containerId;
    let platformPostId: string;
    try {
      platformPostId = await adapter.sendContainerOnce(containerId);
    } catch (error: unknown) {
      return this.reconcile(execution, adapter, message(error, "Threads did not confirm the result"));
    }
    if (!platformPostId) return this.reconcile(execution, adapter);
    return this.finish(execution, "SUCCEEDED", undefined, platformPostId);
  }

  private async reconcile(execution: PublishingExecutionDocument, adapter: PublishingAdapter, error?: string) {
    if (!execution.containerId) return this.finish(execution, "REVIEW", "Threads container ID is missing");
    try {
      const receipt = await adapter.checkContainerStatus(execution.containerId);
      if (receipt.status === "PUBLISHED" && receipt.platformPostId) {
        return this.finish(execution, "SUCCEEDED", undefined, receipt.platformPostId);
      }
      if (receipt.status === "EXPIRED" || receipt.status === "ERROR") {
        return this.finish(execution, "FAILED", error ?? "Threads reports that the container could not publish");
      }
      if (receipt.status === "PUBLISHED") {
        return this.finish(execution, "REVIEW", "Threads marked the container published. Verify the published post ID.");
      }
    } catch {
      // The publish request may have reached Threads even when both responses fail.
    }
    return this.finish(execution, "REVIEW", error ?? "Verify the post on Threads before retrying.");
  }

  private async checkpoint(execution: PublishingExecutionDocument, fields: Partial<PublishingExecutionData>) {
    const result = await PublishingExecution.updateOne(
      { _id: execution._id, leaseId: execution.leaseId, leaseUntil: { $gt: new Date() } },
      { $set: fields },
    );
    return result.modifiedCount > 0;
  }

  private finish(
    execution: PublishingExecutionDocument,
    state: PublishingState,
    error?: string,
    platformPostId?: string,
  ) {
    return PublishingExecution.findOneAndUpdate({ _id: execution._id, leaseId: execution.leaseId }, {
      $set: { state, finishedAt: new Date(), error, platformPostId },
      $unset: { leaseId: 1, leaseUntil: 1 },
    }, { new: true });
  }
}

export const publishingService = new PublishingService();
