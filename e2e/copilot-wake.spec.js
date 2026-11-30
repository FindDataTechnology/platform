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
