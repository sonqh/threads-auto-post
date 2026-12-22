import { allowedActions } from "./deskActions.js";
import { retryLimit } from "./CommentPublishingService.js";
import { createHash } from "node:crypto";
import { Types, type FilterQuery } from "mongoose";
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import type { Attempt, CalendarResult, DeskDetail, DeskItem, DeskResult } from "../../../../shared/desk.js";
import { Post, type IPost } from "../models/Post.js";
import { PublishingExecution, type PublishingExecutionData } from "../models/PublishingExecution.js";
import { ThreadsCredential } from "../models/ThreadsCredential.js";

// REQ-DESK-001
export class DeskError extends Error {
  constructor(public readonly status: number, message: string) { super(message); }
}
export function invalid(): never { throw new DeskError(400, "Invalid desk query"); }

export function objectId(id: string) {
  if (!/^[a-f\d]{24}$/i.test(id)) invalid();
  return new Types.ObjectId(id);
}

type Query = Record<string, string>;
export function deskParams(raw: Record<string, unknown>, keys: string[]): Query {
  const params: Query = {};
  for (const [name, value] of Object.entries(raw)) {
    if (!keys.includes(name) || typeof value !== "string" || !value.trim()) invalid();
    params[name] = value.trim();
  }
  return params;
}

// Only the configured trusted operator's account IDs may reach a query.
export async function deskScope(userId: string, accountId?: string) {
  if (accountId) objectId(accountId);
  const credentials = await ThreadsCredential.find({ userId }, "_id status").lean();
  const ids = credentials.map(c => c._id);
  if (accountId && !ids.some(id => id.equals(accountId))) throw new DeskError(403, "Account unavailable");
  return {
    credentials,
    where: { threadsAccountId: accountId ? objectId(accountId) : { $in: ids } },
  };
}
export type DeskScope = Awaited<ReturnType<typeof deskScope>>;

function range(day: string, zone: string, month = false) {
  if (!zone || !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/.test(zone) || !/^\d{4}-\d{2}-\d{2}$/.test(day)) invalid();
  const date = new Date(day + "T00:00:00Z");
  if (!Number.isFinite(+date) || date.toISOString().slice(0, 10) !== day) invalid();
  try { new Intl.DateTimeFormat("en", { timeZone: zone }); } catch { invalid(); }
  if (month) date.setUTCDate(1 - date.getUTCDay());
  const local = () => fromZonedTime(date.toISOString().slice(0, 10) + "T00:00:00", zone);
  const start = local();
  date.setUTCDate(date.getUTCDate() + (month ? 42 : 1));
  return { $gte: start, $lt: local() };
}

const scheduled = { status: "SCHEDULED", publishingExecutionId: null, scheduledAt: { $type: "date" } };
const running = { $or: [
  { status: "PUBLISHING" }, { status: "SCHEDULED", publishingExecutionId: { $ne: null } },
  { commentStatus: { $in: ["PENDING", "POSTING"] } },
] };
const attention = { $or: [
  { status: "FAILED" }, { commentStatus: "FAILED" }, { publishingNeedsReview: true }, { commentNeedsReview: true },
] };
const folders: Record<string, FilterQuery<IPost>> = {
  ALL: {}, ATTENTION: attention, PUBLISHING: running, DRAFT: { status: "DRAFT" },
  SCHEDULED: scheduled, PUBLISHED: { status: "PUBLISHED" },
};
const fields = "revision threadsAccountId content postType status commentStatus createdAt scheduledAt publishedAt threadsPostId publishingNeedsReview commentNeedsReview publishingExecutionId";
type Row = Pick<IPost, "revision" | "content" | "postType" | "status" | "commentStatus" | "createdAt" |
  "scheduledAt" | "publishedAt" | "threadsPostId" | "publishingNeedsReview" | "commentNeedsReview" |
  "threadsAccountId" | "publishingExecutionId"> & { _id: Types.ObjectId };

