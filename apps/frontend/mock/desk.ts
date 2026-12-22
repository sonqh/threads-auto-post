import { createHash, randomUUID } from "node:crypto";
import type { CalendarResult, DeskAction, DeskDetail, DeskItem, DeskResult, Folder } from "../../../shared/desk";
import { allowedActions } from "../../backend/src/services/deskActions.ts";
import type { ScheduleConfig } from "../src/types.ts";
import type { MockPost } from "./fixtures.ts";
import type { MockStore } from "./store.ts";

// Mirrors the routes in apps/backend/src/routes/desk.ts. A Studio test compares both.
export class MockError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
const invalid = (): never => { throw new MockError(400, "Invalid desk query"); };
const conflict = (): never => { throw new MockError(409, "Post or account changed. Refresh and review before retrying."); };
const retryLimit = 4;

function parameters(search: URLSearchParams, keys: string[]) {
  const params: Record<string, string | undefined> = {};
  for (const [name, value] of search) {
    if (!keys.includes(name) || !value.trim()) invalid();
    params[name] = value.trim();
  }
  return params;
}

function item(post: MockPost): DeskItem {
  const replying = post.commentStatus === "PENDING" || post.commentStatus === "POSTING";
  const date = (value?: string | Date) => value && new Date(value).toISOString();
  return {
    _id: post._id, revision: post.revision, threadsAccountId: post.threadsAccountId, content: post.content.slice(0, 240),
    postType: post.postType as DeskItem["postType"], status: post.status as DeskItem["status"],
    commentStatus: post.commentStatus ?? "NONE", createdAt: date(post.createdAt)!, scheduledAt: date(post.scheduledAt),
    publishedAt: date(post.publishedAt), threadsPostId: post.threadsPostId,
    publishingNeedsReview: !!post.publishingNeedsReview, commentNeedsReview: !!post.commentNeedsReview,
    review: !!(post.publishingNeedsReview || post.commentNeedsReview),
    running: post.status === "PUBLISHING" || (post.status === "SCHEDULED" && !!post.publishingExecutionId) || replying,
  };
}

const folders: Record<Folder, (post: DeskItem) => boolean> = {
  ALL: () => true,
  ATTENTION: p => p.status === "FAILED" || p.commentStatus === "FAILED" || p.review,
  PUBLISHING: p => p.running, DRAFT: p => p.status === "DRAFT",
  SCHEDULED: p => p.status === "SCHEDULED" && !p.running && !!p.scheduledAt,
  PUBLISHED: p => p.status === "PUBLISHED",
};

function localDay(date: string | Date, timeZone?: string) {
  try { return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(date)); }
  catch { return invalid(); }
}
const words = (text: string): string[] => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

function scope(store: MockStore, accountId?: string) {
  if (accountId && !store.accounts.some(a => a.id === accountId)) throw new MockError(403, "Account unavailable");
  const owned = new Set(store.accounts.map(a => a.id));
  return store.posts.filter(p => p.threadsAccountId && (accountId ? p.threadsAccountId === accountId : owned.has(p.threadsAccountId)));
}

