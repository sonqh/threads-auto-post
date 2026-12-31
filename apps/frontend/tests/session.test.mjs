import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright-core";
import { preview } from "vite";

const accounts = [
  { id: "a", accountName: "Harbor", threadsUserId: "1", status: "ACTIVE", isDefault: true, createdAt: "2029-01-01T00:00:00Z" },
  { id: "b", accountName: "Studio", threadsUserId: "2", status: "EXPIRED", createdAt: "2029-01-01T00:00:00Z" },
  { id: "c", accountName: "Night", threadsUserId: "3", status: "ACTIVE", lastError: "Not yet", expiresAt: "2030-03-01T00:00:00Z", createdAt: "2029-01-01T00:00:00Z" },
];
const draft = { _id: "d", threadsAccountId: "a", content: "Stored draft", status: "DRAFT", postType: "TEXT", imageUrls: [],
  createdAt: "2029-01-01T00:00:00Z", updatedAt: "2029-01-01T00:00:00Z" };
let browser, server, origin;
before(async () => {
  server = await preview({ preview: { host: "127.0.0.1", port: 0, proxy: {} }, logLevel: "silent" });
  origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL });
});
after(async () => { await Promise.allSettled([browser?.close(), server?.close()]); });

async function open(t, state, path = "/") {
  const page = await browser.newPage({ locale: "en-US" });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  state.reads = [];
  await page.route("**/api/**", route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === "/api/session" && request.method() === "POST") {
      const ok = request.postDataJSON().password === "right password";
      state.signedIn = ok;
      return route.fulfill(ok ? { status: 204 } : { status: 401, json: { error: "Wrong password." } });
    }
    if (pathname === "/api/session" && request.method() === "DELETE") {
      state.signedIn = false;
      return route.fulfill({ status: 204 });
    }
    if (!state.signedIn) return route.fulfill({ status: 401, json: { error: "Sign in to continue." } });
    state.reads.push(pathname);
    if (pathname === "/api/session") return route.fulfill({ json: { signedIn: true } });
    if (pathname === "/api/credentials") return route.fulfill({ json: accounts });
    if (pathname === "/api/posts" && request.method() === "GET") return route.fulfill({ json: { posts: [draft], total: 1 } });
    if (pathname === "/api/posts/d") {
      state.saved = request.postDataJSON();
      return route.fulfill({ json: { ...draft, ...state.saved } });
    }
    return route.fulfill({ status: 503, json: { error: "Down" } });
  });
  await page.goto(origin + path);
  const dialog = page.getByRole("dialog", { name: "Sign in" });
  const signIn = async (password) => {
    await dialog.getByLabel("Password").fill(password);
    await dialog.getByRole("button", { name: "Sign in" }).click();
  };
  return { page, dialog, signIn };
}

// Covers: REQ-ACC-002
for (const path of ["/", "/studio-v2"]) {
  test(`${path} shows and reads nothing before the operator signs in`, async t => {
    const state = { signedIn: false };
    const { page, dialog, signIn } = await open(t, state, path);
    await dialog.waitFor();
    assert.equal(await page.getByRole("main").count(), 0);
    await page.keyboard.press("Escape");
    await signIn("wrong password");
    await dialog.getByRole("alert").filter({ hasText: "Wrong password." }).waitFor();
    assert.deepEqual(state.reads, []);
    const read = page.waitForResponse(response => response.url().endsWith("/api/credentials"));
    await signIn("right password");
    await dialog.waitFor({ state: "detached" });
    await page.getByRole("main").first().waitFor();
    assert.equal((await read).status(), 200);
  });
}

// Covers: REQ-ACC-002, SCN-ACC-002-1
test("a session that ends during an edit keeps the text and the editor", async t => {
  const state = { signedIn: true };
  const { page, dialog, signIn } = await open(t, state);
  await page.getByRole("row").filter({ hasText: "Stored draft" }).getByRole("button", { name: "Edit post" }).click();
  const editor = page.getByRole("dialog").filter({ hasText: "Edit Post" });
  const text = editor.getByRole("textbox", { name: "Content" });
  await text.fill("Unsaved words");
  state.signedIn = false;
  await editor.getByRole("button", { name: /^Save/ }).click();
  await dialog.waitFor();
  await page.keyboard.press("Escape");
  await dialog.getByText("Your session ended.").click();
  assert.equal(await dialog.isVisible(), true);
  state.reads = [];
  await signIn("right password");
  await dialog.waitFor({ state: "detached" });
  await page.waitForFunction(() => document.querySelector("textarea")?.value === "Unsaved words");
  await editor.getByRole("button", { name: /^Save/ }).click();
  await editor.waitFor({ state: "hidden" });
  assert.equal(state.saved.content, "Unsaved words");
  assert.ok(state.reads.includes("/api/events"));
});

// Covers: REQ-ACC-002
test("signing out closes the workspace", async t => {
  const { page, dialog } = await open(t, { signedIn: true });
  await page.getByRole("button", { name: "Sign out" }).click();
  await dialog.waitFor();
  assert.equal(await page.getByRole("main").count(), 0);
});

// Covers: REQ-TOK-002, SCN-TOK-002-1
test("account problems are named on every page and an expired account cannot post", async t => {
  const { page } = await open(t, { signedIn: true });
  const warning = page.getByRole("region", { name: "Account problems" });
  await warning.getByText("Studio: The token expired").waitFor();
  assert.match(await warning.innerText(), /Night: The token could not be renewed \(Not yet\)\. Posting works until 1 Mar 2030/);
  assert.doesNotMatch(await warning.innerText(), /Harbor/);
  await page.getByRole("row").filter({ hasText: "Stored draft" }).getByRole("button", { name: "Schedule post", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Schedule Posts" });
  await dialog.getByRole("checkbox", { name: "Harbor" }).waitFor();
  assert.equal(await dialog.getByRole("checkbox", { name: "Studio" }).count(), 0);
  await page.keyboard.press("Escape");
  await warning.getByRole("button", { name: "Open Accounts" }).click();
  await page.getByText("Token expired", { exact: false }).last().waitFor();
  await page.getByText(/Token valid until 3\/1\/2030|Token valid until 2\/28\/2030/).waitFor();
});
