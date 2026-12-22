import mongoose from "mongoose";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { Post, PostStatus, SchedulePattern, type IPost } from "../../src/models/Post.js";
import { PublishingExecution } from "../../src/models/PublishingExecution.js";
import { ChangeSource } from "../../src/services/ChangeSource.js";
import { EventDrivenScheduler } from "../../src/services/EventDrivenScheduler.js";
import { PostService } from "../../src/services/PostService.js";
import { PublishingService, type PublishingAdapter } from "../../src/services/PublishingService.js";
import { SchedulerService } from "../../src/services/SchedulerService.js";
import { WorkCoordinator, type CoordinatorOptions } from "../../src/services/WorkCoordinator.js";

const workers: { source: ChangeSource; coordinator: WorkCoordinator }[] = [];
const inMs = (ms: number) => new Date(Date.now() + ms);
const fake = () => ({
  createPostContainer: vi.fn(async () => "container"),
  waitForContainerStatus: vi.fn(async () => "FINISHED" as const),
  checkContainerStatus: vi.fn(async () => ({ status: "FINISHED" })),
  sendContainerOnce: vi.fn(async () => "receipt"),
}) satisfies PublishingAdapter;

// The queue stand-in runs an accepted execution at once, as an idle worker does.
function publisher(adapter: PublishingAdapter = fake()) {
  const accepted: { id: string; at: number }[] = [];
  const service: PublishingService = new PublishingService(async () => adapter, async (execution) => {
    accepted.push({ id: String(execution.postId), at: Date.now() });
    void service.process(execution._id);
  });
  return { service, accepted };
}
async function start(options: CoordinatorOptions) {
  const coordinator = new WorkCoordinator(options);
  const source = new ChangeSource(coordinator);
  workers.push({ source, coordinator });
  source.start();
  await vi.waitFor(() => expect(coordinator).toHaveProperty("isLive", true), 5000);
  return { source, coordinator };
}
const schedule = (scheduledAt: Date, extra: Partial<IPost> = {}) =>
  Post.create({ content: "due", postType: "TEXT", status: PostStatus.SCHEDULED, scheduledAt, ...extra });
const settle = (ms = 300) => new Promise((resolve) => setTimeout(resolve, ms));

beforeAll(async () => { await Promise.all([Post.init(), PublishingExecution.init()]); });
beforeEach(async () => { await Promise.all([Post.deleteMany({}), PublishingExecution.deleteMany({})]); });
afterEach(async () => {
  vi.restoreAllMocks();
  mongoose.set("debug", false);
  for (const { source, coordinator } of workers.splice(0)) { await source.stop(); await coordinator.stop(); }
});

// Covers: REQ-WAKE-001, SCN-WAKE-001-1
it("re-arms for an earlier post, a moved post and a deleted post across two workers", async () => {
  const { service, accepted } = publisher();
  const pair = await Promise.all([start({ publishing: service }), start({ publishing: service })]);
  const armed = (at?: Date) => vi.waitFor(() => {
    for (const { coordinator } of pair) expect(coordinator.nextWakeAt).toBe(at?.getTime());
  });
  const head = await schedule(inMs(60_000));
  await armed(head.scheduledAt);
  const earlier = await schedule(inMs(40_000));
  await armed(earlier.scheduledAt);
  const moved = inMs(80_000);
  await Post.updateOne({ _id: earlier._id }, { $set: { scheduledAt: moved } });
  await armed(head.scheduledAt);
  await Post.deleteOne({ _id: head._id });
  await armed(moved);
  await new PostService().cancelSchedule(String(earlier._id));
  await armed(undefined);
  expect(accepted).toEqual([]);

  const due = await schedule(inMs(700));
  await vi.waitFor(async () => expect(await Post.findById(due._id)).toMatchObject({ status: "PUBLISHED" }), 5000);
  await settle();
  expect(await PublishingExecution.countDocuments()).toBe(1);
  expect(await PublishingExecution.findOne()).toMatchObject({ dispatchAttempt: 1 });
  expect(accepted[0].at).toBeGreaterThanOrEqual(due.scheduledAt!.getTime());
  expect(accepted[0].at - due.scheduledAt!.getTime()).toBeLessThan(2000);
});

// Covers: REQ-WAKE-001, SCN-WAKE-001-1, SCN-WAKE-001-2
it("cannot send a schedule that was cancelled between reservation and dispatch", async () => {
  const adapter = fake();
  const held: string[] = [];
  const service = new PublishingService(async () => adapter, async (execution) => { held.push(execution._id); });
  await start({ publishing: service });
  const post = await schedule(inMs(-1000));
  await vi.waitFor(() => expect(held.length).toBeGreaterThan(0));
  await new PostService().cancelSchedule(String(post._id));
  expect(await service.process(held[0])).toMatchObject({ state: "CANCELLED" });
  expect(adapter.sendContainerOnce).not.toHaveBeenCalled();
});

