import { randomUUID } from "node:crypto";
import type { Connect } from "vite";
import { WorkspaceEvents } from "../../backend/src/services/WorkspaceEvents.ts";
import type { ScheduleConfig } from "../src/types.ts";
import { seed, type MockPost } from "./fixtures.ts";
import { deskPage, submit } from "./desk.ts";
import { monitor } from "./monitoring.ts";

export function mockApi(): Connect.NextHandleFunction {
  let store: ReturnType<typeof seed>;
  // The mock sends the same events as the API, so the pages need no other way to notice a change.
  const hub = new WorkspaceEvents();
  hub.queueChanged(true);
  hub.live();
  const changed = (accountId?: string, postId = "", moved = false) => hub.change({
    kind: "post", id: postId, postId, accountId, moved, removed: false, awaitingQueue: false, bookkeeping: false,
  });
  return async (req, res) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
    store ??= seed(url.origin);
    const { accounts, posts } = store;
    const { pathname, searchParams } = url;
    const route = `${req.method} ${pathname}`;
    const send = (data: unknown, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(data));
    };
    const unsupported = () => send({ error: "This action is unavailable in mock mode." }, 501);
    const limit = Number(searchParams.get("limit") ?? 50);
    if (route === "GET /events") {
      const accountId = searchParams.get("accountId") ?? undefined;
      if (accountId && !accounts.some(a => a.id === accountId)) return send({ error: "Account unavailable" }, 403);
      hub.connect(res, { accountId, accounts: accounts.map(a => a.id) });
      return;
    }
    if (route === "GET /desk") return send(deskPage(store, searchParams));
    if (route === "GET /credentials") return send(accounts);
    if (route === "GET /posts") {
      const account = searchParams.get("accountId");
      const status = searchParams.get("status");
      const skip = Number(searchParams.get("skip") ?? 0);
      const filtered = posts.filter(p => (!account || p.threadsAccountId === account) &&
        (status === "NEEDS_ATTENTION" ? p.status === "FAILED" || p.commentStatus === "FAILED"
          : !status || p.status === status));
      return send({ posts: filtered.slice(skip, skip + limit), total: filtered.length, skip, limit });
    }
    if (route.startsWith("GET /posts/monitoring/")) {
      const result = monitor(posts, pathname.slice("/posts/monitoring/".length), limit);
      return result ? send(result) : unsupported();
    }
    if (pathname.startsWith("/credentials") || req.headers["content-type"]?.includes("multipart")) {
      return unsupported();
    }

    let body: Partial<MockPost> & Partial<ScheduleConfig> & {
      accountIds?: string[]; accountId?: string; postIds?: string[]; brief?: string;
    };
    try {
      let raw = "";
      req.setEncoding("utf8");
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 100_000) return send({ error: "Mock payload too large" }, 413);
      }
      body = JSON.parse(raw || "{}");
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
    } catch {
      return send({ error: "Invalid mock payload" }, 400);
    }

    const command = /^POST \/desk\/([^/]+)\/(publish|retry|reply)$/.exec(route);
    if (command) {
      const result = submit(store, command[1], command[2], body.updatedAt?.toString(), changed);
      return result ? send(result, 202) : send({ error: "Post changed. Refresh before retrying." }, 409);
    }
    const updatedAt = new Date().toISOString();
    if (route === "POST /content/suggestions") {
      return send({ text: `[Mock] ${body.brief}\n\nBạn đã thử cách nào? Chia sẻ nhé!` });
    }
    if (route === "POST /posts") {
      const draft: MockPost = {
        content: "", postType: "TEXT", imageUrls: [], threadsAccountId: accounts[0].id,
        ...body, status: "DRAFT", _id: randomUUID(), createdAt: updatedAt, updatedAt,
      };
      posts.unshift(draft);
      changed(draft.threadsAccountId, draft._id);
      return send(draft, 201);
    }
    if (route === "POST /excel/bulk-delete" && Array.isArray(body.postIds)) {
      store.posts = posts.filter(p => !body.postIds?.includes(p._id));
      changed(undefined, "", true);
      return send({ success: true, deletedCount: posts.length - store.posts.length, message: "Deleted" });
    }

    const match = /^\/posts\/([^/]+)(?:\/([^/]+))?$/.exec(pathname);
    if (!match) return unsupported();
    const [, id, action] = match;
    const post = posts.find(p => p._id === id);
    if (!post) return send({ error: "Mock post not found" }, 404);
    const update = (fields: Partial<MockPost>) => {
      const owner = post.threadsAccountId;
      Object.assign(post, fields, { _id: id, updatedAt });
      changed(post.threadsAccountId, id, owner !== post.threadsAccountId);
      return post;
    };
    switch (`${req.method} ${action ?? ""}`.trim()) {
      case "GET": return send(post);
      case "PUT": return send(update(body));
      case "DELETE":
        posts.splice(posts.indexOf(post), 1);
        changed(undefined, "", true);
        return send({ success: true });
      case "POST schedule": {
        const { accountIds, pattern, scheduledAt, ...options } = body;
        if (!pattern || !scheduledAt || !Number.isFinite(Date.parse(scheduledAt))) {
          return send({ error: "Invalid schedule" }, 400);
        }
        return send(update({
          status: "SCHEDULED", scheduledAt,
          scheduleConfig: { ...options, pattern, scheduledAt },
          threadsAccountId: accountIds?.[0] ?? post.threadsAccountId,
        }));
      }
      case "POST cancel":
        return send(update({ status: "DRAFT", scheduledAt: undefined, scheduleConfig: undefined }));
      case "POST retry-comment":
        update({ commentStatus: "POSTED", commentError: undefined });
        return send({ accepted: true });
      case "POST retry":
      case "POST publish": {
        const executionId = randomUUID();
        update({
          status: "PUBLISHED", threadsPostId: `threads-${id}`, publishedAt: updatedAt,
          threadsAccountId: body.accountId ?? post.threadsAccountId,
          latestPublishedExecutionId: executionId, error: undefined,
          commentStatus: post.comment ? "POSTED" : "NONE",
          publishingProgress: { status: "published", completedAt: updatedAt },
        });
        return send({ success: true, accepted: true, executionId, post, message: "Mock post published" });
      }
      default: return unsupported();
    }
  };
}
