import { Redis } from "ioredis";
import { appConfig } from "./env.js";
import { log } from "./logger.js";

const retryLogIntervalMs = 30_000;
const redisEndpoint = { host: appConfig.redis.host, port: appConfig.redis.port };
const connectionErrorCodes = new Set([
  "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EPIPE", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH",
]);
let outage: { startedAt: number; lastLoggedAt: number; errors: number } | undefined;

function reportConnectionError(error: Error) {
  const now = Date.now();
  outage ??= { startedAt: now, lastLoggedAt: now - retryLogIntervalMs, errors: 0 };
  outage.errors++;
  if (now - outage.lastLoggedAt < retryLogIntervalMs) return;

  const code = "code" in error ? error.code : undefined;
  log.error("Redis unavailable", {
    ...redisEndpoint, code, error: error.message, errors: outage.errors,
  });
  outage.lastLoggedAt = now;
}

export function reportQueueError(queue: string, error: Error) {
  const code = "code" in error ? error.code : undefined;
  if ((typeof code === "string" && connectionErrorCodes.has(code)) ||
      error.message === "Connection is closed." || error.message === "connect ETIMEDOUT") {
    reportConnectionError(error);
    return;
  }
  log.error("Queue error", { queue, error: error.message });
}

export const createRedisConnection = (enableOfflineQueue = true): Redis => {
  const redis = new Redis({
    ...redisEndpoint,
    password: appConfig.redis.password || undefined,
    maxRetriesPerRequest: null,
    enableOfflineQueue,
  });

  redis.on("ready", () => {
    if (!outage) return;
    log.warn("Redis connection recovered", {
      ...redisEndpoint, durationMs: Date.now() - outage.startedAt, errors: outage.errors,
    });
    outage = undefined;
  });
  redis.on("error", reportConnectionError);
  redis.on("reconnecting", () => {
    if (!outage) reportConnectionError(new Error("Redis connection closed"));
  });

  return redis;
};
