import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { connect, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import express from "express";
import mongoose, { Types } from "mongoose";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import type { WorkspaceEvent } from "../../../../shared/events.js";
import { Post } from "../../src/models/Post.js";
import { PublishingExecution } from "../../src/models/PublishingExecution.js";
import { ThreadsCredential } from "../../src/models/ThreadsCredential.js";
import { postQueue } from "../../src/queue/postQueue.js";
import { eventsRouter } from "../../src/routes/events.js";
import { ChangeSource, type ChangeCursor } from "../../src/services/ChangeSource.js";
import { watchQueue } from "../../src/services/queueLifecycle.js";
import { WorkspaceEvents } from "../../src/services/WorkspaceEvents.js";

const run = promisify(execFile);
const owner = process.env.ADMIN_USER_ID || "admin";
const a = String(new Types.ObjectId()), b = String(new Types.ObjectId()), foreign = String(new Types.ObjectId());
const draft = { content: "private words", postType: "TEXT", threadsAccountId: a };
const hub = new WorkspaceEvents({ heartbeatMs: 200, stallMs: 300, queueDelayMs: 700 });
const source = new ChangeSource(hub);
const app = express();
app.use("/api/events", eventsRouter(hub));
const server = app.listen(0, "0.0.0.0");
let port: number;

beforeAll(async () => {
  await Promise.all([Post.init(), PublishingExecution.init(), ThreadsCredential.init()]);
  await ThreadsCredential.collection.insertMany([a, b, foreign].map((id) => ({
    _id: new Types.ObjectId(id), threadsUserId: id, userId: id === foreign ? "someone-else" : owner,
    status: "ACTIVE", accessToken: "private-token",
  })));
  source.start();
  await vi.waitFor(() => expect(hub.healthy).toBe(true), 10_000);
  if (!server.listening) await once(server, "listening");
  port = (server.address() as AddressInfo).port;
});
afterEach(async () => {
  hub.close();
  await vi.waitFor(() => expect(hub.size).toBe(0));
});
afterAll(async () => {
  await source.stop();
  server.closeAllConnections();
  server.close();
});

async function open(query = "", origin = `http://127.0.0.1:${port}`) {
  const abort = new AbortController();
  const response = await fetch(`${origin}/api/events${query}`, { signal: abort.signal });
  expect(response.status).toBe(200);
  const events: WorkspaceEvent[] = [];
  const stream = { events, raw: "", ended: false, response, close: () => abort.abort() };
  void (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of response.body!) {
      stream.raw += decoder.decode(chunk, { stream: true });
      const frames = stream.raw.split("\n\n").slice(0, -1).filter((frame) => frame.startsWith("data: "));
      events.splice(0, events.length, ...frames.map((frame) => JSON.parse(frame.slice(6)) as WorkspaceEvent));
    }
  })().catch(() => undefined).finally(() => { stream.ended = true; });
  await vi.waitFor(() => expect(events[0]).toBeDefined());
  return stream;
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Covers: REQ-PUSH-002, SCN-PUSH-002-2
it("sends scoped identifiers and never content or credentials", async () => {
  const [mine, sibling, all] = await Promise.all([open(`?accountId=${a}`), open(`?accountId=${b}`), open()]);
  const post = await Post.create(draft);
  await vi.waitFor(() => expect(mine.events.at(-1)).toMatchObject({
    type: "invalidate", postIds: [String(post._id)], sequence: 1, generation: mine.events[0].generation,
  }));
  await vi.waitFor(() => expect(all.events.at(-1)?.postIds).toEqual([String(post._id)]));
  const hidden = await Post.create({ ...draft, threadsAccountId: foreign });
  await vi.waitFor(() => expect(all.events).toHaveLength(3));
  expect(all.events[2].resources).toContain("detail");
  await ThreadsCredential.updateOne({ _id: b }, { status: "EXPIRED" });
  await vi.waitFor(() => expect(sibling.events.at(-1)?.resources).toEqual(["accounts"]));
  expect(sibling.events).toHaveLength(2);
  expect(all.raw).not.toContain(String(hidden._id));
  for (const { raw } of [mine, sibling, all]) expect(raw).not.toMatch(/private/);
});

