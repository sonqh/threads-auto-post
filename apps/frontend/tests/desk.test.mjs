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
    // Without HMR, a page cannot reload when an old cache lacks a new dependency.
    optimizeDeps: { force: true },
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

// Covers: REQ-DESK-004, SCN-DESK-004-2
test("an open editor keeps the text and asks before it saves over a newer version", async t => {
  const { page, button, detail, confirm, call } = await studio(t);
  await button(/^Drafts/).click();
  const { items: [{ _id }] } = await (await call("/desk?folder=DRAFT", undefined, "GET")).json();
  const read = async () => (await (await call("/posts/" + _id, undefined, "GET")).json()).content;
  const text = page.locator('textarea[name="content"]');
  const save = page.getByRole("dialog").getByRole("button", { name: "Save Changes" });
  await button("Edit draft").click();
  await text.fill("My words");
  await call("/posts/" + _id, { content: "Their words" }, "PUT");
  const warning = page.getByRole("alert").filter({ hasText: "This draft changed" });
  await warning.getByText("Their words").waitFor();
  assert.equal(await text.inputValue(), "My words");
  assert.equal(await save.isEnabled(), false);
  await button("Use the saved version").click();
  await warning.waitFor({ state: "hidden" });
  assert.equal(await text.inputValue(), "Their words");

  await text.fill("My words again");
  await call("/posts/" + _id, { content: "Another version" }, "PUT");
  await warning.waitFor();
  await button("Keep my text").click();
  await warning.waitFor({ state: "hidden" });
  assert.equal(await read(), "Another version");
  await confirm("Save Changes");
  await detail.getByText("My words again").waitFor();
  assert.equal(await read(), "My words again");
});

// Covers: REQ-DESK-004, SCN-DESK-004-2, REQ-PUSH-002, SCN-PUSH-002-2
test("removing the account keeps the text, which can become a draft for another account", async t => {
  const { page, button, detail, confirm, call, account } = await studio(t);
  await account("mock-account-2");
  await button(/^Drafts/).click();
  await button("Edit draft").click();
  const text = page.locator('textarea[name="content"]');
  await text.fill("Words worth keeping");
  await call("/mock/remove-account", { accountId: "mock-account-2" });
  await page.getByText("This draft can no longer be edited here.").waitFor();
  assert.equal(await text.inputValue(), "Words worth keeping");
  await button("Save as a new draft").click();
  await page.getByRole("combobox", { name: "Threads account" }).selectOption("mock-account-1");
  await confirm("Save Draft");
  await detail.getByText("Words worth keeping").waitFor();
  await page.getByRole("status").filter({ hasText: "Live" }).waitFor();
});

// Covers: REQ-DESK-004, REQ-PUSH-002, SCN-PUSH-002-2
test("a removed account explains itself and offers a way out", async t => {
  const { page, call, account } = await studio(t);
  await account("mock-account-2");
  await page.getByText("Nothing needs attention").waitFor();
  await call("/mock/remove-account", { accountId: "mock-account-2" });
  await page.getByText("This account is no longer available.").waitFor();
  assert.equal(await page.locator(".item").count(), 0);
  await page.getByRole("button", { name: "Show all accounts" }).click();
  await page.getByText(/^1–\d of \d$/).waitFor();
});

// Covers: REQ-DESK-004, SCN-DESK-004-1
test("a phone operator moves by keyboard without losing focus or sending anything", async t => {
  const { page, button, account } = await studio(t, { viewport: { width: 390, height: 844 } });
  const writes = [];
  page.on("request", request => { if (request.method() !== "GET") writes.push(request.url()); });
  const fits = async () => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  const focus = text => page.waitForFunction(value => document.activeElement?.innerText === value, text);
  await fits();
  await button("Open folders").focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("link", { name: "Classic view" }).waitFor();
  await dialog.getByRole("link", { name: "Control center" }).waitFor();
  await dialog.getByRole("link", { name: "Manage accounts" }).waitFor();
  await dialog.getByRole("button", { name: /^Drafts/ }).press("Enter");
  await dialog.waitFor({ state: "hidden" });
  await page.getByRole("heading", { name: "Drafts" }).waitFor();
  const item = page.locator(".item").nth(1);
  const content = await item.innerText();
  await item.press("Enter");
  await dialog.getByText("Not scheduled").waitFor();
  await fits();
  // Each dialog returns to the button that opened it.
  for (const name of ["Publish now", "Schedule", "Edit draft"]) {
    await dialog.getByRole("button", { name, exact: true }).press("Enter");
    await page.waitForFunction(() => document.querySelectorAll('[role="dialog"]').length === 2);
    await fits();
    // Radix registers a new dialog just after it appears. No operator presses Escape within that time.
    await page.waitForTimeout(50);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.querySelectorAll('[role="dialog"]').length === 1);
    await focus(name);
  }
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await focus(content);
  await account("mock-account-2");
  await page.getByText("1–1 of 1").waitFor();
  assert.equal(await dialog.count(), 0);
  assert.equal(await page.locator(".actions button:visible").count(), 0);
  await fits();
  assert.deepEqual(writes, []);
});

// Covers: REQ-DESK-004, SCN-DESK-004-1
test("focus moves to the heading when the used control disappears", async t => {
  const { page, button, detail } = await studio(t);
  const heading = () => page.waitForFunction(() => document.activeElement?.tagName === "H1");
  await button(/^All posts/).click();
  await button("Next page").press("Enter");
  await heading();
  await button(/^Drafts/).click();
  await button("Publish now").press("Enter");
  await page.getByRole("dialog").getByRole("button", { name: "Publish now" }).press("Enter");
  await detail.getByText("Waiting for the worker").waitFor();
  await heading();
});

// Covers: REQ-DESK-004, REQ-PUSH-001, SCN-PUSH-001-2
test("losing the connection keeps the list and disables every action", async t => {
  const { page, button, detail } = await studio(t);
  await button(/^Drafts/).click();
  await button("Publish now").waitFor();
  await page.route("**/api/events*", route => route.abort());
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.getByRole("status").filter({ hasText: "Reconnecting" }).waitFor();
  await detail.getByText("Actions return when the data is current.").waitFor();
  assert.equal(await detail.locator(".actions button:enabled").count(), 0);
  assert.ok(await page.locator(".item").count() > 0);
  await page.unroute("**/api/events*");
  await button("Refresh data").click();
  await page.getByRole("status").filter({ hasText: "Live" }).waitFor();
  assert.ok(await detail.locator(".actions button:enabled").count() > 0);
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
