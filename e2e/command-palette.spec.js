import { test, expect } from "@playwright/test";
import { pinLocaleEn } from "./helpers.js";

// Command palette (openspec: add-workbench-command-palette 3.5).
//
// The palette derives its places from the same nav/settings registries the rail
// reads and its actions reuse existing routes. These tests pin the entry
// contract only: global summon/dismiss, the typing guard, a real jump, pure
// keyboard execution, the no-match explanation, and the layout narrowing that
// keeps a hidden surface out of results.
//
// resolvedLayout is forced to null (older-server shape) so every factory nav
// surface is present regardless of the e2e identity's role narrowing.

const CONFIG = { documentsEnabled: true, resolvedLayout: null };

// Keep object groups deterministically empty so counts in these tests come from
// the registry alone.
async function stubEmptyObjects(page) {
  await page.route("**/api/zhiyu/rooms", (route) => route.fulfill({ json: { rooms: [] } }));
  await page.route("**/api/documents", (route) => route.fulfill({ json: { documents: [] } }));
  await page.route(/\/api\/fleets(\?.*)?$/, (route) => route.fulfill({ json: { fleets: [] } }));
}

async function gotoApp(page) {
  await page.route("**/api/config", (route) => route.fulfill({ json: CONFIG }));
  await stubEmptyObjects(page);
  await page.goto("/chat");
  await expect(page.getByTestId("composer-input")).toBeVisible({ timeout: 15000 });
}

async function openPalette(page) {
  await page.keyboard.press("Control+k");
  await expect(page.getByTestId("command-palette")).toBeVisible();
  await expect(page.getByTestId("command-palette-input")).toBeFocused();
}

test.describe("command palette", () => {
  test.beforeEach(async ({ page }) => {
    await pinLocaleEn(page);
  });

  test("Ctrl-K summons the palette and Esc dismisses it", async ({ page }) => {
    await gotoApp(page);
    await openPalette(page);
    await expect(page.getByTestId("command-palette-list")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("command-palette")).toHaveCount(0);
  });

  test("Ctrl-K inside a text field does not steal the field", async ({ page }) => {
    await gotoApp(page);
    await page.getByTestId("composer-input").click();
    await expect(page.getByTestId("composer-input")).toBeFocused();
    await page.keyboard.press("Control+k");
    await expect(page.getByTestId("command-palette")).toHaveCount(0);
  });

  test("typing a surface name and pressing Enter navigates there and closes", async ({ page }) => {
    await gotoApp(page);
    await openPalette(page);
    await page.getByTestId("command-palette-input").fill("Agent Teams");
    const item = page.getByTestId("command-palette-item-nav-fleets");
    await expect(item).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/fleets$/);
    await expect(page.getByTestId("command-palette")).toHaveCount(0);
  });

  test("pure keyboard: ArrowDown moves the highlight and Enter runs it", async ({ page }) => {
    await gotoApp(page);
    await openPalette(page);
    await page.getByTestId("command-palette-input").fill("new");
    // Actions sort first, so index 0/1 are New chat / New document even if the
    // chat store carries recent sessions later in the list.
    const options = page.getByTestId("command-palette-list").getByRole("option");
    await expect(options.nth(0)).toHaveAttribute("data-testid", "command-palette-item-act-new-chat");
    await expect(options.nth(0)).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("ArrowDown");
    await expect(options.nth(1)).toHaveAttribute("data-testid", "command-palette-item-act-new-doc");
    await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/knowledge$/);
    await expect(page.getByTestId("command-palette")).toHaveCount(0);
  });

  test("no match renders an explanatory empty state", async ({ page }) => {
    await gotoApp(page);
    await openPalette(page);
    await page.getByTestId("command-palette-input").fill("zzz-no-such-place");
    await expect(page.getByTestId("command-palette-empty")).toBeVisible();
    await expect(page.getByTestId("command-palette-empty")).toContainText(/no matching/i);
  });

  test("a surface narrowed out of the layout is not offered", async ({ page }) => {
    await stubEmptyObjects(page);
    await page.route("**/api/config", (route) =>
      route.fulfill({
        json: {
          documentsEnabled: true,
          resolvedLayout: { nav: ["chat", "inbox"], settings: [], agentsTabs: [], landing: "/chat" },
        },
      }),
    );
    await page.goto("/chat");
    await expect(page.getByTestId("composer-input")).toBeVisible({ timeout: 15000 });
    await openPalette(page);
    await page.getByTestId("command-palette-input").fill("Agent Teams");
    await expect(page.getByTestId("command-palette-item-nav-fleets")).toHaveCount(0);
    // The surfaces still in the layout remain reachable.
    await page.getByTestId("command-palette-input").fill("Chat");
    await expect(page.getByTestId("command-palette-item-nav-chat")).toBeVisible();
  });
});
