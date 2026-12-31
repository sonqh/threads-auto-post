import { randomUUID } from "node:crypto";
import type { Connect } from "vite";
import type { ScheduleConfig } from "../src/types.ts";
import type { MockPost } from "./fixtures.ts";
import { deskAction, deskCalendar, deskDetail, deskList, MockError, type DeskCommand } from "./desk.ts";
import { MockStore } from "./store.ts";
import { monitor } from "./monitoring.ts";

export function mockApi(): Connect.NextHandleFunction {
  let store: MockStore | undefined;
  return async (req, res) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
    const mock = store ??= new MockStore(url.origin);
    const { accounts, posts } = mock;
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
      mock.hub.connect(res, { accountId, accounts: accounts.map(a => a.id) });
      return;
    }
    const desk = (answer: () => object) => {
      try {
        const data = answer();
        send(data, "accepted" in data ? 202 : 200);
      } catch (error) {
        if (!(error instanceof MockError)) throw error;
        send({ error: error.message }, error.status);
      }
    };
    if (route === "GET /desk") return desk(() => deskList(mock, searchParams));
    if (route === "GET /desk/calendar") return desk(() => deskCalendar(mock, searchParams));
    if (route.startsWith("GET /desk/")) return desk(() => deskDetail(mock, pathname.slice(6), searchParams.get("accountId") ?? undefined));
    if (route === "GET /session") return send({ signedIn: true });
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
      const inQueue = !pathname.endsWith("/publishing");
      if (inQueue && !mock.queueAvailable) return send({ error: "Queue unavailable" }, 503);
      const result = monitor(posts, pathname.slice("/posts/monitoring/".length), limit);
      return result ? send(result) : unsupported();
    }
    if (pathname.startsWith("/credentials") || req.headers["content-type"]?.includes("multipart")) {
      return unsupported();
    }

    let body: Partial<MockPost> & Partial<ScheduleConfig> & {
      accountIds?: string[]; accountId?: string; postIds?: string[]; brief?: string; available?: boolean;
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

    // Test controls. The real API has no such routes.
    if (route === "POST /mock/queue") {
      mock.setQueue(body.available === true);
      return send({ available: mock.queueAvailable });
    }
    if (route === "POST /mock/remove-account") {
      accounts.splice(accounts.findIndex(a => a.id === body.accountId), 1);
      mock.removeAccount(body.accountId!);
      return send({ success: true });
    }
    const command = /^POST \/desk\/([^/]+)\/actions$/.exec(route);
    if (command) return desk(() => deskAction(mock, command[1], body as DeskCommand));
    const updatedAt = new Date().toISOString();
    if (route === "POST /content/suggestions") {
      return send({ text: `[Mock] ${body.brief}\n\nBạn đã thử cách nào? Chia sẻ nhé!` });
    }
    if (route === "POST /posts") {
      const draft: MockPost = {
        content: "", postType: "TEXT", imageUrls: [], threadsAccountId: accounts[0].id,
        ...body, revision: 0, status: "DRAFT", _id: randomUUID(), createdAt: updatedAt, updatedAt,
      };
      posts.unshift(draft);
      mock.changed(draft);
      return send(draft, 201);
    }
    if (route === "POST /excel/bulk-delete" && Array.isArray(body.postIds)) {
      const kept = posts.filter(p => !body.postIds?.includes(p._id));
      const deletedCount = posts.length - kept.length;
      posts.splice(0, posts.length, ...kept);
      mock.changed();
      return send({ success: true, deletedCount, message: "Deleted" });
    }

    const match = /^\/posts\/([^/]+)(?:\/([^/]+))?$/.exec(pathname);
    if (!match) return unsupported();
    const [, id, action] = match;
    const post = posts.find(p => p._id === id);
    if (!post) return send({ error: "Mock post not found" }, 404);
    const update = (fields: Partial<MockPost>) => mock.update(post, fields);
    switch (`${req.method} ${action ?? ""}`.trim()) {
      case "GET": return send(post);
      case "PUT": return send(update(body));
      case "DELETE":
        posts.splice(posts.indexOf(post), 1);
        mock.changed();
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
        const platformPostId = `threads-${id}`;
        mock.executions.set(executionId, {
          id: executionId, accountId: body.accountId ?? post.threadsAccountId, state: "SUCCEEDED", attempt: 1, platformPostId, replyAttempts: 0,
        });
        update({
          status: "PUBLISHED", threadsPostId: platformPostId, publishedAt: updatedAt,
          threadsAccountId: body.accountId ?? post.threadsAccountId,
          latestPublishedExecutionId: executionId, publishingExecutionId: undefined, error: undefined,
          commentStatus: post.comment ? "POSTED" : "NONE",
          publishingProgress: { status: "published", completedAt: updatedAt },
        });
        return send({ success: true, accepted: true, executionId, post, message: "Mock post published" });
      }
      default: return unsupported();
    }
  };
}
