import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { Queue } from "bullmq";
import mongoose, { Types } from "mongoose";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { requireEventSource } from "../../src/config/eventSource.js";
import { createRedisConnection } from "../../src/config/redis.js";
import { Post, PostStatus, SchedulePattern, type IPost } from "../../src/models/Post.js";
import { PublishingExecution } from "../../src/models/PublishingExecution.js";
import { ThreadsCredential } from "../../src/models/ThreadsCredential.js";
import { postQueue } from "../../src/queue/postQueue.js";
import { requireDeadlineConfig } from "../../src/services/generation.js";
import { report } from "../../src/services/readiness.js";

// The last release that contains the previous schedulers. A rollback returns to it.
const previousRelease = "3b912a6";
const backend = path.resolve(import.meta.dirname, "../..");
const root = path.resolve(backend, "../..");
const previous = mkdtempSync(path.join(tmpdir(), "threads-previous-"));
const accountId = new Types.ObjectId();
const redis = createRedisConnection();
const running = new Set<ChildProcess>();

beforeAll(async () => {
  const archive = execFileSync("git", ["archive", previousRelease, "apps/backend/src", "apps/backend/package.json", "shared"],
    { cwd: root, maxBuffer: 64 * 1024 * 1024 });
  execFileSync("tar", ["-x", "-C", previous], { input: archive });
  symlinkSync(path.join(root, "node_modules"), path.join(previous, "node_modules"));
  mkdirSync(path.join(previous, "apps/backend/logs"), { recursive: true });
  await Promise.all([Post.init(), PublishingExecution.init()]);
  await ThreadsCredential.collection.insertOne({
    _id: accountId, threadsUserId: "rehearsal", userId: "admin", accessToken: "fake", status: "ACTIVE",
  });
});
afterAll(async () => {
  for (const child of running) child.kill("SIGKILL");
  rmSync(previous, { recursive: true, force: true });
  await postQueue.close();
  redis.disconnect();
});

async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