function summary(p: Row): DeskItem {
  return {
    _id: String(p._id), revision: p.revision ?? 0, threadsAccountId: p.threadsAccountId?.toString(),
    content: p.content.slice(0, 240), postType: p.postType, status: p.status, commentStatus: p.commentStatus ?? "NONE",
    createdAt: p.createdAt.toISOString(), scheduledAt: p.scheduledAt?.toISOString(),
    publishedAt: p.publishedAt?.toISOString(), threadsPostId: p.threadsPostId,
    publishingNeedsReview: !!p.publishingNeedsReview, commentNeedsReview: !!p.commentNeedsReview,
    review: !!(p.publishingNeedsReview || p.commentNeedsReview),
    running: p.status === "PUBLISHING" || (p.status === "SCHEDULED" && !!p.publishingExecutionId) ||
      p.commentStatus === "PENDING" || p.commentStatus === "POSTING",
  };
}

async function totals(scope: DeskScope): Promise<DeskResult["counts"]> {
  const counts = { ALL: 0, ATTENTION: 0, PUBLISHING: 0, DRAFT: 0, SCHEDULED: 0, PUBLISHED: 0 };
  const groups = await Post.aggregate<{ _id: Pick<Row, "status" | "commentStatus"> & { reserved: boolean; review: boolean; dated: boolean }; n: number }>([
    { $match: scope.where },
    { $group: { _id: {
      status: "$status", commentStatus: "$commentStatus",
      reserved: { $ne: [{ $ifNull: ["$publishingExecutionId", null] }, null] },
      review: { $or: ["$publishingNeedsReview", "$commentNeedsReview"] },
      dated: { $eq: [{ $type: "$scheduledAt" }, "date"] },
    }, n: { $sum: 1 } } },
  ]);
  for (const { _id: g, n } of groups) {
    counts.ALL += n;
    if (g.status === "FAILED" || g.commentStatus === "FAILED" || g.review) counts.ATTENTION += n;
    if (g.status === "PUBLISHING" || (g.status === "SCHEDULED" && g.reserved) ||
        ["PENDING", "POSTING"].includes(g.commentStatus)) counts.PUBLISHING += n;
    if (g.status === "SCHEDULED" && !g.reserved && g.dated) counts.SCHEDULED += n;
    if (g.status === "PUBLISHED" || g.status === "DRAFT") counts[g.status] += n;
  }
  return counts;
}

// REQ-PUSH-004
export async function listDesk(scope: DeskScope, params: Query): Promise<DeskResult> {
  const { accountId, folder = "ALL", type, q, day, timeZone, cursor } = params;
  const limit = Number(params.limit ?? 20);
  if (!Number.isInteger(limit) || limit < 1 || limit > 50 || !Object.hasOwn(folders, folder) ||
      (type && !["TEXT", "IMAGE", "VIDEO", "CAROUSEL"].includes(type)) || q?.length > 120 ||
      !!day !== !!timeZone || (day && folder !== "SCHEDULED")) invalid();
  const filter: FilterQuery<IPost> = { ...scope.where, ...folders[folder] };
  if (type) filter.postType = type;
  if (day) filter.scheduledAt = range(day, timeZone);
  const clauses: FilterQuery<IPost>[] = [];
  if (q) {
    const words = q.match(/[\p{L}\p{N}]+/gu);
    if (!words) invalid();
    clauses.push({ $or: [{ $text: { $search: words.join(" ") } }, { threadsPostId: q }] });
  }
  if (clauses.length) filter.$and = clauses;
  const calendar = folder === "SCHEDULED";
  const key = calendar ? "scheduledAt" : "createdAt";
  const dir = calendar ? 1 : -1;
  const cmp = calendar ? "$gt" : "$lt";
  const accountKey = accountId ?? scope.credentials.map(c => c._id.toString()).sort();
  const binding = createHash("sha256")
    .update(JSON.stringify([accountKey, folder, type, q, day, timeZone, limit])).digest("hex");
  const page = { ...filter };
  if (cursor) {
    if (!/^[\w-]{1,256}$/.test(cursor)) invalid();
    const [tag, stamp, id, ...extra] = Buffer.from(cursor, "base64url").toString().split("|");
    if (tag !== binding || !stamp || !id || extra.length || !Number.isFinite(Date.parse(stamp))) invalid();
    const date = new Date(stamp);
    page.$and = [...clauses, { $or: [{ [key]: { [cmp]: date } }, { [key]: date, _id: { [cmp]: objectId(id) } }] }];
  }
  const [rows, counts, total] = await Promise.all([
    Post.find(page, fields).sort({ [key]: dir, _id: dir }).limit(limit + 1).lean(),
    totals(scope), type || q || day ? Post.countDocuments(filter) : undefined,
  ]);
  const items = rows.slice(0, limit).map(summary);
  const last = items.at(-1);
  const nextCursor = rows.length > limit && last
    ? Buffer.from([binding, last[key], last._id].join("|")).toString("base64url") : undefined;
  return { items, counts, total: total ?? counts[folder as keyof typeof counts], nextCursor, asOf: new Date().toISOString() };
}

