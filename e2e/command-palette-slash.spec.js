import { test, expect } from "@playwright/test";
import { pinLocaleEn } from "./helpers.js";

// Command mode in the palette (openspec: add-workbench-slash-commands 4.3).
//
// A leading `/` switches the result set to verbs; deleting it restores
// places/actions/objects without opening a second overlay. Commands reuse the
// same actions (here: New room lands in the zhiyu create flow).
//
// NOT covered here: destructive `/结束当前会话` confirmation and context-absent
// commands — the shipped command set has no destructive verb, so that half of
// the archived acceptance has no surface to drive (task stays [~]).

const CONFIG = { documentsEnabled: true, resolvedLayout: null };

async function boot(page) {
  await page.route("**/api/config", (route) => route.fulfill({ json: CONFIG }));
  await page.route("**/api/zhiyu/**", (route) => route.fulfill({ json: {} }));
  await page.route("**/api/zhiyu/rooms", (route) => route.fulfill({ json: { rooms: [] } }));
  await page.route("**/api/zhiyu/invites", (route) => route.fulfill({ json: { invites: [] } }));
  await page.route("**/api/zhiyu/notifications", (route) => route.fulfill({ json: { notifications: [], unread: 0 } }));
  await page.route("**/api/zhiyu/notifications/read-all", (route) => route.fulfill({ json: { unread: 0 } }));
  // TeamAccountsCard reads a list off this route; the wildcard `{}` above makes
  // `accounts` undefined and the card's `accounts.length` throws during render,
  // blanking the page before `zhiyu-page` can mount.
  await page.route("**/api/zhiyu/team-accounts", (route) => route.fulfill({ json: { accounts: [] } }));
  await page.route("**/api/documents", (route) => route.fulfill({ json: { documents: [] } }));
  await page.route(/\/api\/fleets(\?.*)?$/, (route) => route.fulfill({ json: { fleets: [] } }));
  await page.goto("/chat");
  await expect(page.getByTestId("composer-input")).toBeVisible({ timeout: 15000 });
}

async function openPalette(page) {
  await page.keyboard.press("Control+k");
  await expect(page.getByTestId("command-palette-input")).toBeVisible();
}

test.describe("command palette slash mode", () => {
  test.beforeEach(async ({ page }) => {
    await pinLocaleEn(page);
  });

  test("a leading slash switches to commands and deleting it restores places", async ({ page }) => {
    await boot(page);
    await openPalette(page);
    const input = page.getByTestId("command-palette-input");

    await input.fill("/");
    await expect(page.getByTestId("command-palette-item-cmd-new-chat")).toBeVisible();
    await expect(page.getByTestId("command-palette-item-nav-chat")).toHaveCount(0);
    await expect(page.getByTestId("command-palette-item-act-new-chat")).toHaveCount(0);

    await input.fill("");
    await expect(page.getByTestId("command-palette-item-nav-chat")).toBeVisible();
    await expect(page.getByTestId("command-palette-item-cmd-new-chat")).toHaveCount(0);
  });

  test("a command reuses the existing new-room flow", async ({ page }) => {
    await boot(page);
    // Stand on the target surface first so its create-open listener is mounted
    // when the command fires the same global trigger the page's button uses.
    await page.goto("/zhiyu");
    await expect(page.getByTestId("zhiyu-page")).toBeVisible({ timeout: 15000 });
    await openPalette(page);
    await page.getByTestId("command-palette-input").fill("/new room");
    const cmd = page.getByTestId("command-palette-item-cmd-new-room");
    await expect(cmd).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/zhiyu$/);
    // Same create dialog the zhiyu page's own "New room" button opens.
    await expect(page.getByRole("dialog").getByText("New room")).toBeVisible({ timeout: 10000 });
  });
});
