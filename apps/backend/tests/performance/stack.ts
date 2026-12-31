import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { cpus, tmpdir, totalmem } from "node:os";
import path from "node:path";
import mongoose, { Types } from "mongoose";
import { chromium, type Browser, type Page } from "playwright-core";
import { expect, vi } from "vitest";
import { Post } from "../../src/models/Post.js";
import { PublishingExecution } from "../../src/models/PublishingExecution.js";
import { ThreadsCredential } from "../../src/models/ThreadsCredential.js";
import { operator } from "../../src/routes/desk.js";

// A quick run checks the runner itself. It writes no report and proves nothing about the release.
export const quick = process.env.STUDIO_PERFORMANCE_QUICK === "true";
const backend = path.resolve(import.meta.dirname, "../..");
const root = path.resolve(backend, "../..");
export const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// A fixed seed gives each run the same data and the same order of requests.
export function randomizer(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  return { next, pick: <T>(items: readonly T[]) => items[Math.floor(next() * items.length)] };
}

export const words = Array.from({ length: 300 }, (_, i) => `word${i}`);
export async function seed() {
  const { next, pick } = randomizer(20261222);
  const accounts = Array.from({ length: 10 }, () => new Types.ObjectId());
  await Promise.all([Post.init(), PublishingExecution.init()]);
  await ThreadsCredential.collection.insertMany(accounts.map((_id, i) => ({
    _id, userId: operator(), threadsUserId: "u" + i, accountName: "Account " + i, accessToken: "fake", status: "ACTIVE", createdAt: new Date(),
    // Nothing is due for renewal during a run.
    expiresAt: new Date(Date.now() + 60 * 86_400_000),
  })));
  const now = Date.now();
  const posts = [], executions = [];
  for (let i = 0; i < 10_000; i++) {
    const _id = new Types.ObjectId();
    const roll = next();
    const status = roll < 0.6 ? "PUBLISHED" : roll < 0.8 ? "DRAFT" : roll < 0.95 ? "SCHEDULED" : "FAILED";
    const createdAt = new Date(now - 3_600_000 - next() * 300 * 86_400_000);
    // Nothing becomes due during a run.
    const scheduledAt = status === "SCHEDULED" ? new Date(now + 86_400_000 + next() * 60 * 86_400_000) : undefined;
    const threadsAccountId = pick(accounts);
    posts.push({
      _id, threadsAccountId, status, createdAt, updatedAt: createdAt, revision: 0, postType: "TEXT", imageUrls: [],
      content: Array.from({ length: 20 }, () => pick(words)).join(" "), commentStatus: "NONE",
      ...(scheduledAt && { scheduledAt, scheduleConfig: { pattern: "ONCE", scheduledAt } }),
      ...(status === "PUBLISHED" && { threadsPostId: "live" + i, latestPublishedExecutionId: "run" + i, publishedAt: createdAt }),
    });
    if (status === "PUBLISHED") executions.push({
      _id: "run" + i, postId: _id, accountId: String(threadsAccountId), state: "SUCCEEDED", platformPostId: "live" + i,
      dispatchAttempt: 1, createdAt, updatedAt: createdAt, finishedAt: createdAt, projectedAt: createdAt, queuedAt: createdAt,
      snapshot: { content: "seed", mediaUrls: [] },
    });
  }
  await Post.collection.insertMany(posts);
  await PublishingExecution.collection.insertMany(executions as never[]);
  return { accounts, ids: posts.map((post) => post._id), published: posts.filter((post) => post.status === "PUBLISHED") };
}

