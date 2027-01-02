import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";
import { preview } from "vite";

const accounts = [
  { id: "a", accountName: "Harbor", status: "ACTIVE", isDefault: true },
  { id: "b", accountName: "Studio", status: "ACTIVE" },
];
const drafts = accounts.map(({ id, accountName }) => ({
  _id: `draft-${id}`, threadsAccountId: id, content: `Draft for ${accountName}`,
  status: "DRAFT", postType: "TEXT", imageUrls: [],
  createdAt: "2029-01-01T00:00:00Z", updatedAt: "2029-01-01T00:00:00Z",
}));

let browser;
let server;
let origin;

before(async () => {
  server = await preview({ preview: { host: "127.0.0.1", port: 0, proxy: {} }, logLevel: "silent" });
  origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL });
});

after(async () => {
  await Promise.allSettled([browser?.close(), server?.close()]);
});

async function operatorPage(t, state = {}) {
  const page = await browser.newPage({
    locale: "vi-VN", timezoneId: "Asia/Ho_Chi_Minh", viewport: { width: 390, height: 844 },
  });
  t.after(() => page.close());
  page.setDefaultTimeout(6_000);
  const writes = [];
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    if (pathname === "/api/credentials") return route.fulfill({ json: state.accounts ?? accounts });
    if (pathname === "/api/posts" && request.method() === "GET") {
      if (state.postsError) return route.fulfill({ status: 503, json: { error: "API unavailable" } });
      const scoped = (state.drafts ?? drafts).filter((post) => (
        !searchParams.get("accountId") || post.threadsAccountId === searchParams.get("accountId")
      ));
      return route.fulfill({ json: { posts: scoped, total: scoped.length } });
    }
    if (pathname === "/api/posts" && request.method() === "POST") {
      const data = request.postDataJSON();
      writes.push({ pathname, data });
      return route.fulfill({ status: 201, json: { ...drafts[0], ...data } });
    }
    if (pathname.endsWith("/publish") || pathname.endsWith("/retry-comment")) {
      writes.push({ pathname, data: request.postDataJSON() });
      return route.fulfill({ status: 202, json: { accepted: true, success: true, executionId: "run-a" } });
    }
    if (pathname.endsWith("/schedule")) {
      writes.push({ pathname, data: request.postDataJSON() });
      return route.fulfill({ json: { ...drafts[0], status: "SCHEDULED" } });
    }
    if (pathname === "/api/posts/monitoring/publishing") {
      return route.fulfill({ json: { delayedEnqueue: 2, needsReview: 1 } });
    }
    if (pathname.startsWith("/api/posts/monitoring/")) {
      return route.fulfill({ status: 503, json: { error: "Queue unavailable" } });
    }
    if (pathname === "/api/content/suggestions" && state.suggestions) {
      state.suggestions.push(request.postDataJSON());
      return route.fulfill(state.suggestions.length === 1
        ? { status: 504, json: { error: "Content generation timed out. Try again." } }
        : { json: { text: "Chia sẻ một ý tưởng mới." } });
    }
    if (pathname === "/api/excel/check-duplicates") return route.fulfill({ json: {
      totalRows: 3,
      rows: [
        { row: 2, content: "Excel draft", postType: "TEXT" },
        { row: 3, content: "Same", duplicateType: "EXACT" },
        { row: 4, content: "", error: "Required" },
      ],
    } });
    if (pathname === "/api/excel/import") {
      writes.push({ pathname, data: request.postData() });
      return route.fulfill({ json: { imported: 1, errors: 0, errorDetails: [] } });
    }
    return route.fulfill({ status: 404, json: { error: "Unexpected browser test route" } });
  });
  await page.goto(origin);
  return { page, writes };
}

