import express from "express";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { Types } from "mongoose";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createRedisConnection } from "../../src/config/redis.js";
import { Post } from "../../src/models/Post.js";
import { PublishingExecution, type PublishingExecutionData } from "../../src/models/PublishingExecution.js";
import { ThreadsCredential } from "../../src/models/ThreadsCredential.js";
import { postQueue } from "../../src/queue/postQueue.js";
import { deskRouter } from "../../src/routes/desk.js";
import { ChangeSource } from "../../src/services/ChangeSource.js";
import { CommentPublishingService, retryLimit } from "../../src/services/CommentPublishingService.js";
import { MonitoringService } from "../../src/services/MonitoringService.js";
import { PublishingService, publishingJobId } from "../../src/services/PublishingService.js";
import { watchQueue } from "../../src/services/queueLifecycle.js";
import { WorkCoordinator, type CoordinatorOptions } from "../../src/services/WorkCoordinator.js";

const accountId = String(new Types.ObjectId());
const past = new Date(Date.now() - 60_000);
const stops: (() => Promise<unknown>)[] = [];
const sent = vi.fn(async () => "receipt");
const adapter = {
  createPostContainer: async () => "container",
  waitForContainerStatus: async () => "FINISHED" as const,
  checkContainerStatus: vi.fn(async () => ({ status: "FINISHED" })),
  sendContainerOnce: sent,
};
const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function start(options: CoordinatorOptions = {}, watch = true) {
  const coordinator = new WorkCoordinator(options);
  const source = new ChangeSource(coordinator);
  source.start();
  stops.push(async () => { await source.stop(); await coordinator.stop(); });
  if (watch) stops.push(watchQueue((available, event) => coordinator.queueChanged(available, event)));
  await vi.waitFor(() => expect(coordinator).toHaveProperty("isLive", true), 5000);
  return coordinator;
}
async function execution(id: string, fields: Partial<PublishingExecutionData> = {}, post = {}) {
  const { _id } = await Post.create({ content: id, postType: "TEXT", status: "PUBLISHING", threadsAccountId: accountId,
    publishingExecutionId: id, comment: "reply", ...post });
  await PublishingExecution.create({ _id: id, postId: _id, accountId, source: "manual", revision: past,
    snapshot: { content: id, comment: "reply" }, state: "QUEUED", ...fields });
  return _id;
}
const jobState = async (id: string) => (await postQueue.getJob(id))?.getState();

beforeAll(async () => { await Promise.all([Post.init(), PublishingExecution.init()]); });
beforeEach(async () => {
  sent.mockClear();
  await postQueue.obliterate({ force: true });
  await Promise.all([Post.deleteMany({}), PublishingExecution.deleteMany({})]);
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const stop of stops.splice(0).reverse()) await stop();
});

// Covers: REQ-WAKE-002, SCN-WAKE-002-1
it("restores each step that a crash interrupted without sending again", async () => {
  await execution("before-enqueue");
  await execution("after-send", { state: "RUNNING", leaseId: "old", leaseUntil: past, dispatchAttempt: 1,
    containerId: "original", sendStartedAt: past });
  const scheduledAt = new Date(Date.now() + 86_400_000);
  const finished = await execution("before-projection", { state: "SUCCEEDED", finishedAt: past, platformPostId: "receipt",
    dispatchAttempt: 1, commentState: "PENDING", occurrenceAt: past },
  { publishingDispatchId: "before-projection", publishingDispatchAttempt: 1, scheduledAt: past,
    scheduleConfig: { pattern: "ONCE", scheduledAt } });
  await start();
  await vi.waitFor(async () => {
    expect(await jobState(publishingJobId("before-enqueue"))).toBe("waiting");
    expect(await jobState(publishingJobId("after-send"))).toBe("waiting");
    expect(await jobState("comment-before-projection")).toBe("waiting");
  }, 5000);
  expect(await Post.findById(finished)).toMatchObject({ threadsPostId: "receipt", status: "SCHEDULED", scheduledAt });

  const service = new PublishingService(async () => adapter);
  expect(await service.process("after-send")).toMatchObject({ state: "REVIEW", accountId });
  expect(adapter.checkContainerStatus).toHaveBeenCalledWith("original");
  expect(sent).not.toHaveBeenCalled();
  expect(await PublishingExecution.countDocuments()).toBe(3);
});