export function deskList(store: MockStore, search: URLSearchParams): DeskResult {
  const { accountId, folder = "ALL", type, q, day, timeZone, cursor, limit: size = "20" } =
    parameters(search, ["accountId", "folder", "type", "q", "day", "timeZone", "cursor", "limit"]);
  const limit = Number(size);
  if (!Number.isInteger(limit) || limit < 1 || limit > 50 || !Object.hasOwn(folders, folder) || (q?.length ?? 0) > 120 ||
      (type && !["TEXT", "IMAGE", "VIDEO", "CAROUSEL"].includes(type)) || !!day !== !!timeZone || (day && folder !== "SCHEDULED")) invalid();
  const terms = q ? words(q) : [];
  if (q && !terms.length) invalid();
  const scoped = scope(store, accountId).map(post => ({ post, row: item(post) }));
  const counts = Object.fromEntries(Object.entries(folders)
    .map(([key, test]) => [key, scoped.filter(({ row }) => test(row)).length])) as DeskResult["counts"];
  const [key, direction] = folder === "SCHEDULED" ? ["scheduledAt", 1] as const : ["createdAt", -1] as const;
  const order = (a: string, b: string) => a < b ? -direction : a > b ? direction : 0;
  const compare = (a: string[], b: string[]) => order(a[0], b[0]) || order(a[1], b[1]);
  const place = (row: DeskItem) => [row[key] ?? "", row._id];
  const rows = scoped.filter(({ post, row }) => folders[folder as Folder](row) && (!type || row.postType === type) &&
    (!day || localDay(row.scheduledAt!, timeZone) === day) &&
    (!q || post.threadsPostId === q || words([post.content, post.topic, post.comment].join(" ")).some(word => terms.includes(word))))
    .map(({ row }) => row).sort((a, b) => compare(place(a), place(b)));
  const binding = createHash("sha256").update(JSON.stringify([accountId, folder, type, q, day, timeZone, limit])).digest("hex");
  const [tag, ...after] = cursor ? Buffer.from(cursor, "base64url").toString().split("|") : [binding];
  if (tag !== binding || (cursor && after.length !== 2)) invalid();
  const rest = cursor ? rows.filter(row => compare(place(row), after) > 0) : rows;
  const items = rest.slice(0, limit);
  return {
    items, counts, total: rows.length, asOf: new Date().toISOString(),
    nextCursor: rest.length > limit ? Buffer.from([binding, ...place(items[limit - 1])].join("|")).toString("base64url") : undefined,
  };
}

export function deskCalendar(store: MockStore, search: URLSearchParams): CalendarResult {
  const { accountId, month, timeZone } = parameters(search, ["accountId", "month", "timeZone"]);
  const first = new Date(month + "-01T00:00:00Z");
  if (!timeZone || !Number.isFinite(+first)) invalid();
  first.setUTCDate(1 - first.getUTCDay());
  const start = first.toISOString().slice(0, 10);
  first.setUTCDate(first.getUTCDate() + 42);
  const end = first.toISOString().slice(0, 10);
  const rows = scope(store, accountId).map(item).filter(folders.SCHEDULED)
    .sort((a, b) => a.scheduledAt!.localeCompare(b.scheduledAt!));
  const days: Record<string, number> = {};
  for (const row of rows) {
    const day = localDay(row.scheduledAt!, timeZone);
    if (day >= start && day < end) days[day] = (days[day] ?? 0) + 1;
  }
  return { days, upcoming: rows.slice(0, 4), asOf: new Date().toISOString() };
}

export function deskDetail(store: MockStore, id: string, accountId?: string): DeskDetail {
  const post = scope(store, accountId).find(p => p._id === id);
  if (!post) throw new MockError(404, "Post unavailable");
  const find = (execution?: string) => execution ? store.executions.get(execution) : undefined;
  const detail: DeskDetail = {
    ...item(post), content: post.content, comment: post.comment, topic: post.topic, imageUrls: post.imageUrls, videoUrl: post.videoUrl,
    scheduleConfig: post.scheduleConfig, current: find(post.publishingExecutionId), latest: find(post.latestPublishedExecutionId),
    error: post.status === "FAILED" ? "Publication failed" : undefined,
    commentError: post.commentStatus === "FAILED" ? "Reply delivery failed" : undefined,
    allowedActions: [],
  };
  const active = store.accounts.some(a => a.id === post.threadsAccountId && a.status === "ACTIVE");
  detail.allowedActions = allowedActions(detail, active, retryLimit);
  return detail;
}

const later = (work: () => void, ms: number) => { setTimeout(work, ms).unref(); };

