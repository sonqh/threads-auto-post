import { UnrecoverableError, Worker } from "bullmq";
import dotenvConfig from "./config/dotenv.config.js";
import { connectDatabase, disconnectDatabase } from "./config/database.js";
import { log } from "./config/logger.js";
import { createRedisConnection } from "./config/redis.js";
import { CommentStatus, Post } from "./models/Post.js";
import { PublishingExecution } from "./models/PublishingExecution.js";
import { eventDrivenScheduler } from "./services/EventDrivenScheduler.js";
import { schedulerService } from "./services/SchedulerService.js";
import { publishingService } from "./services/PublishingService.js";
import { commentPublishingService } from "./services/CommentPublishingService.js";

dotenvConfig.config();
const connection = createRedisConnection();
const useEventScheduler = process.env.USE_EVENT_DRIVEN_SCHEDULER === "true";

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
