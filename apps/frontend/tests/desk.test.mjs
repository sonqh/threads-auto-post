import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { chromium } from "playwright-core";
import { createServer, preview } from "vite";

let browser;
let servers = 0;
before(async () => { browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL }); });
after(async () => { await browser?.close(); });

// Each test gets its own mock data.
async function studio(t, { path = "/studio-v2", viewport } = {}) {
  const server = await createServer({
    configFile: "vite.mock.config.ts", cacheDir: `node_modules/.vite-desk-test-${servers++}`, logLevel: "silent",
    server: { port: 0, hmr: false, watch: null },
  });
  t.after(() => server.close());
  assert.equal(server.config.server.proxy, undefined);
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  const page = await browser.newPage({ viewport });
  t.after(() => page.close());
  page.setDefaultTimeout(8000);
  await page.goto(origin + path);
  await page.getByRole("status").filter({ hasText: "Live" }).waitFor();
  const button = name => page.getByRole("button", { name, exact: typeof name === "string" });
  return {
    page, origin, button, detail: page.locator(".inspector"),
    confirm: name => page.getByRole("dialog").last().getByRole("button", { name }).click(),
    call: (path, data, method = "POST") => page.request.fetch(origin + "/api" + path, { method, data }),
    account: value => page.getByLabel("Account", { exact: true }).selectOption(value),
  };
}

describe("Studio", { concurrency: 4 }, () => {
// Covers: REQ-DESK-001, SCN-DESK-001-1
test("pages, search and account scope show only matching posts", async t => {
  const { page, button, account } = await studio(t);
  await button(/^All posts/).click();
  await page.getByText("1–20 of 60").waitFor();
  const first = await page.locator(".item").first().innerText();
  await button("Next page").click();
  await page.getByText("21–40 of 60").waitFor();
  await button("Next page").click();
  await page.getByText("41–60 of 60").waitFor();
  assert.equal(await button("Next page").isEnabled(), false);
  await button("Previous page").click();
  await button("Previous page").click();
  await page.getByText("1–20 of 60").waitFor();
  assert.equal(await page.locator(".item").first().innerText(), first);
  await account("mock-account-2");
  await page.getByText("1–3 of 3").waitFor();
  assert.match(await button(/^All posts/).innerText(), /3/);
  await page.getByRole("searchbox").fill("v60");
  await page.getByText("1–1 of 1").waitFor();
  await page.getByRole("searchbox").fill("!!!");
  await page.getByText("Search for whole words").waitFor();
  await account("mock-account-1");
  await page.getByRole("searchbox").fill("V60");
  await page.getByText("No matching posts").waitFor();
});

// Covers: REQ-DESK-001, SCN-DESK-001-2
test("the calendar opens the scheduled posts of one day", async t => {
  const { page, button, detail } = await studio(t);
  await button(/^Scheduled/).click();
  await page.getByText("1–2 of 2").waitFor();
  await button("Calendar").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /, [1-9] scheduled$/ }).first().click();
  await dialog.waitFor({ state: "hidden" });
  await page.getByText(/^1–[12] of [12]$/).waitFor();
  await detail.getByText(/Scheduled for/).waitFor();
  await button("Calendar").click();
  await dialog.getByRole("button", { name: /Nhật ký rang/ }).click();
  await detail.getByText(/Nhật ký rang/).waitFor();
  await detail.getByText(/Every week/).waitFor();
});

// Covers: REQ-DESK-003, SCN-DESK-003-1, REQ-DESK-002, SCN-DESK-002-1
test("acceptance never reads as publication and a repeated command is refused", async t => {
  const { page, button, detail, confirm, call } = await studio(t);
  await button(/^Drafts/).click();
  await button("Publish now").click();
  const queued = page.waitForResponse(r => r.url().endsWith("/actions"));
  await confirm("Publish now");
  const response = await queued;
  assert.equal(response.status(), 202);
  await detail.getByText("Waiting for the worker").waitFor();
  assert.equal(await detail.getByText("Published on Threads").count(), 0);
  assert.equal(await detail.locator(".actions button").count(), 0);
  const repeated = await call(new URL(response.url()).pathname.slice(4), response.request().postDataJSON());
  assert.equal(repeated.status(), 409);
  await detail.getByText("Sending to Threads").waitFor();
  await detail.getByText("Published on Threads").waitFor();
});

