import mongoose, { Types } from "mongoose";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { requireEventSource } from "../../src/config/eventSource.js";
import { createRedisConnection } from "../../src/config/redis.js";
import { Post } from "../../src/models/Post.js";
import { PublishingExecution } from "../../src/models/PublishingExecution.js";
import { quick, randomizer, seed, startStack, summary, wait, words, writeReport } from "./stack.js";

let stack: Awaited<ReturnType<typeof startStack>>;
let data: Awaited<ReturnType<typeof seed>>;
const redis = createRedisConnection();
beforeAll(async () => { data = await seed(); stack = await startStack(); }, 90_000);
afterAll(async () => { redis.disconnect(); await stack?.stop(); }, 60_000);

const seconds = quick ? { warmup: 5, load: 20 } : { warmup: 60, load: 600 };
const budgets = { list: 300, detail: 300, calendar: 500, search: 500 };
type Kind = keyof typeof budgets;
const schedule = (content: string, delayMs: number) => {
  const scheduledAt = new Date(Date.now() + delayMs);
  return Post.create({ content, postType: "TEXT", threadsAccountId: data.accounts[0], status: "SCHEDULED",
    scheduledAt, scheduleConfig: { pattern: "ONCE", scheduledAt } });
};

// Runs `work` at a fixed rate. A slow answer does not delay the next request.
function every(ms: number, work: (n: number) => Promise<unknown>) {
  const pending = new Set<Promise<unknown>>();
  let n = 0;
  const timer = setInterval(() => {
    const task = work(n++).finally(() => pending.delete(task));
    pending.add(task);
  }, ms);
  return async () => { clearInterval(timer); await Promise.all(pending); };
}

async function stream(accountId?: Types.ObjectId) {
  const abort = new AbortController();
  const response = await fetch(`${stack.origin}/api/events${accountId ? `?accountId=${accountId}` : ""}`, { signal: abort.signal });
  const reader = response.body!.getReader();
  const state = { events: 0, ended: false, close: () => abort.abort() };
  void (async () => {
    while (!(await reader.read()).done) state.events++;
  })().catch(() => undefined).finally(() => { state.ended = true; });
  return state;
}

