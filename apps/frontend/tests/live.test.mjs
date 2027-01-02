import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "playwright-core";
import { preview } from "vite";

const accounts = [
  { id: "a", accountName: "Harbor", status: "ACTIVE", isDefault: true },
  { id: "b", accountName: "Studio", status: "ACTIVE" },
];
let browser, server, origin;
before(async () => {
  server = await preview({ preview: { host: "127.0.0.1", port: 0, proxy: {} }, logLevel: "silent" });
  origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL });
});
after(async () => { await Promise.allSettled([browser?.close(), server?.close()]); });

// The page gets a controlled stream and a virtual clock. Business reads go through the network route.
async function workspace(t, { path = "/", ready = true } = {}) {
  const page = await browser.newPage({ locale: "en-US" });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  await page.clock.install({ time: new Date("2030-01-15T03:00:00Z") });
  const state = { version: 1, reads: [], writes: [], fail: false, gate: undefined };
  await page.addInitScript(() => {
    const real = window.fetch;
    const live = window.live = { opens: [], open: 0, status: 200, sequence: 0 };
    live.raw = text => live.controller?.enqueue(new TextEncoder().encode(text));
    live.send = event => live.raw(`data: ${JSON.stringify({ v: 1, generation: "g1", queueAvailable: true, sequence: live.sequence, ...event })}\n\n`);
    live.end = () => live.controller?.close();
    window.fetch = (url, options) => {
      if (!String(url).startsWith("/api/events")) return real(url, options);
      live.opens.push(String(url));
      if (live.status === 0) return Promise.reject(new TypeError("offline"));
      if (live.status !== 200) return Promise.resolve(new Response("{}", { status: live.status }));
      live.open++;
      live.sequence = 0;
      const body = new ReadableStream({ start(controller) {
        live.controller = controller;
        options.signal.addEventListener("abort", () => {
          live.open--;
          try { controller.error(new DOMException("Aborted", "AbortError")); } catch { /* It already ended. */ }
        });
      } });
      return Promise.resolve(new Response(body));
    };
  });
  await page.route("**/api/**", async route => {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    if (request.method() !== "GET") {
      state.writes.push(pathname);
      return route.fulfill({ status: 202, json: { accepted: true } });
    }
    state.reads.push(pathname);
    if (state.fail) return route.fulfill({ status: 503, json: { error: "Down" } });
    if (pathname === "/api/credentials") return route.fulfill({ json: accounts });
    if (pathname === "/api/posts") {
      const account = searchParams.get("accountId") ?? "a";
      const content = `Draft ${account} v${state.version}`;
      const gate = state.gate;
      await gate?.promise;
      return route.fulfill({ json: { total: 1, posts: [{
        _id: "p-" + account, threadsAccountId: account, content, status: "DRAFT", postType: "TEXT",
        imageUrls: [], createdAt: "2030-01-01T00:00:00Z", updatedAt: "2030-01-01T00:00:00Z",
      }] } }).catch(() => { /* The page cancelled this read. */ });
    }
    return route.fulfill({ json: pathname.includes("jobs")
      ? { active: [], completed: [], failed: [], delayed: [], scheduled: [] } : {
        status: "healthy", healthScore: 100, failureRate: 0, delayedEnqueue: 0, needsReview: 0,
        stats: { totalJobs: 0, activeJobs: 0, completedJobs: 0, failedJobs: 0, delayedJobs: 0, waitingJobs: 0 },
      } });
  });
  await page.goto(origin + path);
  const send = event => page.evaluate(e => window.live.send(e), event);
  const view = {
    page, state, send,
    status: text => page.getByRole("status").filter({ hasText: text }).waitFor(),
    posts: () => state.reads.filter(path => path === "/api/posts").length,
    invalidate: (sequence, resources = ["list"]) => send({ type: "invalidate", sequence, resources }),
    opens: () => page.evaluate(() => window.live.opens),
    live: fields => page.evaluate(f => { Object.assign(window.live, f); }, fields),
    hide: hidden => page.evaluate(value => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => value });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden),
    // Minutes of virtual time, with the comment that the server sends every 20 seconds.
    async idle(minutes, heartbeat = true) {
      for (let step = 0; step < minutes * 3; step++) {
        if (heartbeat) await page.evaluate(() => window.live.raw(": keep-alive\n\n"));
        await page.clock.runFor(20_000);
      }
      await settle();
    },
  };
  await page.waitForFunction(() => window.live.open === 1);
  if (ready) {
    await send({ type: "ready" });
    await view.status("Live");
  }
  return view;
}
// Real time for requests that a wrong implementation would send.
const settle = () => wait(80);

// Covers: REQ-PUSH-001, SCN-PUSH-001-1
for (const [name, path] of [["Posts", "/"], ["Control Center", "/?tab=control"], ["Accounts", "/?tab=settings"]]) {
  test(`${name} reads nothing during 15 idle minutes`, async t => {
    const view = await workspace(t, { path });
    await settle();
    const before = view.state.reads.length;
    assert.ok(before > 0);
    await view.idle(15);
    assert.deepEqual(view.state.reads.slice(before), []);
    assert.equal((await view.opens()).length, 1);
    await view.status("Live");
  });
}

