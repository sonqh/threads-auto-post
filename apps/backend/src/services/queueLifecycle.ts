import { QueueEvents } from "bullmq";
import { createRedisConnection, reportQueueError } from "../config/redis.js";

const lifecycle = ["waiting", "active", "completed", "failed", "delayed", "stalled", "removed"] as const;

// REQ-PUSH-005. BullMQ owns the blocking read. The callback receives the queue state, never job data.
export function watchQueue(changed: (available: boolean, event?: typeof lifecycle[number]) => void) {
  const connection = createRedisConnection();
  const events = new QueueEvents("post-publishing", { connection });
  events.on("error", (error) => reportQueueError(events.name, error));
  for (const name of lifecycle) events.on(name, () => changed(true, name));
  connection.on("ready", () => changed(true));
  connection.on("close", () => changed(false));
  return async () => {
    connection.removeAllListeners("close");
    await events.close().catch(() => undefined);
    connection.disconnect();
  };
}