// Covers: REQ-PUSH-002, SCN-PUSH-002-2
it("resets both scopes without identifiers after a move or a delete", async () => {
  const post = await Post.create(draft);
  await pause(300);
  const [from, to] = await Promise.all([open(`?accountId=${a}`), open(`?accountId=${b}`)]);
  for (const [index, change] of [
    () => Post.updateOne({ _id: post._id }, { $set: { threadsAccountId: b } }),
    () => Post.updateOne({ _id: post._id }, { $unset: { threadsAccountId: 1 } }),
    () => Post.deleteOne({ _id: post._id }),
  ].entries()) {
    await change();
    for (const stream of [from, to]) {
      await vi.waitFor(() => expect(stream.events[index + 1]?.type).toBe("reset"));
      expect(stream.raw).not.toContain(String(post._id));
    }
  }
});

// Covers: REQ-PUSH-002, SCN-PUSH-002-1
it("refuses invalid scopes and closes the stream of a removed account", async () => {
  const get = async (query: string, headers = {}) =>
    (await fetch(`http://127.0.0.1:${port}/api/events${query}`, { headers })).status;
  expect(await get("?accountId=x")).toBe(400);
  expect(await get("?other=1")).toBe(400);
  expect(await get(`?accountId=${foreign}`)).toBe(403);
  expect(await get("", { "Sec-Fetch-Site": "cross-site" })).toBe(403);
  const id = new Types.ObjectId();
  await ThreadsCredential.collection.insertOne({ _id: id, threadsUserId: "temporary", userId: owner });
  const stream = await open(`?accountId=${id}`);
  await ThreadsCredential.deleteOne({ _id: id });
  await vi.waitFor(() => expect(stream.ended).toBe(true));
  expect(await get(`?accountId=${id}`)).toBe(403);
});

// Covers: REQ-PUSH-003, SCN-PUSH-003-1
it("reports a write that commits while the first snapshot is being read", async () => {
  const post = await Post.create(draft);
  const stream = await open(`?accountId=${a}`);
  const snapshot = await Post.findById(post._id).lean();
  await Post.updateOne({ _id: post._id }, { $set: { content: "newer" } });
  expect(snapshot?.content).toBe("private words");
  await vi.waitFor(() => expect(stream.events.some((event) => event.postIds?.includes(String(post._id)))).toBe(true));
});

// Covers: REQ-PUSH-004, SCN-PUSH-004-1
it("coalesces a burst and switches to a reset above the tracking limit", async () => {
  const stream = await open(`?accountId=${a}`);
  const posts = await Post.insertMany(Array.from({ length: 90 }, () => draft));
  await pause(900);
  const burst = stream.events.slice(1);
  expect(burst.length).toBeGreaterThan(0);
  expect(burst.length).toBeLessThanOrEqual(2);
  expect(new Set(burst.flatMap((event) => event.postIds))).toEqual(new Set(posts.map((post) => String(post._id))));
  await Post.updateMany({ _id: { $in: posts.map((post) => post._id) } }, { $set: { topic: "x" } });
  await Post.insertMany(Array.from({ length: 60 }, () => draft));
  await vi.waitFor(() => expect(stream.events.at(-1)?.type).toBe("reset"));
});

// Covers: REQ-PUSH-005, SCN-PUSH-005-2, REQ-PUSH-003, SCN-PUSH-003-2
it("signals a lost source and starts a new generation after recovery", async () => {
  const stream = await open();
  const { generation } = stream.events[0];
  source.interrupt();
  await vi.waitFor(() => expect(stream.events.at(-1)?.type).toBe("degraded"));
  const during = await open();
  expect(during.events[0].type).toBe("degraded");
  await vi.waitFor(() => expect(stream.events.at(-1)?.type).toBe("ready"), 5000);
  expect(stream.events.at(-1)?.generation).not.toBe(generation);
  expect(during.events.at(-1)).toMatchObject({ type: "ready", sequence: 0 });
  await Post.create(draft);
  await vi.waitFor(() => expect(stream.events.at(-1)?.type).toBe("invalidate"));
});