// Covers: REQ-UX-001, REQ-UX-004, SCN-UX-001-1, SCN-UX-001-2, SCN-UX-004-2
test("local scheduling keeps the draft account and contains keyboard focus", async (t) => {
  const { page, writes } = await operatorPage(t);
  await page.clock.setFixedTime(new Date("2030-01-14T23:30:00Z"));
  const row = page.getByRole("row").filter({ hasText: "Draft for Harbor" });
  const schedule = row.getByRole("button", { name: "Schedule post", exact: true });
  await schedule.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Schedule Posts" });
  await dialog.waitFor();
  for (let index = 0; index < 10; index++) {
    assert.equal(await dialog.evaluate((element) => element.contains(document.activeElement)), true);
    await page.keyboard.press("Tab");
  }
  const harbor = dialog.getByRole("checkbox", { name: "Harbor" });
  const studio = dialog.getByRole("checkbox", { name: "Studio" });
  assert.equal(await harbor.isChecked(), true);
  assert.equal(await studio.isChecked(), false);
  await studio.click();
  assert.equal(await studio.isChecked(), true);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await row.locator('button[aria-label="Schedule post"]:focus').waitFor();
  await schedule.click();
  await dialog.locator("[name=date]").fill("2030-01-17");
  await dialog.getByRole("button", { name: "Confirm Schedule" }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(writes, [{ pathname: "/api/posts/draft-a/schedule", data: {
    pattern: "ONCE", scheduledAt: "2030-01-17T02:00:00.000Z", time: "09:00",
    timeZone: "Asia/Saigon", accountIds: ["a"],
  } }]);
});

// Covers: REQ-UX-002, REQ-UX-003, SCN-UX-002-1
test("switching account clears bulk selection and keeps posts readable on mobile", async (t) => {
  const { page } = await operatorPage(t);
  const row = page.getByRole("row").filter({ hasText: "Draft for Harbor" });
  await row.getByText("DRAFT", { exact: true }).waitFor();
  assert.equal(await page.locator("table").evaluate((table) => table.scrollWidth <= window.innerWidth), true);
  await row.getByRole("checkbox").click();
  await page.getByText("1 selected", { exact: true }).waitFor();
  await page.getByRole("combobox", { name: "Filter by Threads account" }).click();
  await page.getByRole("option", { name: "Studio", exact: true }).click();
  await page.getByText("Draft for Studio", { exact: true }).waitFor();
  await page.getByText("1 selected", { exact: true }).waitFor({ state: "hidden" });
});

// Covers: REQ-UX-003, SCN-UX-003-1
test("service errors offer retry and Redis failure keeps publishing alerts visible", async (t) => {
  const state = { postsError: true };
  const { page } = await operatorPage(t, state);
  const error = page.getByText("Could not load posts", { exact: true });
  await error.waitFor();
  state.postsError = false;
  await page.getByRole("button", { name: "Try Again" }).click();
  await error.waitFor({ state: "hidden" });
  await page.getByText("Draft for Harbor", { exact: true }).waitFor();
  await page.getByRole("link", { name: "Control Center" }).click();
  await page.getByText("Could not load the queue", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Try Again" }).waitFor();
  await page.getByText("Publishing requests waiting for the queue: 2", { exact: true }).waitFor();
  await page.getByText("Posts to verify on Threads: 1.").waitFor();
});

// Covers: REQ-UX-003, SCN-UX-003-2
test("first-time operators can go from empty Posts to Accounts", async (t) => {
  const { page } = await operatorPage(t, { accounts: [], drafts: [] });
  await page.getByRole("button", { name: "Connect Threads Account" }).click();
  await page.getByRole("button", { name: "Connect Account", exact: true }).waitFor();
});

// Covers: REQ-UX-004, SCN-UX-004-1
test("discard confirmation preserves edits until the operator confirms", async (t) => {
  const { page, writes } = await operatorPage(t);
  await page.getByRole("button", { name: "New Post" }).click();
  const editor = page.getByRole("dialog", { name: "New Post" });
  const body = editor.getByRole("textbox", { name: "Post content" });
  await body.fill("Draft body");
  await editor.getByRole("textbox", { name: "First comment" }).fill("Public reply");
  await editor.getByRole("region", { name: "Post preview" }).getByText("Public reply", { exact: true }).waitFor();
  page.once("dialog", (dialog) => dialog.dismiss());
  await editor.getByRole("button", { name: "Cancel" }).click();
  assert.equal(await body.inputValue(), "Draft body");
  page.once("dialog", (dialog) => dialog.accept());
  await page.keyboard.press("Escape");
  await editor.waitFor({ state: "hidden" });
  assert.deepEqual(writes, []);
});

// Covers: REQ-UX-003
test("Excel review sends only accepted rows as draft imports", async (t) => {
  const { page, writes } = await operatorPage(t);
  await page.getByRole("button", { name: "Import Excel" }).click();
  const importer = page.getByRole("dialog", { name: "Import Excel" });
  await importer.locator('input[type="file"]').setInputFiles({
    name: "fixture.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from("fixture"),
  });
  await importer.getByRole("button", { name: "Review Rows" }).click();
  await importer.getByRole("button", { name: "Import 1 Drafts" }).click();
  await importer.getByText("1 saved · 0 failed · 2 skipped").waitFor();
  assert.match(writes[0].data, /name="rows"\r\n\r\n\[2\]/);
});

// Covers: REQ-POST-001, SCN-POST-001-1
// Covers: REQ-DRAFT-001, SCN-DRAFT-001-1, SCN-DRAFT-001-2, SCN-DRAFT-001-3
test("suggestions preserve existing work and save only the final draft", async (t) => {
  const suggestions = [];
  const { page, writes } = await operatorPage(t, { suggestions });
  await page.getByRole("button", { name: "New Post" }).click();
  const editor = page.getByRole("dialog", { name: "New Post" });
  const body = editor.getByRole("textbox", { name: "Post content" });
  const reply = editor.getByRole("textbox", { name: "First comment" });
  const account = editor.getByRole("combobox", { name: "Threads account" });
  await body.fill("Original copy");
  await reply.fill("Original reply");
  await account.selectOption("b");
  await editor.getByText("Generate a suggestion", { exact: true }).click();
  const generate = editor.getByRole("button", { name: "Generate Suggestion" });
  assert.equal(await generate.isEnabled(), false);
  await editor.getByRole("textbox", { name: "Brief" }).fill("Viết về một ý tưởng mới");
  await generate.click();
  await editor.getByRole("alert").filter({ hasText: "timed out" }).waitFor();
  assert.equal(await body.inputValue(), "Original copy");
  assert.equal(await reply.inputValue(), "Original reply");
  assert.equal(await account.inputValue(), "b");
  await generate.click();
  await editor.getByText("Chia sẻ một ý tưởng mới.", { exact: true }).waitFor();
  assert.equal(await body.inputValue(), "Original copy");
  assert.deepEqual(writes, []);
  await editor.getByRole("button", { name: "Use Suggestion" }).click();
  assert.equal(await body.inputValue(), "Chia sẻ một ý tưởng mới.");
  await body.fill("Chia sẻ một ý tưởng mới hôm nay.");
  assert.deepEqual(writes, []);
  await editor.getByRole("button", { name: "Save Draft" }).click();
  await editor.waitFor({ state: "hidden" });
  assert.deepEqual(suggestions, Array(2).fill({ brief: "Viết về một ý tưởng mới", language: "vi" }));
  assert.equal(writes.length, 1);
  assert.equal(writes[0].data.content, "Chia sẻ một ý tưởng mới hôm nay.");
  assert.equal(writes[0].data.threadsAccountId, "b");
  assert.equal(writes[0].data.comment, "Original reply");
});

// Covers: REQ-PUB-001
test("publish requests keep the chosen account and report acceptance as queued", async t => {
  const { page, writes } = await operatorPage(t);
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "Publish now" }).first().click();
  await page.getByText("Queued for Harbor. Follow progress in Posts.").waitFor();
  assert.deepEqual(writes, [{ pathname: "/api/posts/draft-a/publish", data: { accountId: "a" } }]);
});

