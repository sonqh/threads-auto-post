import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { createServer } from "vite";

test("Studio keeps publishing actions scoped to mock posts and accounts", async t => {
  const server = await createServer({
    configFile: "vite.mock.config.ts", cacheDir: "node_modules/.vite-studio-test", logLevel: "silent",
    server: { port: 0, hmr: false, watch: null },
  });
  t.after(() => server.close());
  assert.equal(server.config.server.proxy, undefined);
  await server.listen();
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  const button = name => page.getByRole("button", { name, exact: typeof name === "string" });
  await page.goto(origin + "/studio");
  await button("New post").click();
  await page.locator('textarea[name="content"]').fill("Studio test draft");
  await button("Save Draft").click();
  const draft = page.locator("article").filter({ hasText: "Studio test draft" });
  await draft.getByText("Schedule", { exact: true }).click();
  await page.locator('input[type="date"]').fill("2099-05-10");
  await button("Confirm Schedule").click();
  await draft.getByText("Scheduled", { exact: true }).waitFor();
  await button("Studio test draft").click();
  await button("Cancel schedule").click();
  await button("Cancel schedule").click();
  await button(/^Drafts/).click();
  await draft.waitFor();
  await button("Cà phê cuối tuần").click();
  await page.getByText(/Thứ Bảy này/).waitFor();
  assert.equal(await draft.count(), 0);
  await button("All accounts").click();
  await page.getByRole("searchbox").fill("Studio test");
  assert.equal(await page.locator("article").count(), 1);
  await page.setViewportSize({ width: 390, height: 844 });
  await button("Calendar").click();
  await button("Today").click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await button(/^Needs attention/).click();
  await button("Retry comment").click();
  await page.getByRole("dialog").getByText("Retry comment", { exact: true }).last().click();
  await page.getByText("Comment posted").waitFor();
  // The list reads again just after the notice appears.
  await button("Retry comment").waitFor({ state: "detached" });
  await button("Review").click();
  await page.getByText(/already be live/).waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await page.goto(origin);
  await page.getByText("Threads Post Scheduler").waitFor();
});
