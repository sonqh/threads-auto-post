import { UnrecoverableError, Worker } from "bullmq";
import dotenvConfig from "./config/dotenv.config.js";
import { connectDatabase, disconnectDatabase } from "./config/database.js";
import { log } from "./config/logger.js";
import { createRedisConnection } from "./config/redis.js";
import { CommentStatus, Post, PostStatus } from "./models/Post.js";
import { PublishingExecution } from "./models/PublishingExecution.js";
import { CredentialStatus } from "./models/ThreadsCredential.js";
import { ThreadsAdapter } from "./adapters/ThreadsAdapter.js";
import { eventDrivenScheduler } from "./services/EventDrivenScheduler.js";
import { schedulerService } from "./services/SchedulerService.js";
import { publishingService } from "./services/PublishingService.js";
import { threadsService } from "./services/ThreadsService.js";

dotenvConfig.config();
const connection = createRedisConnection();
const useEventScheduler = process.env.USE_EVENT_DRIVEN_SCHEDULER === "true";

interface PublishingJob {
  executionId?: string;
  postId: string;
  commentOnlyRetry?: boolean;
  accountId?: string;
}

async function publishReply(postId: string, platformPostId: string, text: string, accountId?: string) {
  const maxRetries = Number(process.env.COMMENT_MAX_RETRIES ?? "3");
  const post = await Post.findOneAndUpdate({
    _id: postId, threadsPostId: platformPostId,
    commentStatus: { $in: [CommentStatus.PENDING, CommentStatus.FAILED] },
    $or: [{ commentRetryCount: null }, { commentRetryCount: { $lt: maxRetries } }],
  }, { $set: { commentStatus: CommentStatus.POSTING }, $inc: { commentRetryCount: 1 } });
  if (!post) return;

  const projection = { _id: postId, threadsPostId: platformPostId, commentStatus: CommentStatus.POSTING };
  try {
    const credential = accountId ? await threadsService.getCredentialById(accountId) : null;
    const token = credential?.longLivedAccessToken || credential?.accessToken;
    if (accountId && (!credential?.threadsUserId || credential.status !== CredentialStatus.ACTIVE || !token)) {
      throw new Error("The selected Threads account is unavailable");
    }
    const adapter = new ThreadsAdapter(credential?.threadsUserId, token);
    const result = await adapter.publishComment(platformPostId, text);
    if (!result.success) throw new Error(result.error ?? "Comment failed");
    await Post.updateOne(projection, {
      $set: { commentStatus: CommentStatus.POSTED, threadsCommentId: result.commentId },
      $unset: { commentError: 1 },
    });
  } catch (error: unknown) {
    await Post.updateOne(projection, { $set: {
      commentStatus: CommentStatus.FAILED,
      commentError: error instanceof Error ? error.message : "Comment failed",
    } });
  }
}

// REQ-PUB-001
const worker = new Worker<PublishingJob>("post-publishing", async (job) => {
  const { postId, accountId, commentOnlyRetry } = job.data;
  let { executionId } = job.data;
  if (!executionId) {
    const post = await Post.findById(postId);
    if (!post) return { skipped: true };
    if (commentOnlyRetry) {
      if (post.threadsPostId && post.comment) {
        await publishReply(postId, post.threadsPostId, post.comment, post.threadsAccountId?.toString() ?? accountId);
      }
      return;
    }
    executionId = await publishingService.acceptLegacy(post, String(job.id), job.attemptsStarted - 1, accountId);
  }
  if (!executionId) return { skipped: true };

  const result = await publishingService.process(executionId) ?? await PublishingExecution.findById(executionId);
  if (result?.state === "FAILED" || result?.state === "REVIEW") {
    throw new UnrecoverableError(result.error ?? "Publishing failed");
  }
  if (result?.platformPostId && result.snapshot.comment?.trim()) {
    await publishReply(postId, result.platformPostId, result.snapshot.comment, result.accountId);
  }
  if (result?.occurrenceAt && useEventScheduler) await eventDrivenScheduler.scheduleNextCheck();
  return { executionId, success: result?.state === "SUCCEEDED", platformPostId: result?.platformPostId };
}, {
  connection,
  autorun: false,
  concurrency: 5,
  limiter: { max: 10, duration: 60_000 },
  stalledInterval: 30_000,
  maxStalledCount: 2,
  lockDuration: 5 * 60_000,
});

const schedulerWorker = new Worker("scheduler-meta", async () => {
  await eventDrivenScheduler.processDuePosts();
}, {
  connection,
  autorun: false,
  concurrency: 1,
  limiter: { max: 10, duration: 1000 },
});

worker.on("failed", (job, error) => log.error(`Publishing job ${job?.id} failed`, error));
worker.on("error", (error) => log.error("Publishing worker error", error));
schedulerWorker.on("error", (error) => log.error("Scheduler worker error", error));

let recoveryTimer: ReturnType<typeof setInterval> | undefined;
let recovering = false;
let shuttingDown = false;

async function recover() {
  if (recovering || shuttingDown) return;
  recovering = true;
  try {
    await publishingService.recoverQueue();
    if (useEventScheduler) {
      await eventDrivenScheduler.scheduleNextCheck();
      await eventDrivenScheduler.processFailedComments();
    }
  } catch (error: unknown) {
    log.error("Publishing recovery failed", error);
  } finally {
    recovering = false;
  }
}

async function stop() {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(recoveryTimer);
  schedulerService.stop();
  await Promise.allSettled([worker.close(), schedulerWorker.close()]);
  await disconnectDatabase();
  await connection.quit();
}

async function start() {
  await connectDatabase();
  void worker.run().catch((error: unknown) => log.error("Publishing worker stopped", error));
  if (useEventScheduler) {
    await eventDrivenScheduler.initialize();
    void schedulerWorker.run().catch((error: unknown) => log.error("Scheduler worker stopped", error));
  } else {
    schedulerService.start();
  }
  void recover();
  recoveryTimer = setInterval(() => void recover(), 60_000);
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void stop().then(() => process.exit(0), () => process.exit(1));
  });
}

void start().catch((error: unknown) => {
  log.error("Failed to start publishing worker", error);
  process.exit(1);
});
