import axios, { AxiosError, type InternalAxiosRequestConfig } from "axios";
import { Types } from "mongoose";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { Post } from "../../src/models/Post.js";
import { PublishingExecution } from "../../src/models/PublishingExecution.js";
import { ThreadsCredential } from "../../src/models/ThreadsCredential.js";
import { publishingLimits } from "../../src/queue/limits.js";
import { postQueue } from "../../src/queue/postQueue.js";
import { CommentPublishingService } from "../../src/services/CommentPublishingService.js";
import { PublishingService } from "../../src/services/PublishingService.js";
import { secureStoredCredentials } from "../../src/services/credentialStore.js";
import { ThreadsService } from "../../src/services/ThreadsService.js";

// The setup file blocks this class. Every request here goes to the stand-in transport below.
const { ThreadsAdapter } = await vi.importActual<typeof import("../../src/adapters/ThreadsAdapter.js")>(
  "../../src/adapters/ThreadsAdapter.js");
type Reply = { status?: number; data?: unknown; hang?: boolean };
const requests: { at: number; url: string; method: string }[] = [];
let answer: (config: InternalAxiosRequestConfig) => Reply;
const original = axios.defaults.adapter;

beforeAll(async () => { await Promise.all([Post.init(), PublishingExecution.init(), ThreadsCredential.init()]); });
beforeEach(() => {
  requests.length = 0;
  axios.defaults.adapter = async (config) => {
    requests.push({ at: Date.now(), url: config.url ?? "", method: config.method ?? "" });
    const { status = 200, data = {}, hang } = answer(config);
    if (hang) {
      await new Promise((_, reject) => {
        config.signal?.addEventListener?.("abort", () => reject(new AxiosError("canceled", "ERR_CANCELED", config)));
      });
    }
    const response = { status, data, statusText: "", headers: {}, config };
    if (status >= 400) throw new AxiosError(`Status ${status}`, "ERR_BAD_RESPONSE", config, null, response);
    return response;
  };
});
afterEach(() => { axios.defaults.adapter = original; vi.useRealTimers(); });

// Covers: REQ-WAKE-003, SCN-WAKE-003-1
it.each([[300_000, undefined], [60_000, 60_000]])("stops readiness checks within %i ms, five seconds apart", async (limit, argument) => {
  vi.useFakeTimers();
  answer = () => ({ data: { status: "IN_PROGRESS" } });
  const started = Date.now();
  const waiting = expect(new ThreadsAdapter("user", "token").waitForContainerStatus("c", argument)).rejects.toThrow("Timeout");
  await vi.advanceTimersByTimeAsync(limit);
  await waiting;
  expect(requests.length).toBeGreaterThan(5);
  expect(requests.at(-1)!.at - started).toBeLessThan(limit);
  for (let i = 1; i < requests.length; i++) expect(requests[i].at - requests[i - 1].at).toBeGreaterThanOrEqual(5000);
  const { length } = requests;
  await vi.advanceTimersByTimeAsync(600_000);
  expect(requests).toHaveLength(length);
});

// Covers: REQ-WAKE-003, SCN-WAKE-003-1
it("counts a hanging request against the limit and cancels it", async () => {
  vi.useFakeTimers();
  answer = () => ({ hang: true });
  const waiting = expect(new ThreadsAdapter("user", "token").waitForContainerStatus("c", 60_000)).rejects.toThrow("Timeout");
  await vi.advanceTimersByTimeAsync(60_000);
  await waiting;
  expect(vi.getTimerCount()).toBe(0);
});

// Covers: REQ-WAKE-003, SCN-WAKE-003-1
it("stops at a final answer and continues after a temporary failure", async () => {
  vi.useFakeTimers();
  const adapter = new ThreadsAdapter("user", "token");
  for (const [reply, text] of [
    [{ data: { status: "ERROR", error_message: "bad media" } }, "bad media"], [{ data: { status: "EXPIRED" } }, "expired"],
    [{ status: 400 }, "400"],
  ] as const) {
    requests.length = 0;
    answer = () => reply;
    await expect(adapter.waitForContainerStatus("c")).rejects.toThrow(text);
    expect(requests).toHaveLength(1);
  }
  const replies: Reply[] = [{ status: 500 }, { status: 429 }, { data: { status: "FINISHED" } }];
  answer = () => replies.shift()!;
  const ready = adapter.waitForContainerStatus("c");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await ready).toBe("FINISHED");
});

