import { test, expect } from "@playwright/test";
import { gotoChat } from "./helpers.js";

// Desktop (md+) nav rail: three states, not two (openspec: shell-space-ownership).
//
//   expanded (240px) → icon (56px) → hidden (0px, no rail, no border).
//
// Icon is the state the old boolean called "collapsed"; the pin restores it, and
// Ctrl/Cmd+B swaps expanded with the LAST collapsed state. Hidden has no header
// control at all — its only way back is the `nav-recall` button in the content
// header (⌘B also works), so a user cannot get stuck without navigation.

const rail = (page) => page.getByTestId("sidebar");

test.describe("sidebar collapse", () => {
  test("header toggle collapses to an icon rail and the pin restores it", async ({ page }) => {
    await gotoChat(page);
    await expect(rail(page)).toBeVisible();
    await expect(page.getByTestId("nav-collapse")).toBeVisible();

    await page.getByTestId("nav-collapse").click();
    // The rail stays mounted in its icon form.
    await expect(rail(page)).toBeVisible();
    await expect(rail(page)).toHaveAttribute("data-collapsed", "true");
    await expect(page.getByTestId("nav-rail-pin")).toBeVisible();
    await expect(page.getByTestId("nav-collapse")).toHaveCount(0);

    await page.getByTestId("nav-rail-pin").click();
    await expect(rail(page)).not.toHaveAttribute("data-collapsed", "true");
    await expect(page.getByTestId("nav-collapse")).toBeVisible();
  });

  test("hovering the icon rail only offers a label — it never expands", async ({ page }) => {
    await gotoChat(page);
    await page.getByTestId("nav-collapse").click();
    await expect(rail(page)).toHaveAttribute("data-collapsed", "true");

    await page.getByTestId("nav-rail").hover();
    // Still the 56px rail: no labels, no family chrome, no width change.
    await expect(rail(page)).toHaveAttribute("data-collapsed", "true");
    await expect(page.getByTestId("nav-families-toggle-all")).toHaveCount(0);
    // The label is still reachable for a human: the icon carries a title.
    await expect(page.getByTestId("nav-rail").locator("a[title]").first()).toHaveAttribute("title", /.+/);
  });

  // The spec's hide scenario says "WHEN the rail is in a NON-HIDDEN state",
  // covering the icon rail too — hiding used to be reachable only from
  // expanded, so a user on the icon rail had to expand first.
  test("the hide control is reachable from the icon rail, not only from expanded", async ({ page }) => {
    await gotoChat(page);
    await page.getByTestId("nav-collapse").click();
    await expect(rail(page)).toHaveAttribute("data-collapsed", "true");

    const hide = page.getByTestId("nav-hide");
    await expect(hide).toBeVisible();
    await hide.click();
    await expect(rail(page)).toHaveCount(0);
    await expect(page.getByTestId("nav-recall")).toBeVisible();
  });

  test("the hide control removes the rail and the recall button brings it back", async ({ page }) => {
    await gotoChat(page);
    const hide = page.getByTestId("nav-hide");
    await expect(hide).toBeVisible();
    await hide.click();

    // No rail at all, and no recall control until it is hidden.
    await expect(rail(page)).toHaveCount(0);
    const recall = page.getByTestId("nav-recall");
    await expect(recall).toBeVisible();

    await recall.click();
    await expect(rail(page)).toBeVisible();
    await expect(page.getByTestId("nav-recall")).toHaveCount(0);
    await expect(page.getByTestId("nav-collapse")).toBeVisible();
  });

  test("Ctrl/Cmd+B swaps expanded with the last collapsed state, and hidden goes straight back", async ({ page }) => {
    await gotoChat(page);
    // expanded → icon
    await page.keyboard.press("ControlOrMeta+b");
    await expect(rail(page)).toHaveAttribute("data-collapsed", "true");
    // icon → expanded
    await page.keyboard.press("ControlOrMeta+b");
    await expect(rail(page)).not.toHaveAttribute("data-collapsed", "true");

    // Hide, then ⌘B restores the expanded rail (a hidden rail has no header
    // control, so this is one of its two ways back).
    await page.getByTestId("nav-hide").click();
    await expect(rail(page)).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+b");
    await expect(rail(page)).toBeVisible();
    await expect(rail(page)).not.toHaveAttribute("data-collapsed", "true");
  });

  test("the chosen state persists across reloads", async ({ page }) => {
    await gotoChat(page);
    await page.getByTestId("nav-hide").click();
    await expect(rail(page)).toHaveCount(0);

    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("composer-input")).toBeVisible({ timeout: 15000 });
    await expect(rail(page)).toHaveCount(0);
    await expect(page.getByTestId("nav-recall")).toBeVisible();

    // Leave the suite in the default state for the shared, sequential session.
    await page.getByTestId("nav-recall").click();
    await expect(rail(page)).toBeVisible();
  });

  test("below md the drawer keeps its own toggle and no collapse chrome", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 720 });
    await gotoChat(page);
    // The md rail is below-md a CSS-hidden shell: its collapse chrome is never
    // interactable, and the hidden-rail recall is md+ only.
    await expect(page.getByTestId("nav-collapse")).toBeHidden();
    await expect(page.getByTestId("nav-rail-pin")).toBeHidden();
    await expect(page.getByTestId("nav-recall")).toHaveCount(0);

    await page.getByTestId("nav-toggle").click();
    // Two sidebars exist in the DOM now (the hidden md shell + the drawer) —
    // assert on the visible one.
    const visibleSidebar = page.locator('[data-testid="sidebar"]:visible');
    await expect(visibleSidebar).toBeVisible();
    // Backdrop click dismisses (the drawer overlay).
    await page.mouse.click(360, 400);
    await expect(visibleSidebar).toHaveCount(0);
  });
});
