import { expect, test } from "@playwright/test";

/**
 * 视觉门：6 范式组件 + 6 状态原语，每个组件独立示例页截图基线。
 *
 * 页面由 test/visual 的 Vite 服务提供，`?component=<Name>` 只渲染一个组件；
 * 任何 console error / pageerror 都判失败（不静默放过运行时回归）。
 */
const COMPONENTS = [
  "DataTable",
  "MasterDetail",
  "FormDialog",
  "FilterBar",
  "DashboardGrid",
  "KPIRow",
  "EmptyState",
  "ErrorState",
  "LoadingState",
  "ConfirmDialog",
  "ActionMenu",
  "BulkActionBar",
] as const;

test.describe("facet-components visual gate", () => {
  for (const name of COMPONENTS) {
    test(`${name} 截图回归`, async ({ page }) => {
      const errors: string[] = [];
      page.on("console", (msg) => {
        if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
      });
      page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));

      await page.goto(`/?component=${encodeURIComponent(name)}`, { waitUntil: "networkidle" });
      await expect(page.locator(`[data-visual="${name}"]`)).toBeVisible();

      // 需要用户展开/选中的组件，在截图前驱动到稳定可见态。
      if (name === "MasterDetail") {
        await page.getByTestId("visual-md-list-row-0").click();
        await expect(page.getByText("名称：alpha")).toBeVisible();
      }
      if (name === "ActionMenu") {
        await page.getByRole("button", { name: "更多操作" }).click();
        await expect(page.getByRole("menu")).toBeVisible();
      }

      // 等文档字体与布局收敛，避免字体回退造成假 diff。
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(100);

      await expect(page).toHaveScreenshot(`${name}.png`, {
        animations: "disabled",
        caret: "hide",
        maxDiffPixelRatio: 0.002,
      });

      expect(errors, `${name} 出现运行时错误：\n${errors.join("\n")}`).toEqual([]);
    });
  }
});