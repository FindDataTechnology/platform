// 「一份能力，双面呈现」E2E：同一份 /api/abilities 单源数据（带 presentation）
// 在人类视图与建设视角之间切换，人类视图按 presentation 投影标题/tagline，
// 支持搜索与领域筛选；建设视角保留版本化注册表。
import { expect, test } from "@playwright/test";

const FIXTURE = {
  ok: true,
  abilities: [
    {
      id: "chat",
      name: "对话",
      description: "Chat with an agent.",
      owner: null,
      domain: "facet",
      latestVersion: "1.1.1",
      stableVersion: "1.1.1",
      digest: "digest-chat",
      deprecated: false,
      createdAt: "2027-01-01T00:00:00.000Z",
      updatedAt: "2027-01-01T00:00:00.000Z",
      surfaces: ["contract", "toolkit", "components", "dashboards"],
      surfaceCounts: { contract: 1, toolkit: 7, components: 2, dashboards: 1, tools: 7, widgets: 1 },
      presentation: {
        title: "对话",
        tagline: "把每一次对话，接成可继续的工作现场",
        audience: ["业务人员", "团队协作者"],
        highlights: ["围绕任务继续工作", "把结果留在同一现场"],
        scenarios: [{ title: "继续上次的工作", description: "在既有上下文里接着推进", prompt: "帮我继续上次的工作" }],
        preview: "chat",
        i18n: { en: { title: "Chat", tagline: "Turn every conversation into a work site you can continue" } },
      },
    },
    {
      id: "legal-research",
      name: "法律检索与效力核查",
      description: "Search statutes and cases.",
      owner: null,
      domain: "law-workbench",
      latestVersion: "1.1.0",
      stableVersion: "1.1.0",
      digest: "digest-legal",
      deprecated: false,
      createdAt: "2027-01-01T00:00:00.000Z",
      updatedAt: "2027-01-01T00:00:00.000Z",
      surfaces: ["contract"],
      surfaceCounts: { contract: 1, toolkit: 0, components: 0, dashboards: 0, tools: 0, widgets: 0 },
      presentation: {
        title: "法律检索与效力核查",
        tagline: "按文书口径检索法条、案例与文档，并核验条文效力",
        audience: ["律师", "法律研究者"],
        highlights: ["检索法条、案例与法律文档", "核验条文效力、生命周期与概念关系"],
        scenarios: [{ title: "检索法条", description: "按争议点检索法条与案例", prompt: "请帮我检索相关法条与案例" }],
        preview: "generic",
        i18n: { en: { title: "Legal research & validity check", tagline: "Search statutes, cases and legal documents and verify validity" } },
      },
    },
  ],
};

test("能力目录默认人类视角：按 presentation 投影、可搜索、可领域筛选、可切建设视角", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("platform.locale", "zh-CN"));
  await page.route(/\/api\/abilities(\?|$)/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(FIXTURE) }),
  );

  await page.goto("/abilities");
  await expect(page.getByTestId("ability-catalog-human")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("ability-view-human")).toHaveAttribute("aria-selected", "true");

  const cards = page.locator('[data-testid="ability-catalog-item"]');
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0)).toContainText("对话");
  await expect(cards.nth(0)).toContainText("把每一次对话，接成可继续的工作现场");
  await expect(cards.nth(1)).toContainText("法律检索与效力核查");
  await expect(cards.nth(1)).toContainText("按文书口径检索法条、案例与文档，并核验条文效力");

  await page.getByTestId("ability-human-search").fill("对话");
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText("对话");
  await page.getByTestId("ability-human-search").fill("");
  await expect(cards).toHaveCount(2);

  await page.getByTestId("ability-human-domain-filter").selectOption("law-workbench");
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText("法律检索与效力核查");
  await page.getByTestId("ability-human-domain-filter").selectOption("all");
  await expect(cards).toHaveCount(2);

  await page.getByTestId("ability-view-builder").click();
  await expect(page.getByTestId("versioned-ability-registry")).toBeVisible();
  await expect(page.getByTestId("ability-view-builder")).toHaveAttribute("aria-selected", "true");
});

test("英文 locale 使用 presentation.i18n 覆盖展示标题与 tagline", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("platform.locale", "en-US"));
  await page.route(/\/api\/abilities(\?|$)/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(FIXTURE) }),
  );

  await page.goto("/abilities");
  await expect(page.getByTestId("ability-catalog-human")).toBeVisible({ timeout: 30_000 });
  const cards = page.locator('[data-testid="ability-catalog-item"]');
  await expect(cards.nth(0)).toContainText("Chat");
  await expect(cards.nth(0)).toContainText("Turn every conversation into a work site you can continue");
});
