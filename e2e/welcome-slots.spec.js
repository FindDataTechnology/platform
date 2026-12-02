// Welcome slots e2e (unify-conversation-surface 2.4).
//
// The unified welcome guarantees one interaction: clicking a suggestion card
// PREFILLS the composer and nothing else. It must not send, must not start a
// turn, and must leave the user in the empty state with the text in hand.

import { test, expect } from "@playwright/test";
import { gotoChat } from "./helpers.js";

test.describe("unified welcome", () => {
  test("suggestion click prefills the composer without sending", async ({ page }) => {
    await gotoChat(page);
    await page.getByTestId("new-chat-btn").click();
    await expect(page.getByTestId("chat-welcome")).toBeVisible();

    const card = page.getByTestId("welcome-prompt-card").first();
    const preview = (await card.innerText()).trim();
    await card.click();

    const input = page.getByTestId("composer-input");
    await expect(input).not.toHaveValue("");
    // Still in the welcome state: sending would have swapped to the in-session
    // chrome (header + log) and produced a user turn.
    await expect(page.getByTestId("chat-welcome")).toBeVisible();
    await expect(page.getByTestId("chat-log")).toHaveCount(0);
    await expect(page.getByTestId("turn-user")).toHaveCount(0);
    expect(preview.length).toBeGreaterThan(0);
  });
});