// Simulates acceptance, dispatch and confirmation. The browser learns about each step from the stream.
function publish(store: MockStore, post: MockPost, id: string) {
  const attempt = (store.executions.get(id)?.attempt ?? 0) + 1;
  const execution = { id, accountId: post.threadsAccountId, state: "QUEUED", attempt, replyAttempts: 0 } as const;
  store.executions.set(id, execution);
  store.update(post, { status: "PUBLISHING", publishingExecutionId: id, error: undefined });
  store.enqueue(() => {
    const queued = { ...execution, queuedAt: new Date().toISOString() };
    store.executions.set(id, queued);
    store.changed(post);
    later(() => {
      store.executions.set(id, { ...queued, state: "RUNNING" });
      store.changed(post);
    }, 1200);
    later(() => {
      const platformPostId = "threads-" + post._id;
      store.executions.set(id, { ...queued, state: "SUCCEEDED", platformPostId,
        ...(post.comment && { replyState: "POSTED", replyAttempts: 1 }) });
      store.update(post, {
        status: "PUBLISHED", threadsPostId: platformPostId, latestPublishedExecutionId: id, publishingExecutionId: undefined,
        publishedAt: new Date().toISOString(), commentStatus: post.comment ? "POSTED" : "NONE",
      });
    }, 3000);
  });
}

function reply(store: MockStore, post: MockPost, id: string) {
  const execution = store.executions.get(id)!;
  store.update(post, { commentStatus: "PENDING", commentError: undefined });
  store.enqueue(() => {
    later(() => {
      store.executions.set(id, { ...execution, replyState: "POSTING", replyAttempts: execution.replyAttempts + 1 });
      store.update(post, { commentStatus: "POSTING" });
    }, 600);
    later(() => {
      store.executions.set(id, { ...execution, replyState: "POSTED", replyAttempts: execution.replyAttempts + 1 });
      store.update(post, { commentStatus: "POSTED" });
    }, 2000);
  });
}

export interface DeskCommand {
  accountId?: unknown;
  revision?: unknown;
  action?: unknown;
  executionId?: unknown;
  targetAccountId?: string;
  schedule?: ScheduleConfig;
  fields?: Partial<MockPost>;
}
export function deskAction(store: MockStore, id: string, input: DeskCommand) {
  const { accountId, revision, action, executionId, targetAccountId, schedule, fields } = input;
  if (typeof accountId !== "string" || typeof revision !== "number" || typeof action !== "string" ||
      !["publish", "retry", "reply", "edit", "schedule", "cancel"].includes(action)) return invalid();
  const post = store.posts.find(p => p._id === id && p.threadsAccountId === accountId);
  if (!post) return conflict();
  const detail = deskDetail(store, id, accountId);
  const expected = action === "reply" ? detail.latest?.id : detail.current?.id;
  if (detail.revision !== revision || !detail.allowedActions.includes(action as DeskAction) || executionId !== expected) conflict();
  switch (action as DeskAction) {
    case "publish":
    case "retry": {
      const execution = expected ?? "preview-" + randomUUID();
      publish(store, post, execution);
      return { ...(action === "publish" && { success: true }), accepted: true, executionId: execution };
    }
    case "reply":
      reply(store, post, expected!);
      return { accepted: true, executionId: expected };
    case "schedule":
      if (!schedule || !(Date.parse(schedule.scheduledAt) > Date.now())) throw new MockError(400, "Invalid schedule");
      store.update(post, { status: "SCHEDULED", scheduledAt: schedule.scheduledAt, scheduleConfig: schedule });
      break;
    case "cancel":
      store.update(post, { status: "DRAFT", scheduledAt: undefined, scheduleConfig: undefined });
      break;
    case "edit":
      if (!fields?.content?.trim() || fields.content.length > 500) invalid();
      if (targetAccountId && !store.accounts.some(a => a.id === targetAccountId && a.status === "ACTIVE")) conflict();
      store.update(post, { ...fields, threadsAccountId: targetAccountId ?? accountId });
  }
  return deskDetail(store, id);
}
