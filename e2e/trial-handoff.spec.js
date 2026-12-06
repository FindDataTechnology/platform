import { test, expect } from "@playwright/test";
import { gotoChat, pinLocaleEn } from "./helpers.js";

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

test("a finished trial hands off to the supply-domain build conversation, unadopted", async ({ page }) => {
  // 3.6: the handoff carries the trial context into the studio deep link in its
  // OWN tab (the creation surface lives on the supply domain; a 壹座-local
  // /studio is retired). Nothing is drafted or adopted by the handoff itself.
  await page.addInitScript(() => {
    window.__opened = [];
    window.open = (url) => {
      window.__opened.push(String(url));
      return null;
    };
  });
  await gotoChat(page);
  await page.goto(`/chat?ctx=${encodeURIComponent("法律领域页")}&prompt=${encodeURIComponent("你好")}`);
  const input = page.getByTestId("composer-input");
  await expect(input).toHaveValue("你好", { timeout: 15000 });
  await expect(page.getByTestId("trial-to-build")).toHaveCount(0, { timeout: 5000 });

  // One real turn gives the trial something to continue from.
  await input.press("Enter");
  await expect(page.getByTestId("turn-user")).toHaveCount(1, { timeout: 20000 });
  const handoff = page.getByTestId("trial-to-build");
  await expect(handoff).toBeVisible({ timeout: 30000 });

  await handoff.click();
  const opened = await page.evaluate(() => window.__opened);
  expect(opened, "the handoff opens in its own tab").toHaveLength(1);
  const u = new URL(opened[0]);
  expect(u.hash.startsWith("#/studio"), u.href).toBe(true);
  expect(new URLSearchParams(u.hash.split("?")[1] || "").get("new")).toBe("agent");
  expect(new URLSearchParams(u.hash.split("?")[1] || "").get("prompt")).toBe("法律领域页");
});
