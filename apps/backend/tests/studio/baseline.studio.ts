import mongoose from "mongoose";
import { expect, it, vi } from "vitest";
import { requireEventSource } from "../../src/config/eventSource.js";
import { Post } from "../../src/models/Post.js";
import { PublishingService, type PublishingAdapter } from "../../src/services/PublishingService.js";

// Covers: REQ-WAKE-004, SCN-WAKE-004-1
it("rejects a writable standalone even when it responds to hello", async () => {
  await expect(requireEventSource({ command: async () => ({ isWritablePrimary: true }) }))
    .rejects.toThrow("replica set");
});

// Covers: REQ-PUSH-003, SCN-PUSH-003-1, SCN-PUSH-003-2
it("opens a fresh cursor before taking a recovery snapshot and receives overlapping writes", async () => {
  const rows = mongoose.connection.db!.collection("stream_probe");
  const { insertedId } = await rows.insertOne({ revision: 1 });
  const first = rows.watch([], { maxAwaitTimeMS: 100 });
  await first.tryNext();
  await first.close();
  await rows.updateOne({ _id: insertedId }, { $inc: { revision: 1 } });
  const next = rows.watch([], { maxAwaitTimeMS: 100 });
  try {
    await next.tryNext();
    expect(await rows.findOne({ _id: insertedId })).toMatchObject({ revision: 2 });
    await rows.updateOne({ _id: insertedId }, { $inc: { revision: 1 } });
    expect(await next.next()).toMatchObject({ updateDescription: { updatedFields: { revision: 3 } } });
  } finally {
    await next.close();
  }
});

// Covers: REQ-WAKE-004
it("runs overlapping claims against only the injected fake adapter", async () => {
  const fake: PublishingAdapter = {
    createPostContainer: async () => "test-container",
    waitForContainerStatus: async () => "FINISHED",
    checkContainerStatus: async () => ({ status: "FINISHED" }),
    sendContainerOnce: vi.fn(async () => "test-receipt"),
  };
  const service = new PublishingService(async () => fake, async () => undefined);
  const post = await Post.create({ content: "Isolated baseline", postType: "TEXT" });
  const execution = await service.accept(post);
  await Promise.all([service.process(execution._id), service.process(execution._id)]);
  expect(fake.sendContainerOnce).toHaveBeenCalledTimes(1);
  expect(await Post.findById(post._id)).toMatchObject({ threadsPostId: "test-receipt" });
});