export async function deskCalendar(scope: DeskScope, params: Query): Promise<CalendarResult> {
  const { month, timeZone } = params;
  const bounds = range(month + "-01", timeZone, true);
  const filter = { ...scope.where, ...scheduled };
  const [days, upcoming] = await Promise.all([
    Post.aggregate<{ _id: string; count: number }>([
      { $match: { ...filter, scheduledAt: bounds } },
      { $group: { _id: { $dateToString: { date: "$scheduledAt", format: "%Y-%m-%d", timezone: timeZone } }, count: { $sum: 1 } } },
    ]),
    Post.find(filter, fields).sort({ scheduledAt: 1, _id: 1 }).limit(4).lean(),
  ]);
  return { days: Object.fromEntries(days.map(d => [d._id, d.count])), upcoming: upcoming.map(summary), asOf: new Date().toISOString() };
}

function attempt(e?: PublishingExecutionData): Attempt | undefined {
  if (!e) return;
  return { id: e._id, accountId: e.accountId, state: e.state, attempt: e.dispatchAttempt,
    occurrenceAt: e.occurrenceAt?.toISOString(), queuedAt: e.queuedAt?.toISOString(),
    platformPostId: e.platformPostId, replyState: e.commentState, replyAttempts: e.commentAttempts ?? 0 };
}

export async function deskDetail(scope: DeskScope, id: string): Promise<DeskDetail> {
  const p = await Post.findOne({ ...scope.where, _id: objectId(id) },
    fields + " topic comment videoUrl imageUrls scheduleConfig latestPublishedExecutionId").lean();
  if (!p) throw new DeskError(404, "Post unavailable");
  const executions = await PublishingExecution.find({
    postId: p._id, accountId: String(p.threadsAccountId),
    _id: { $in: [p.publishingExecutionId, p.latestPublishedExecutionId].filter(Boolean) },
  }, "accountId state dispatchAttempt occurrenceAt queuedAt platformPostId commentState commentAttempts").lean();
  const config = p.scheduleConfig;
  const detail: DeskDetail = {
    ...summary(p), content: p.content, comment: p.comment, topic: p.topic, imageUrls: p.imageUrls ?? [], videoUrl: p.videoUrl,
    scheduleConfig: config?.scheduledAt ? { ...config, scheduledAt: config.scheduledAt.toISOString(), endDate: config.endDate?.toISOString() } : undefined,
    current: attempt(executions.find(e => e._id === p.publishingExecutionId)),
    latest: attempt(executions.find(e => e._id === p.latestPublishedExecutionId)),
    error: p.status === "FAILED" ? "Publication failed" : undefined,
    commentError: p.commentStatus === "FAILED" ? "Reply delivery failed" : undefined,
    allowedActions: [],
  };
  const active = scope.credentials.some(c => c._id.equals(detail.threadsAccountId) && c.status === "ACTIVE");
  if (!p.publishingExecutionId || detail.current) detail.allowedActions = allowedActions(detail, active, retryLimit);
  return detail;
}
