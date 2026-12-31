import { UnrecoverableError, Worker, type Job } from "bullmq";
import mongoose from "mongoose";
import { connectDatabase, disconnectDatabase } from "./config/database.js";
import { requireEventSource } from "./config/eventSource.js";
import { log, logger } from "./config/logger.js";
import { createRedisConnection, reportQueueError } from "./config/redis.js";
import { publishingLimits } from "./queue/limits.js";
import { CommentStatus, Post } from "./models/Post.js";
import { PublishingExecution } from "./models/PublishingExecution.js";
import { publishingService } from "./services/PublishingService.js";
import { commentPublishingService } from "./services/CommentPublishingService.js";
import { shutdown, sleep } from "./services/shutdown.js";
import { secureStoredCredentials } from "./services/credentialStore.js";
import { ChangeSource } from "./services/ChangeSource.js";
import { watchQueue } from "./services/queueLifecycle.js";
import { WorkCoordinator } from "./services/WorkCoordinator.js";
import { generation, requireDeadlineConfig, requireSoleGeneration, retireLegacyWakes } from "./services/generation.js";
import { serveReadiness } from "./services/readiness.js";

logger.defaultMeta = { process: "worker" };
requireDeadlineConfig();
const connection = createRedisConnection();
// REQ-WAKE-001. The coordinator is the only scheduler.
const coordinator = new WorkCoordinator();
const changes = new ChangeSource(coordinator);
const stopWatchingQueue = watchQueue((available, event) => coordinator.queueChanged(available, event));
const readiness = serveReadiness(Number(process.env.WORKER_HEALTH_PORT) || 3003, () => ({
  database: mongoose.connection.readyState === mongoose.ConnectionStates.connected, ...coordinator.health,
}));

interface PublishingJob {
  executionId?: string;
  postId: string;
  commentOnlyRetry?: boolean;
  accountId?: string;
}

// The jobs that run now. BullMQ also counts a job that waits for Redis to accept its result.
const active = new Set<Promise<unknown>>();

// REQ-PUB-001
const worker = new Worker<PublishingJob>("post-publishing", (job) => {
  const run = publish(job);
  active.add(run);
  return run.finally(() => active.delete(run));
}, {
  connection,
  name: generation,
  autorun: false,
  ...publishingLimits,
});

async function publish(job: Job<PublishingJob>) {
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
  return { executionId, success: result?.state === "SUCCEEDED", platformPostId: result?.platformPostId };
}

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

let shuttingDown = false;

// PM2 kills the worker after 50 seconds.
const stopLimitMs = 45_000;
const closeLimitMs = 5000;

async function stop() {
  shuttingDown = true;
  readiness.close();
  await stopWatchingQueue();
  await changes.stop();
  await coordinator.stop();
  shutdown.abort();
  await worker.close();
  await disconnectDatabase();
  await connection.quit();
}

// REQ-WAKE-002. Closing a connection can wait forever for a dependency that is gone.
// An active send still gets time to save its result. The next worker recovers everything else from MongoDB.
async function abandon() {
  do {
    await Promise.allSettled(active);
    await sleep(closeLimitMs);
  } while (active.size);
}

// REQ-WAKE-004. Nothing is scheduled or sent before every check passes.
async function start() {
  await connectDatabase();
  await requireEventSource(mongoose.connection.db!);
  await requireSoleGeneration();
  await secureStoredCredentials();
  if (shuttingDown) return;
  changes.start();
  void worker.run().catch((error: unknown) => log.error("Publishing worker stopped", error));
  log.info("Worker started", { generation });
  await retireLegacyWakes();
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    if (shuttingDown) return;
    void Promise.race([stop().then(() => true), abandon(), sleep(stopLimitMs)]).then((closed) => {
      if (!closed) log.warn("Worker stopped before its connections closed", { activeJobs: active.size });
      process.exit(closed ? 0 : 1);
    }, () => process.exit(1));
  });
}

void start().catch((error: unknown) => {
  log.error("Worker not ready", { error: error instanceof Error ? error.message : "Unknown error" });
  process.exit(1);
});
