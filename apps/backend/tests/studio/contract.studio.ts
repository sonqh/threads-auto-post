import express from "express";
import { once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { Types } from "mongoose";
import { afterAll, beforeAll, expect, it } from "vitest";
import { mockApi } from "../../../frontend/mock/api.js";
import { Post } from "../../src/models/Post.js";
import { PublishingExecution } from "../../src/models/PublishingExecution.js";
import { ThreadsCredential } from "../../src/models/ThreadsCredential.js";
import { deskRouter } from "../../src/routes/desk.js";
import postsRouter from "../../src/routes/posts.js";

const servers: ReturnType<typeof createServer>[] = [];
async function listen(handler: RequestListener) {
  const server = createServer(handler).listen(0, "127.0.0.1");
  servers.push(server);
  await once(server, "listening");
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
const accountId = new Types.ObjectId().toString();
let real: string, mock: string;
beforeAll(async () => {
  await Promise.all([Post.init(), PublishingExecution.init()]);
  await ThreadsCredential.collection.insertOne({
    _id: new Types.ObjectId(accountId), threadsUserId: "contract", userId: process.env.ADMIN_USER_ID || "admin", status: "ACTIVE",
  });
  const app = express();
  app.set("query parser", "extended");
  app.use(express.json());
  app.use("/desk", deskRouter);
  app.use("/posts", postsRouter);
  real = await listen(app);
  const handler = mockApi();
  mock = await listen((req, res) => { void handler(req as Parameters<typeof handler>[0], res, () => res.end()); });
});
afterAll(() => { for (const server of servers) server.close(); });

// Names and types of every field, without the values.
function shape(value: unknown): unknown {
  if (Array.isArray(value)) return value.length ? [shape(value[0])] : [];
  if (!value || typeof value !== "object") return typeof value;
  return Object.fromEntries(Object.entries(value).sort().map(([key, field]) => [key, shape(field)]));
}

interface Answer { step: string; status: number; body: unknown }
async function scenario(origin: string, account: string) {
  const answers: Answer[] = [];
  async function call(step: string, path: string, body?: object) {
    const response = await fetch(origin + path, body && {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const data = await response.json();
    answers.push({ step, status: response.status, body: response.ok ? shape(data) : "error" in data });
    return data;
  }
  const scope = `accountId=${account}`;
  const unknown = "f".repeat(24);
  const created = [];
  for (const content of ["zebra one", "zebra two", "zebra three"]) {
    const response = await fetch(origin + "/posts", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content, comment: "reply", topic: "topic", postType: "TEXT", threadsAccountId: account }) });
    created.push((await response.json())._id);
  }
  const page = await call("first page", `/desk?${scope}&folder=DRAFT&q=zebra&limit=2`);
  await call("next page", `/desk?${scope}&folder=DRAFT&q=zebra&limit=2&cursor=${page.nextCursor}`);
  await call("foreign cursor", `/desk?${scope}&limit=2&cursor=${page.nextCursor}`);
  for (const query of ["folder=NOPE", "limit=0", "limit=51", "q=!!!", "day=2030-01-01", "unknown=1", "type=GIF", "q="]) {
    await call(query, `/desk?${scope}&${query}`);
  }
  await call("unknown account", `/desk?accountId=${unknown}`);
  await call("unknown post", `/desk/${unknown}?${scope}`);

  const [id] = created;
  const read = () => call("detail", `/desk/${id}?${scope}`);
  let post = await read();
  expect(post.allowedActions).toEqual(["edit", "publish", "schedule"]);
  const act = (step: string, action: string, body: object = {}) =>
    call(step, `/desk/${id}/actions`, { action, accountId: account, revision: post.revision, ...body });
  const schedule = { pattern: "ONCE", scheduledAt: "2099-01-10T02:00:00.000Z", time: "09:00", timeZone: "Asia/Saigon" };
  await act("missing revision", "publish", { revision: undefined });
  await act("unknown action", "burn");
  await act("ineligible", "retry");
  await act("wrong execution", "publish", { executionId: "other" });
  await act("past schedule", "schedule", { schedule: { ...schedule, scheduledAt: "2001-01-01T00:00:00.000Z" } });
  await act("empty edit", "edit", { fields: { content: " " } });
  await act("edit", "edit", { fields: { content: "zebra edited", comment: "reply" } });
  await act("stale", "publish");
  post = await read();
  await act("schedule", "schedule", { schedule });
  const calendar = await call("calendar", `/desk/calendar?${scope}&month=2099-01&timeZone=Asia/Saigon`);
  expect(calendar.days).toEqual({ "2099-01-10": 1 });
  await call("day", `/desk?${scope}&folder=SCHEDULED&day=2099-01-10&timeZone=Asia/Saigon`);
  await call("calendar without a zone", `/desk/calendar?${scope}&month=2099-01`);
  post = await read();
  expect(post.allowedActions).toEqual(["cancel"]);
  await act("cancel", "cancel");
  post = await read();
  await act("publish", "publish");
  await act("repeated publish", "publish");
  post = await read();
  expect(post).toMatchObject({ status: "PUBLISHING", running: true, allowedActions: [], current: { state: "QUEUED" } });
  return answers;
}

// Covers: REQ-DESK-001, REQ-DESK-002, REQ-DESK-003
it("the mock and the API give the same answers to the desk", async () => {
  const [expected, actual] = await Promise.all([scenario(real, accountId), scenario(mock, "mock-account-2")]);
  expect(expected.slice(0, 3).map(({ step, status }) => [step, status])).toEqual([
    ["first page", 200], ["next page", 200], ["foreign cursor", 400],
  ]);
  expect(actual).toEqual(expected);
});
