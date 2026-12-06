import { test, expect } from "@playwright/test";
import { pinLocaleEn } from "./helpers.js";

// Content owns the space (openspec: shell-space-ownership, 5.1).
//
// The three claims are measured, not screenshotted: a hidden nav rail gives the
// content column the whole viewport, closing the market's facet rail buys the
// grid a column rather than just hiding a block, and the tile grid keeps
// growing past four columns on a wide screen.

const VIEWPORT = { width: 1600, height: 1000 };

test.use({ viewport: VIEWPORT });

/** The grid's column count, read from the resolved track list.
 *
 * Counting the cards sharing the first row under-reports whenever the page
 * holds fewer cards than tracks — the count then tracks the data, not the
 * layout, and the assertion passes or fails for the wrong reason. The
 * computed `grid-template-columns` is the layout itself.
 */
function gridColumns() {
  const card = document.querySelector('[data-testid^="pack-card-"]');
  const grid = card?.parentElement;
  if (!grid) return 0;
  const tracks = getComputedStyle(grid).gridTemplateColumns;
  return tracks && tracks !== "none" ? tracks.trim().split(/\s+/).length : 0;
}

/** Seed the gateway mock for the market listing, mirroring
 *  e2e/packs.spec.js `installGatewayMock`: the facet-stub in that file only
 *  answers pack-detail routes, so without this the listing serves an empty
 *  list, no card renders and gridColumns() counts 0 — the test would then
 *  measure an empty state instead of the layout it claims to measure. */
function installPacksMock(page) {
  const packs = [
    {
      id: "pack-shell-space-1",
      authorEmail: "e2e@example.test",
      createdAt: Date.now(),
      version: 1,
      name: "Shell Space Pack",
      description: "Grid layout pack for the market shell e2e.",
      tags: ["e2e"],
      publishedAt: Date.now(),
      category: "facet",
    },
    {
      id: "pack-shell-space-2",
      authorEmail: "e2e@example.test",
      createdAt: Date.now(),
      version: 1,
      name: "Shell Space Pack Two",
      description: "Second card so the grid resolves its tracks.",
      tags: ["e2e"],
      publishedAt: Date.now(),
      category: "facet",
    },
  ];
  return page.route("**/api/packs**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/packs/facets") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ lines: [], domains: [], vocabulary: [] }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ total: packs.length, page: 1, pageSize: 100, packs }),
    });
  });
}

async function gotoMarket(page) {
  await pinLocaleEn(page);
  await installPacksMock(page);
  await page.goto("/agents?tab=market");
  await expect(page.getByTestId("agent-market-page")).toBeVisible({ timeout: 15000 });
  await page.getByTestId("nav-hide").click();
  await expect(page.getByTestId("sidebar")).toHaveCount(0);
}

test.describe("content owns the space", () => {
  // The rail state persists in localStorage ("sidebar.collapsed") and this
  // worker is shared with sidebar-collapse.spec.js, which leaves it hidden.
  // `nav-hide` only mounts in the expanded state, so without this reset the
  // click below has nothing to hit — a cross-test leak, not a product bug.
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      try { localStorage.removeItem("sidebar.collapsed"); } catch { /* ignore */ }
    });
  });

  test("a hidden nav rail lets the content column take the full viewport", async ({ page }) => {
    await pinLocaleEn(page);
    await page.goto("/chat/");
    await expect(page.getByTestId("status-text")).toHaveText("Connected", { timeout: 15000 });
    await expect(page.getByTestId("composer-input")).toBeVisible({ timeout: 15000 });

    // `data-nav` is on BOTH the rail wrapper and the content column; the rail's
    // is w-0 when hidden, so `.first()` measured the wrong element (width 0).
    // The content column is the flex-1 sibling after the rail wrapper.
    const content = page.locator("[data-nav]").last();
    const before = await content.boundingBox();
    expect(before.width).toBeLessThan(VIEWPORT.width);

    await page.getByTestId("nav-hide").click();
    await expect(page.getByTestId("sidebar")).toHaveCount(0);

    const after = await content.boundingBox();
    // Allow a scrollbar's worth of slack.
    expect(after.width).toBeGreaterThanOrEqual(VIEWPORT.width - 20);
    await expect(page.getByTestId("nav-recall")).toBeVisible();
  });

  test("closing the market facet rail buys the grid a column", async ({ page }) => {
    await gotoMarket(page);

    const toggle = page.getByTestId("pack-filter-rail-toggle");
    await expect(toggle).toBeVisible();

    const openCols = await page.evaluate(gridColumns);
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    const closedCols = await page.evaluate(gridColumns);
    expect(closedCols).toBeGreaterThan(openCols);
  });

  test("the tile grid grows past four columns on a wide screen", async ({ page }) => {
    await gotoMarket(page);
    await page.getByTestId("pack-filter-rail-toggle").click();
    expect(await page.evaluate(gridColumns)).toBeGreaterThan(4);
  });
});
