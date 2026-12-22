import { afterDeskCommit } from "./deskTransaction.js";
import { randomUUID } from "node:crypto";
import { isAxiosError } from "axios";
import { log } from "../config/logger.js";
import { CommentStatus, Post } from "../models/Post.js";
import {
  PublishingExecution, type PublishingExecutionData, type PublishingExecutionDocument,
  type ReplyPart, type ReplyState,
} from "../models/PublishingExecution.js";
import { postQueue, requirePublishingQueueReady } from "../queue/postQueue.js";
import { threadsAdapterForAccount, type PublishingAdapter } from "./PublishingService.js";
import { shutdown, sleep } from "./shutdown.js";

type CommentAdapter = Pick<PublishingAdapter, "waitForContainerStatus" | "sendContainerOnce" | "checkContainerStatus"> & {
  splitComment(text: string): string[];
  createReplyContainer(postId: string, text: string): Promise<string>;
};

const leaseMs = 15 * 60_000;
export const retryLimit = Math.max(0, Number.parseInt(process.env.COMMENT_MAX_RETRIES ?? "3", 10) || 0) + 1;

async function enqueueComment(execution: PublishingExecutionData) {
  requirePublishingQueueReady();
  const jobId = `comment-${execution._id}`;
  const previous = await postQueue.getJob(jobId);
  if (previous) {
    const state = await previous.getState();
    if (state !== "completed" && state !== "failed") return false;
    await previous.remove();
  }
  await postQueue.add("publish-comment", {
    postId: String(execution.postId),
    executionId: execution._id,
    commentOnlyRetry: true,
  }, {
    jobId, attempts: 1, removeOnComplete: { age: 3600 }, removeOnFail: { age: 86400 },
  });
  return true;
}

type SendFailure = { message: string; retryable?: boolean; review?: boolean };

function failure(error: unknown): SendFailure {
  if (isAxiosError<{ error?: { message?: string } }>(error)) {
    const status = error.response?.status;
    return {
      message: error.response?.data?.error?.message ?? "The Threads comment request failed.",
      retryable: !status || status === 429 || status >= 500,
    };
  }
  return { message: error instanceof Error ? error.message : "Could not post the comment." };
}

// REQ-PUB-002
export class CommentPublishingService {
  constructor(
    private readonly adapterFor: (id?: string) => Promise<CommentAdapter> = threadsAdapterForAccount,
    private readonly enqueue: (execution: PublishingExecutionData) => Promise<boolean | void> = enqueueComment,
    private readonly pause: (ms: number) => Promise<unknown> = (ms) => sleep(ms, shutdown.signal),
    private readonly stopping: AbortSignal = shutdown.signal,
  ) {}

  async enqueueInitial(execution: PublishingExecutionData): Promise<void> {
    if (execution.commentState === "PENDING") await this.tryQueue(execution);
  }

  async retry(executionId: string): Promise<boolean> {
    const failed = await PublishingExecution.findOne({
      _id: executionId, state: "SUCCEEDED", commentState: "FAILED",
      commentAttempts: { $lt: retryLimit },
    });
    if (!failed) return false;
    const parts = failed.commentParts?.map((part) => part.platformCommentId ? part : { text: part.text });
    const execution = await PublishingExecution.findOneAndUpdate(
      { _id: failed._id, commentState: "FAILED", commentAttempts: failed.commentAttempts },
      {
        $set: { commentState: "PENDING", commentParts: parts },
        $unset: { commentError: 1, commentQueuedAt: 1, commentRetryAt: 1, commentProjectedAt: 1 },
      },
      { new: true },
    );
    if (!execution) return false;
    await this.syncPost(execution);
    await afterDeskCommit(async () => { await this.tryQueue(execution); });
    return true;
  }

  async recover(now = new Date()): Promise<void> {
    const retries = await PublishingExecution.find({
      commentState: "FAILED", commentRetryAt: { $lte: now },
    }).sort({ commentRetryAt: 1 }).limit(20);
    await Promise.all(retries.map((execution) => this.retry(execution._id)));

    const pending = await PublishingExecution.find({
      projectedAt: { $ne: null },
      $or: [
        { commentState: "PENDING", $or: [
          { commentQueuedAt: null }, { commentQueuedAt: { $lte: new Date(now.getTime() - 60_000) } },
        ] },
        { commentState: "POSTING", commentLeaseUntil: { $lte: now } },
      ],
    }).sort({ commentQueuedAt: 1 }).limit(20);
    await Promise.all(pending.map((execution) => this.tryQueue(execution)));

    const unprojected = await PublishingExecution.find({
      commentState: { $in: ["POSTED", "FAILED", "REVIEW"] }, commentProjectedAt: null,
    }).sort({ updatedAt: 1 }).limit(50);
    await Promise.all(unprojected.map((execution) => this.syncTerminalState(execution)));
  }