// Covers: REQ-PUSH-001, REQ-PUSH-003, SCN-PUSH-001-2, SCN-PUSH-003-2
test("a lost stream marks data as old, blocks sending and retries only the connection", async t => {
  const view = await workspace(t);
  const before = view.state.reads.length;
  await view.live({ status: 0 });
  await view.page.evaluate(() => window.live.end());
  await view.status("Reconnecting");
  await view.idle(10, false);
  assert.equal(view.state.reads.length, before);
  const attempts = (await view.opens()).length;
  assert.ok(attempts >= 20 && attempts < 80, `${attempts} attempts in 10 minutes`);
  await view.page.getByText("Draft a v1").waitFor();
  await view.page.getByRole("button", { name: "Publish now" }).click();
  await view.page.getByText("Live updates stopped.").waitFor();
  assert.deepEqual(view.state.writes, []);

  await view.live({ status: 200 });
  view.state.version = 2;
  await view.page.clock.runFor(31_000);
  await view.page.waitForFunction(() => window.live.open === 1);
  assert.equal(await view.page.getByText("Reconnecting").count(), 1);
  await view.send({ type: "ready", generation: "g2" });
  await view.status("Live");
  await view.page.getByText("Draft a v2").waitFor();
});

// Covers: REQ-PUSH-001, SCN-PUSH-001-2
test("a silent connection is replaced after a minute", async t => {
  const view = await workspace(t);
  await view.page.clock.runFor(61_000);
  await view.status("Reconnecting");
  await view.page.clock.runFor(2100);
  await view.page.waitForFunction(() => window.live.opens.length === 2 && window.live.open === 1);
});

// Covers: REQ-PUSH-003
test("duplicates cause no read and a gap causes one full read", async t => {
  const view = await workspace(t);
  let before = view.posts();
  await view.invalidate(1);
  await view.invalidate(1);
  await view.invalidate(0);
  await settle();
  assert.equal(view.posts(), before + 1);
  await view.invalidate(2, ["monitoring"]);
  await settle();
  assert.equal(view.posts(), before + 1);
  before = view.posts();
  await view.invalidate(5, ["monitoring"]);
  await settle();
  assert.equal(view.posts(), before + 1);
});

// Covers: REQ-PUSH-003, REQ-PUSH-004, SCN-PUSH-003-1, SCN-PUSH-004-1
test("changes during a read cause one more read and the last version wins", async t => {
  const view = await workspace(t);
  const before = view.posts();
  view.state.gate = Promise.withResolvers();
  await view.invalidate(1);
  while (view.posts() === before) await wait(5);
  view.state.version = 9;
  for (let sequence = 2; sequence <= 100; sequence++) await view.invalidate(sequence);
  const { gate } = view.state;
  view.state.gate = undefined;
  gate.resolve();
  await view.page.getByText("Draft a v9").waitFor();
  await settle();
  assert.equal(view.posts(), before + 2);
});

// Covers: REQ-PUSH-002
test("a hidden page waits, then reads once when it returns", async t => {
  const view = await workspace(t);
  const before = view.state.reads.length;
  await view.hide(true);
  for (let sequence = 1; sequence <= 5; sequence++) await view.invalidate(sequence);
  await view.idle(1);
  assert.equal(view.state.reads.length, before);
  await view.hide(false);
  await settle();
  assert.equal(view.state.reads.length, before + 1);
  // A long absence can hide a dead link, so the page opens a new one.
  await view.hide(true);
  await view.idle(6);
  await view.hide(false);
  await view.page.waitForFunction(() => window.live.opens.length === 2 && window.live.open === 1);
});

// Covers: REQ-PUSH-002, SCN-PUSH-002-1
test("changing the account keeps one stream and drops the late answer", async t => {
  const view = await workspace(t);
  const gate = view.state.gate = Promise.withResolvers();
  const before = view.posts();
  await view.invalidate(1);
  while (view.posts() === before) await wait(5);
  view.state.gate = undefined;
  await view.page.getByRole("combobox", { name: "Filter by Threads account" }).click();
  await view.page.getByRole("option", { name: "Studio", exact: true }).click();
  await view.page.waitForFunction(() => window.live.opens.length === 2);
  assert.deepEqual(await view.opens(), ["/api/events?accountId=a", "/api/events?accountId=b"]);
  assert.equal(await view.page.evaluate(() => window.live.open), 1);
  await view.send({ type: "ready", generation: "g2" });
  await view.page.getByText("Draft b v1").waitFor();
  gate.resolve();
  await settle();
  assert.equal(await view.page.getByText("Draft a v1").count(), 0);
});

// Covers: REQ-PUSH-002, SCN-PUSH-002-2
test("a refused account stops the connection attempts", async t => {
  const view = await workspace(t);
  await view.live({ status: 403 });
  await view.page.evaluate(() => window.live.end());
  await view.page.clock.runFor(2100);
  await view.status("This account is unavailable.");
  const attempts = (await view.opens()).length;
  await view.idle(5, false);
  assert.equal((await view.opens()).length, attempts);
});

// Covers: REQ-PUSH-005, SCN-PUSH-005-2
test("a failed read or a lost source keeps the last data and never shows it as live", async t => {
  const view = await workspace(t);
  view.state.fail = true;
  await view.invalidate(1);
  await view.status("Reconnecting");
  await view.page.getByText("Draft a v1").waitFor();
  view.state.fail = false;
  await view.page.getByRole("button", { name: "Refresh data" }).click();
  await view.status("Live");
  await view.send({ type: "degraded", generation: "", sequence: 2 });
  await view.status("Reconnecting");
  const opens = (await view.opens()).length;
  await view.send({ type: "ready", generation: "g3", sequence: 0 });
  await view.status("Live");
  assert.equal((await view.opens()).length, opens);
});

// Covers: REQ-PUSH-003
test("posts load without live updates when the server does not answer", async t => {
  const view = await workspace(t, { ready: false });
  assert.equal(view.posts(), 0);
  await view.page.clock.runFor(2100);
  await view.page.getByText("Draft a v1").waitFor();
  assert.equal(await view.page.getByText("Live", { exact: true }).count(), 0);
});