// Covers: REQ-WAKE-001, SCN-WAKE-001-2
it("advances each recurrence pattern exactly once", async () => {
  const { service } = publisher();
  const { coordinator } = await start({ publishing: service });
  const now = new Date();
  const base = { timeZone: "Asia/Ho_Chi_Minh", time: "09:00", scheduledAt: new Date(now.getTime() - 86_400_000) };
  const at = inMs(-500);
  const [once, weekly, monthly, range] = await Promise.all([
    schedule(at, { scheduleConfig: { ...base, pattern: SchedulePattern.ONCE } }),
    schedule(at, { scheduleConfig: { ...base, pattern: SchedulePattern.WEEKLY, daysOfWeek: [1] } }),
    schedule(at, { scheduleConfig: { ...base, pattern: SchedulePattern.MONTHLY, dayOfMonth: 15 } }),
    schedule(at, { scheduleConfig: { ...base, pattern: SchedulePattern.DATE_RANGE, endDate: inMs(10 * 86_400_000) } }),
  ]);
  await vi.waitFor(async () => expect(await PublishingExecution.countDocuments({ projectedAt: { $ne: null } })).toBe(4), 5000);
  await settle();
  expect(await PublishingExecution.countDocuments()).toBe(4);
  expect(await Post.findById(once._id)).toMatchObject({ status: "PUBLISHED" });
  const next = await Promise.all([weekly, monthly, range].map((post) => Post.findById(post._id)));
  const local = (date: Date) => new Date(date.getTime() + 7 * 3_600_000);
  for (const post of next) {
    expect(post).toMatchObject({ status: "SCHEDULED", threadsPostId: "receipt" });
    expect(post!.scheduledAt!.getTime()).toBeGreaterThan(Date.now());
    expect(local(post!.scheduledAt!).toISOString().slice(11, 16)).toBe("09:00");
  }
  expect(local(next[0]!.scheduledAt!).getUTCDay()).toBe(1);
  expect(local(next[1]!.scheduledAt!).getUTCDate()).toBe(15);
  expect(coordinator.nextWakeAt).toBe(Math.min(...next.map((post) => post!.scheduledAt!.getTime())));
});

// Covers: REQ-WAKE-001
it("observes the same due posts as both current schedulers and changes nothing", async () => {
  const posts = await Promise.all([-5000, -1000, -10].map((ms) => schedule(inMs(ms))));
  await schedule(inMs(60_000));
  await schedule(inMs(-1000), { status: PostStatus.DRAFT });
  const before = await Post.find().sort({ _id: 1 }).lean();
  const seen = new Set<string>();
  const accept = vi.spyOn(PublishingService.prototype, "accept");
  await start({ observe: (_lane, id) => seen.add(id) });
  const expected = posts.map((post) => String(post._id)).sort();
  await vi.waitFor(() => expect([...seen].sort()).toEqual(expected));
  await settle();
  expect(accept).not.toHaveBeenCalled();
  expect(await Post.find().sort({ _id: 1 }).lean()).toEqual(before);

  for (const run of [
    () => new SchedulerService().processScheduledPosts(), () => new EventDrivenScheduler().processDuePosts(),
  ]) {
    const taken: string[] = [];
    accept.mockReset().mockImplementation(async (post) => { taken.push(String(post._id)); return {} as never; });
    await run();
    expect(taken.sort()).toEqual(expected);
  }
});

// Covers: REQ-WAKE-001, REQ-PUSH-001, SCN-PUSH-001-1
it("sets no timer without work, reads nothing while idle and splits a distant wait", async () => {
  const { service } = publisher();
  const { coordinator } = await start({ publishing: service });
  await settle();
  expect(coordinator.nextWakeAt).toBeUndefined();
  const distant = await schedule(inMs(90 * 86_400_000));
  await vi.waitFor(() => expect(coordinator.nextWakeAt).toBe(distant.scheduledAt!.getTime()));
  await settle(200);
  const reads: string[] = [];
  mongoose.set("debug", (collection: string, method: string) => { reads.push(`${collection}.${method}`); });
  await settle(1000);
  expect(reads).toEqual([]);
});

// Covers: REQ-WAKE-001, REQ-WAKE-004
it("stops claiming when the source is lost and rebuilds before it continues", async () => {
  const { service, accepted } = publisher();
  const { source, coordinator } = await start({ publishing: service });
  source.interrupt();
  await vi.waitFor(() => expect(coordinator).toHaveProperty("isLive", false));
  await schedule(inMs(-1000));
  await settle(200);
  expect(accepted).toEqual([]);
  await vi.waitFor(() => expect(accepted).toHaveLength(1), 5000);
});

// Covers: REQ-WAKE-001
it("retries a failing row a limited number of times without a busy loop", async () => {
  const { service } = publisher();
  const accept = vi.spyOn(service, "accept").mockRejectedValue(new Error("broken row"));
  const { coordinator } = await start({ publishing: service });
  const post = await schedule(inMs(-1000));
  await vi.waitFor(() => expect(accept).toHaveBeenCalledTimes(1));
  await settle(500);
  expect(accept).toHaveBeenCalledTimes(1);
  expect(coordinator.nextWakeAt).toBeGreaterThan(Date.now());
  await Post.deleteOne({ _id: post._id });
  await vi.waitFor(() => expect(coordinator.nextWakeAt).toBeUndefined());
});
