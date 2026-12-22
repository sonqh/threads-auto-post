import { Queue } from "bullmq";
import { log } from "../config/logger.js";
import { createRedisConnection } from "../config/redis.js";
import { postQueue } from "../queue/postQueue.js";

// Redis shows this name for each worker that schedules from stored deadlines.
export const generation = "deadline-1";

// REQ-WAKE-004. The timer scheduler no longer exists. Do not ignore a request for it.
export function requireDeadlineConfig(env = process.env) {
  if (env.USE_EVENT_DRIVEN_SCHEDULER && env.USE_EVENT_DRIVEN_SCHEDULER !== "true") {
    throw new Error("The polling scheduler was removed. Delete USE_EVENT_DRIVEN_SCHEDULER from the environment, then start the worker again.");
  }
}

// REQ-WAKE-004, SCN-WAKE-004-2. An older worker schedules the same posts.
export async function requireSoleGeneration() {
  await postQueue.waitUntilReady();
  const others = (await postQueue.getWorkers()).filter((client) => !client.rawname?.endsWith(`:w:${generation}`));
  if (others.length) throw new Error("A worker from an older release is still running. Stop it, then start this worker again.");
}

// The old scheduler woke itself through this queue. Its jobs carry no post, so nothing is lost.
export async function retireLegacyWakes() {
  const connection = createRedisConnection();
  const queue = new Queue("scheduler-meta", { connection });
  try {
    const { delayed, waiting } = await queue.getJobCounts("delayed", "waiting");
    await queue.drain(true);
    await connection.del("scheduler:nextExecutionAt", "scheduler:activeJobId", "scheduler:lastCheck", "scheduler:lock");
    if (delayed + waiting) log.info("Removed old scheduler wake jobs", { count: delayed + waiting });
  } finally {
    await queue.close();
    connection.disconnect();
  }
}
