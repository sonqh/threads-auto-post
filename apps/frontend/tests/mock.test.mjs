import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "vite";

test("mock dev server isolates API calls and keeps edits in memory", async (t) => {
  const server = await createServer({
    configFile: "vite.mock.config.ts", cacheDir: "node_modules/.vite-mock-test", logLevel: "silent",
    server: { port: 0, hmr: false, watch: null },
  });
  t.after(() => server.close());
  assert.equal(server.config.server.proxy, undefined);
  await server.listen();
  const api = `http://127.0.0.1:${server.httpServer.address().port}/api`;
  async function request(path, method = "GET", body, status = 200) {
    const response = await fetch(api + path, { method, body: JSON.stringify(body) });
    assert.equal(response.status, status, path);
    return response.json();
  }

  const accounts = await request("/credentials");
  const accountId = accounts.find(a => a.isDefault).id;
  const page = await request(`/posts?accountId=${accountId}&skip=50&limit=5`);
  assert.equal(page.posts.length, 5);
  assert.ok(page.posts.every(p => p.threadsAccountId === accountId));
  const attention = await request("/posts?status=NEEDS_ATTENTION");
  assert.ok(attention.posts.some(p => p.commentStatus === "FAILED"));
  assert.ok(attention.posts.some(p => p.publishingNeedsReview));

  const draft = await request("/posts", "POST", { content: "Preview" }, 201);
  const path = "/posts/" + draft._id;
  await request(path, "PUT", { content: "Edited" });
  assert.equal((await request(path)).content, "Edited");
  const schedule = { pattern: "ONCE", scheduledAt: new Date(Date.now() + 3600000).toISOString() };
  assert.equal((await request(path + "/schedule", "POST", schedule)).status, "SCHEDULED");
  assert.equal((await request(path + "/cancel", "POST")).status, "DRAFT");
  await request(path + "/publish", "POST");
  assert.equal((await request(path)).status, "PUBLISHED");
  const jobs = await request("/posts/monitoring/jobs/recent");
  assert.ok(jobs.completed.some(job => job.data.postId === draft._id));
  await request(path, "DELETE");
  await request(path, "GET", undefined, 404);
  await request("/credentials/setup", "POST", {}, 501);
});
