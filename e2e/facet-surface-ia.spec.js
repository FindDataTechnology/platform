// FACET 可见面 IA 重排 E2E（2027-01-02）：
// 主行四门 / 控制台六项（tide/infra/expose/rbac/credentials/comm）/ 旧 hash 兼容跳转 / 能力域只认已发布 45 口径 /
// #/chat 执行设置默认折叠并可展开。
import { expect, test } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

// 本机缺 chromium_headless_shell 时可用 PW_CHANNEL=chrome 指定本机 Chrome；CI 默认 chromium。
if (process.env.PW_CHANNEL) test.use({ channel: process.env.PW_CHANNEL });

const base = `http://127.0.0.1:${process.env.E2E_FACET_SHELL_PORT || 3209}`;
const domainsPayload = JSON.parse(fs.readFileSync(path.resolve("facet/web/public/domains.json"), "utf8"));

test("主行四门 + 控制台六项 + 旧 hash 兼容跳转", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("platform.locale", "zh-CN"));
  await page.goto(`${base}/#/home`);
  await expect(page.getByTestId("facet-home-title")).toBeVisible({ timeout: 30_000 });
  const labels = (await page.locator('[data-testid="facet-tabs"] button').allInnerTexts()).map((s) => s.trim()).filter(Boolean);
  expect(labels.slice(0, 4)).toEqual(["工作台", "对话", "能力", "方案"]);
  await expect(page.getByTestId("facet-nav-home")).toBeVisible();
  await expect(page.getByTestId("facet-nav-chat")).toBeVisible();
  await expect(page.getByTestId("facet-nav-abilities")).toBeVisible();
  await expect(page.getByTestId("facet-nav-packs")).toBeVisible();
  await expect(page.getByTestId("facet-nav-console")).toBeVisible();

  await page.getByTestId("facet-nav-console").click();
  await expect(page.locator('[data-testid="facet-nav-console-panel"] [role="menuitem"]')).toHaveCount(6);
  await expect(page.getByTestId("facet-nav-tide-menu-item")).toBeVisible();
  await expect(page.getByTestId("facet-nav-infra-menu-item")).toBeVisible();
  await expect(page.getByTestId("facet-nav-expose-menu-item")).toBeVisible();
  await expect(page.getByTestId("facet-nav-rbac-menu-item")).toBeVisible();
  await expect(page.getByTestId("facet-nav-credentials-menu-item")).toBeVisible();
  await expect(page.getByTestId("facet-nav-comm-menu-item")).toBeVisible();
  await page.keyboard.press("Escape");

  for (const [from, to] of [["#/catalog", "#/abilities"], ["#/objects", "#/packs"], ["#/fleets", "#/tide"], ["#/studio", "#/tide"]]) {
    await page.goto(`${base}/${from}`);
    await expect.poll(() => page.evaluate(() => window.location.hash), { timeout: 10_000 }).toBe(to);
  }
});

test("能力域摘要只把版本化注册表的已发布 Ability 计入已发布口径", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("platform.locale", "zh-CN"));
  await page.route("**/domains.json", (route) => route.fulfill({ json: domainsPayload }));
  await page.route(/\/api\/abilities(\?|$)/, (route) =>
    route.fulfill({ json: { ok: true, abilities: [{ id: "chat" }, { id: "legal-research" }] } }),
  );
  await page.goto(`${base}/#/domains`);
  await expect(page.getByTestId("domains-summary")).toBeVisible({ timeout: 30_000 });
  const summary = (await page.getByTestId("domains-summary").innerText()).replace(/\s+/g, " ");
  expect(summary).toContain("个已发布 Ability");
  expect(summary).toContain("2 个已发布 Ability");
  // 蓝图声明条数来自 domains.json（能力域内容演进会变），这里只钉口径：
  // 它是规划声明，既不等于也不冒充版本化注册表的已发布条数。
  expect(summary).toMatch(/蓝图声明 \d+ 条（规划口径，非已发布）/);
  await expect(page.getByTestId("domain-abilities-link")).toContainText("查看全部 2 个");
  await expect(page.getByTestId("domain-packs-link")).toHaveAttribute("href", "#/packs");
});

test("#/chat 默认折叠执行设置，Harness/工作目录/经典入口不铺在主路径", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("platform.locale", "zh-CN"));
  await page.goto(`${base}/#/chat`);
  const toggle = page.getByTestId("acp-advanced-toggle");
  await expect(toggle).toBeVisible({ timeout: 30_000 });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByTestId("acp-harness-select")).toHaveCount(0);
  await expect(page.getByTestId("acp-cwd-input")).toHaveCount(0);
  await expect(page.getByTestId("acp-open-classic")).toHaveCount(0);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByTestId("acp-harness-select")).toBeVisible();
  await expect(page.getByTestId("acp-cwd-input")).toBeVisible();
  await expect(page.getByTestId("acp-open-classic")).toBeVisible();
});