  async process(executionId: string): Promise<void> {
    const now = new Date();
    const execution = await PublishingExecution.findOneAndUpdate({
      _id: executionId, state: "SUCCEEDED", platformPostId: { $ne: null }, projectedAt: { $ne: null },
      $or: [{ commentState: "PENDING" }, { commentState: "POSTING", commentLeaseUntil: { $lte: now } }],
    }, {
      $set: { commentState: "POSTING", commentLeaseId: randomUUID(), commentLeaseUntil: new Date(now.getTime() + leaseMs) },
      $inc: { commentAttempts: 1 },
    }, { new: true });
    if (!execution?.platformPostId) return;
    await this.syncPost(execution);

    let adapter: CommentAdapter;
    try {
      adapter = await this.adapterFor(execution.accountId);
    } catch (error: unknown) {
      const review = Boolean(execution.commentParts?.some((part) => part.sendStartedAt && !part.platformCommentId));
      await this.finish(execution, review ? "REVIEW" : "FAILED", failure(error));
      return;
    }
    const parts = execution.commentParts ?? adapter.splitComment(execution.snapshot.comment ?? "")
      .map((text): ReplyPart => ({ text }));
    if (!execution.commentParts && !await this.checkpoint(execution, { commentParts: parts })) return;

    for (const [index, part] of parts.entries()) {
      if (part.platformCommentId) continue;
      const prior = parts[index - 1]?.postedAt;
      if (prior) {
        const gap = prior.getTime() + 30_000 - Date.now();
        if (gap > 0) await this.pause(gap).catch(() => undefined);
      }
      if (this.stopping.aborted && !part.sendStartedAt) return this.release(execution);
      const outcome = await this.sendPart(execution, adapter, part, index);
      if (!outcome) return;
      if ("message" in outcome) {
        if (this.stopping.aborted && !part.sendStartedAt) return this.release(execution);
        await this.finish(execution, outcome.review ? "REVIEW" : "FAILED", outcome);
        return;
      }
      part.platformCommentId = outcome.platformCommentId;
      part.postedAt = new Date();
      if (!await this.checkpoint(execution, { [`commentParts.${index}`]: part })) return;
    }

    await this.finish(execution, "POSTED");
  }

  private async sendPart(
    execution: PublishingExecutionDocument, adapter: CommentAdapter, part: ReplyPart, index: number,
  ): Promise<SendFailure | { platformCommentId: string } | null> {
    if (part.sendStartedAt) return this.reconcile(part, adapter);
    const postId = execution.platformPostId;
    if (!postId) return { message: "The published Threads post ID is missing.", review: true };
    try {
      if (!part.containerId) {
        part.containerId = await adapter.createReplyContainer(postId, part.text);
        if (!await this.checkpoint(execution, { [`commentParts.${index}`]: part })) return null;
      }
      if (await adapter.waitForContainerStatus(part.containerId, 60_000) === "PUBLISHED") {
        part.sendStartedAt = new Date();
        if (!await this.checkpoint(execution, { [`commentParts.${index}`]: part })) return null;
        return this.reconcile(part, adapter, undefined, true);
      }
    } catch (error: unknown) {
      return failure(error);
    }
    if (this.stopping.aborted) return { message: "The worker is shutting down." };
    part.sendStartedAt = new Date();
    if (!await this.checkpoint(execution, { [`commentParts.${index}`]: part })) return null;

    try {
      const platformCommentId = await adapter.sendContainerOnce(part.containerId);
      if (platformCommentId) return { platformCommentId };
    } catch (error: unknown) {
      return this.reconcile(part, adapter, failure(error));
    }
    return this.reconcile(part, adapter);
  }

