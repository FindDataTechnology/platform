import { test, expect } from "@playwright/test";
import { pinLocaleEn } from "./helpers.js";

// Nav family collapse semantics (openspec: fix-ia-shell-polish,
// sidebar-nav-families MODIFIED).
//
// The shipped rule was `collapsed = !isActiveFamily && stored.has(id)`: the
// family holding the current route could never collapse, so clicking its header
// changed state with no visual effect — a dead control. And "collapse all" wrote
// every family into the stored set while rendering force-expanded the active
// one, so the toggle said "expand all" with a family still open.
//
// The rules this spec pins:
//   1. ANY family collapses on click, including the active one.
//   2. A collapsed family that still holds the active route keeps a marker, so
//      collapsing never hides where you are.
//   3. Collapse-all leaves every family collapsed — no exception for the active
//      one — and the global control's own state agrees with the render.
//   4. Entering a collapsed family (deep link / navigation) reveals it once.

const zone = (page, id) => page.getByTestId(`nav-zone-group-${id}`);

async function gotoAgents(page) {
  await pinLocaleEn(page);
  await page.goto("/agents");
  await expect(page.getByTestId("agent-market-page")).toBeVisible({ timeout: 15000 });
}

test.describe("nav zone collapse", () => {
  test("the active zone collapses on click, and keeps an active marker", async ({ page }) => {
    await gotoAgents(page);
    const capabilities = zone(page, "capabilities");
    await expect(capabilities.getByTestId("nav-agents")).toBeVisible();

    // Click the header of the zone we are INSIDE. Every zone collapses,
    // including the active one.
    await capabilities.getByTestId("nav-zone-toggle-capabilities").click();
    await expect(capabilities.getByTestId("nav-agents")).toHaveCount(0, { timeout: 5000 });
    await expect(capabilities.getByTestId("nav-zone-active-dot-capabilities")).toBeVisible();

    // Clicking again restores it (the control is not a one-way trap).
    await capabilities.getByTestId("nav-zone-toggle-capabilities").click();
    await expect(capabilities.getByTestId("nav-agents")).toBeVisible();
    await expect(capabilities.getByTestId("nav-zone-active-dot-capabilities")).toHaveCount(0);
  });

  test("collapse-all folds every zone and the control agrees with the render", async ({ page }) => {
    await gotoAgents(page);
    const toggleAll = page.getByTestId("nav-families-toggle-all");
    await expect(toggleAll).toBeVisible({ timeout: 15000 });

    await toggleAll.click();
    // No exception for the active zone. The single-member chat zone renders
    // as a direct door (no toggle to fold), so it is not part of the fold set.
    for (const id of ["workbench", "assets", "capabilities", "run"]) {
      const z = zone(page, id);
      await expect(z.getByTestId(`nav-zone-toggle-${id}`)).toHaveAttribute("aria-expanded", "false");
    }
    await expect(page.getByTestId("nav-agents")).toHaveCount(0);
    await expect(toggleAll).toHaveAttribute("data-collapsed", "true");

    await toggleAll.click();
    await expect(page.getByTestId("nav-agents")).toBeVisible();
    await expect(toggleAll).toHaveAttribute("data-collapsed", "false");
  });

  test("a deep link into a collapsed zone reveals it once", async ({ page }) => {
    await pinLocaleEn(page);
    await page.goto("/chat");
    const toggleAll = page.getByTestId("nav-families-toggle-all");
    await expect(toggleAll).toBeVisible({ timeout: 15000 });
    await toggleAll.click();

    // Navigate INTO a collapsed zone: it must open so the surface is visible.
    await page.goto("/tuning");
    await expect(page.getByTestId("tuning-page")).toBeVisible({ timeout: 15000 });
    await expect(zone(page, "capabilities").getByTestId("nav-tuning")).toBeVisible();

    // …and the user can still fold it afterwards (entry reveal is one-shot).
    await zone(page, "capabilities").getByTestId("nav-zone-toggle-capabilities").click();
    await expect(zone(page, "capabilities").getByTestId("nav-tuning")).toHaveCount(0);
  });
});

// The old first-run tour card copy test was removed with the tour itself
// (first-run-onboarding deleted OnboardingTour). The first-run surface copy is
// now the questionnaire / first-result guidance, asserted in
// intent-onboarding.spec.js and onboarding.spec.js.