// Covers: REQ-PUSH-005, SCN-PUSH-005-1, REQ-DESK-003, SCN-DESK-003-1
test("a queue outage keeps accepted work and shows why it waits", async t => {
  const { page, button, detail, confirm, call } = await studio(t);
  await button(/^Drafts/).click();
  await button("Publish now").waitFor();
  await call("/mock/queue", { available: false });
  await page.getByText("The queue is unavailable. Accepted posts stay saved").waitFor();
  await button("Publish now").click();
  await confirm("Publish now");
  await detail.getByText("Accepted", { exact: true }).waitFor();
  await detail.getByText("will be sent when the queue returns").waitFor();
  await call("/mock/queue", { available: true });
  await detail.getByText("Published on Threads").waitFor();
  assert.equal(await page.getByText("The queue is unavailable").count(), 0);
});

// Covers: REQ-DESK-003, SCN-DESK-003-2, REQ-DESK-002, SCN-DESK-002-2
test("a reply retry keeps the published ID and a review offers no retry", async t => {
  const { button, detail, confirm } = await studio(t);
  await button(/Verify on Threads/).click();
  await detail.getByText(/already be live/).waitFor();
  assert.equal(await detail.getByRole("button").count(), 0);
  await button(/Reply failed/).click();
  const original = await detail.getByText(/Threads ID/).innerText();
  await button("Retry reply").click();
  await confirm("Retry reply");
  await detail.getByText("Sending reply").waitFor();
  await detail.getByText("Reply sent").waitFor();
  assert.equal(await detail.getByText(/Threads ID/).innerText(), original);
  await button(/Post failed/).click();
  await button("Retry post").click();
  await confirm("Retry post");
  await detail.getByText("Published on Threads").waitFor();
});

// Covers: REQ-DESK-002, SCN-DESK-002-1, REQ-PUSH-002
test("a change by someone else blocks the open confirmation and updates the detail", async t => {
  const { page, button, detail, call } = await studio(t);
  await button(/^Drafts/).click();
  await button("Publish now").click();
  const { items } = await (await call("/desk?folder=DRAFT", undefined, "GET")).json();
  await call("/posts/" + items[0]._id, { content: "Changed elsewhere" }, "PUT");
  const dialog = page.getByRole("dialog");
  await dialog.getByText("This post changed.").waitFor();
  assert.equal(await dialog.getByRole("button", { name: "Publish now" }).isEnabled(), false);
  await dialog.getByRole("button", { name: "Go back" }).click();
  await detail.getByText("Changed elsewhere").waitFor();
  // The selection follows the post after it leaves the folder.
  await call(`/posts/${items[0]._id}/publish`, {});
  await detail.getByText("Published on Threads").waitFor();
  await detail.getByText("Changed elsewhere").waitFor();
});

// Covers: REQ-DESK-002
test("a new draft can be edited, scheduled and cancelled", async t => {
  const { page, button, detail, confirm } = await studio(t);
  await button("New post").click();
  await page.locator('textarea[name="content"]').fill("Schedule a new draft");
  await confirm("Save Draft");
  await detail.getByText("Schedule a new draft").waitFor();
  await button("Edit draft").click();
  await page.locator('textarea[name="content"]').fill("Edited draft");
  await confirm("Save Changes");
  await detail.getByText("Edited draft").waitFor();
  await button("Schedule").click();
  await page.locator('input[type="date"]').fill("2099-05-10");
  await confirm("Confirm Schedule");
  await detail.getByText(/Scheduled for/).waitFor();
  await button("Cancel schedule").click();
  await confirm("Cancel schedule");
  await detail.getByText("Not scheduled").waitFor();
});

// Covers: REQ-DESK-001
test("the production entry shows a way back when the server keeps Studio off", async t => {
  const server = await preview({ preview: { host: "127.0.0.1", port: 0, proxy: {} }, logLevel: "silent" });
  t.after(() => server.close());
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.route("**/api/**", route => route.request().url().endsWith("/api/credentials")
    ? route.fulfill({ json: [{ id: "a", accountName: "Harbor", status: "ACTIVE" }] })
    : route.fulfill({ status: 404, body: "Cannot GET" }));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/studio-v2`);
  await page.getByText("Studio is turned off on this server.").waitFor();
  assert.equal(await page.getByText("Mock", { exact: true }).count(), 0);
  await page.getByRole("link", { name: "Open the classic view" }).click();
  await page.getByText("Threads Post Scheduler").waitFor();
});
});