// Covers: REQ-PUSH-004, SCN-PUSH-004-1, REQ-WAKE-001, REQ-WAKE-002, REQ-PUSH-005
it("meets the release budgets under the reference load", { timeout: 25 * 60_000 }, async () => {
  const db = mongoose.connection.db!;
  const { next, pick } = randomizer(7);
  const failures: string[] = [];
  const samples: Record<Kind, number[]> = { list: [], detail: [], calendar: [], search: [] };
  let measuring = false;

  // One page watches a draft that changes every five seconds.
  const watched = await Post.create({ content: "fresh-start", postType: "TEXT", status: "DRAFT", threadsAccountId: data.accounts[1] });
  const { page, requests, live } = await stack.open("/studio-v2");
  await page.getByRole("button", { name: /^Drafts/ }).click();
  await page.locator(".item").filter({ hasText: "fresh-start" }).waitFor();
  await page.evaluate(() => {
    const seen: Record<string, number> = {};
    Object.assign(window, { seen });
    new MutationObserver(() => {
      const token = document.querySelector(".item .excerpt")?.textContent ?? "";
      seen[token] ??= Date.now();
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  const streams = await Promise.all(Array.from({ length: 9 }, (_, i) => stream(i % 3 ? data.accounts[i] : undefined)));
  const plans = () => db.collection("system.profile").find({
    ns: { $in: [Post.collection, PublishingExecution.collection].map((c) => `${db.databaseName}.${c.collectionName}`) },
  }).toArray();
  await db.command({ profile: 1, slowms: 0, filter: { planSummary: /COLLSCAN/ } });
  // The check must see a scan, or an empty list proves nothing.
  await Post.findOne({ content: "absent" });
  await vi.waitFor(async () => expect(await plans()).toHaveLength(1));

  const kinds: Kind[] = ["list", "detail", "list", "search", "detail", "list", "calendar", "detail", "list", "search"];
  const month = new Date().toISOString().slice(0, 7);
  const stopReads = every(100, async (n) => {
    const kind = kinds[n % kinds.length];
    const target = pick(data.published);
    const scope = next() < 0.5 ? `accountId=${target.threadsAccountId}&` : "";
    const url = {
      list: `/desk?${scope}folder=${pick(["ALL", "ATTENTION", "DRAFT", "SCHEDULED", "PUBLISHED"])}`, detail: `/desk/${target._id}`,
      calendar: `/desk/calendar?${scope}month=${month}&timeZone=Asia/Saigon`, search: `/desk?${scope}q=${pick(words)}`,
    }[kind];
    const started = performance.now();
    try {
      const response = await fetch(`${stack.origin}/api${url}`);
      await response.arrayBuffer();
      if (!response.ok) failures.push(`${kind} ${response.status}`);
      if (measuring) samples[kind].push(performance.now() - started);
    } catch { failures.push(kind + " failed"); }
  });
  const stopWrites = every(200, (n) => Post.updateOne({ _id: pick(data.ids) }, { $set: { topic: "topic " + n } }));
  await wait(seconds.warmup * 1000);

  measuring = true;
  const memory = [stack.memoryMb(stack.api)];
  const committed: Record<string, number> = {};
  const stopFresh = every(5000, async (n) => {
    await Post.updateOne({ _id: watched._id }, { $set: { content: "fresh-" + n } });
    committed["fresh-" + n] = Date.now();
  });
  const stopDispatch = every(quick ? 4000 : 10_000, (n) => schedule("dispatch-" + n, 3000));
  const stopMemory = every(10_000, async () => { memory.push(stack.memoryMb(stack.api)); });
  await wait(seconds.load * 1000);
  await Promise.all([stopFresh(), stopDispatch(), stopMemory()]);
  await wait(5000);
  measuring = false;
  await Promise.all([stopReads(), stopWrites()]);
  const scans = (await plans()).filter(({ appName }) => ["index", "worker"].includes(appName)).map(({ appName, ns, command }) =>
    `${appName} ${String(ns).split(".")[1]} ${JSON.stringify(Object.keys(command?.filter ?? command?.pipeline?.[0]?.$match ?? {}))}`);
  await db.command({ profile: 0 });

  const seen = await page.evaluate(() => (window as unknown as { seen: Record<string, number> }).seen);
  const fresh = Object.entries(committed).map(([token, at]) => (seen[token] ?? Infinity) - at);
  const dispatched = await Post.find({ content: /^dispatch-/ }).lean();
  const runs = await PublishingExecution.find({ postId: { $in: dispatched.map(({ _id }) => _id) } }).lean();
  const delays = runs.map((run) => +run.queuedAt! - +run.occurrenceAt!);
  const early = runs.filter((run) => +run.createdAt < +run.occurrenceAt!).length;
  expect(streams.every(({ ended, events }) => !ended && events > 1)).toBe(true);

  // 100 changes to visible posts within 100 ms.
  await live();
  await wait(2000);
  const visible = await Post.find({ status: "DRAFT" }).sort({ createdAt: -1, _id: -1 }).limit(20);
  const burstAt = Date.now();
  await Promise.all(Array.from({ length: 100 }, (_, i) =>
    Post.collection.updateOne({ _id: visible[i % 20]._id }, { $set: { content: "burst " + Math.floor(i / 20) }, $inc: { revision: 1 } })));
  const burstMs = Date.now() - burstAt;
  await wait(3000);
  const burst = requests.filter(({ at }) => at >= burstAt);
  const listReads = burst.filter(({ path }) => path === "/api/desk").length;
  const detailReads = burst.filter(({ path }) => path.startsWith("/api/desk/")).length;
  const shown = await page.locator(".item .excerpt").allInnerTexts();
  const stored = (await Post.find({ _id: { $in: visible.map(({ _id }) => _id) } }).sort({ createdAt: -1, _id: -1 })).map(({ content }) => content);

  // Closed streams must leave nothing behind.
  const baseline = Number(stack.connections());
  for (let i = 0; i < 10; i++) {
    const batch = await Promise.all(Array.from({ length: 10 }, () => stream()));
    for (const each of batch) each.close();
  }
  await wait(5000);
  const leaked = Number(stack.connections()) - baseline;

  // Both dependencies fail while a backlog waits.
  const backlog = 120;
  await db.admin().command({ replSetStepDown: 5, force: true }).catch(() => undefined);
  await vi.waitFor(async () => { await requireEventSource(mongoose.connection.db!); }, { timeout: 60_000, interval: 50 });
  await redis.call("CLIENT", "KILL", "TYPE", "normal");
  const readyAt = Date.now();
  await Promise.all(Array.from({ length: backlog }, (_, i) => schedule("backlog-" + i, -1000)));
  const ids = (await Post.find({ content: /^backlog-/ }, "_id").lean()).map(({ _id }) => _id);
  const queued = () => PublishingExecution.countDocuments({ postId: { $in: ids }, queuedAt: { $ne: null } });
  await vi.waitFor(async () => expect(await queued()).toBeGreaterThan(0), { timeout: 60_000, interval: 50 });
  const recoveryMs = Date.now() - readyAt;
  await vi.waitFor(async () => expect(await queued()).toBe(backlog), { timeout: 120_000, interval: 100 });
  const drainMs = Date.now() - readyAt;
  await live();

  const sends = await db.collection("sends").aggregate([{ $group: { _id: "$container", n: { $sum: 1 } } }]).toArray();
  const repeated = sends.filter(({ n }) => n > 1).length;
  const latency = Object.fromEntries(Object.entries(samples).map(([kind, values]) => [kind, summary(values)])) as Record<Kind, ReturnType<typeof summary>>;
  const result = {
    workload: { posts: data.ids.length, accounts: data.accounts.length, streams: streams.length + 1, readsPerSecond: 10, writesPerSecond: 5, ...seconds },
    latencyMs: latency, errors: failures.length, freshnessMs: summary(fresh),
    dispatchMs: { ...summary(delays), scheduled: dispatched.length, early }, collectionScans: [...new Set(scans)],
    burst: { changes: 100, ms: burstMs, listReads, detailReads }, reconnects: { count: 100, leakedConnections: leaked },
    recovery: { startMs: recoveryMs, backlog, enqueuedMs: drainMs }, sends: sends.length, repeatedSends: repeated,
    apiMemoryMb: { start: Math.round(memory[0]), end: Math.round(memory.at(-1)!), max: Math.round(Math.max(...memory)) },
  };
  await writeReport("load", result);

  expect(failures).toEqual([]);
  for (const kind of Object.keys(budgets) as Kind[]) expect(latency[kind].p95, kind).toBeLessThanOrEqual(budgets[kind]);
  expect(result.freshnessMs.p95).toBeLessThanOrEqual(2000);
  expect(runs).toHaveLength(dispatched.length);
  expect(early).toBe(0);
  expect(result.dispatchMs.p95).toBeLessThanOrEqual(2000);
  expect(result.collectionScans).toEqual([]);
  expect(listReads).toBeGreaterThan(0);
  expect(Math.max(listReads, detailReads)).toBeLessThanOrEqual(2);
  expect(shown).toEqual(stored);
  expect(leaked).toBeLessThanOrEqual(0);
  expect(recoveryMs).toBeLessThanOrEqual(5000);
  expect(repeated).toBe(0);
  // Growth after the warmup is the sign of a leak.
  expect(result.apiMemoryMb.max - result.apiMemoryMb.start).toBeLessThanOrEqual(100);
});
