import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createApp } from "../../src/app.js";
import { OperatorSession } from "../../src/models/OperatorSession.js";
import { Post } from "../../src/models/Post.js";
import { requireOperatorPassword } from "../../src/services/operatorSession.js";
import { WorkspaceEvents } from "../../src/services/WorkspaceEvents.js";
import { testSetup } from "./setup.js";

vi.stubEnv("STUDIO_TRUSTED_OPERATOR", "true");
const password = requireOperatorPassword();
const server = createApp(new WorkspaceEvents()).listen(0, "127.0.0.1");
const call = (path: string, { method = "GET", cookie = "", body, headers = {} }: {
  method?: string; cookie?: string; body?: object; headers?: Record<string, string>;
} = {}) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
  method, body: body && JSON.stringify(body), headers: { "Content-Type": "application/json", cookie, ...headers },
});
const signIn = (value: string, headers?: Record<string, string>) => call("/api/session", { method: "POST", body: { password: value }, headers });
const cookieOf = (response: Response) => response.headers.get("set-cookie")!.split(";")[0];

beforeAll(async () => { await testSetup.setup(); if (!server.listening) await once(server, "listening"); });
beforeEach(async () => { await Promise.all([OperatorSession.deleteMany({}), Post.deleteMany({})]); });
afterAll(async () => { server.close(); await testSetup.teardown(); });

// Covers: REQ-ACC-001, SCN-ACC-001-1
it("refuses every API route without a session and leaves data unchanged", async () => {
  const post = await Post.create({ content: "keep", postType: "TEXT" });
  const routes = [
    ["GET", "/api/session"], ["DELETE", "/api/session"], ["GET", "/api/events"], ["GET", "/api/posts"], ["GET", "/api/desk"],
    ["GET", "/api/credentials"], ["GET", "/api/accounts"], ["GET", "/api/posts/monitoring/stats"], ["GET", "/api/unknown"],
    ["POST", "/api/content/suggestions"], ["POST", "/api/excel/bulk-delete"], ["POST", "/api/credentials/setup"],
    ["DELETE", `/api/posts/${post._id}`], ["POST", `/api/posts/${post._id}/publish`], ["POST", "/api/desk/repair"],
  ];
  for (const cookie of ["", "operator_session=forged"]) {
    for (const [method, path] of routes) {
      const answer = await call(path, { method, cookie, body: method === "POST" ? { postIds: [post._id] } : undefined });
      expect([path, answer.status]).toEqual([path, 401]);
    }
  }
  expect(await Post.countDocuments()).toBe(1);
  expect((await call("/health")).status).toBe(200);
});

// Covers: REQ-ACC-001, SCN-ACC-001-2
it("opens the API until sign-out, expiry or a new password", async () => {
  const answer = await signIn(password);
  expect(answer.status).toBe(204);
  expect(answer.headers.get("set-cookie")).toMatch(/HttpOnly; SameSite=Strict$/);
  const cookie = cookieOf(answer);
  const status = async (path = "/api/session", headers = {}) => (await call(path, { cookie, headers })).status;
  for (const path of ["/api/session", "/api/posts", "/api/desk", "/api/credentials", "/api/accounts"]) expect(await status(path)).toBe(200);
  expect(await status("/api/session", { "sec-fetch-site": "same-origin" })).toBe(200);
  for (const site of ["same-site", "cross-site"]) expect(await status("/api/session", { "sec-fetch-site": site })).toBe(403);

  const [stored] = await OperatorSession.find().lean();
  expect(cookie).not.toContain(stored._id);
  vi.stubEnv("OPERATOR_PASSWORD", "another password");
  expect(await status()).toBe(401);
  vi.stubEnv("OPERATOR_PASSWORD", password);
  await OperatorSession.updateOne({}, { expiresAt: new Date(Date.now() - 1000) });
  expect(await status()).toBe(401);

  const other = cookieOf(await signIn(password, { "x-forwarded-proto": "https" }));
  const end = await call("/api/session", { method: "DELETE", cookie: other });
  expect([end.status, end.headers.get("set-cookie")]).toEqual([204, expect.stringContaining("Max-Age=0")]);
  expect((await call("/api/session", { cookie: other })).status).toBe(401);
});

// Covers: REQ-ACC-001, SCN-ACC-001-3
it("limits wrong passwords and keeps open sessions", async () => {
  expect((await call("/api/session", { method: "POST", body: { password: { $ne: "" } } })).status).toBe(400);
  const cookie = cookieOf(await signIn(password));
  for (let i = 0; i < 5; i++) expect((await signIn("wrong " + i)).status).toBe(401);
  const limited = await signIn(password);
  expect(limited.status).toBe(429);
  expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
  expect((await call("/api/session", { cookie })).status).toBe(200);
});

// Covers: REQ-ACC-001
it("refuses a missing or short password at startup", () => {
  for (const value of [undefined, "short"]) expect(() => requireOperatorPassword({ OPERATOR_PASSWORD: value })).toThrow("at least 12");
});
