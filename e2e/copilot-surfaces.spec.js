import { test, expect } from "@playwright/test";
import { gotoChat } from "./helpers.js";

// Copilot surfaces (openspec: copilot-per-surface).
//
// The fleet hub's empty state must offer the AI copilot as its primary action,
// and the dock it opens must carry the fleets surface (`board=fleets`). The
// read tools themselves are pinned at the unit level
// (scripts/test-fleet-copilot-tools.mjs); this guards the entry the user sees.

test("an empty fleet hub offers the AI draft action, and it opens the fleets copilot", async ({ page }) => {
  await page.route(/\/api\/fleets(\?.*)?$/, (route) => route.fulfill({ json: { fleets: [] } }));
  await page.route("**/api/fleets/copilot", (route) => route.fulfill({ json: { line: "fleets", copilot: null } }));
  await page.route("**/api/fleets/**", (route) => route.fulfill({ json: {} }));
  await page.route("**/api/fleets/batch", (route) => route.fulfill({ json: { ok: true } }));

  await gotoChat(page);
  await page.goto("/fleets");

  const draft = page.getByTestId("fleets-empty-ai-draft");
  await expect(draft).toBeVisible({ timeout: 15_000 });

  // Manual creation stays reachable as the secondary path.
  await expect(page.getByTestId("fleets-empty")).toBeVisible();
  await expect(page.getByTestId("fleets-empty-manual")).toBeVisible();

  await draft.click();
  await expect(page.getByTestId("copilot-frame")).toHaveAttribute("src", /board=fleets/, { timeout: 15_000 });

  // The entry carries a first prompt: the embed PREFILLS it and does not send
  // it (conversational-build-and-trial 2.2 — 首句预填但不擅自发送).
  const embed = page.frameLocator("[data-testid=copilot-frame]");
  await expect(embed.getByTestId("composer-input")).toHaveValue(/起草一个智能体团队|agent team/i, { timeout: 15_000 });
  await expect(embed.getByTestId("turn-user")).toHaveCount(0);
});