// Covers: REQ-WAKE-003, SCN-WAKE-003-2
it("sends once and records review when the publish response is lost", async () => {
  const accountId = String(new Types.ObjectId());
  answer = ({ url, method }) => url?.endsWith("/threads_publish") ? { status: 500 }
    : method === "get" ? { data: { status: "FINISHED" } } : { data: { id: "container" } };
  const factory = vi.fn(async () => new ThreadsAdapter("user", "token"));
  const service = new PublishingService(factory, async () => undefined);
  const post = await Post.create({ content: "x", postType: "TEXT", threadsAccountId: accountId });
  const { _id } = await service.accept(post);
  expect(await service.process(_id)).toMatchObject({ state: "REVIEW", containerId: "container" });
  expect(requests.filter(({ url }) => url.endsWith("/threads_publish"))).toHaveLength(1);
  expect(requests.at(-1)!.url).toMatch(/\/container$/);
  expect(factory).toHaveBeenCalledExactlyOnceWith(accountId);
  expect(await service.process(_id)).toBeNull();
});

// Covers: REQ-WAKE-003, SCN-WAKE-003-1, REQ-WAKE-002
it("hands an unsent post and reply to the next worker on shutdown", async () => {
  const post = await Post.create({ content: "x", postType: "TEXT", comment: "reply" });
  const run = async (kind: "post" | "reply", id: string) => {
    const stop = new AbortController();
    requests.length = 0;
    answer = ({ method }) => method === "get" ? { hang: true } : { data: { id: `${kind}-container` } };
    const factory = async () => new ThreadsAdapter("user", "token", stop.signal);
    const working = kind === "post"
      ? new PublishingService(factory, async () => undefined, stop.signal).process(id)
      : new CommentPublishingService(factory, async () => undefined, undefined, stop.signal).process(id);
    await vi.waitFor(() => expect(requests.at(-1)?.method).toBe("get"));
    stop.abort();
    await working;
    expect(requests.some(({ url }) => url.endsWith("/threads_publish"))).toBe(false);
    answer = ({ url, method }) => method === "get" ? { data: { status: "FINISHED" } }
      : { data: { id: url?.endsWith("/threads_publish") ? `${kind}-id` : "unexpected" } };
  };
  const healthy = async () => new ThreadsAdapter("user", "token");
  const service = new PublishingService(healthy, async () => undefined);
  const { _id } = await service.accept(post);
  await run("post", _id);
  expect(await PublishingExecution.findById(_id)).toMatchObject({ state: "QUEUED", containerId: "post-container" });
  expect(await service.process(_id)).toMatchObject({ state: "SUCCEEDED", platformPostId: "post-id", containerId: "post-container" });

  await run("reply", _id);
  expect(await PublishingExecution.findById(_id)).toMatchObject({ commentState: "PENDING", commentAttempts: 0 });
  await new CommentPublishingService(healthy, async () => undefined).process(_id);
  expect((await PublishingExecution.findById(_id))?.commentParts?.[0])
    .toMatchObject({ containerId: "reply-container", platformCommentId: "reply-id" });
});

// Covers: REQ-WAKE-003
it("shares one token refresh between concurrent callers", async () => {
  const { insertedId } = await ThreadsCredential.collection.insertOne({ threadsUserId: "refresh", accountName: "Refresh", userId: "u", accessToken: "old",
    clientId: "c", clientSecret: "s", redirectUri: "r", status: "ACTIVE", errorCount: 0 });
  answer = () => ({ data: { access_token: "new", expires_in: 100 } });
  await secureStoredCredentials();
  const copies = await Promise.all([1, 2, 3].map(() => ThreadsCredential.findById(insertedId)));
  await Promise.all(copies.map((copy) => new ThreadsService().refreshToken(copy!)));
  expect(requests).toHaveLength(1);
  expect(copies.map((copy) => copy!.accessToken)).toEqual(["new", "new", "new"]);
});

// Covers: REQ-WAKE-003, REQ-PUSH-001
it("keeps the publishing limits", () => {
  expect(publishingLimits).toMatchObject({ concurrency: 5, limiter: { max: 10, duration: 60_000 } });
  expect(postQueue.defaultJobOptions).toMatchObject({ attempts: 3, backoff: { type: "exponential", delay: 2000 } });
});