// Covers: REQ-PUSH-003, SCN-PUSH-003-2, REQ-WAKE-004
it("backs off while the source refuses to open and never claims to be live", async () => {
  vi.useFakeTimers();
  try {
    const listener = { live: vi.fn(), lost: vi.fn(), change: vi.fn() };
    const refuse = vi.fn<() => Promise<ChangeCursor>>().mockRejectedValue(new Error("standalone"));
    const broken = new ChangeSource(listener, refuse);
    broken.start();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(refuse.mock.calls.length).toBeGreaterThan(5);
    expect(refuse.mock.calls.length).toBeLessThan(14);
    await broken.stop();
    const calls = refuse.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(refuse).toHaveBeenCalledTimes(calls);
    expect(listener.live).not.toHaveBeenCalled();
    expect(listener.lost).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});

// Covers: REQ-PUSH-001, REQ-PUSH-004
it("keeps idle connections open without reading business data", async () => {
  const streams = await Promise.all(Array.from({ length: 5 }, () => open()));
  const commands: string[] = [];
  mongoose.set("debug", (collection: string, method: string) => { commands.push(`${collection}.${method}`); });
  try {
    await pause(1000);
  } finally { mongoose.set("debug", false); }
  expect(commands).toEqual([]);
  for (const stream of streams) {
    expect(stream.raw.match(/: keep-alive/g)?.length).toBeGreaterThanOrEqual(3);
    expect(stream.events).toHaveLength(1);
    stream.close();
  }
  await vi.waitFor(() => expect(hub.size).toBe(0));
});

// Covers: REQ-PUSH-004, SCN-PUSH-004-2
it("drops a client that stops reading and keeps serving the others", async () => {
  const slow = connect(port, "127.0.0.1");
  slow.on("error", () => undefined);
  slow.pause();
  slow.write("GET /api/events HTTP/1.1\r\nHost: test\r\n\r\n");
  await vi.waitFor(() => expect(hub.size).toBe(1));
  const healthy = await open(`?accountId=${a}`);
  // Large identifier lists fill the socket buffers of the blocked client.
  const fill = setInterval(() => {
    for (let i = 0; i < 200; i++) hub.lost();
  }, 5);
  try {
    await vi.waitFor(() => expect(hub.size).toBe(1), 10_000);
  } finally { clearInterval(fill); }
  expect(healthy.ended).toBe(false);
  hub.live();
  await vi.waitFor(() => expect(healthy.events.at(-1)?.type).toBe("ready"));
  await Post.create(draft);
  await vi.waitFor(() => expect(healthy.events.at(-1)?.type).toBe("invalidate"));
  slow.destroy();
});

// Covers: REQ-PUSH-005, SCN-PUSH-005-1
it("reports queue lifecycle changes, delayed requests and an unavailable queue", async () => {
  const stream = await open();
  expect(stream.events[0].queueAvailable).toBe(false);
  const stop = watchQueue((available) => hub.queueChanged(available));
  try {
    await vi.waitFor(() => expect(stream.events.at(-1)).toMatchObject({ resources: ["monitoring"], queueAvailable: true }));
    await pause(500);
    const before = stream.events.length;
    await postQueue.add("probe", { secret: "private" });
    await vi.waitFor(() => expect(stream.events.length).toBeGreaterThan(before));
    expect(stream.raw).not.toContain("private");
  } finally { await stop(); await postQueue.obliterate({ force: true }); }
  hub.queueChanged(false);
  await vi.waitFor(() => expect(stream.events.at(-1)?.queueAvailable).toBe(false));

  await PublishingExecution.create({ _id: "stuck", postId: new Types.ObjectId(), accountId: a, source: "manual",
    revision: new Date(), snapshot: { content: "private" }, state: "QUEUED" });
  await vi.waitFor(() => expect(stream.events.at(-1)?.resources).toEqual(["detail", "monitoring"]));
  await vi.waitFor(() => expect(stream.events.at(-1)?.resources).toEqual(["monitoring"]), 3000);
});

// Covers: REQ-PUSH-004
it("flushes events through the shipped nginx configuration", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "studio-nginx-"));
  let container = "";
  try {
    const config = await readFile(new URL("../../../frontend/nginx.conf", import.meta.url), "utf8");
    const file = path.join(directory, "nginx.conf");
    await writeFile(file, config.replaceAll("backend:3001", `backend:${port}`));
    container = (await run("docker", ["run", "-d", "--label", `studio.owner=${process.env.STUDIO_TEST_ID}`,
      "--add-host", "backend:host-gateway", "-p", "127.0.0.1::3000", "-v", `${file}:/etc/nginx/nginx.conf:ro`,
      "nginx:alpine"])).stdout.trim();
    const origin = `http://${(await run("docker", ["port", container, "3000/tcp"])).stdout.trim()}`;
    await vi.waitFor(async () => expect((await fetch(`${origin}/health`)).ok).toBe(true), { timeout: 10_000, interval: 200 });
    const stream = await open("", origin);
    expect(stream.response.headers.get("content-encoding")).toBeNull();
    const started = Date.now();
    await Post.create(draft);
    await vi.waitFor(() => expect(stream.events.at(-1)?.type).toBe("invalidate"));
    expect(Date.now() - started).toBeLessThan(1500);
    stream.close();
    await vi.waitFor(() => expect(hub.size).toBe(0), 5000);
  } finally {
    if (container) await run("docker", ["rm", "-fv", container]);
    await rm(directory, { recursive: true, force: true });
  }
}, 90_000);
