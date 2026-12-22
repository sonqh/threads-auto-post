import mongoose from "mongoose";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { requireEventSource } from "../../src/config/eventSource.js";
import { Post } from "../../src/models/Post.js";
import { quick, seed, startStack, wait, writeReport } from "./stack.js";

let stack: Awaited<ReturnType<typeof startStack>>;
let data: Awaited<ReturnType<typeof seed>>;
beforeAll(async () => { data = await seed(); stack = await startStack(); }, 90_000);
afterAll(async () => { await stack?.stop(); }, 60_000);

const minutes = quick ? 0.3 : 15;

interface Operation { appName: string; ts: Date; op: string; ns: string; command?: Record<string, unknown> }
// Every read except the blocking wait of the change stream.
async function reads(since: Date, until = new Date()) {
  const operations = await mongoose.connection.db!.collection<Operation>("system.profile")
    .find({ ts: { $gte: since, $lt: until }, appName: { $in: ["index", "worker"] } }).toArray();
  return operations.filter(({ op, command }) =>
    op === "query" || ["find", "aggregate", "count", "distinct"].some((name) => command && name in command));
}

// Covers: REQ-PUSH-001, SCN-PUSH-001-1, SCN-PUSH-001-2, REQ-PUSH-003, SCN-PUSH-003-2
it("reads nothing while idle, then recovers from a lost source without polling", { timeout: 25 * 60_000 }, async () => {
  const db = mongoose.connection.db!;
  const views = await Promise.all(["/studio-v2", "/", "/?tab=control"].map((url) => stack.open(url)));
  await wait(5000);
  // The default log holds 1 MB, and the waits of the change streams fill that within three minutes.
  await db.createCollection("system.profile", { capped: true, size: 64 * 2 ** 20 });
  await db.command({ profile: 2 });
  // The check must see a read, or a count of zero proves nothing.
  const probe = new Date();
  await fetch(stack.origin + "/api/desk");
  await vi.waitFor(async () => expect((await reads(probe)).length).toBeGreaterThan(0));
  await wait(1000);

  const start = new Date();
  const requested = () => views.flatMap(({ requests }) => requests.filter(({ at }) => at >= +start));
  await wait(minutes * 60_000);
  const idle = await reads(start);
  // The first read must still be there, or the log lost a part of the window.
  expect((await reads(probe, start)).length).toBeGreaterThan(0);
  const byApi = idle.filter(({ appName }) => appName === "index");
  // The reads of one sweep follow each other within a second.
  const sweeps = idle.filter(({ appName }) => appName === "worker").map(({ ts }) => +ts).sort((a, b) => a - b)
    .filter((ts, i, all) => !i || ts - all[i - 1] > 10_000);
  const browserRequests = requested().length;
  await Promise.all(views.map(({ live }) => live()));

  // Lose the primary. The pages may reconnect, and each reads once after the stream is ready.
  const lostAt = Date.now();
  await db.admin().command({ replSetStepDown: 5, force: true }).catch(() => undefined);
  await vi.waitFor(async () => { await requireEventSource(mongoose.connection.db!); }, { timeout: 60_000, interval: 100 });
  const primaryMs = Date.now() - lostAt;
  // Mongoose never changes a creation date, so write to the collection itself.
  await Post.collection.updateOne({ _id: data.ids[0] }, { $set: { content: "after the outage", createdAt: new Date(), status: "FAILED" } });
  await views[0].page.locator(".item").filter({ hasText: "after the outage" }).waitFor({ timeout: 60_000 });
  const visibleMs = Date.now() - lostAt - primaryMs;
  await Promise.all(views.map(({ live }) => live()));
  await wait(3000);
  const settled = new Date();
  const quietMs = quick ? 5000 : 60_000;
  await wait(quietMs);
  const afterRecovery = views.flatMap(({ requests }) => requests.filter(({ at }) => at >= +settled)).length;
  const apiAfterRecovery = (await reads(settled)).filter(({ appName }) => appName === "index").length;

  await writeReport("idle", {
    minutes, pages: views.length, browserRequests, apiReads: byApi.length, workerSweeps: sweeps.length,
    outage: { primaryMs, visibleMs, quietMs, browserRequests: afterRecovery, apiReads: apiAfterRecovery },
  });
  expect(requested().filter(({ at }) => at < lostAt)).toEqual([]);
  expect(byApi).toEqual([]);
  expect(sweeps.length).toBeLessThanOrEqual(3);
  if (!quick) expect(sweeps.length).toBeGreaterThanOrEqual(2);
  expect([afterRecovery, apiAfterRecovery]).toEqual([0, 0]);
});
