import { UnrecoverableError, Worker } from "bullmq";
import { connectDatabase, disconnectDatabase } from "./config/database.js";
import { log, logger } from "./config/logger.js";
import { createRedisConnection, reportQueueError } from "./config/redis.js";
import { publishingLimits } from "./queue/limits.js";
import { CommentStatus, Post } from "./models/Post.js";
import { PublishingExecution } from "./models/PublishingExecution.js";
import { eventDrivenScheduler } from "./services/EventDrivenScheduler.js";
import { schedulerService } from "./services/SchedulerService.js";
import { publishingService } from "./services/PublishingService.js";
import { commentPublishingService } from "./services/CommentPublishingService.js";
import { shutdown } from "./services/shutdown.js";
import { ChangeSource } from "./services/ChangeSource.js";
import { watchQueue } from "./services/queueLifecycle.js";
import { WorkCoordinator } from "./services/WorkCoordinator.js";

logger.defaultMeta = { process: "worker" };
const connection = createRedisConnection();
// REQ-WAKE-001. "observe" logs due work beside the current scheduler. "active" replaces that scheduler.
const deadlineMode = process.env.DEADLINE_SCHEDULER ?? "off";
if (!["off", "observe", "active"].includes(deadlineMode)) throw new Error("DEADLINE_SCHEDULER must be off, observe or active");
const useEventScheduler = deadlineMode !== "active" && process.env.USE_EVENT_DRIVEN_SCHEDULER === "true";
const coordinator = new WorkCoordinator(deadlineMode === "observe"
  ? { observe: (lane, id) => log.info("Observed due work", { lane, id }) } : {});
const changes = new ChangeSource(coordinator);
const stopWatchingQueue = deadlineMode === "off"
  ? undefined : watchQueue((available, event) => coordinator.queueChanged(available, event));

interface PublishingJob {
  executionId?: string;
  postId: string;
  commentOnlyRetry?: boolean;
  accountId?: string;
}

// REQ-PUB-001
const worker = new Worker<PublishingJob>("post-publishing", async (job) => {
  const { postId, accountId, commentOnlyRetry } = job.data;
  let { executionId } = job.data;
  if (commentOnlyRetry) {
    if (executionId) {
      await commentPublishingService.process(executionId);
    } else {
      const post = await Post.findById(postId);
      if (post?.latestPublishedExecutionId) {
        await commentPublishingService.retry(post.latestPublishedExecutionId);
      } else if (post?.threadsPostId && post.commentStatus === CommentStatus.FAILED) {
        await Post.updateOne({ _id: postId, latestPublishedExecutionId: null, commentStatus: CommentStatus.FAILED }, {
          $set: { commentNeedsReview: true, commentError: "Verify the previous comment on Threads before retrying." },
        });
      }
    }
    return;
  }
  if (!executionId) {
    const post = await Post.findById(postId);
    if (!post) return { skipped: true };
    executionId = await publishingService.acceptLegacy(post, String(job.id), job.attemptsStarted - 1, accountId);
  }
  if (!executionId) return { skipped: true };

  const result = await publishingService.process(executionId) ?? await PublishingExecution.findById(executionId);
  if (result?.state === "FAILED" || result?.state === "REVIEW") {
    throw new UnrecoverableError(result.error ?? "Publishing failed");
  }
  if (result?.state === "SUCCEEDED") await commentPublishingService.enqueueInitial(result);
  if (result?.occurrenceAt && useEventScheduler) await eventDrivenScheduler.scheduleNextCheck();
  return { executionId, success: result?.state === "SUCCEEDED", platformPostId: result?.platformPostId };
}, {
  connection,
  autorun: false,
  ...publishingLimits,
});

const schedulerWorker = new Worker("scheduler-meta", async () => {
  await eventDrivenScheduler.processDuePosts();
}, {
  connection,
  autorun: false,
  concurrency: 1,
  limiter: { max: 10, duration: 1000 },
});

worker.on("failed", (job, error) => {
  // PublishingService already records a persisted failure or review outcome.
  if (error instanceof UnrecoverableError) return;
  const maxAttempts = job?.opts.attempts ?? 1;
  const attemptsMade = job?.attemptsMade ?? 1;
  const fields = {
    queue: worker.name, jobId: job?.id, postId: job?.data.postId, executionId: job?.data.executionId,
    attemptsMade, maxAttempts, error: error.message,
  };
  if (attemptsMade < maxAttempts) log.warn("Publishing job attempt failed", fields);
  else log.error("Publishing job exhausted retries", fields);
});
worker.on("error", (error) => reportQueueError(worker.name, error));
schedulerWorker.on("error", (error) => reportQueueError(schedulerWorker.name, error));

let recoveryTimer: ReturnType<typeof setInterval> | undefined;
let recovering = false;
let shuttingDown = false;

async function recover() {
  if (recovering || shuttingDown) return;
  recovering = true;
  try {
    await publishingService.recoverQueue();
    await commentPublishingService.recover();
    if (useEventScheduler) await eventDrivenScheduler.scheduleNextCheck();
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
  await stopWatchingQueue?.();
  await changes.stop();
  await coordinator.stop();
  shutdown.abort();
  await Promise.allSettled([worker.close(), schedulerWorker.close()]);
  await disconnectDatabase();
  await connection.quit();
}

async function start() {
  await connectDatabase();
  void worker.run().catch((error: unknown) => log.error("Publishing worker stopped", error));
  if (deadlineMode !== "off") changes.start();
  if (useEventScheduler) {
    await eventDrivenScheduler.initialize();
    void schedulerWorker.run().catch((error: unknown) => log.error("Scheduler worker stopped", error));
  } else if (deadlineMode !== "active") {
    schedulerService.start();
  }
  if (deadlineMode === "active") return;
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
