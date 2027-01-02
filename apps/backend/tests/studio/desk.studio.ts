import express from "express";
import { once } from "node:events";
import { Types } from "mongoose";
import { beforeAll, expect, it } from "vitest";
import { Post } from "../../src/models/Post.js";
import { ThreadsCredential } from "../../src/models/ThreadsCredential.js";
import { deskCalendar, deskDetail, deskScope, listDesk } from "../../src/services/DeskQuery.js";
import { deskRouter } from "../../src/routes/desk.js";

const owner = process.env.ADMIN_USER_ID || "admin";
const a = new Types.ObjectId(), b = new Types.ObjectId();
const createdAt = new Date("2026-01-01T10:00:00Z");
beforeAll(async () => {
  await Post.init();
  await ThreadsCredential.collection.insertMany([a, b].map((id, index) => ({
    _id: id, threadsUserId: id.toString(), userId: index ? "another-operator" : owner, status: "ACTIVE",
  })));
  const base = { threadsAccountId: a, createdAt, updatedAt: createdAt, postType: "TEXT", status: "DRAFT" };
  await Post.collection.insertMany([
    ...Array.from({ length: 1002 }, (_, i) => ({ ...base, content: "ordinary " + i })),
    { ...base, content: "Cà phê", threadsPostId: "179123", createdAt: new Date(0), error: "private" },
    { ...base, content: "Cà phê", threadsAccountId: b },
    ...["2026-03-08T04:59:59Z", "2026-03-08T05:00:00Z", "2026-03-09T03:59:59Z", "2026-03-09T04:00:00Z"]
      .map(at => ({ ...base, status: "SCHEDULED", scheduledAt: new Date(at), content: at })),
  ]);
});

// Covers: REQ-DESK-001, SCN-DESK-001-1
it("scopes search and detail, and binds tied cursors to filters", async () => {
  const scope = await deskScope(owner);
  const result = await listDesk(scope, { q: "cà phê" });
  expect(result.total).toBe(1);
  expect(result.counts.ALL).toBe(1007);
  expect((await listDesk(scope, { q: "179123" })).items).toEqual(result.items);
  const post = await deskDetail(scope, result.items[0]._id);
  expect(post).toMatchObject({ revision: 0, content: "Cà phê", threadsAccountId: String(a) });
  expect(JSON.stringify(post)).not.toContain("private");
  const other = await Post.findOne({ threadsAccountId: b });
  await expect(deskDetail(scope, String(other?._id))).rejects.toMatchObject({ status: 404 });
  await expect(deskScope(owner, String(b))).rejects.toMatchObject({ status: 403 });
  const first = await listDesk(scope, { limit: "3" });
  const cursor = first.nextCursor!;
  const next = await listDesk(scope, { limit: "3", cursor });
  expect(first.items[2]._id > next.items[0]._id).toBe(true);
  await expect(listDesk(scope, { limit: "3", cursor, folder: "DRAFT" })).rejects.toMatchObject({ status: 400 });
});

// Covers: REQ-DESK-001, SCN-DESK-001-2
it("uses a half-open 23-hour day in both calendar and scheduled list", async () => {
  const scope = await deskScope(owner, String(a));
  const timeZone = "America/New_York";
  const calendar = await deskCalendar(scope, { timeZone, month: "2026-03" });
  expect(calendar.days).toEqual({ "2026-03-07": 1, "2026-03-08": 2, "2026-03-09": 1 });
  const list = await listDesk(scope, { folder: "SCHEDULED", timeZone, day: "2026-03-08" });
  expect(list.total).toBe(2);
  expect(list.items).toEqual(calendar.upcoming.slice(1, 3));
});

// Covers: REQ-PUSH-004, REQ-DESK-001
it("uses indexes for the scoped page and next schedule", async () => {
  for (const query of [
    Post.find({ threadsAccountId: a }).sort({ createdAt: -1, _id: -1 }).limit(21),
    Post.find({ status: "SCHEDULED", scheduledAt: { $lte: new Date() }, publishingExecutionId: null })
      .sort({ scheduledAt: 1, _id: 1 }).limit(1),
  ]) {
    const plan = await query.explain("executionStats");
    expect(JSON.stringify(plan.queryPlanner.winningPlan)).not.toContain("COLLSCAN");
    expect(plan.executionStats.totalDocsExamined).toBeLessThan(100);
  }
});

// Covers: REQ-DESK-001
it("rejects malformed input at the HTTP boundary", async () => {
  const app = express();
  app.use("/api/desk", deskRouter);
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No listener");
    for (const path of ["?limit=51", "?cursor=abc", "?folder=a&folder=b", "?accountId=x", "?folder=toString",
      "?day=2025-02-30&timeZone=UTC&folder=SCHEDULED", "/calendar?month=2026-04&timeZone=invalid", "/bad"]) {
      expect((await fetch(`http://127.0.0.1:${address.port}/api/desk${path}`)).status, path).toBe(400);
    }
  } finally { server.close(); }
});
