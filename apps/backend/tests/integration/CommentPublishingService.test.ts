import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CommentStatus, Post, PostStatus } from "../../src/models/Post.js";
import { PublishingExecution } from "../../src/models/PublishingExecution.js";
import { CommentPublishingService } from "../../src/services/CommentPublishingService.js";
import { PublishingService } from "../../src/services/PublishingService.js";
import { testSetup } from "./setup.js";

async function publishMainPost() {
  const post = await testSetup.createMockPost({ comment: "Part A\nPart B" });
  const publishing = new PublishingService(async () => ({
    createPostContainer: async () => "main-container",
    waitForContainerStatus: async () => undefined,
    sendContainerOnce: async () => "platform-post",
    checkContainerStatus: async () => ({ status: "PUBLISHED" }),
  }), async () => undefined);
  const execution = await publishing.accept(post, { accountId: "507f1f77bcf86cd799439011" });
  await publishing.process(execution._id);
  return { post, execution };
}

describe("comment executions", () => {
  beforeAll(() => testSetup.setup());
  beforeEach(() => testSetup.clearDatabase());
  afterAll(() => testSetup.teardown());

  // Covers: REQ-PUB-002, SCN-PUB-002-1, SCN-PUB-002-2
  it("keeps the published post and resumes only the failed comment part", async () => {
    const { post, execution } = await publishMainPost();
    let fail = true;
    const adapter = {
      splitComment: () => ["Part A", "Part B"],
      createReplyContainer: vi.fn(async (_postId: string, part: string) => {
        if (part === "Part B" && fail) throw new Error("Temporary validation error");
        return `container-${part}`;
      }),
      waitForContainerStatus: vi.fn(async () => undefined),
      sendContainerOnce: vi.fn(async (id: string) => `reply-${id}`),
      checkContainerStatus: vi.fn(async () => ({ status: "FINISHED" })),
    };
    const factory = vi.fn(async () => adapter);
    const comments = new CommentPublishingService(factory, async () => undefined, async () => undefined);

    await comments.process(execution._id);
    expect(await Post.findById(post._id)).toMatchObject({
      status: PostStatus.PUBLISHED, threadsPostId: "platform-post",
      commentStatus: CommentStatus.FAILED, commentError: "Temporary validation error",
    });

    fail = false;
    expect(await comments.retry(execution._id)).toBe(true);
    await comments.process(execution._id);

    expect(factory.mock.calls).toEqual([[execution.accountId], [execution.accountId]]);
    expect(adapter.createReplyContainer.mock.calls).toEqual([
      ["platform-post", "Part A"], ["platform-post", "Part B"], ["platform-post", "Part B"],
    ]);
    expect(adapter.sendContainerOnce.mock.calls).toEqual([["container-Part A"], ["container-Part B"]]);
    expect(await Post.findById(post._id)).toMatchObject({
      status: PostStatus.PUBLISHED, threadsPostId: "platform-post", commentStatus: CommentStatus.POSTED,
    });
    expect((await PublishingExecution.findById(execution._id))?.commentParts?.map(({ platformCommentId }) => platformCommentId))
      .toEqual(["reply-container-Part A", "reply-container-Part B"]);
  });

  // Covers: REQ-PUB-002, SCN-PUB-002-2
  it("holds an ambiguous comment for review without resending it", async () => {
    const { post, execution } = await publishMainPost();
    const adapter = {
      splitComment: () => ["Part A"],
      createReplyContainer: vi.fn(async () => "comment-container"),
      waitForContainerStatus: vi.fn(async () => undefined),
      sendContainerOnce: vi.fn(async () => { throw new Error("Response lost"); }),
      checkContainerStatus: vi.fn(async () => ({ status: "PUBLISHED" })),
    };
    const comments = new CommentPublishingService(async () => adapter, async () => undefined);
    await comments.process(execution._id);
    expect(await comments.retry(execution._id)).toBe(false);
    await comments.process(execution._id);
    expect(adapter.sendContainerOnce).toHaveBeenCalledTimes(1);
    expect(await Post.findById(post._id)).toMatchObject({
      status: PostStatus.PUBLISHED, threadsPostId: "platform-post", commentNeedsReview: true,
    });
  });

  // Covers: REQ-PUB-002, SCN-PUB-002-2
  it("holds a comment container that already reports published without resending it", async () => {
    const { post, execution } = await publishMainPost();
    const adapter = {
      splitComment: () => ["Part A"],
      createReplyContainer: vi.fn(async () => "comment-container"),
      waitForContainerStatus: vi.fn(async () => "PUBLISHED" as const),
      sendContainerOnce: vi.fn(async () => "duplicate-comment"),
      checkContainerStatus: vi.fn(async () => ({ status: "ERROR" })),
    };
    const comments = new CommentPublishingService(async () => adapter, async () => undefined);

    await comments.process(execution._id);
    expect(await comments.retry(execution._id)).toBe(false);
    expect(adapter.checkContainerStatus).toHaveBeenCalledExactlyOnceWith("comment-container");
    expect(adapter.sendContainerOnce).not.toHaveBeenCalled();
    expect(await Post.findById(post._id)).toMatchObject({
      status: PostStatus.PUBLISHED, threadsPostId: "platform-post", commentNeedsReview: true,
    });
  });
});
