import { randomUUID } from "node:crypto";
import type { Command, DeskPage, Entry, Folder } from "../src/studio-v2/contract.ts";
import type { seed, MockPost } from "./fixtures.ts";

type Store = ReturnType<typeof seed>;
const attention = (p: Entry) => p.review || p.status === "FAILED" || p.commentStatus === "FAILED";

function project(post: MockPost, accounts: Store["accounts"]): Entry {
  const review = Boolean(post.publishingNeedsReview || post.commentNeedsReview);
  const running = post.status === "PUBLISHING" || post.commentStatus === "PENDING" ||
    post.commentStatus === "POSTING" || (post.status === "SCHEDULED" && !!post.publishingExecutionId);
  const active = accounts.some(a => a.id === post.threadsAccountId && a.status === "ACTIVE");
  let command: Command | undefined;
  if (active && !running && !review) {
    if (post.commentStatus === "FAILED" && post.threadsPostId && post.latestPublishedExecutionId) command = "reply";
    else if (!post.threadsPostId && post.status === "FAILED" && post.publishingExecutionId) command = "retry";
    else if (!post.threadsPostId && post.status === "DRAFT") command = "publish";
  }
  return { ...post, command, running, review };
}

export function deskPage({ posts, accounts }: Store, params: URLSearchParams): DeskPage {
  const account = params.get("account");
  const scoped = posts.filter(p => !account || p.threadsAccountId === account).map(p => project(p, accounts));
  const folder = params.get("folder");
  const text = params.get("q")?.trim().toLowerCase();
  const type = params.get("type");
  const start = Number(params.get("start"));
  const end = Number(params.get("end"));
  const counts: Record<Folder, number> = { ALL: scoped.length, ATTENTION: 0, PUBLISHING: 0, DRAFT: 0, SCHEDULED: 0, PUBLISHED: 0 };
  const upcoming = scoped.filter(p => p.status === "SCHEDULED" && p.scheduledAt && !p.publishingExecutionId)
    .sort((a, b) => +new Date(a.scheduledAt!) - +new Date(b.scheduledAt!));
  for (const post of scoped) {
    if (attention(post)) counts.ATTENTION++;
    if (post.running) counts.PUBLISHING++;
    if (post.status === "DRAFT" || post.status === "PUBLISHED") counts[post.status]++;
  }
  counts.SCHEDULED = upcoming.length;
  const rows = (folder === "SCHEDULED" ? upcoming : scoped).filter(p => {
    if (folder === "ATTENTION" ? !attention(p) : folder === "PUBLISHING" ? !p.running :
      folder && folder !== "ALL" && folder !== p.status) return false;
    if (type && type !== p.postType) return false;
    if (start && end && (!p.scheduledAt || +new Date(p.scheduledAt) < start || +new Date(p.scheduledAt) >= end)) return false;
    return !text || [p.content, p.topic, p.comment, p.threadsPostId].join(" ").toLowerCase().includes(text);
  });
  const limit = 8;
  const focusId = params.get("focus");
  const focus = rows.findIndex(post => post._id === focusId);
  const lastPage = Math.max(0, Math.ceil(rows.length / limit) - 1);
  const requested = Math.max(0, Math.floor(Number(params.get("offset")) / limit) || 0);
  const offset = (focus >= 0 ? Math.floor(focus / limit) : Math.min(requested, lastPage)) * limit;
  return {
    items: rows.slice(offset, offset + limit), counts, offset, limit, total: rows.length, upcoming,
  };
}

// Simulate acceptance, dispatch and confirmation independently of browser polling.
export function submit(store: Store, id: string, action: string, revision: string | undefined,
  changed: (accountId?: string, postId?: string) => void) {
  const post = store.posts.find(p => p._id === id);
  if (!post || post.updatedAt !== revision || project(post, store.accounts).command !== action) return null;
  const executionId = action === "reply" ? post.latestPublishedExecutionId
    : action === "retry" ? post.publishingExecutionId : "preview-" + randomUUID();
  const now = () => new Date().toISOString();
  const save = () => {
    post.updatedAt = now();
    changed(post.threadsAccountId, id);
  };
  if (action === "reply") {
    post.commentStatus = "POSTING";
    delete post.commentError;
    setTimeout(() => {
      if (post.latestPublishedExecutionId !== executionId || post.commentStatus !== "POSTING") return;
      post.commentStatus = "POSTED";
      save();
    }, 3200).unref();
  } else {
    post.status = "PUBLISHING";
    post.publishingExecutionId = executionId;
    post.publishingProgress = { status: "pending", currentStep: "Waiting for worker" };
    delete post.error;
    setTimeout(() => {
      if (post.publishingExecutionId !== executionId || post.status !== "PUBLISHING") return;
      post.publishingProgress = { status: "publishing", currentStep: "Sending to Threads" };
      save();
    }, 2000).unref();
    setTimeout(() => {
      if (post.publishingExecutionId !== executionId || post.status !== "PUBLISHING") return;
      post.status = "PUBLISHED";
      post.publishedAt = now();
      post.latestPublishedExecutionId = executionId;
      post.threadsPostId = "threads-" + id;
      post.publishingProgress = { status: "published", completedAt: now() };
      post.commentStatus = post.comment ? "POSTED" : "NONE";
      save();
    }, 5000).unref();
  }
  save();
  return { accepted: true, executionId };
}
