import { afterEach, describe, expect, it, vi } from "vitest";
import { createRedisConnection, reportQueueError } from "../../src/config/redis.js";
import { log } from "../../src/config/logger.js";

vi.mock("ioredis", async () => {
  const { EventEmitter } = await import("node:events");
  return { Redis: EventEmitter };
});

vi.mock("../../src/config/logger.js", () => ({
  log: { error: vi.fn(), warn: vi.fn() },
}));

describe("Redis outage logging", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("logs one outage across clients, a periodic summary and one recovery", () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const queue = createRedisConnection();
    const worker = createRedisConnection();
    const error = Object.assign(new Error("Redis connection failed"), { code: "ECONNREFUSED" });

    queue.emit("error", error);
    worker.emit("error", error);
    reportQueueError("post-publishing", error);
    expect(log.error).toHaveBeenCalledExactlyOnceWith("Redis unavailable", expect.objectContaining({ errors: 1 }));

    vi.setSystemTime(40_000);
    worker.emit("error", error);
    expect(log.error).toHaveBeenLastCalledWith("Redis unavailable", expect.objectContaining({ errors: 4 }));
    expect(log.error).toHaveBeenCalledTimes(2);

    vi.setSystemTime(46_000);
    queue.emit("ready");
    worker.emit("ready");
    expect(log.warn).toHaveBeenCalledExactlyOnceWith("Redis connection recovered", expect.objectContaining({
      durationMs: 36_000, errors: 4,
    }));

    queue.emit("error", error);
    expect(log.error).toHaveBeenCalledTimes(3);
    queue.emit("ready");
  });
});