// Covers: REQ-PUB-002, SCN-PUB-002-2
test("a failed comment keeps the published ID visible and retries only the reply", async t => {
  const post = { ...drafts[0], status: "PUBLISHED", threadsPostId: "live-a",
    latestPublishedExecutionId: "run-a", commentStatus: "FAILED", commentError: "Timeout" };
  const { page, writes } = await operatorPage(t, { drafts: [post] });
  await page.getByText("Threads ID: live-a").waitFor();
  await page.getByText("Comment failed: Timeout").waitFor();
  await page.getByRole("button", { name: "Retry Comment" }).click();
  await page.getByText("Comment retry queued.").waitFor();
  assert.deepEqual(writes.map(w => w.pathname), ["/api/posts/draft-a/retry-comment"]);
  await page.getByText("Threads ID: live-a").waitFor();
});

// Covers: REQ-POST-003, REQ-PUB-001
test("operators cannot retry a known platform post or an uncertain send", async t => {
  const { page } = await operatorPage(t, { drafts: [
    { ...drafts[0], status: "FAILED", threadsPostId: "live-a" },
    { ...drafts[0], _id: "review", status: "FAILED", publishingNeedsReview: true },
  ] });
  await page.getByText("Threads ID: live-a").waitFor();
  await page.getByText("Verify on Threads").waitFor();
  assert.equal(await page.getByRole("button", { name: "Retry publishing" }).count(), 0);
});

// Covers: REQ-DESK-004, SCN-DESK-004-2
test("the classic editor also keeps the text when the draft changes elsewhere", async t => {
  const post = { ...drafts[0] };
  const { page } = await operatorPage(t, { drafts: [post] });
  await page.getByRole("button", { name: "Edit post" }).first().click();
  const text = page.getByRole("textbox", { name: "Post content" });
  await text.fill("My words");
  Object.assign(post, { content: "Their words", updatedAt: "2029-01-02T00:00:00Z" });
  // This page has no stream, so ask for the data that an event would bring.
  await page.evaluate(() => document.querySelector('[aria-label="Refresh data"]').click());
  await page.getByRole("alert").getByText("Their words").waitFor();
  assert.equal(await text.inputValue(), "My words");
  assert.equal(await page.getByRole("button", { name: "Save Changes" }).isEnabled(), false);
  await page.getByRole("button", { name: "Keep my text" }).click();
  assert.equal(await text.inputValue(), "My words");
  assert.equal(await page.getByRole("button", { name: "Save Changes" }).isEnabled(), true);
});
