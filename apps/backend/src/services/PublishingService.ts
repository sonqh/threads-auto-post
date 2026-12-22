import { afterDeskCommit } from "./deskTransaction.js";
import { randomUUID } from "node:crypto";
import { isAxiosError } from "axios";
import { ThreadsAdapter } from "../adapters/ThreadsAdapter.js";
import { log } from "../config/logger.js";
import { CommentStatus, Post, PostStatus, type IPost } from "../models/Post.js";
import {
  PublishingExecution, type PublishingExecutionData,
  type PublishingExecutionDocument, type PublishingState,
} from "../models/PublishingExecution.js";
import { CredentialStatus } from "../models/ThreadsCredential.js";
import { postQueue, requirePublishingQueueReady } from "../queue/postQueue.js";
import { threadsService } from "./ThreadsService.js";
import { nextScheduledOccurrence } from "./scheduleOccurrences.js";
import { recoverLegacyPublishing } from "./recoverLegacyPublishing.js";
import { shutdown } from "./shutdown.js";

const leaseMs = 15 * 60_000;

export interface PublishingAdapter {
  createPostContainer(snapshot: PublishingExecutionData["snapshot"]): Promise<string>;
  waitForContainerStatus(containerId: string, timeoutMs?: number): Promise<"PUBLISHED" | "FINISHED" | void>;
  sendContainerOnce(containerId: string): Promise<string>;
  checkContainerStatus(containerId: string): Promise<{
    status: string;
    platformPostId?: string;
  }>;
}

type AdapterFactory = (accountId?: string) => Promise<PublishingAdapter>;
// False means that a live job already exists for the execution.
type Enqueue = (execution: PublishingExecutionData) => Promise<boolean | void>;
type FailureReason = "account_unavailable" | "container_preparation_failed" | "container_rejected"
  | "container_id_missing" | "published_id_missing" | "send_unconfirmed";

export function publishingJobId(executionId: string): string {
  return `publish-${executionId}`;
}

export async function threadsAdapterForAccount(accountId?: string): Promise<ThreadsAdapter> {
  if (!accountId) {
    const { THREADS_USER_ID: userId, THREADS_ACCESS_TOKEN: token } = process.env;
    if (userId && token) return new ThreadsAdapter(userId, token, shutdown.signal);
    throw new Error("Assign a Threads account to this post");
  }

  const credential = await threadsService.getCredentialById(accountId);
  const token = credential?.longLivedAccessToken || credential?.accessToken;
  if (!credential?.threadsUserId || credential.status !== CredentialStatus.ACTIVE || !token) {
    throw new Error("The selected Threads account is unavailable. Check Accounts.");
  }
  return new ThreadsAdapter(credential.threadsUserId, token, shutdown.signal);
}

