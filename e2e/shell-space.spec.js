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

/** How many cards share the first row — i.e. the grid's column count. */
function firstRowColumns() {
  const cards = Array.from(document.querySelectorAll('[data-testid^="pack-card-"]'));
  if (cards.length < 2) return 0;
  const top = cards[0].getBoundingClientRect().top;
  return cards.filter((c) => Math.abs(c.getBoundingClientRect().top - top) < 2).length;
}

async function gotoMarket(page) {
  await pinLocaleEn(page);
  await page.goto("/agents?tab=market");
  await expect(page.getByTestId("agent-market-page")).toBeVisible({ timeout: 15000 });
  await page.getByTestId("nav-hide").click();
  await expect(page.getByTestId("sidebar")).toHaveCount(0);
}

test.describe("content owns the space", () => {
  test("a hidden nav rail lets the content column take the full viewport", async ({ page }) => {
    await pinLocaleEn(page);
    await page.goto("/chat");
    await expect(page.getByTestId("composer-input")).toBeVisible({ timeout: 15000 });

    const content = page.locator("[data-nav]").first();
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

    const openCols = await page.evaluate(firstRowColumns);
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    const closedCols = await page.evaluate(firstRowColumns);
    expect(closedCols).toBeGreaterThan(openCols);
  });

  test("the tile grid grows past four columns on a wide screen", async ({ page }) => {
    await gotoMarket(page);
    await page.getByTestId("pack-filter-rail-toggle").click();
    expect(await page.evaluate(firstRowColumns)).toBeGreaterThan(4);
  });
});