async function freePort() {
  const server = createServer().listen(0);
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

// The built API and worker, the shipped nginx configuration and page, and a real browser.
export async function startStack() {
  const children: ChildProcess[] = [];
  const pages: Page[] = [];
  let browser: Browser | undefined;
  const directory = mkdtempSync(path.join(tmpdir(), "studio-performance-"));
  const launch = (entry: string, env: NodeJS.ProcessEnv) => {
    const child = spawn(process.execPath, ["--import", path.join(backend, "tests/studio/fakeRelease.mjs"), `dist/${entry}.js`], {
      cwd: backend, stdio: "ignore",
      // MongoDB records the name with each operation, so reads can be counted for each process.
      env: { ...process.env, MONGODB_URI: `${process.env.MONGODB_URI}&appName=${entry}`, LOG_LEVEL: "error", RELEASE: "current",
        // Node picks about this heap limit in the 512 MB container.
        NODE_OPTIONS: "--max-old-space-size=256", ...env },
    });
    children.push(child);
    return child;
  };
  const [apiPort, workerPort] = [await freePort(), await freePort()];
  const api = launch("index", { PORT: String(apiPort), STUDIO_TRUSTED_OPERATOR: "true" });
  const worker = launch("worker", { WORKER_HEALTH_PORT: String(workerPort) });
  const ready = async (port: number) => expect((await fetch(`http://127.0.0.1:${port}/ready`)).status).toBe(200);
  await vi.waitFor(() => Promise.all([ready(apiPort), ready(workerPort)]), { timeout: 20_000, interval: 100 });

  const config = path.join(directory, "nginx.conf");
  writeFileSync(config, readFileSync(path.join(root, "apps/frontend/nginx.conf"), "utf8").replaceAll("backend:3001", `backend:${apiPort}`));
  const nginx = execFileSync("docker", ["run", "-d", "--rm", "--label", `studio.owner=${process.env.STUDIO_TEST_ID}`,
    "--add-host", "backend:host-gateway", "-p", "127.0.0.1::3000", "-v", `${config}:/etc/nginx/nginx.conf:ro`,
    "-v", `${path.join(root, "apps/frontend/dist")}:/usr/share/nginx/html:ro`, "nginx:alpine"], { encoding: "utf8" }).trim();
  const origin = "http://" + execFileSync("docker", ["port", nginx, "3000/tcp"], { encoding: "utf8" }).trim();
  const cookie = await vi.waitFor(async () => {
    const response = await fetch(origin + "/api/session", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: process.env.OPERATOR_PASSWORD }),
    });
    expect(response.status).toBe(204);
    return response.headers.get("set-cookie")!.split(";")[0];
  }, { timeout: 10_000, interval: 100 });
  // Every request carries the session of the operator.
  const get = (url: string, signal?: AbortSignal) => fetch(origin + url, { headers: { cookie }, signal });
  expect((await get("/api/desk")).status).toBe(200);

  return {
    origin, get, api, worker, pages, ready: () => Promise.all([ready(apiPort), ready(workerPort)]), workerPort,
    memoryMb: (child: ChildProcess) => Number(execFileSync("ps", ["-o", "rss=", "-p", String(child.pid)], { encoding: "utf8" })) / 1024,
    connections: () => execFileSync("sh", ["-c", `lsof -nP -a -p ${api.pid} -iTCP:${apiPort} -sTCP:ESTABLISHED | wc -l`], { encoding: "utf8" }).trim(),
    async open(url: string) {
      browser ??= await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL });
      const page = await browser.newPage();
      const [name, value] = cookie.split("=");
      await page.context().addCookies([{ name, value, domain: new URL(origin).hostname, path: "/api", httpOnly: true, sameSite: "Strict" }]);
      pages.push(page);
      const requests: { at: number; path: string }[] = [];
      page.on("request", (request) => {
        const { pathname } = new URL(request.url());
        if (pathname.startsWith("/api/")) requests.push({ at: Date.now(), path: pathname });
      });
      await page.goto(origin + url);
      const live = () => page.getByRole("status").filter({ hasText: /^Live$/ }).waitFor({ timeout: 60_000 });
      await live();
      return { page, requests, live };
    },
    async stop() {
      await browser?.close();
      execFileSync("docker", ["rm", "-f", nginx]);
      const exits = await Promise.all(children.map(async (child) => {
        if (child.exitCode !== null) return child.exitCode;
        child.kill("SIGTERM");
        const force = setTimeout(() => child.kill("SIGKILL"), 20_000);
        await once(child, "exit");
        clearTimeout(force);
        return child.signalCode ?? child.exitCode;
      }));
      rmSync(directory, { recursive: true, force: true });
      return exits;
    },
  };
}

export function summary(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (share: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.ceil(share * sorted.length) - 1)] ?? NaN);
  return { count: sorted.length, p50: at(0.5), p95: at(0.95), max: at(1) };
}

// The report holds counts and times only. It never holds content, tokens, hosts or IDs.
export async function writeReport(name: string, result: object) {
  if (quick) return console.log(name, JSON.stringify(result, null, 1));
  const { version } = await mongoose.connection.db!.admin().serverInfo();
  const directory = path.join(root, ".ctx/reports/deliver-studio-without-polling");
  mkdirSync(directory, { recursive: true });
  writeFileSync(path.join(directory, name + ".json"), JSON.stringify({
    finishedAt: new Date().toISOString(),
    commit: execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
    machine: { cpu: cpus()[0].model, cores: cpus().length, memoryGb: Math.round(totalmem() / 2 ** 30) },
    versions: { node: process.version, mongodb: version }, ...result,
  }, null, 2) + "\n");
}