// Covers: REQ-WAKE-002, SCN-WAKE-002-3
it("restores a lost job from its removal signal and from the sweep when no signal arrives", async () => {
  await execution("lost");
  const id = publishingJobId("lost");
  await start({ sweepMs: 1500 });
  await vi.waitFor(async () => expect(await jobState(id)).toBe("waiting"), 5000);
  await settle(300);
  await (await postQueue.getJob(id))!.remove();
  await vi.waitFor(async () => expect(await jobState(id)).toBe("waiting"), 1000);

  const redis = createRedisConnection();
  try {
    await redis.del(await redis.keys("bull:post-publishing:*"));
  } finally { await redis.quit(); }
  expect(await jobState(id)).toBeUndefined();
  await vi.waitFor(async () => expect(await jobState(id)).toBe("waiting"), 5000);
  const service = new PublishingService(async () => adapter);
  await Promise.all([service.process("lost"), service.process("lost")]);
  expect(sent).toHaveBeenCalledTimes(1);
});

// Covers: REQ-WAKE-002, SCN-WAKE-002-2
it("drains more than two batches of each kind of work after Redis returns", async () => {
  const each = 120;
  const rows = Array.from({ length: each }, (_, i) => i);
  const posts = rows.flatMap((i) => ["queued", "lease", "reply"].map((kind) => ({
    _id: new Types.ObjectId(), content: "x", postType: "TEXT", threadsAccountId: new Types.ObjectId(accountId),
    status: kind === "reply" ? "PUBLISHED" : "PUBLISHING", publishingExecutionId: `${kind}-${i}`,
    latestPublishedExecutionId: `${kind}-${i}`, threadsPostId: kind === "reply" ? "receipt" : undefined,
  })));
  await Post.collection.insertMany(posts);
  const part = { text: "one", platformCommentId: "sent" };
  await PublishingExecution.collection.insertMany(posts.map(({ _id, publishingExecutionId: id }) => ({
    _id: id as never, postId: _id, accountId, source: "manual", revision: past, updatedAt: past, dispatchAttempt: 1,
    snapshot: { content: "x" },
    ...(id.startsWith("queued") ? { state: "QUEUED" } : id.startsWith("lease") ? { state: "RUNNING", leaseUntil: past } : {
      state: "SUCCEEDED", platformPostId: "receipt", projectedAt: past, commentState: "FAILED", commentAttempts: 1,
      commentRetryAt: past, commentProjectedAt: past, commentParts: [part, { text: "two", containerId: "failed" }],
    }),
  })));
  let online = false;
  const calls: string[] = [];
  const enqueue = async (row: { _id: string }) => {
    if (!online) throw new Error("offline");
    calls.push(row._id);
    return !calls.slice(0, -1).includes(row._id);
  };
  const coordinator = await start({ publishing: new PublishingService(async () => adapter, enqueue),
    replies: new CommentPublishingService(undefined, enqueue) }, false);
  await settle(1000);
  expect(calls).toEqual([]);
  online = true;
  const started = Date.now();
  coordinator.queueChanged(true);
  await vi.waitFor(() => expect(new Set(calls).size).toBe(each * 3), 5000);
  expect(Date.now() - started).toBeLessThan(5000);
  expect((await PublishingExecution.findById("reply-7"))?.commentParts?.map((entry) => entry.platformCommentId))
    .toEqual(["sent", undefined]);
});

// Covers: REQ-WAKE-002
it("retries a failed enqueue while Redis stays connected, then exposes the delay", async () => {
  let failures = 2;
  const enqueue = vi.fn(async () => { if (failures-- > 0) throw new Error("rejected"); });
  const publishing = new PublishingService(async () => adapter, enqueue);
  await start({ publishing }, false);
  const post = await Post.create({ content: "x", postType: "TEXT", threadsAccountId: accountId });
  const accepted = await publishing.accept(post);
  expect(accepted.queuedAt).toBeUndefined();
  await vi.waitFor(async () => expect((await PublishingExecution.findById(accepted._id))?.queuedAt).toBeDefined(), 9000);
  expect(enqueue).toHaveBeenCalledTimes(3);

  await execution("reply-stuck", { state: "SUCCEEDED", projectedAt: past, commentState: "PENDING" });
  expect(await new MonitoringService().getPublishingAttention(new Date(Date.now() + 120_000)))
    .toEqual({ delayedEnqueue: 1, needsReview: 0 });
});