  private async reconcile(part: ReplyPart, adapter: CommentAdapter, error?: SendFailure, knownPublished = false) {
    if (part.containerId) {
      try {
        const receipt = await adapter.checkContainerStatus(part.containerId);
        if (receipt.status === "PUBLISHED" && receipt.platformPostId) return { platformCommentId: receipt.platformPostId };
        if (!knownPublished && (receipt.status === "ERROR" || receipt.status === "EXPIRED")) {
          return error ?? { message: "Threads reports that the comment did not publish." };
        }
      } catch {
        // The earlier send may have reached Threads.
      }
    }
    return { message: "Verify this comment on Threads before sending another reply.", review: true };
  }

  // The stopped part was not sent, so the interruption does not use up a retry.
  private async release(execution: PublishingExecutionDocument) {
    await PublishingExecution.updateOne({ _id: execution._id, commentLeaseId: execution.commentLeaseId }, {
      $set: { commentState: "PENDING" }, $inc: { commentAttempts: -1 },
      $unset: { commentLeaseId: 1, commentLeaseUntil: 1, commentQueuedAt: 1 },
    });
  }

  private async checkpoint(execution: PublishingExecutionDocument, fields: Record<string, unknown>) {
    const result = await PublishingExecution.updateOne({
      _id: execution._id, commentLeaseId: execution.commentLeaseId, commentLeaseUntil: { $gt: new Date() },
    }, {
      $set: { ...fields, commentLeaseUntil: new Date(Date.now() + leaseMs) },
    });
    return result.matchedCount > 0;
  }

  private async finish(execution: PublishingExecutionDocument, state: ReplyState, error?: SendFailure) {
    const attempt = execution.commentAttempts ?? 1;
    const autoRetry = state === "FAILED" && error?.retryable && attempt < retryLimit;
    const result = await PublishingExecution.findOneAndUpdate({
      _id: execution._id, commentLeaseId: execution.commentLeaseId,
    }, {
      $set: {
        commentState: state, commentError: error?.message,
        ...(autoRetry && { commentRetryAt: new Date(Date.now() + 60_000 * attempt) }),
      },
      $unset: { commentLeaseId: 1, commentLeaseUntil: 1, commentProjectedAt: 1 },
    }, { new: true });
    if (result) {
      await this.syncTerminalState(result);
      const fields = {
        executionId: result._id, postId: String(result.postId), accountId: result.accountId,
        state, attempt, retryAt: result.commentRetryAt,
      };
      if (state === "POSTED") log.info("Comment outcome", fields);
      else log.warn("Comment outcome", fields);
    }
  }

  async syncTerminalState(execution: PublishingExecutionData) {
    await this.syncPost(execution);
    await PublishingExecution.updateOne({
      _id: execution._id, commentState: execution.commentState, commentAttempts: execution.commentAttempts,
    }, { $set: { commentProjectedAt: new Date() } });
  }

  private async syncPost(execution: PublishingExecutionData) {
    const state = execution.commentState;
    if (!state) return;
    const lastPublished = [...(execution.commentParts ?? [])].reverse().find((part) => part.platformCommentId);
    await Post.updateOne({
      _id: execution.postId, threadsPostId: execution.platformPostId, latestPublishedExecutionId: execution._id,
    }, {
      $set: {
        commentStatus: state === "REVIEW" ? CommentStatus.FAILED : state,
        commentNeedsReview: state === "REVIEW",
        ...(execution.commentError && { commentError: execution.commentError }),
        ...(lastPublished?.platformCommentId && { threadsCommentId: lastPublished.platformCommentId }),
      },
      ...(!execution.commentError && { $unset: { commentError: 1 } }),
    });
  }

  // REQ-WAKE-002. Restore the queue job of an accepted reply. The claim in process() decides who sends.
  async tryQueue(execution: PublishingExecutionData): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    try {
      const added = await Promise.race([
        this.enqueue(execution),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Queue unavailable")), 1_500);
        }),
      ]);
      if (added !== false || !execution.commentQueuedAt) {
        await PublishingExecution.updateOne({ _id: execution._id }, { $set: { commentQueuedAt: new Date() } });
      }
      return true;
    } catch (error: unknown) {
      log.debug("Comment enqueue deferred", {
        executionId: execution._id,
        error: failure(error).message,
      });
      return false;
    } finally {
      clearTimeout(timer);
    }
  }
}

export const commentPublishingService = new CommentPublishingService();
