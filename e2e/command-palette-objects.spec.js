import { test, expect } from "@playwright/test";
import { pinLocaleEn } from "./helpers.js";

// Command palette object items (openspec: add-workbench-command-palette 4.5,
// finish-palette-object-actions 4.2).
//
// Objects come from the existing light list endpoints, are typed with a group
// micro-label, are short-cached, and disappear whole when a source is not
// readable. Object-level actions: Enter opens in place, Ctrl-Enter opens the
// same target in a new tab, a document lands on its own row/content, and a
// recently-opened object is surfaced first but never as a dead link.

const CONFIG = { documentsEnabled: true, resolvedLayout: null };

const ROOM = { id: "r1", title: "Seattle Standup", status: "active" };
const DOC = { id: "d1", name: "Budget Memo", type: "text", status: "ready" };
const FLEET = { id: "f1", name: "Alpha Fleet" };

async function boot(page) {
  await page.route("**/api/config", (route) => route.fulfill({ json: CONFIG }));
  // Generic zhiyu first, then the specific list route wins (routes match last-registered first).
  await page.route("**/api/zhiyu/**", (route) => route.fulfill({ json: {} }));
  await page.route("**/api/zhiyu/rooms", (route) => route.fulfill({ json: { rooms: [ROOM] } }));
  await page.route("**/api/documents", (route) => route.fulfill({ json: { documents: [DOC] } }));
  await page.route("**/api/collections", (route) => route.fulfill({ json: { collections: [] } }));
  await page.route("**/api/documents/d1", (route) => route.fulfill({ json: { content: "Budget body text" } }));
  await page.route(/\/api\/fleets(\?.*)?$/, (route) => route.fulfill({ json: { fleets: [FLEET] } }));
  await page.goto("/chat");
  await expect(page.getByTestId("composer-input")).toBeVisible({ timeout: 15000 });
}

async function openPalette(page) {
  await page.keyboard.press("Control+k");
  await expect(page.getByTestId("command-palette-input")).toBeVisible();
}

test.describe("command palette object items", () => {
  test.beforeEach(async ({ page }) => {
    await pinLocaleEn(page);
  });

  test("a room is searchable, typed as a room, and Enter opens it", async ({ page }) => {
    await boot(page);
    await openPalette(page);
    await page.getByTestId("command-palette-input").fill("Seattle");
    const item = page.getByTestId("command-palette-item-room-r1");
    await expect(item).toBeVisible();
    await expect(item).toContainText("Seattle Standup");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/zhiyu\/r1$/);
  });

  test("a document item lands on that document, not the list top", async ({ page }) => {
    await boot(page);
    await openPalette(page);
    await page.getByTestId("command-palette-input").fill("Budget Memo");
    await expect(page.getByTestId("command-palette-item-doc-d1")).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/knowledge\?doc=d1$/);
    await expect(page.getByTestId("doc-content")).toContainText("Budget body text", { timeout: 15000 });
  });

  test("Ctrl-Enter opens the object in a new tab", async ({ page }) => {
    await page.addInitScript(() => {
      window.__opened = [];
      window.open = (url) => {
        window.__opened.push(String(url));
        return null;
      };
    });
    await boot(page);
    await openPalette(page);
    await page.getByTestId("command-palette-input").fill("Budget Memo");
    await expect(page.getByTestId("command-palette-item-doc-d1")).toBeVisible();
    await page.keyboard.press("Control+Enter");
    await expect
      .poll(() => page.evaluate(() => window.__opened))
      .toEqual(["/knowledge?doc=d1"]);
    await expect(page.getByTestId("command-palette")).toHaveCount(0);
  });

  test("a recently opened object is surfaced first and still opens", async ({ page }) => {
    await page.addInitScript((room) => {
      localStorage.setItem("fd.palette.recents", JSON.stringify([{ ...room, type: "room", at: Date.now() }]));
    }, { id: ROOM.id, label: ROOM.title });
    await boot(page);
    await openPalette(page);
    const recent = page.getByTestId("command-palette-item-rec-room-r1");
    await expect(recent).toBeVisible();
    await expect(recent).toContainText("Seattle Standup");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/zhiyu\/r1$/);
  });

  test("a stale recent object is not a dead link", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem(
        "fd.palette.recents",
        JSON.stringify([{ type: "room", id: "deleted-room", label: "Gone Room", at: Date.now() }]),
      );
    });
    await boot(page);
    await openPalette(page);
    await expect(page.getByTestId("command-palette-item-rec-room-deleted-room")).toHaveCount(0);
    await expect(page.getByTestId("command-palette-item-room-r1")).toBeVisible();
  });

  test("object lists are fetched on open, not once per keystroke or reopen", async ({ page }) => {
    let roomsFetches = 0;
    await page.route("**/api/config", (route) => route.fulfill({ json: CONFIG }));
    await page.route("**/api/zhiyu/**", (route) => route.fulfill({ json: {} }));
    await page.route("**/api/zhiyu/rooms", (route) => {
      roomsFetches += 1;
      return route.fulfill({ json: { rooms: [ROOM] } });
    });
    await page.route("**/api/documents", (route) => route.fulfill({ json: { documents: [] } }));
    await page.route("**/api/collections", (route) => route.fulfill({ json: { collections: [] } }));
    await page.route(/\/api\/fleets(\?.*)?$/, (route) => route.fulfill({ json: { fleets: [] } }));
    await page.goto("/chat");
    await expect(page.getByTestId("composer-input")).toBeVisible({ timeout: 15000 });

    await openPalette(page);
    await expect.poll(() => roomsFetches).toBe(1);
    await page.getByTestId("command-palette-input").fill("S");
    await page.keyboard.press("Escape");

    // Reopen inside the ~30s cache window: the object is present without a refetch.
    await openPalette(page);
    await expect(page.getByTestId("command-palette-item-room-r1")).toBeVisible();
    expect(roomsFetches).toBe(1);
  });

  test("a source the viewer cannot read contributes no objects, other results stay", async ({ page }) => {
    await page.route("**/api/config", (route) => route.fulfill({ json: CONFIG }));
    await page.route("**/api/zhiyu/**", (route) => route.fulfill({ json: {} }));
    await page.route("**/api/zhiyu/rooms", (route) => route.fulfill({ status: 403, json: { error: "forbidden" } }));
    await page.route("**/api/documents", (route) => route.fulfill({ json: { documents: [] } }));
    await page.route("**/api/collections", (route) => route.fulfill({ json: { collections: [] } }));
    await page.route(/\/api\/fleets(\?.*)?$/, (route) => route.fulfill({ json: { fleets: [] } }));
    await page.goto("/chat");
    await expect(page.getByTestId("composer-input")).toBeVisible({ timeout: 15000 });

    await openPalette(page);
    await page.getByTestId("command-palette-input").fill("new");
    await expect(page.getByTestId("command-palette-item-act-new-chat")).toBeVisible();
    await expect(page.getByTestId("command-palette-item-room-r1")).toHaveCount(0);
  });
});
