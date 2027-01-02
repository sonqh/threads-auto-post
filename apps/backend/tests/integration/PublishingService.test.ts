import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PublishingExecution } from "../../src/models/PublishingExecution.js";
import { PublishingService, type PublishingAdapter } from "../../src/services/PublishingService.js";
import { Post, PostStatus, SchedulePattern } from "../../src/models/Post.js";
import { PostEditConflict, PostService } from "../../src/services/PostService.js";
import { recoverLegacyPublishing } from "../../src/services/recoverLegacyPublishing.js";
import { MonitoringService } from "../../src/services/MonitoringService.js";
import { testSetup } from "./setup.js";

function fakeThreads(): PublishingAdapter {
  return {
    createPostContainer: vi.fn(async () => "container-1"),
    waitForContainerStatus: vi.fn(async () => undefined),
    sendContainerOnce: vi.fn(async () => "thread-1"),
    checkContainerStatus: vi.fn(async () => ({ status: "FINISHED" })),
  };
}

describe("durable publishing", () => {
  beforeAll(() => testSetup.setup());
  beforeEach(() => testSetup.cleanup());
  afterAll(() => testSetup.teardown());

  // Covers: REQ-PUB-001, SCN-PUB-001-1
  it("deduplicates concurrent submissions and claims only once", async () => {
    const post = await testSetup.createMockPost();
    const adapter = fakeThreads();
    const service = new PublishingService(async () => adapter, async () => undefined);

    const accepted = await Promise.all(Array.from({ length: 5 }, () => service.accept(post)));
    expect(new Set(accepted.map((entry) => entry._id)).size).toBe(1);
    expect(await PublishingExecution.countDocuments()).toBe(1);

    const executions = await Promise.all(accepted.map((entry) => service.process(entry._id)));
    expect(executions.filter(Boolean)).toHaveLength(1);
    expect(adapter.sendContainerOnce).toHaveBeenCalledExactlyOnceWith("container-1");
    expect(await PublishingExecution.findById(accepted[0]._id)).toMatchObject({
      state: "SUCCEEDED",
      platformPostId: "thread-1",
      containerId: "container-1",
    });
  });

  // Covers: REQ-PUB-001, SCN-PUB-001-2
  it("records an account failure without falling back to another adapter", async () => {
    const post = await testSetup.createMockPost();
    const service = new PublishingService(undefined, async () => undefined);
    const accountId = "507f1f77bcf86cd799439011";
    const accepted = await service.accept(post, { accountId });

    expect(await service.process(accepted._id)).toMatchObject({
      accountId,
      state: "FAILED",
      error: expect.stringContaining("selected Threads account"),
    });
  });

  // Covers: REQ-PUB-001, SCN-PUB-001-4
  it("recovers the same execution when the queue was unavailable", async () => {
    const post = await testSetup.createMockPost();
    const enqueue = vi.fn(async (execution: { _id: string }) => { void execution; });
    enqueue.mockRejectedValueOnce(new Error("Queue unavailable"));
    const service = new PublishingService(async () => fakeThreads(), enqueue);

    const execution = await service.accept(post);
    expect((await PublishingExecution.findById(execution._id))?.queuedAt).toBeUndefined();
    await service.resume((await PublishingExecution.findById(execution._id))!);
    expect(enqueue.mock.calls.map(([entry]) => entry._id)).toEqual([execution._id, execution._id]);
  });

  // Covers: REQ-PUB-001, REQ-UX-003, SCN-PUB-001-4
  it("shows overdue enqueue and review counts using MongoDB alone", async () => {
    const now = new Date();
    const posts = await Promise.all([
      testSetup.createMockPost(),
      testSetup.createMockPost({ status: PostStatus.SCHEDULED, scheduledAt: new Date(now.getTime() + 120_000) }),
      testSetup.createMockPost(),
      testSetup.createMockPost({ status: PostStatus.FAILED, publishingNeedsReview: true }),
    ]);
    const service = new PublishingService(async () => fakeThreads(), async () => { throw new Error("Redis unavailable"); });
    for (const post of posts.slice(0, 3)) {
      await service.accept(post, { occurrenceAt: post.scheduledAt });
    }
    await Post.updateOne({ _id: posts[2]._id }, { $unset: { publishingExecutionId: 1 } });

    expect(await new MonitoringService().getPublishingAttention(new Date(now.getTime() + 70_000)))
      .toEqual({ delayedEnqueue: 1, needsReview: 1 });
  });

  // Covers: REQ-PUB-001, SCN-PUB-001-3
  it("reconciles a recorded send after restart without sending it again", async () => {
    const post = await testSetup.createMockPost();
    const adapter = fakeThreads();
    adapter.checkContainerStatus = vi.fn(async () => ({ status: "PUBLISHED" }));
    const accountId = "507f1f77bcf86cd799439011";
    const adapterFor = vi.fn(async () => adapter);
    const service = new PublishingService(adapterFor, async () => undefined);
    const execution = await service.accept(post, { accountId });

    await PublishingExecution.updateOne({ _id: execution._id }, { $set: {
      state: "RUNNING", leaseUntil: new Date(0), containerId: "previous-container", sendStartedAt: new Date(),
    } });
    const recovered = await service.process(execution._id);

    expect(adapterFor).toHaveBeenCalledExactlyOnceWith(accountId);
    expect(adapter.checkContainerStatus).toHaveBeenCalledExactlyOnceWith("previous-container");
    expect(adapter.sendContainerOnce).not.toHaveBeenCalled();
    expect(recovered).toMatchObject({ state: "REVIEW" });
    expect(await service.process(execution._id)).toBeNull();
  });

  // Covers: REQ-PUB-001, SCN-PUB-001-3
  it("records the original platform ID when the lookup confirms a timed-out send", async () => {
    const post = await testSetup.createMockPost();
    const adapter = fakeThreads();
    adapter.sendContainerOnce = vi.fn(async () => { throw new Error("Connection lost"); });
    adapter.checkContainerStatus = vi.fn(async () => ({ status: "PUBLISHED", platformPostId: "confirmed-thread" }));
    const service = new PublishingService(async () => adapter, async () => undefined);

    const execution = await service.accept(post);
    expect(await service.process(execution._id)).toMatchObject({ state: "SUCCEEDED", platformPostId: "confirmed-thread" });
    expect(adapter.sendContainerOnce).toHaveBeenCalledTimes(1);
  });

  // Covers: REQ-PUB-001, SCN-PUB-001-3
  it("records an already published container for review without sending again", async () => {
    const adapter = fakeThreads();
    adapter.waitForContainerStatus = vi.fn(async () => "PUBLISHED" as const);
    adapter.checkContainerStatus = vi.fn(async () => ({ status: "ERROR" }));
    const service = new PublishingService(async () => adapter, async () => undefined);
    const post = await testSetup.createMockPost();
    const execution = await service.accept(post);

    expect(await service.process(execution._id)).toMatchObject({ state: "REVIEW" });
    expect(adapter.checkContainerStatus).toHaveBeenCalledExactlyOnceWith("container-1");
    expect(adapter.sendContainerOnce).not.toHaveBeenCalled();
    expect(await service.retry(execution._id)).toBe(false);
    expect(await Post.findById(post._id)).toMatchObject({ publishingNeedsReview: true });
  });

  // Covers: REQ-PUB-001, SCN-PUB-001-5
  it("honors a cancellation after reservation and before dispatch", async () => {
    const adapter = fakeThreads();
    const service = new PublishingService(async () => adapter, async () => undefined);
    const post = await testSetup.createMockPost({
      status: PostStatus.SCHEDULED, scheduledAt: new Date(Date.now() - 1000),
    });

    const execution = await service.accept(post, { occurrenceAt: post.scheduledAt });
    await new PostService().cancelSchedule(String(post._id));

    expect(await service.process(execution._id)).toMatchObject({ state: "CANCELLED" });
    expect(adapter.createPostContainer).not.toHaveBeenCalled();
    expect(await Post.findById(post._id)).toMatchObject({ status: PostStatus.DRAFT });
  });

  // Covers: REQ-PUB-001, SCN-PUB-001-1
  it("rejects an edit when a scheduler reserved the version the editor read", async () => {
    const service = new PublishingService(async () => fakeThreads(), async () => undefined);
    const posts = new PostService();
    const post = await testSetup.createMockPost({
      status: PostStatus.SCHEDULED, scheduledAt: new Date(Date.now() - 1000),
    });
    const postId = String(post._id);
    const execution = await service.accept(post, { occurrenceAt: post.scheduledAt });
    vi.spyOn(posts, "getPost").mockResolvedValueOnce(post);

    await expect(posts.updatePost(postId, { content: "Concurrent edit" })).rejects.toBeInstanceOf(PostEditConflict);
    await expect(posts.updatePost(postId, { content: "New edit" })).rejects.toBeInstanceOf(PostEditConflict);
    expect((await Post.findById(postId))?.content).toBe(execution.snapshot.content);
  });

  // Covers: REQ-PUB-001, SCN-PUB-001-1
  it("does not project a terminal result over a different dispatch attempt", async () => {
    const service = new PublishingService(async () => fakeThreads(), async () => undefined);
    const post = await testSetup.createMockPost();
    const execution = await service.accept(post);
    await Post.updateOne({ _id: post._id }, {
      $set: { publishingDispatchId: execution._id, publishingDispatchAttempt: 2 },
    });
    await PublishingExecution.updateOne({ _id: execution._id }, {
      $set: { state: "FAILED", finishedAt: new Date(), dispatchAttempt: 1 },
    });

    await service.project((await PublishingExecution.findById(execution._id))!);
    expect(await Post.findById(post._id)).toMatchObject({
      status: PostStatus.PUBLISHING, publishingDispatchAttempt: 2,
    });
  });

  // Covers: REQ-PUB-001, SCN-PUB-001-3
  it("keeps a legacy post without a receipt in review and blocks automatic retry", async () => {
    const ambiguous = await testSetup.createMockPost({ status: PostStatus.PUBLISHING });
    const confirmed = await testSetup.createMockPost({ status: PostStatus.PUBLISHING, threadsPostId: "confirmed-post" });
    expect(await recoverLegacyPublishing(ambiguous)).toMatchObject({
      status: PostStatus.FAILED, publishingNeedsReview: true,
    });
    expect(await new PostService().retryFailedPost(String(ambiguous._id))).toBe("conflict");
    expect(await recoverLegacyPublishing(confirmed)).toMatchObject({
      status: PostStatus.PUBLISHED, threadsPostId: "confirmed-post",
    });
  });

  // Covers: REQ-PUB-001, SCN-PUB-001-1
  it("converges when two workers see the same occurrence", async () => {
    const post = await testSetup.createMockPost({
      status: PostStatus.SCHEDULED, scheduledAt: new Date(Date.now() - 1000),
    });
    const options = { occurrenceAt: post.scheduledAt };
    await Promise.all([1, 2].map(async () =>
      new PublishingService(async () => fakeThreads(), async () => undefined).accept((await Post.findById(post._id))!, options)));

    expect(await PublishingExecution.countDocuments({ postId: post._id })).toBe(1);
    expect((await Post.findById(post._id))?.publishingExecutionId).toBeDefined();
  });

  // Covers: REQ-PUB-001
  it("keeps a recurring schedule after success and reserves a new identity for the next date", async () => {
    const service = new PublishingService(async () => fakeThreads(), async () => undefined);
    const occurrenceAt = new Date("2030-01-17T02:00:00Z");
    const post = await testSetup.createMockPost({
      status: PostStatus.SCHEDULED,
      scheduledAt: occurrenceAt,
      scheduleConfig: {
        pattern: SchedulePattern.DATE_RANGE,
        scheduledAt: occurrenceAt,
        time: "09:00",
        timeZone: "Asia/Ho_Chi_Minh",
        endDate: new Date("2030-01-20T16:59:59Z"),
      },
    });
    const first = await service.accept(post, { occurrenceAt });
    await service.process(first._id);
    const next = await new PostService().getPost(String(post._id));

    expect(next.status).toBe(PostStatus.SCHEDULED);
    expect(next.scheduledAt?.toISOString()).toBe("2030-01-18T02:00:00.000Z");
    expect(next.threadsPostId).toBe("thread-1");
    const second = await service.accept(next, { occurrenceAt: next.scheduledAt });
    expect(second._id).not.toBe(first._id);
  });

  // Covers: REQ-PUB-001
  it("adopts a legacy job that was queued and leaves an ambiguous legacy job in review", async () => {
    const service = new PublishingService(async () => fakeThreads(), async () => undefined);
    const post = await testSetup.createMockPost({
      status: PostStatus.PUBLISHING,
      scheduledAt: new Date(Date.now() - 60_000),
      jobId: "scheduled-old",
      publishingProgress: { status: "publishing", currentStep: "Queued for publishing..." },
    });

    const accepted = await service.acceptLegacy(post, "scheduled-old", 0);
    expect(accepted).toBeDefined();
    const ambiguous = await testSetup.createMockPost({
      status: PostStatus.PUBLISHING,
      scheduledAt: new Date(Date.now() - 60_000),
      jobId: "scheduled-stalled",
      publishingProgress: { status: "publishing", currentStep: "Publishing..." },
    });
    expect(await service.acceptLegacy(ambiguous, "scheduled-stalled", 1)).toBeUndefined();
    expect(await Post.findById(ambiguous._id)).toMatchObject({ publishingNeedsReview: true });
  });
});
