import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PublishingExecution } from "../../src/models/PublishingExecution.js";
import { PublishingService, type PublishingAdapter } from "../../src/services/PublishingService.js";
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
  beforeEach(async () => {
    await testSetup.clearDatabase();
    await PublishingExecution.deleteMany({});
  });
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
    await service.recoverQueue();
    expect(enqueue.mock.calls.map(([entry]) => entry._id)).toEqual([execution._id, execution._id]);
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
});