// Stands between a worker and one dependency, so that a test can take the dependency away.
async function gate(host: string, port: number) {
  const sockets = new Set<Socket>();
  const server = createServer((client) => {
    const target = connect(port, host);
    for (const socket of [client, target]) {
      sockets.add(socket);
      socket.on("error", () => undefined).on("close", () => { sockets.delete(socket); client.destroy(); target.destroy(); });
    }
    client.pipe(target).pipe(client);
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    port: (server.address() as AddressInfo).port,
    close: () => { server.close(); for (const socket of sockets) socket.destroy(); },
  };
}

// Each release runs as its own process with its real entry point.
async function launch(release: "previous" | "current", env: NodeJS.ProcessEnv = {}) {
  const port = await freePort();
  const child = spawn(process.execPath, ["--import", "tsx", "--import", path.join(import.meta.dirname, "fakeRelease.mjs"), "src/worker.ts"], {
    cwd: release === "current" ? backend : path.join(previous, "apps/backend"),
    env: { ...process.env, RELEASE: release, WORKER_HEALTH_PORT: String(port),
      USE_EVENT_DRIVEN_SCHEDULER: release === "previous" ? "true" : "", ...env },
  });
  running.add(child);
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const exit = once(child, "exit").then(([code]) => { running.delete(child); return code as number | null; });
  return {
    exit, output: () => output,
    ready: () => vi.waitFor(async () => {
      const response = await fetch(`http://127.0.0.1:${port}/ready`);
      expect(await response.json()).toEqual({ ready: true, database: true, events: true, queue: true });
      expect(response.status).toBe(200);
    }, { timeout: 15_000, interval: 100 }),
    stop: async () => { child.kill("SIGTERM"); return exit; },
  };
}

const post = (content: string, extra: Partial<IPost> = {}) => {
  const scheduledAt = extra.scheduledAt ?? new Date(Date.now() - 1000);
  return Post.create({ content, postType: "TEXT", threadsAccountId: accountId, status: PostStatus.SCHEDULED,
    scheduleConfig: { pattern: SchedulePattern.ONCE, scheduledAt }, ...extra, scheduledAt });
};
const sends = async () => (await mongoose.connection.collection("sends").find().sort({ at: 1 }).toArray())
  .map(({ release, container }) => `${release}: ${container}`);
const published = (content: string) => vi.waitFor(async () => {
  expect(await Post.findOne({ content }).lean()).toMatchObject({ status: "PUBLISHED", threadsPostId: "threads " + content });
}, { timeout: 15_000, interval: 100 });

// Covers: REQ-WAKE-004, SCN-WAKE-004-1
it("refuses the old polling mode and a database without change streams", async () => {
  expect(() => requireDeadlineConfig({ USE_EVENT_DRIVEN_SCHEDULER: "false" })).toThrow("Delete USE_EVENT_DRIVEN_SCHEDULER");
  expect(() => requireDeadlineConfig({ USE_EVENT_DRIVEN_SCHEDULER: "true" })).not.toThrow();
  await expect(requireEventSource({ command: async () => ({ ok: 1, isWritablePrimary: true }) } as never)).rejects.toThrow("--replSet");
  expect(report({ database: true, events: false, queue: true })).toMatchObject({ status: 503, body: { ready: false, action: expect.stringContaining("replica set") } });
  expect(report({ database: true, events: true, queue: false })).toMatchObject({ status: 200, body: { ready: true, queue: false } });

  const due = await post("must wait");
  const worker = await launch("current", { USE_EVENT_DRIVEN_SCHEDULER: "false" });
  expect(await worker.exit).toBe(1);
  expect(worker.output()).toContain("The polling scheduler was removed");
  expect(await Post.findById(due._id)).toMatchObject({ status: "SCHEDULED", revision: due.revision });
  await due.deleteOne();
});

// Covers: REQ-WAKE-004, SCN-WAKE-004-2, REQ-WAKE-002, REQ-WAKE-001
it("moves to the new scheduler and back without a lost or repeated send", { timeout: 120_000 }, async () => {
  const distant = await post("next year", { scheduledAt: new Date(Date.now() + 365 * 86_400_000) });
  const confirmed = await post("confirmed", { status: PostStatus.PUBLISHED, threadsPostId: "live-id" });
  const review = await post("review", { status: PostStatus.FAILED, publishingNeedsReview: true });
  const keep = [distant, confirmed, review].map(({ _id }) => _id);
  const stored = () => Post.find({ _id: { $in: keep } }).sort({ _id: 1 }).lean();
  const before = await stored();

  const old = await launch("previous");
  await post("one");
  await published("one");

  // The new release refuses to schedule beside the old one.
  const early = await launch("current");
  expect(await early.exit).toBe(1);
  expect(early.output()).toContain("A worker from an older release is still running");
  expect(await sends()).toEqual(["previous: one"]);
  expect(await old.stop()).toBe(0);

  // Work arrives while no worker runs. One job still has the payload of the first releases.
  await post("two");
  const legacy = await post("three", {
    status: PostStatus.PUBLISHING, jobId: "legacy-job", publishingProgress: { status: "pending", currentStep: "Queued for publishing" },
  });
  await postQueue.add("publish-post", { postId: String(legacy._id) }, { jobId: "legacy-job" });
  const wakes = new Queue("scheduler-meta", { connection: redis });
  expect(await wakes.getDelayedCount()).toBe(1);

  const current = await launch("current");
  await current.ready();
  await Promise.all([published("two"), published("three")]);
  await vi.waitFor(async () => expect(await wakes.getDelayedCount()).toBe(0), 5000);

  // Both dependencies drop their connections while the worker runs.
  await redis.call("CLIENT", "KILL", "TYPE", "normal");
  await mongoose.connection.db!.admin().command({ replSetStepDown: 2, force: true }).catch(() => undefined);
  await vi.waitFor(async () => { await requireEventSource(mongoose.connection.db!); }, { timeout: 30_000, interval: 250 });
  await post("four");
  await published("four");
  await current.ready();
  expect(await current.stop()).toBe(0);

  await post("five");
  const restored = await launch("previous");
  await published("five");
  expect(await restored.stop()).toBe(0);

  const log = await sends();
  expect(log[0]).toBe("previous: one");
  expect(log.slice(1, 3).sort()).toEqual(["current: three", "current: two"]);
  expect(log.slice(3)).toEqual(["current: four", "previous: five"]);
  expect(await PublishingExecution.countDocuments({ state: "SUCCEEDED" })).toBe(5);
  expect(await stored()).toEqual(before);
});

async function launchBehindGates(env: NodeJS.ProcessEnv = {}) {
  const uri = new URL(process.env.MONGODB_URI!);
  const database = await gate(uri.hostname, Number(uri.port));
  const queue = await gate(process.env.REDIS_HOST!, Number(process.env.REDIS_PORT));
  uri.port = String(database.port);
  const worker = await launch("current", { MONGODB_URI: uri.href, REDIS_HOST: "127.0.0.1", REDIS_PORT: String(queue.port), ...env });
  await worker.ready();
  return { worker, database, queue };
}

// Covers: REQ-WAKE-002
it("stops when both dependencies are gone", { timeout: 40_000 }, async () => {
  const { worker, database, queue } = await launchBehindGates();
  database.close();
  queue.close();
  await new Promise((resolve) => setTimeout(resolve, 1000));
  const stoppedAt = Date.now();
  expect(await worker.stop()).toBe(1);
  expect(Date.now() - stoppedAt).toBeLessThan(10_000);
  expect(worker.output()).toContain("Worker stopped before its connections closed");
});

// Covers: REQ-WAKE-002, SCN-WAKE-002-1
it("saves the result of an active send before it stops without Redis", { timeout: 60_000 }, async () => {
  const { worker, database, queue } = await launchBehindGates({ SEND_MS: "8000" });
  await post("slow");
  await vi.waitFor(async () => expect(await sends()).toContain("current: slow"), { timeout: 15_000, interval: 50 });
  queue.close();
  expect(await worker.stop()).toBe(1);
  database.close();
  expect(await PublishingExecution.findOne({ "snapshot.content": "slow" }).lean()).toMatchObject({ state: "SUCCEEDED", platformPostId: "threads slow" });

  // The next worker finds the leftover job and does not send again.
  const next = await launch("current");
  await next.ready();
  await published("slow");
  expect(await next.stop()).toBe(0);
  expect((await sends()).filter((send) => send.endsWith(": slow"))).toHaveLength(1);
});
