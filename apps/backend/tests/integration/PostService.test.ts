import { describe, it, beforeAll, afterAll, beforeEach } from "vitest";
import { expect } from "vitest";
import { testSetup } from "./setup.js";
import { PostService } from "../../src/services/PostService.js";
import {
  Post,
  PostStatus,
  SchedulePattern,
  PostType,
} from "../../src/models/Post.js";
import { postQueue } from "../../src/queue/postQueue.js";
import { getNextExecutionAt } from "../../src/queue/schedulerQueue.js";
import express from "express";
import postsRouter from "../../src/routes/posts.js";

describe("PostService Integration Tests", () => {
  const postService = new PostService();

  beforeAll(async () => {
    await testSetup.setup();
  });

  afterAll(async () => {
    await testSetup.teardown();
  });

  beforeEach(async () => {
    await testSetup.cleanup();
  });

  // Covers: REQ-POST-001, SCN-POST-001-1
  describe("createPost", () => {
    it("should create a new post with DRAFT status", async () => {
      const postData = {
        content: "Test post content",
        postType: PostType.TEXT,
        threadsAccountId: "507f1f77bcf86cd799439011",
      };

      const post = await postService.createPost(postData);

      expect(post._id).toBeDefined();
      expect(post.status).toBe(PostStatus.DRAFT);
      expect(post.content).toBe("Test post content");
      expect(post.threadsAccountId?.toString()).toBe("507f1f77bcf86cd799439011");
    });

    it("should validate post has required fields", async () => {
      try {
        await postService.createPost({
          postType: PostType.TEXT,
          // missing content
        });
        expect.fail("Should have thrown validation error");
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        expect(message).toContain("required");
      }
    });
  });

  describe("schedulePost", () => {
    it("should schedule a post with ONCE pattern", async () => {
      const post = await testSetup.createMockPost({
        content: "Scheduled post",
      });

      const futureTime = new Date(Date.now() + 60 * 60 * 1000); // 1 hour from now

      const scheduled = await postService.schedulePost(post._id.toString(), {
        pattern: SchedulePattern.ONCE,
        scheduledAt: futureTime,
      });

      expect(scheduled.status).toBe(PostStatus.SCHEDULED);
      expect(scheduled.scheduledAt).toEqual(futureTime);
    });

    it("should reject scheduling in the past", async () => {
      const post = await testSetup.createMockPost();
      const pastTime = new Date(Date.now() - 60 * 60 * 1000);

      try {
        await postService.schedulePost(post._id.toString(), {
          pattern: SchedulePattern.ONCE,
          scheduledAt: pastTime,
        });
        expect.fail("Should have thrown error for past time");
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        expect(message).toContain("future");
      }
    });

    it("should schedule with WEEKLY pattern", async () => {
      const post = await testSetup.createMockPost();
      const futureTime = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

      const scheduled = await postService.schedulePost(post._id.toString(), {
        pattern: SchedulePattern.WEEKLY,
        scheduledAt: futureTime,
        daysOfWeek: [1, 3, 5], // Monday, Wednesday, Friday
        time: "09:00",
      });

      expect(scheduled.scheduleConfig).toBeDefined();
      expect(scheduled.scheduleConfig!.pattern).toBe(SchedulePattern.WEEKLY);
      expect(scheduled.scheduleConfig!.daysOfWeek).toEqual([1, 3, 5]);
    });

    it("should schedule with MONTHLY pattern", async () => {
      const post = await testSetup.createMockPost();
      const futureTime = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

      const scheduled = await postService.schedulePost(post._id.toString(), {
        pattern: SchedulePattern.MONTHLY,
        scheduledAt: futureTime,
        dayOfMonth: 15,
        time: "14:30",
      });

      expect(scheduled.scheduleConfig).toBeDefined();
      expect(scheduled.scheduleConfig!.pattern).toBe(SchedulePattern.MONTHLY);
      expect(scheduled.scheduleConfig!.dayOfMonth).toBe(15);
    });
  });

  // Covers: REQ-UX-001, REQ-UX-002
  describe("operator scheduling", () => {
    it("uses the same round-robin account assignment after randomizing posting order", async () => {
      const accounts = await Promise.all(["schedule-a", "schedule-b"].map((name) =>
        testSetup.createMockCredential({
          accountName: name,
          threadsUserId: name,
          clientId: "test-client",
          clientSecret: "test-secret",
          redirectUri: "http://localhost/callback",
        }),
      ));
      const drafts = await Promise.all(["One", "Two", "Three"].map((content) =>
        testSetup.createMockPost({ content }),
      ));
      const ids = drafts.map((draft) => String(draft._id));
      const accountIds = accounts.map((account) => String(account._id));
      const start = new Date(Date.now() + 60_000);
      const end = new Date(start.getTime() + 60 * 60_000);

      await postService.bulkScheduleWithRandomDistribution(ids, start, end, {
        accountIds,
        randomizeOrder: true,
        seed: 7,
      });

      const savedPosts = await Promise.all(ids.map((id) => postService.getPost(id)));
      expect(savedPosts.map((post) => String(post.threadsAccountId))).toEqual([
        accountIds[0], accountIds[1], accountIds[0],
      ]);
    });

    it("rejects direct publication status changes", async () => {
      const draft = await testSetup.createMockPost();
      const app = express();
      app.use(express.json());
      app.use(postsRouter);
      const server = app.listen(0, "127.0.0.1");
      try {
        await new Promise<void>((resolve, reject) => {
          server.once("listening", resolve);
          server.once("error", reject);
        });
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Test HTTP server has no port");
        const result = await fetch(`http://127.0.0.1:${address.port}/bulk-update-status`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ postIds: [draft._id], newStatus: "PUBLISHED" }),
        });
        expect(result.status).toBe(409);
        expect((await Post.findById(draft._id))?.status).toBe(PostStatus.DRAFT);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  });

  describe("updatePost", () => {
    it("should update post content", async () => {
      const post = await testSetup.createMockPost({
        content: "Original content",
      });

      const updated = await postService.updatePost(post._id.toString(), {
        content: "Updated content",
      });

      expect(updated).toBeDefined();
      expect(updated?.content).toBe("Updated content");
    });

    // Covers: REQ-POST-001, SCN-POST-001-2
    it("should not allow status change via updatePost", async () => {
      const post = await testSetup.createMockPost({
        status: PostStatus.DRAFT,
      });

      const updated = await postService.updatePost(post._id.toString(), {
        status: PostStatus.PUBLISHED,
        threadsPostId: "forged-id",
        content: "Updated draft",
      });

      expect(updated.status).toBe(PostStatus.DRAFT);
      expect(updated.threadsPostId).toBeUndefined();
      expect(updated.content).toBe("Updated draft");
    });
  });

  describe("deletePost", () => {
    it("should delete a post", async () => {
      const post = await testSetup.createMockPost();
      const postId = post._id.toString();

      await postService.deletePost(postId);

      try {
        await postService.getPost(postId);
        expect.fail("Should have thrown post not found error");
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        expect(message).toContain("not found");
      }
    });

    it("should trigger scheduler update when deleting scheduled post", async () => {
      const futureTime = new Date(Date.now() + 60 * 60 * 1000);
      const post = await testSetup.createMockPost({
        status: PostStatus.SCHEDULED,
        scheduledAt: futureTime,
      });

      const postId = post._id.toString();

      // Delete the post
      await postService.deletePost(postId);

      // Post should be deleted from database
      const found = await Post.findById(postId);
      expect(found).toBeNull();
    });
  });

  describe("bulkDelete", () => {
    it("should delete multiple posts", async () => {
      const post1 = await testSetup.createMockPost({ content: "Post 1" });
      const post2 = await testSetup.createMockPost({ content: "Post 2" });
      const post3 = await testSetup.createMockPost({ content: "Post 3" });

      const result = await postService.bulkDelete([
        post1._id.toString(),
        post2._id.toString(),
      ]);

      expect(result.deletedCount).toBe(2);

      const remaining = await Post.find({});
      expect(remaining.length).toBe(1);
      expect(remaining[0]._id.toString()).toBe(post3._id.toString());
    });

    it("should handle non-existent post IDs gracefully", async () => {
      const result = await postService.bulkDelete([
        "non-existent-id-1",
        "non-existent-id-2",
      ]);

      expect(result.deletedCount).toBe(0);
    });
  });

  // Covers: REQ-POST-002, SCN-POST-002-1, SCN-POST-002-2
  describe("scheduled post removal", () => {
    it("clears the schedule when cancelling the final scheduled post", async () => {
      const post = await testSetup.createMockPost();
      const id = post._id.toString();
      const scheduledAt = new Date(Date.now() + 60_000);
      await postService.schedulePost(id, { pattern: SchedulePattern.ONCE, scheduledAt });
      expect(await getNextExecutionAt()).toBe(scheduledAt.getTime());

      const cancelled = await postService.cancelSchedule(id);

      expect(cancelled.status).toBe(PostStatus.DRAFT);
      expect(cancelled.scheduledAt).toBeUndefined();
      expect(cancelled.scheduleConfig?.pattern).toBeUndefined();
      expect(await getNextExecutionAt()).toBeNull();
    });

    it("deletes valid IDs and updates the scheduler even when the batch has malformed IDs", async () => {
      const post = await testSetup.createMockPost();
      const id = post._id.toString();
      const scheduledAt = new Date(Date.now() + 60_000);
      await postService.schedulePost(id, { pattern: SchedulePattern.ONCE, scheduledAt });

      expect(await postService.bulkDelete(["invalid", id])).toEqual({ deletedCount: 1 });
      expect(await Post.findById(id)).toBeNull();
      expect(await getNextExecutionAt()).toBeNull();
    });
  });

  // Covers: REQ-POST-003, SCN-POST-003-1, SCN-POST-003-2
  describe("retryFailedPost", () => {
    it("restores a failed schedule once and gives a retry its own execution time", async () => {
      const previousTime = new Date(Date.now() - 60_000);
      const post = await testSetup.createMockPost({
        status: PostStatus.FAILED,
        scheduledAt: previousTime,
        scheduleConfig: { pattern: SchedulePattern.ONCE, scheduledAt: previousTime },
        jobId: "retained-failed-job",
      });
      const id = post._id.toString();

      const results = await Promise.all([
        postService.retryFailedPost(id),
        postService.retryFailedPost(id),
      ]);

      expect(results.filter((result) => result === "conflict")).toHaveLength(1);
      const updated = await Post.findById(id);
      expect(updated?.status).toBe(PostStatus.SCHEDULED);
      expect(updated?.scheduledAt?.getTime()).toBeGreaterThan(previousTime.getTime());
      expect(updated?.jobId).toBeUndefined();
      expect(await getNextExecutionAt()).toBe(updated?.scheduledAt?.getTime());
    });

    it("preserves posts with a Threads ID even when marked failed", async () => {
      const post = await testSetup.createMockPost({
        status: PostStatus.FAILED,
        threadsPostId: "published-id",
      });
      expect(await postService.retryFailedPost(post._id.toString())).toBe("conflict");
      const unchanged = await Post.findById(post._id);
      expect(unchanged?.status).toBe(PostStatus.FAILED);
      expect(unchanged?.threadsPostId).toBe("published-id");
    });
  });

  describe("getPosts with filtering", () => {
    it("should filter posts by status", async () => {
      await testSetup.createMockPost({ status: PostStatus.DRAFT });
      await testSetup.createMockPost({ status: PostStatus.DRAFT });
      await testSetup.createMockPost({ status: PostStatus.PUBLISHED });

      const { posts, total } = await postService.getPosts({
        status: PostStatus.DRAFT,
      });

      expect(total).toBe(2);
      expect(posts.length).toBe(2);
      expect(posts.every((p) => p.status === PostStatus.DRAFT)).toBe(true);
    });

    it("should support pagination", async () => {
      for (let i = 0; i < 10; i++) {
        await testSetup.createMockPost({ content: `Post ${i}` });
      }

      const page1 = await postService.getPosts({ skip: 0, limit: 3 });
      const page2 = await postService.getPosts({ skip: 3, limit: 3 });

      expect(page1.posts.length).toBe(3);
      expect(page2.posts.length).toBe(3);
      expect(page1.total).toBe(10);
    });
  });
});
