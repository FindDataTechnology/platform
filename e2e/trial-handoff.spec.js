import { test, expect } from "@playwright/test";
import { pinLocaleEn } from "./helpers.js";

// The unified trial handoff at its landing point (openspec:
// conversational-build-and-trial — 试用交接是唯一入口模型 / 首句预填但不擅自发送 /
// 上下文可见可清除).
//
// What the URL must do, pinned here against the real page:
//   • `prompt` prefills and does NOT send by itself;
//   • `ctx` shows as a visible context bar the user can clear;
//   • clearing removes both the bar and the URL param, so later turns no
//     longer carry the context (the page reads this state on every prompt).

test.describe("trial handoff", () => {
  test.beforeEach(async ({ page }) => {
    await pinLocaleEn(page);
  });

  test("prefills the first turn, shows the host context, and clears it", async ({ page }) => {
    await page.addInitScript(() => {
      window.__sent = [];
      const origSend = WebSocket.prototype.send;
      WebSocket.prototype.send = function (data) {
        try {
          window.__sent.push(JSON.parse(data));
        } catch {
          // binary/unknown frames are not ours to inspect
        }
        return origSend.call(this, data);
      };
    });
    const ctx = encodeURIComponent("法律领域页");
    const prompt = encodeURIComponent("帮我起草一份起诉状");
    await page.goto(`/chat?domain=legal&ctx=${ctx}&prompt=${prompt}`);

    const input = page.getByTestId("composer-input");
    await expect(input).toHaveValue("帮我起草一份起诉状", { timeout: 15000 });
    await expect(page.getByTestId("trial-context-bar")).toBeVisible();
    await expect(page.getByTestId("trial-context-bar")).toContainText("法律领域页");

    const prompts = await page.evaluate(() => (window.__sent || []).filter((m) => m?.type === "prompt"));
    expect(prompts, "a prefilled first turn never sends itself").toHaveLength(0);

    await page.getByTestId("trial-clear-context").click();
    await expect(page.getByTestId("trial-context-bar")).toHaveCount(0);
    expect(new URL(page.url()).searchParams.get("ctx")).toBeNull();
    await expect(input).toHaveValue("帮我起草一份起诉状", { timeout: 5000 });
  });
});

test("a domain page leads with a trial conversation, context included", async ({ page }) => {
  await page.goto("/domains/serious-text");
  const cta = page.getByTestId("domain-trial-cta");
  await expect(cta).toBeVisible({ timeout: 15000 });
  const href = await cta.getAttribute("href");
  const u = new URL(href, "http://x");
  expect(u.pathname).toBe("/chat");
  expect(u.searchParams.get("domain")).toBe("serious-text");
  expect(u.searchParams.get("ctx"), "the host page says where the reader came from").toBeTruthy();
  expect(u.searchParams.get("prompt"), "the demo prompt rides as the first turn").toBeTruthy();
  expect(u.searchParams.get("autosend"), "prefilled, not auto-sent").toBeNull();
});

test("a trial continues as a build draft and lands unadopted", async ({ page }) => {
  // The chat-side handoff lands here (conversational-build-and-trial 3.6):
  // the build conversation opens with the context prefilled, NO draft exists
  // and nothing is adopted until a human runs and picks fields.
  await page.goto(`/studio?new=agent&prompt=${encodeURIComponent("法律领域页")}`);
  await expect(page.getByTestId("build-conversation")).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId("ws-ai-draft-prompt")).toHaveValue("法律领域页");
  await expect(page.getByTestId("ws-ai-draft-review")).toHaveCount(0);
  await expect(page.getByTestId("ws-ai-draft-adopt-picked")).toHaveCount(0);
});
