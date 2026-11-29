import { once } from "node:events";
import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Post, PostStatus } from "../../src/models/Post.js";
import postsRouter from "../../src/routes/posts.js";
import { testSetup } from "./setup.js";

describe("post workflow routes", () => {
  beforeAll(() => testSetup.setup());
  afterAll(() => testSetup.teardown());

  // Covers: REQ-UX-002, SCN-UX-002-2
  it("rejects an arbitrary transition to published and preserves the draft", async () => {
    const post = await testSetup.createMockPost();
    const app = express();
    app.use(express.json());
    app.use("/api/posts", postsRouter);
    const server = app.listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Server port missing");
      const response = await fetch(`http://127.0.0.1:${address.port}/api/posts/bulk-update-status`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ postIds: [post._id], status: PostStatus.PUBLISHED }),
      });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: expect.stringContaining("publish") });
      expect(await Post.findById(post._id)).toMatchObject({
        content: post.content, status: PostStatus.DRAFT,
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
