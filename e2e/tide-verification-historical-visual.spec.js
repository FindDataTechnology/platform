// Tide 历史故事视觉验证（us-tide-verification-historical-backfill A3）。
//
// 与 verification-evidence.spec.js 不同：这里不 setContent 伪造页面，而是访问
// 真实启动的本机 facet shell（E2E_FACET_SHELL_PORT，默认 3209）的 /tide 入口，
// 让真实 SPA 路由与 HumanBoardView 渲染。API 响应使用 route mock 固定数据，
// 以便 CI 上无 Tide 台账也能稳定复现视觉证据；每个用例都通过 testInfo.attach
// 附带关键页面 PNG，PW_VERIFY_EVIDENCE_DIR 模式还会自动录制视频。
import { expect, test } from "@playwright/test";

const base = `http://127.0.0.1:${process.env.E2E_FACET_SHELL_PORT || 3209}`;

const ATTENTION_RESPONSE = {
  ok: true,
  sampledAt: 1798608600000,
  sources: ["tide.db (mock fixture)"],
  intervention: { available: false, reason: "mock fixture" },
  groups: [
    {
      id: "failed",
      label: "失败",
      items: [
        {
          taskId: "task-visual-failed-1",
          waveId: "wave-visual-demo",
          changeId: "change-visual-demo",
          kind: "task",
          role: "developer",
          status: "failed",
          verdict: { verdict: "fail" },
          missing: [],
          blockers: [],
          recovery: { note: "facet sprint recover --id sprint-visual-demo" },
        },
      ],
    },
    {
      id: "blocked",
      label: "阻塞",
      items: [
        {
          taskId: "task-visual-blocked-1",
          waveId: "wave-visual-demo",
          changeId: "change-visual-blocked",
          role: "reviewer",
          status: "blocked",
          missing: ["evidence-bundle"],
          blockers: [{ id: "gate-visual", status: "blocked", reason: "missing evidence" }],
        },
      ],
    },
  ],
  counts: { failed: 1, blocked: 1 },
  total: 2,
};

const STORIES_RESPONSE = {
  ok: true,
  sampledAt: 1798608600000,
  sources: ["product-blueprints/*.yaml (mock fixture)"],
  verdictSource: { kind: "gate", ok: true },
  totals: { products: 1, stories: 2, verified: 1, ready: 1, blocked: 0, draft: 0, domains: 2 },
  groups: [
    { domain: "tide", label: "Tide", count: 1 },
    { domain: "facet", label: "FACET", count: 1 },
  ],
  products: [
    {
      productId: "tide-dashboard",
      name: "Tide 看板",
      version: "1",
      index: [
        {
          product: "tide-dashboard",
          storyId: "us-local-first-board",
          title: "本地 facet dashboard 打开 /tide 即见本机台账",
          domains: ["tide"],
          verdict: "verified",
          declaredStatus: "ready",
          scenarios: { total: 2, covered: 2, open: [] },
          changes: ["change-visual-demo"],
          reasons: [],
        },
        {
          product: "tide-dashboard",
          storyId: "us-story-panorama",
          title: "全部故事的全局视图",
          domains: ["facet"],
          verdict: "ready",
          declaredStatus: "ready",
          scenarios: { total: 3, covered: 1, open: ["ac-sp-2", "ac-sp-3"] },
          changes: [],
          reasons: [],
        },
      ],
    },
  ],
};

async function mockTideApis(page) {
  await page.route(/\/api\/tide\/attention(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(ATTENTION_RESPONSE) }),
  );
  await page.route(/\/api\/tide\/stories(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(STORIES_RESPONSE) }),
  );
  await page.route(/\/api\/tide\/threads(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, threads: [] }) }),
  );
  await page.route(/\/api\/tide\/service-desk\/presence(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, online: false }) }),
  );
  await page.route(/\/api\/tide\/activity(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, sampledAt: 1798608600000, sources: ["tide.db (mock fixture)"], events: [] }) }),
  );
}

test("Tide 本地看板打开 /tide 即见本机台账骨架", async ({ page }, testInfo) => {
  await mockTideApis(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${base}/tide`);

  const board = page.getByTestId("facet-human-board");
  await expect(board).toBeVisible({ timeout: 60_000 });
  await expect(page).toHaveURL(/#\/tide/);
  await expect(page.getByTestId("facet-human-board-tab-attention")).toHaveAttribute("aria-selected", "true");

  const attention = page.getByTestId("facet-human-board-attention");
  await expect(attention).toBeVisible();
  await expect(page.getByTestId("facet-human-board-group-failed")).toContainText(/Failed|失败/);
  await expect(page.getByTestId("facet-human-board-item-task-visual-failed-1")).toContainText("change-visual-demo");
  await expect(page.getByTestId("facet-human-board-item-task-visual-failed-1")).toContainText("Verdict: fail");
  await expect(page.getByTestId("facet-human-board-group-blocked")).toContainText("change-visual-blocked");
  await expect(page.getByTestId("facet-human-board-group-blocked")).toContainText("evidence-bundle");

  // 真实交互：点击刷新按钮，页面重新拉取 attention 并保持可读。
  await page.getByTestId("facet-human-board-refresh").click();
  await expect(page.getByTestId("facet-human-board-item-task-visual-blocked-1")).toBeVisible();

  const shotPath = testInfo.outputPath("01-tide-local-attention.png");
  await page.screenshot({ path: shotPath, type: "png", fullPage: true });
  await testInfo.attach("01-tide-local-attention.png", { path: shotPath, contentType: "image/png" });
});

test("Tide 故事全景按领域展示全部故事格", async ({ page }, testInfo) => {
  await mockTideApis(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${base}/tide?view=stories`);

  const board = page.getByTestId("facet-human-board");
  await expect(board).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("facet-human-board-tab-stories")).toHaveAttribute("aria-selected", "true");

  const stories = page.getByTestId("facet-human-board-stories");
  await expect(stories).toBeVisible();
  await expect(page.getByTestId("facet-human-board-story-totals")).toContainText("2");
  await expect(page.getByTestId("facet-human-board-domains")).toContainText("tide · 1");
  await expect(page.getByTestId("facet-human-board-domains")).toContainText("facet · 1");
  await expect(stories).toContainText("本地 facet dashboard 打开 /tide 即见本机台账");
  await expect(stories).toContainText("全部故事的全局视图");

  // 真实交互：切到 attention 再切回故事视图，确认 tab 深链与渲染都正常。
  await page.getByTestId("facet-human-board-tab-attention").click();
  await expect(page.getByTestId("facet-human-board-attention")).toBeVisible();
  await page.getByTestId("facet-human-board-tab-stories").click();
  await expect(page.getByTestId("facet-human-board-stories")).toBeVisible();

  const shotPath = testInfo.outputPath("02-tide-story-panorama.png");
  await page.screenshot({ path: shotPath, type: "png", fullPage: true });
  await testInfo.attach("02-tide-story-panorama.png", { path: shotPath, contentType: "image/png" });
});