async function enqueueExecution(execution: PublishingExecutionData): Promise<boolean> {
  requirePublishingQueueReady();
  const id = publishingJobId(execution._id);
  const existing = await postQueue.getJob(id);
  if (existing) {
    const state = await existing.getState();
    if (state !== "failed" && state !== "completed") return false;
    await existing.remove();
  }
  const delay = Math.max(0, (execution.occurrenceAt?.getTime() ?? Date.now()) - Date.now());
  await postQueue.add("publish-execution", { executionId: execution._id, postId: String(execution.postId) }, {
    jobId: id,
    delay,
    ...(execution.backoffMs && { backoff: { type: "exponential", delay: execution.backoffMs } }),
  });
  return true;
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
    private readonly adapterFor: AdapterFactory = threadsAdapterForAccount,
    private readonly enqueue: Enqueue = enqueueExecution,
    private readonly stopping: AbortSignal = shutdown.signal,
  ) {}

  async accept(post: IPost, options: {
    accountId?: string;
    occurrenceAt?: Date;
    backoffMs?: number;
    legacy?: boolean;
  } = {}): Promise<PublishingExecutionDocument> {
    const { occurrenceAt, backoffMs, legacy } = options;
    const accountId = options.accountId ?? post.threadsAccountId?.toString();
    const postId = String(post._id);
    const source = occurrenceAt ? "schedule" : "manual";
    const id = post.publishingExecutionId ?? (occurrenceAt
      ? `${postId}-${accountId ?? "legacy"}-${occurrenceAt.getTime()}-${post.updatedAt.getTime()}`
      : `${postId}-manual-${post.updatedAt.getTime()}`);
    const execution = await PublishingExecution.findOneAndUpdate(
      { _id: id },
      { $setOnInsert: {
        _id: id, postId, accountId, occurrenceAt, revision: post.updatedAt, backoffMs, legacy, source,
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
    if (execution.state === "QUEUED" && !execution.queuedAt) {
      if (!await this.reservePost(execution)) throw new Error("The post changed before it could be queued");
      if (!legacy) await afterDeskCommit(async () => { await this.tryEnqueue(execution); });
    }
    return execution;
  }

  private async reservePost(execution: PublishingExecutionData): Promise<boolean> {
    const result = await Post.updateOne({
      _id: execution.postId,
      publishingExecutionId: null,
      updatedAt: execution.revision,
      status: execution.source === "manual" ? PostStatus.DRAFT
        : execution.legacy ? { $in: [PostStatus.SCHEDULED, PostStatus.PUBLISHING] } : PostStatus.SCHEDULED,
      ...(execution.occurrenceAt && { scheduledAt: execution.occurrenceAt }),
    }, {
      $set: {
        publishingExecutionId: execution._id,
        jobId: publishingJobId(execution._id),
        publishingProgress: { status: "pending", currentStep: "Queued for publishing" },
        ...(execution.source === "manual" && { status: PostStatus.PUBLISHING }),
        ...(execution.accountId && { threadsAccountId: execution.accountId }),
      },
    });
    if (!result.modifiedCount && execution.state === "QUEUED" && !execution.finishedAt) {
      const retry = await Post.updateOne({
        _id: execution.postId, publishingExecutionId: execution._id,
        status: PostStatus.FAILED, publishingNeedsReview: { $ne: true },
      }, {
        $set: { status: PostStatus.PUBLISHING, publishingProgress: { status: "pending", currentStep: "Queued to retry" } },
        $unset: { error: 1 },
      });
      if (retry.modifiedCount) return true;
    }
    return result.modifiedCount > 0 || Boolean(await Post.exists({
      _id: execution.postId, publishingExecutionId: execution._id,
      status: { $in: [PostStatus.SCHEDULED, PostStatus.PUBLISHING] },
    }));
  }

  async retry(executionId: string): Promise<boolean> {
    const execution = await PublishingExecution.findOneAndUpdate({
      _id: executionId, state: "FAILED", platformPostId: null,
    }, {
      $set: { state: "QUEUED" },
      $unset: { error: 1, sendStartedAt: 1, containerId: 1, queuedAt: 1, finishedAt: 1, projectedAt: 1 },
    }, { new: true });
    if (!execution) return false;
    const post = await Post.updateOne({
      _id: execution.postId, publishingExecutionId: execution._id, status: PostStatus.FAILED,
    }, {
      $set: { status: PostStatus.PUBLISHING, publishingProgress: {
        status: "pending", currentStep: "Queued to retry",
      } },
      $unset: { error: 1 },
    });
    if (!post.modifiedCount && !await Post.exists({
      _id: execution.postId, publishingExecutionId: execution._id, status: PostStatus.PUBLISHING,
    })) {
      await PublishingExecution.updateOne({ _id: executionId, state: "QUEUED" }, {
        $set: { state: "FAILED", finishedAt: new Date() },
      });
      return false;
    }
    await afterDeskCommit(async () => { await this.tryEnqueue(execution); });
    return true;
  }

  async acceptLegacy(post: IPost, jobId: string, attemptsMade: number, accountId?: string) {
    if (post.publishingExecutionId) return post.publishingExecutionId;
    if (!post.scheduledAt || post.threadsPostId ||
        (accountId && post.threadsAccountId && post.threadsAccountId.toString() !== accountId)) return undefined;
    if (post.status === PostStatus.SCHEDULED && post.scheduledAt > new Date()) return undefined;
    const queued = post.status === PostStatus.PUBLISHING && post.jobId === jobId &&
      post.publishingProgress?.currentStep?.startsWith("Queued for publishing") && !attemptsMade;

    if (post.status === PostStatus.PUBLISHING && !queued) {
      await recoverLegacyPublishing(post);
      return undefined;
    }
    if (post.status !== PostStatus.SCHEDULED && !queued) return undefined;
    if (post.jobId && post.jobId !== jobId) return undefined;
    return (await this.accept(post, {
      occurrenceAt: post.scheduledAt, accountId, legacy: true,
    }))._id;
  }

  async recoverQueue(now = new Date()): Promise<void> {
    const pending = await PublishingExecution.find({
      $or: [
        { state: "QUEUED", $or: [{ queuedAt: null }, { queuedAt: { $lte: new Date(now.getTime() - 60_000) } }] },
        { state: "RUNNING", leaseUntil: { $lte: now } },
      ],
    }).sort({ queuedAt: 1 }).limit(50);
    await Promise.all(pending.map((execution) => this.resume(execution)));
    const unprojected = await PublishingExecution.find({
      state: { $in: ["SUCCEEDED", "FAILED", "REVIEW"] }, projectedAt: null,
    }).sort({ finishedAt: 1 }).limit(50);
    await Promise.all(unprojected.map((execution) => this.project(execution)));
  }

  // REQ-WAKE-002. Restore the queue job of an accepted execution. The claim in process() decides who sends.
  async resume(execution: PublishingExecutionData): Promise<boolean> {
    if (await this.reservePost(execution)) return this.tryEnqueue(execution);
    await PublishingExecution.updateOne(
      { _id: execution._id, state: execution.state, leaseId: execution.leaseId ?? null },
      { $set: { state: "CANCELLED", finishedAt: new Date() }, $unset: { leaseId: 1, leaseUntil: 1 } },
    );
    return true;
  }

  private async tryEnqueue(execution: PublishingExecutionData): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    try {
      const added = await Promise.race([
        this.enqueue(execution),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Queue unavailable")), 1_500);
        }),
      ]);
      if (added !== false || !execution.queuedAt) {
        await PublishingExecution.updateOne({ _id: execution._id }, { $set: { queuedAt: new Date() } });
      }
      return true;
    } catch (error: unknown) {
      log.debug("Publishing enqueue deferred", {
        executionId: execution._id,
        error: message(error, "Could not enqueue publishing job"),
      });
      return false;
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
      $inc: { dispatchAttempt: 1 },
    }, { new: true });
    if (!execution) return null;

    // The schedule and cancellation paths use the same post document for this claim.
    const claimed = await Post.updateOne({
      _id: execution.postId,
      publishingExecutionId: execution._id,
      publishingDispatchId: { $in: [null, execution._id] },
      $or: [
        { publishingDispatchAttempt: null },
        { publishingDispatchAttempt: { $lte: execution.dispatchAttempt } },
      ],
      status: { $in: [PostStatus.SCHEDULED, PostStatus.PUBLISHING] },
      ...(execution.occurrenceAt && { scheduledAt: execution.occurrenceAt }),
    }, {
      $set: {
        publishingDispatchId: execution._id, status: PostStatus.PUBLISHING,
        publishingDispatchAttempt: execution.dispatchAttempt,
        publishingProgress: { status: "publishing", startedAt: now, currentStep: "Publishing to Threads" },
      },
    });
    if (!claimed.matchedCount) return this.finish(execution, "CANCELLED");

    let adapter: PublishingAdapter;
    try {
      adapter = await this.adapterFor(execution.accountId);
    } catch (error: unknown) {
      return this.finish(execution, execution.sendStartedAt ? "REVIEW" : "FAILED",
        message(error, "Could not use the selected Threads account"), undefined, "account_unavailable");
    }

    if (execution.sendStartedAt) return this.reconcile(execution, adapter);
    let containerId = execution.containerId;
    try {
      if (!containerId) {
        containerId = await adapter.createPostContainer(execution.snapshot);
        if (!await this.checkpoint(execution, { containerId })) return null;
      }
      if (await adapter.waitForContainerStatus(containerId) === "PUBLISHED") {
        execution.containerId = containerId;
        // Persist the observed send before reconciliation so a restarted worker also reconciles.
        if (!await this.checkpoint(execution, { sendStartedAt: new Date() })) return null;
        return this.reconcile(execution, adapter, undefined, true);
      }
    } catch (error: unknown) {
      if (this.stopping.aborted) return this.release(execution);
      return this.finish(execution, "FAILED", message(error, "Threads could not prepare the post"),
        undefined, "container_preparation_failed");
    }

    if (this.stopping.aborted) return this.release(execution);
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

  private async reconcile(
    execution: PublishingExecutionDocument, adapter: PublishingAdapter, error?: string, knownPublished = false,
  ) {
    if (!execution.containerId) {
      return this.finish(execution, "REVIEW", "Threads container ID is missing", undefined, "container_id_missing");
    }
    try {
      const receipt = await adapter.checkContainerStatus(execution.containerId);
      if (receipt.status === "PUBLISHED" && receipt.platformPostId) {
        return this.finish(execution, "SUCCEEDED", undefined, receipt.platformPostId);
      }
      if (!knownPublished && (receipt.status === "EXPIRED" || receipt.status === "ERROR")) {
        return this.finish(execution, "FAILED", error ?? "Threads reports that the container could not publish",
          undefined, "container_rejected");
      }
      knownPublished ||= receipt.status === "PUBLISHED";
    } catch {
      // The publish request may have reached Threads even when both responses fail.
    }
    return knownPublished
      ? this.finish(execution, "REVIEW", "Threads marked the container published. Verify the published post ID.",
        undefined, "published_id_missing")
      : this.finish(execution, "REVIEW", error ?? "Verify the post on Threads before retrying.",
        undefined, "send_unconfirmed");
  }

  // Nothing was sent, so the next worker continues with the same container.
  private async release(execution: PublishingExecutionDocument) {
    await PublishingExecution.updateOne({ _id: execution._id, leaseId: execution.leaseId, sendStartedAt: null }, {
      $set: { state: "QUEUED" }, $unset: { leaseId: 1, leaseUntil: 1, queuedAt: 1 },
    });
    return null;
  }

  private async checkpoint(execution: PublishingExecutionDocument, fields: Partial<PublishingExecutionData>) {
    const result = await PublishingExecution.updateOne(
      { _id: execution._id, leaseId: execution.leaseId, leaseUntil: { $gt: new Date() } },
      { $set: fields },
    );
    return result.modifiedCount > 0;
  }

  private async finish(
    execution: PublishingExecutionDocument,
    state: PublishingState,
    error?: string,
    platformPostId?: string,
    reason?: FailureReason,
  ) {
    const finished = await PublishingExecution.findOneAndUpdate({ _id: execution._id, leaseId: execution.leaseId }, {
      $set: {
        state, finishedAt: new Date(), error, platformPostId,
        ...(state === "SUCCEEDED" && execution.snapshot.comment?.trim() && { commentState: "PENDING" }),
      },
      $unset: { leaseId: 1, leaseUntil: 1 },
    }, { new: true });
    if (finished) {
      if (state !== "CANCELLED") await this.project(finished);
      const fields = {
        executionId: finished._id, postId: String(finished.postId), accountId: finished.accountId,
        state, reason, dispatchAttempt: finished.dispatchAttempt, platformPostId, containerId: finished.containerId,
      };
      if (state === "FAILED" || state === "REVIEW") log.warn("Publishing outcome", fields);
      else log.info("Publishing outcome", fields);
    }
    return finished;
  }

  async project(execution: PublishingExecutionData): Promise<void> {
    const selector = {
      _id: execution.postId,
      publishingDispatchId: execution._id,
      publishingDispatchAttempt: execution.dispatchAttempt || null,
    };
    const post = await Post.findOne(selector);
    if (post) {
      const success = execution.state === "SUCCEEDED";
      const next = success && execution.occurrenceAt && post.scheduleConfig?.pattern
        ? nextScheduledOccurrence(post.scheduleConfig, new Date(Math.max(
          execution.occurrenceAt.getTime(), execution.finishedAt?.getTime() ?? Date.now(),
        )))
        : undefined;
      await Post.updateOne(selector, {
        $set: {
          status: next ? PostStatus.SCHEDULED : success ? PostStatus.PUBLISHED : PostStatus.FAILED,
          publishingNeedsReview: execution.state === "REVIEW",
          publishingProgress: {
            status: success ? "published" : "failed", completedAt: execution.finishedAt,
            currentStep: execution.state === "REVIEW" ? "Verify result on Threads" : success ? "Published" : "Publishing failed",
            error: execution.error,
          },
          ...(success ? {
            threadsPostId: execution.platformPostId, publishedAt: execution.finishedAt,
            latestPublishedExecutionId: execution._id,
            commentStatus: execution.snapshot.comment?.trim() ? CommentStatus.PENDING : CommentStatus.NONE,
          } : { error: execution.error }),
          ...(next && { scheduledAt: next }),
        },
        $unset: {
          publishingDispatchId: 1,
          publishingDispatchAttempt: 1,
          ...(next && { publishingExecutionId: 1, jobId: 1 }),
          ...(success && { error: 1, commentError: 1, commentNeedsReview: 1, threadsCommentId: 1, commentRetryCount: 1 }),
        },
      });
    }
    await PublishingExecution.updateOne({
      _id: execution._id, state: execution.state, finishedAt: execution.finishedAt,
    }, {
      $set: { projectedAt: new Date() },
    });
  }
}

export const publishingService = new PublishingService();