// Covers: REQ-WAKE-002, REQ-WAKE-001
it("wakes a reply at its retry time, lets one retry win and respects the ceiling", async () => {
  const base = { state: "SUCCEEDED" as const, platformPostId: "receipt", projectedAt: past, commentState: "FAILED" as const,
    commentProjectedAt: past };
  const at = new Date(Date.now() + 2500);
  await execution("due", { ...base, commentAttempts: 1, commentRetryAt: at });
  await execution("exhausted", { ...base, commentAttempts: retryLimit, commentRetryAt: past });
  const calls: { id: string; at: number }[] = [];
  const replies = new CommentPublishingService(undefined, async (row) => { calls.push({ id: row._id, at: Date.now() }); });
  const retry = vi.spyOn(replies, "retry");
  const coordinator = await start({ replies }, false);
  await vi.waitFor(() => expect(coordinator.nextWakeAt).toBe(at.getTime()));
  await vi.waitFor(() => expect(calls).toHaveLength(1), 5000);
  expect(calls[0].id).toBe("due");
  expect(calls[0].at).toBeGreaterThanOrEqual(at.getTime());
  expect(retry).toHaveBeenCalledTimes(1);
  expect(await replies.retry("due")).toBe(false);
  expect(await PublishingExecution.findById("exhausted")).toMatchObject({ commentState: "FAILED" });
});

// Covers: REQ-PUSH-005, REQ-WAKE-002
it("previews and runs a repair for one account through the existing claims", async () => {
  await ThreadsCredential.collection.insertOne({ _id: new Types.ObjectId(accountId), threadsUserId: "repair",
    userId: process.env.ADMIN_USER_ID || "admin", status: "ACTIVE" });
  await execution("mine", { queuedAt: past });
  await execution("other", { accountId: String(new Types.ObjectId()) });
  const app = express().use(express.json()).use("/api/desk", deskRouter);
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const post = async (body: unknown) => {
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/desk/repair`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      return [response.status, await response.json()];
    };
    expect((await post({ accountId }))[0]).toBe(400);
    expect((await post({ accountId: String(new Types.ObjectId()), dryRun: true }))[0]).toBe(403);
    expect(await post({ accountId, dryRun: true })).toEqual([200, { dryRun: true, counts: { "publish-queue": 1 } }]);
    expect(await postQueue.getJobCountByTypes("waiting")).toBe(0);
    expect((await post({ accountId, dryRun: false }))[0]).toBe(200);
    expect(await jobState(publishingJobId("mine"))).toBe("waiting");
    expect(await postQueue.getJobCountByTypes("waiting")).toBe(1);
  } finally { server.close(); }
});

// Covers: REQ-WAKE-002, REQ-PUSH-004
it("selects recovery work through indexes", async () => {
  await PublishingExecution.collection.insertMany(Array.from({ length: 500 }, (_, i) => ({
    _id: `done-${i}` as never, state: "SUCCEEDED", projectedAt: past, finishedAt: past, commentState: "POSTED",
    commentProjectedAt: past, updatedAt: past,
  })));
  for (const filter of [
    { state: "QUEUED", queuedAt: null }, { state: "RUNNING", leaseUntil: { $lte: new Date() } },
    { state: { $in: ["SUCCEEDED", "FAILED", "REVIEW"] }, projectedAt: null },
    { commentState: "PENDING", commentQueuedAt: null }, { commentState: "FAILED", commentRetryAt: { $lte: new Date() } },
    { commentState: { $in: ["POSTED", "FAILED", "REVIEW"] }, commentProjectedAt: null },
  ]) {
    const plan = await PublishingExecution.find(filter).limit(50).explain("executionStats") as unknown as
      { executionStats: { totalDocsExamined: number } };
    expect(plan.executionStats.totalDocsExamined, JSON.stringify(filter)).toBeLessThan(50);
  }
});
