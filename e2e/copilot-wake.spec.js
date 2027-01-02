import { test, expect } from "@playwright/test";
import { gotoChat, pinLocaleEn } from "./helpers.js";

// Optimistic prompt lane (openspec: copilot-wake-latency 1.4 / 2.3).
//
// A cold cell takes 12–50s to accept a prompt; the transcript used to render
// only the server's `user` echo, so the message was invisible for that whole
// window. These pin the UI side through the store seam (no model call): the
// bubble and the wake state must exist BEFORE any echo, and a queued prompt
// must say it is queued instead of silently vanishing.

test("a submitted prompt renders immediately, with the wake state, before any echo", async ({ page }) => {
  await pinLocaleEn(page);
  await gotoChat(page);
  await expect(page.getByTestId("status-text")).toHaveText("Connected", { timeout: 15000 });

  await page.evaluate(() => window.__chatStore.getState().submitPrompt("巡检一下数据源", true));
  await expect(page.getByTestId("turn-pending")).toBeVisible();
  await expect(page.getByTestId("turn-pending")).toContainText("巡检一下数据源");
  await expect(page.getByTestId("wake-strip")).toBeVisible();
  await expect(page.getByTestId("wake-strip")).toContainText(/唤醒|Waking/i);
});

const json = (body, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(body) });

// Boards switch + copilot on: the dock's entry (copilot-fab) only mounts when
// the deployment advertises the copilot (same patch as copilot-dock.spec.js).
async function enableBoards(page) {
  await page.route("**/api/config", async (route) => {
    try {
      const res = await route.fetch();
      const body = await res.json();
      body.lineBoardsEnabled = true;
      body.copilotEnabled = true;
      await route.fulfill({ response: res, json: body });
    } catch {
      // loadAppConfig times the boot fetch out after 1.5s; on a loaded runner
      // the intercepted round-trip can outlive it, and Playwright then throws
      // "Response has been disposed" on the body read. These two flags are all
      // this spec needs, so answer from them when the real body is gone.
      await route
        .fulfill({ json: { documentsEnabled: true, resolvedLayout: null, lineBoardsEnabled: true, copilotEnabled: true } })
        .catch(() => {});
    }
  });
}

test("a prompt submitted while disconnected is queued and says so", async ({ page }) => {
  await pinLocaleEn(page);
  await gotoChat(page);
  await expect(page.getByTestId("status-text")).toHaveText("Connected", { timeout: 15000 });

  await page.evaluate(() => {
    window.__chatStore.setState({ status: "disconnected" });
    window.__chatStore.getState().submitPrompt("断线时写的话", false);
  });
  await expect(page.getByTestId("turn-pending")).toBeVisible();
  await expect(page.getByTestId("pending-state")).toContainText(/自动发送|send automatically/i);

  // Reconnecting flushes the queue: the entry becomes dispatched (the queued
  // label drops) without the user touching the composer again.
  await page.evaluate(() => {
    window.__chatStore.setState({ status: "connected" });
  });
  await expect(page.getByTestId("pending-state")).toHaveCount(0, { timeout: 10000 });
});

// copilot-wake-latency 5.4 — the remaining lanes: the echo must not duplicate
// the bubble, and a terminal failure must stay visible instead of dropping it.
test("the echo retires the optimistic bubble instead of duplicating it", async ({ page }) => {
  await pinLocaleEn(page);
  await gotoChat(page);
  await expect(page.getByTestId("status-text")).toHaveText("Connected", { timeout: 15000 });

  const before = await page.getByTestId("turn-user").count();
  await page.evaluate(() => window.__chatStore.getState().submitPrompt("冷态发送的一条", true));
  await expect(page.getByTestId("turn-pending")).toHaveCount(1);
  await expect(page.getByTestId("turn-pending")).toContainText("冷态发送的一条");

  // The server's own echo lands: the pending bubble is retired and exactly ONE
  // user turn is added — never a second copy of the same message.
  await page.evaluate(() => window.__chatStore.getState().apply({ type: "user", text: "冷态发送的一条" }));
  await expect(page.getByTestId("turn-pending")).toHaveCount(0);
  await expect(page.getByTestId("turn-user")).toHaveCount(before + 1);
});

test("a terminal failure keeps the bubble visible and marks it failed", async ({ page }) => {
  await pinLocaleEn(page);
  await gotoChat(page);
  await expect(page.getByTestId("status-text")).toHaveText("Connected", { timeout: 15000 });

  await page.evaluate(() => window.__chatStore.getState().submitPrompt("断线时发的消息", true));
  await expect(page.getByTestId("turn-pending")).toHaveCount(1);

  // A terminal error (quota/credit/… — not "runtime still booting") must leave
  // the text on screen and say it was not delivered, never delete it.
  await page.evaluate(() =>
    window.__chatStore.getState().apply({ type: "error", message: "quota exceeded — 额度用尽" }),
  );
  await expect(page.getByTestId("turn-pending")).toHaveCount(1);
  await expect(page.getByTestId("turn-pending")).toHaveAttribute("data-state", "failed");
  await expect(page.getByTestId("turn-pending")).toContainText("断线时发的消息");
  await expect(page.getByTestId("pending-state")).toContainText(/Not delivered|未送达/i);
});

// copilot-wake-latency 6.3 — intent pre-warm (gateway ensure endpoint).
test("opening the copilot dock fires the warm ensure endpoint", async ({ page }) => {
  await pinLocaleEn(page);
  // Stop the shell's idle warm so the dock is the only trigger that can
  // produce this request. The shell warm (copilot-wake-latency 3.2) is a
  // separate path and the 30s client dedupe would hide a second call.
  await page.addInitScript(() => {
    window.requestIdleCallback = () => 0;
    window.cancelIdleCallback = () => {};
  });
  const warm = [];
  await page.route("**/api/warm", async (route) => {
    warm.push(route.request().method());
    await route.fulfill({ status: 202, json: { warm: "started" } });
  });
  await enableBoards(page);
  await page.route("**/api/boards/facet", (route) =>
    route.fulfill(json({ line: "facet", title: "FACET", originUrl: "https://facet.finddatatech.cloud", blocks: [] })),
  );
  await page.route("**/api/boards/facet/copilot", (route) => route.fulfill(json({ line: "facet", copilot: null })));

  await page.goto("/boards/facet");
  await expect(page.getByTestId("board-facet")).toBeVisible({ timeout: 15000 });
  expect(warm).toHaveLength(0); // reading the board alone must not warm

  await page.getByTestId("copilot-fab").click();
  await expect.poll(() => warm.length, { timeout: 5000 }).toBeGreaterThan(0);
  expect(warm[0]).toBe("POST");
});

test("a failing warm does not block sending a prompt", async ({ page }) => {
  await pinLocaleEn(page);
  const warm = [];
  await page.route("**/api/warm", async (route) => {
    warm.push(route.request().method());
    await route.fulfill({ status: 500, body: "warm unavailable" });
  });
  await gotoChat(page);
  await expect(page.getByTestId("status-text")).toHaveText("Connected", { timeout: 15000 });

  // The shell's idle warm fires and fails; the failure is swallowed.
  await expect.poll(() => warm.length, { timeout: 5000 }).toBeGreaterThan(0);

  // Sending still works: the optimistic bubble appears as usual.
  await page.evaluate(() => window.__chatStore.getState().submitPrompt("预热失败后仍能发送", true));
  await expect(page.getByTestId("turn-pending")).toHaveCount(1);
  await expect(page.getByTestId("turn-pending")).toContainText("预热失败后仍能发送");
});
