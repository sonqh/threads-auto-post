import { Queue } from "bullmq";
import { createRedisConnection, reportQueueError } from "../config/redis.js";

const connection = createRedisConnection(false);

export const postQueue = new Queue("post-publishing", {
  connection,
  defaultJobOptions: {
    attempts: 3,
    backoff: {
      type: "exponential",
      delay: 2000,
    },
    removeOnComplete: {
      count: 100,
      age: 24 * 3600, // 24 hours
    },
    removeOnFail: {
      count: 1000,
    },
  },
});

postQueue.on("error", (error) => reportQueueError(postQueue.name, error));

export function requirePublishingQueueReady(): void {
  if (connection.status !== "ready") throw new Error("Publishing queue is temporarily unavailable");
}

export const schedulePost = async (postId: string, scheduledAt: Date) => {
  const delay = scheduledAt.getTime() - Date.now();

  if (delay < 0) {
    throw new Error("Scheduled time must be in the future");
  }

  const job = await postQueue.add(
    "publish-post",
    { postId },
    {
      delay,
      jobId: `post-${postId}-${Date.now()}`,
    }
  );

  return job.id;
};

export const cancelScheduledPost = async (jobId: string) => {
  const job = await postQueue.getJob(jobId);
  if (job) {
    await job.remove();
  }
};
