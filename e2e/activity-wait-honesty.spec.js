import { test, expect } from "@playwright/test";
import { gotoChat } from "./helpers.js";

// The activity group header must tell the truth about how long the user
// actually waited, not only how long the visible reasoning lasted. These tests
// drive the store reducer directly (window.__chatStore) with hand-built turns
// carrying the same timestamps the live path produces, so no LLM and no
// waiting are involved.

// A finished assistant turn: the user sent at `sentAt`, first content arrived
// `waitMs` later, and the visible activity (thinking) lasted `thinkMs`.
async function injectTurn(page, { waitMs, thinkMs, text = "the answer" }) {
  await page.evaluate(
    ({ waitMs, thinkMs, text }) => {
      const sentAt = Date.now() - waitMs - thinkMs;
      window.__chatStore.setState({
        turns: [
          { id: "u1", role: "user", text: "do it", sentAt },
          {
            id: "a1",
            role: "assistant",
            blocks: [
              { kind: "thinking", text: "reasoning", open: false },
              { kind: "text", text },
            ],
            streaming: false,
            sentAt,
            activityStartedAt: sentAt + waitMs,
            activityEndedAt: sentAt + waitMs + thinkMs,
          },
        ],
        isStreaming: false,
      });
    },
    { waitMs, thinkMs, text },
  );
}

test.describe("honest wait timing", () => {
  test("the header shows the real wait, not only the activity window", async ({
    page,
  }) => {
    await gotoChat(page);
    // 发出后 3s 首字节、推理 2s：真实等待 5s 里的可见活动只有 2s。
    await injectTurn(page, { waitMs: 3000, thinkMs: 2000 });
    const header = page.getByTestId("activity-group");
    await expect(header).toHaveCount(1);
    // The honest two-segment line: waited 3s (to first content) + thought 2s.
    await expect(header).toContainText(/wait/i);
    await expect(header).toContainText(/3s/i);
    await expect(header).toContainText(/thought/i);
    await expect(header).toContainText(/2s/i);
  });

  test("a fast turn stays a single segment, not a stopwatch", async ({
    page,
  }) => {
    await gotoChat(page);
    await injectTurn(page, { waitMs: 2000, thinkMs: 2000 });
    const header = page.getByTestId("activity-group");
    await expect(header).toHaveCount(1);
    await expect(header).toContainText(/thought/i);
    await expect(header).toContainText(/2s/i);
    await expect(header).not.toContainText(/waited/i);
  });

  test("zh-CN renders the two segments in Chinese", async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem("platform.locale", "zh-CN");
    });
    await page.goto("/chat/");
    await expect(page.getByTestId("status-text")).toHaveText("已连接", { timeout: 15000 });
    await injectTurn(page, { waitMs: 3000, thinkMs: 2000 });
    const header = page.getByTestId("activity-group");
    await expect(header).toHaveCount(1);
    await expect(header).toContainText("已等待 3 秒");
    await expect(header).toContainText("思考 2 秒");
  });
});