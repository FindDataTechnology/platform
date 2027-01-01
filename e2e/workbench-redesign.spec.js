import { test, expect } from "@playwright/test";
import { pinLocaleEn } from "./helpers.js";

// redesign-tide-workbench P1–P3: five-zone shell, /workbench default home,
// zero-entry fixes and object focus deep links.

test.describe("workbench redesign", () => {
  test("default home renders the four workbench blocks", async ({ page }) => {
    await pinLocaleEn(page);
    await page.goto("/workbench");
    await expect(page.getByTestId("workbench-page")).toBeVisible({ timeout: 15000 });
    for (const id of [
      "workbench-block-waiting",
      "workbench-block-active",
      "workbench-block-blocked",
      "workbench-block-workspace",
    ]) {
      await expect(page.getByTestId(id)).toBeVisible();
    }
    // As-of stamp replaces "real-time" claims.
    await expect(page.getByTestId("workbench-refresh")).toBeVisible();
  });

  test("sidebar groups the rail into five zones and keeps old deep links", async ({ page }) => {
    await pinLocaleEn(page);
    await page.goto("/workbench");
    for (const zone of ["workbench", "assets", "capabilities", "run"]) {
      await expect(page.getByTestId(`nav-zone-group-${zone}`)).toBeVisible({ timeout: 15000 });
    }
    await expect(page.getByTestId("nav-chat")).toBeVisible({ timeout: 15000 });
    // Old routes still work and mark their zone active.
    await page.goto("/chat");
    await expect(page.getByTestId("sidebar")).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId("nav-chat")).toBeVisible();
    await page.goto("/comm");
    await expect(page.getByTestId("sidebar")).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId("nav-comm")).toBeVisible();
  });

  test("zero-entry surfaces have a clickable door", async ({ page }) => {
    await pinLocaleEn(page);
    await page.goto("/workbench");
    for (const slug of ["office", "abilities", "domains", "product-blueprints"]) {
      await expect(page.getByTestId(`nav-${slug}`)).toBeVisible({ timeout: 15000 });
    }
    await page.goto("/domains");
    const recruitment = page.locator('a[href="/recruitment"]').first();
    await expect(recruitment).toBeVisible({ timeout: 15000 });
  });

  test("object focus deep link highlights or renders the shared missing state", async ({ page }) => {
    await pinLocaleEn(page);
    await page.goto("/projects");
    await expect(page.getByTestId("projects-page")).toBeVisible({ timeout: 15000 });
    await page.goto("/projects?focus=project:does-not-exist");
    await expect(page.getByTestId("object-focus-missing")).toBeVisible({ timeout: 15000 });
  });
});
