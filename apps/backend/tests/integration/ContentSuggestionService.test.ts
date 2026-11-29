import { once } from "node:events";
import type { Server } from "node:http";
import express from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Post } from "../../src/models/Post.js";
import { PublishingExecution } from "../../src/models/PublishingExecution.js";
import { postQueue } from "../../src/queue/postQueue.js";
import { schedulerQueue } from "../../src/queue/schedulerQueue.js";
import { contentRouter } from "../../src/routes/content.js";
import { ContentSuggestionService } from "../../src/services/ContentSuggestionService.js";
import { testSetup } from "./setup.js";

describe("draft content suggestions", () => {
  const provider = vi.fn();
  const brief = "  Giới thiệu một tính năng mới  ";
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    await testSetup.setup();
    const app = express();
    app.use(express.json());
    app.use("/api/content", contentRouter(new ContentSuggestionService(provider, 50)));
    app.use("/unconfigured", contentRouter(new ContentSuggestionService()));
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Server port missing");
    baseUrl = `http://127.0.0.1:${address.port}`;
  });
  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    await Promise.all([postQueue.close(), schedulerQueue.close(), testSetup.teardown()]);
  });

  function request(body: unknown, path = "/api/content/suggestions") {
    return fetch(baseUrl + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  // Covers: REQ-DRAFT-001, SCN-DRAFT-001-3
  it("returns text without creating posts, executions, or jobs", async () => {
    const existing = await testSetup.createMockPost();
    const before = await state();
    provider.mockResolvedValueOnce("  Chào bạn!  ");
    const response = await request({ brief, language: "vi-vn", accountId: "ignored" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ text: "Chào bạn!" });
    expect(provider).toHaveBeenLastCalledWith(
      { brief: "Giới thiệu một tính năng mới", language: "vi-VN" },
      expect.any(AbortSignal),
    );
    expect(await state()).toEqual(before);
    expect((await Post.findById(existing._id))?.content).toBe(existing.content);
  });

  async function state() {
    return Promise.all([
      Post.countDocuments(), PublishingExecution.countDocuments(),
      postQueue.count(), schedulerQueue.count(),
    ]);
  }

  // Covers: REQ-DRAFT-001, SCN-DRAFT-001-2
  it("rejects invalid inputs and reports when configuration is missing", async () => {
    provider.mockClear();
    for (const body of [
      null, { brief: "short", language: "vi" },
      { brief: "x".repeat(2_001), language: "vi" }, { brief, language: "bad_value" },
    ]) {
      expect((await request(body)).status).toBe(400);
    }
    expect((await request({ brief, language: "vi" }, "/unconfigured/suggestions")).status).toBe(503);
    expect(provider).not.toHaveBeenCalled();
  });

  // Covers: REQ-DRAFT-001, SCN-DRAFT-001-2
  it("bounds response time and rejects empty or oversize content", async () => {
    let signal: AbortSignal | undefined;
    provider.mockImplementationOnce((_input, requestSignal: AbortSignal) => {
      signal = requestSignal;
      return new Promise(() => undefined);
    });
    expect((await request({ brief, language: "vi" })).status).toBe(504);
    expect(signal?.aborted).toBe(true);
    for (const output of ["   ", "x".repeat(501)]) {
      provider.mockResolvedValueOnce(output);
      expect((await request({ brief, language: "vi" })).status).toBe(502);
    }
  });
});
