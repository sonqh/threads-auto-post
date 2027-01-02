import { Types } from "mongoose";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { Post } from "../../src/models/Post.js";
import { ThreadsCredential } from "../../src/models/ThreadsCredential.js";
import { PublishingExecution } from "../../src/models/PublishingExecution.js";
import { postQueue } from "../../src/queue/postQueue.js";
import { deskCommand } from "../../src/services/DeskCommand.js";
import { retryLimit } from "../../src/services/CommentPublishingService.js";

const userId = "command-user";
const accountId = new Types.ObjectId().toString();
const other = new Types.ObjectId().toString();
const input = { accountId, action: "publish", revision: 0 };
const draft = { content: "ready", postType: "TEXT", threadsAccountId: accountId };
beforeAll(async () => {
  await PublishingExecution.init();
  await ThreadsCredential.collection.insertMany([accountId, other].map(id => ({
    _id: new Types.ObjectId(id), userId, threadsUserId: id, status: "ACTIVE",
  })));
});
afterEach(() => { vi.restoreAllMocks(); });

// Covers: REQ-DESK-002, SCN-DESK-002-1, REQ-DESK-003, SCN-DESK-003-1
it("accepts one request across tabs and preserves intent when enqueue fails", async () => {
  const post = await Post.create(draft);
  const id = String(post._id);
  const add = vi.spyOn(postQueue, "add").mockRejectedValue(new Error("offline"));
  const results = await Promise.allSettled([deskCommand(userId, id, input), deskCommand(userId, id, input)]);
  expect(results).toEqual(expect.arrayContaining([
    expect.objectContaining({ status: "fulfilled", value: expect.objectContaining({ accepted: true }) }),
    expect.objectContaining({ status: "rejected", reason: expect.objectContaining({ status: 409 }) }),
  ]));
  const executions = await PublishingExecution.find({ postId: post._id });
  expect(executions).toHaveLength(1);
  expect(executions[0]).toMatchObject({ accountId, state: "QUEUED" });
  expect(executions[0].queuedAt).toBeUndefined();
  expect(add).toHaveBeenCalledTimes(1);
  expect(await Post.findById(id)).toMatchObject({ revision: 1, status: "PUBLISHING" });
  await expect(deskCommand(userId, id, input)).rejects.toMatchObject({ status: 409 });
});

// Covers: REQ-DESK-002, SCN-DESK-002-1
it("binds edits to account and revision including classic writers", async () => {
  const post = await Post.create(draft);
  const id = String(post._id);
  const edit = { ...input, action: "edit", fields: { content: "new" } };
  await expect(deskCommand(userId, id, { ...edit, accountId: "" })).rejects.toMatchObject({ status: 400 });
  await expect(deskCommand(userId, id, { ...edit, accountId: other })).rejects.toMatchObject({ status: 409 });
  await expect(deskCommand(userId, id, edit)).resolves.toMatchObject({ revision: 1, content: "new" });
  await Post.updateMany({ _id: id }, { $set: { content: "classic" } });
  await expect(deskCommand(userId, id, { ...edit, revision: 1 })).rejects.toMatchObject({ status: 409 });
  expect(await Post.findById(id)).toMatchObject({ revision: 2, content: "classic" });
});

// Covers: REQ-DESK-002, SCN-DESK-002-2, REQ-DESK-003, SCN-DESK-003-2
it("retries only eligible replies on their own recurring execution", async () => {
  const scheduledAt = new Date(Date.now() + 86400000);
  const executionId = "previous-occurrence";
  const post = await Post.create({ ...draft, scheduledAt, status: "SCHEDULED", threadsPostId: "published",
    latestPublishedExecutionId: executionId, commentStatus: "FAILED" });
  const id = String(post._id);
  const reply = { ...input, action: "reply", executionId };
  await PublishingExecution.create({ _id: executionId, postId: id, accountId, source: "schedule",
    revision: new Date(), snapshot: draft, state: "SUCCEEDED", platformPostId: "published",
    projectedAt: new Date(), commentState: "FAILED", commentAttempts: retryLimit,
    commentParts: [{ text: "one", platformCommentId: "sent" }, { text: "two" }] });
  await expect(deskCommand(userId, id, reply)).rejects.toMatchObject({ status: 409 });
  await PublishingExecution.updateOne({ _id: executionId }, { commentAttempts: 1 });
  await expect(deskCommand(userId, id, { ...reply, executionId: "another" })).rejects.toMatchObject({ status: 409 });
  await expect(deskCommand(userId, id, reply)).resolves.toMatchObject({ accepted: true, executionId });
  expect(await Post.findById(id)).toMatchObject({ status: "SCHEDULED", scheduledAt, threadsPostId: "published",
    commentStatus: "PENDING", revision: 1 });
  expect(await PublishingExecution.findById(executionId)).toMatchObject({ accountId, state: "SUCCEEDED",
    commentParts: [{ text: "one", platformCommentId: "sent" }, { text: "two" }] });
});
