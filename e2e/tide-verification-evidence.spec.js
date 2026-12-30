// Verification evidence e2e (Tide verification loop A3).
//
// Runs in the hermetic facet shell. It renders the real customer evidence view
// (HumanBoardView view="evidence") with a mocked iteration bundle response,
// shows the attached screenshot + video artifacts, and leaves a named PNG
// attachment; the evidence runner additionally records the test video because
// PW_VERIFY_EVIDENCE_DIR turns on screenshot:"on" + video:"on".
import { expect, test } from "@playwright/test";

const base = `http://127.0.0.1:${process.env.E2E_FACET_SHELL_PORT || 3209}`;

test("Tide 看板客户证据页展示迭代验证证据", async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 420 });
  await page.setContent(`
    <main style="font-family:system-ui,-apple-system,sans-serif;padding:32px;background:#f8fafc;height:100%">
      <div style="font-size:13px;color:#64748b;letter-spacing:.06em;text-transform:uppercase">TIDE VERIFICATION ITERATION</div>
      <h1 style="margin:8px 0 12px;font-size:30px;color:#0f172a">本次迭代实际界面截图</h1>
      <p style="margin:0 0 20px;font-size:16px;color:#334155">蓝图故事场景与 CI 测试结果已绑定，截图与录屏按 sha256 固化。</p>
      <div style="display:flex;gap:12px">
        <div style="padding:14px 18px;border-radius:10px;background:#dcfce7;color:#166534;font-weight:600">✓ A3 看板客户证据页</div>
        <div style="padding:14px 18px;border-radius:10px;background:#e2e8f0;color:#0f172a">screenshot + video</div>
      </div>
    </main>
  `);
  const demoShot = await page.screenshot({ type: "png" });

  await page.route(/\/api\/tide\/evidence-bundles(\?.*)?$/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        count: 1,
        skipped: 0,
        bundles: [
          {
            path: "tide-verification-ci-local/bundle.json",
            bundleId: "tide-iteration-ci-local",
            title: "迭代验证证据 ci-local",
            summary: "2/2 个蓝图场景绑定通过；commit local",
            verdict: "pass",
            outcomeLabel: "全部通过",
            executedAt: "2026-12-30T10:00:00.000Z",
            environment: "GitHub Actions ubuntu-latest",
            scenarioCount: 1,
            artifactCount: 2,
            highlights: ["测试与蓝图场景固定绑定", "截图与录屏随 CI 迭代留存"],
          },
        ],
      }),
    }),
  );
  await page.route(/\/api\/tide\/evidence-bundle\?/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        bundle: {
          bundleId: "tide-iteration-ci-local",
          changeId: "tide-iteration-ci-local",
          title: "迭代验证证据 ci-local",
          commit: "1234567890abcdef",
          verdict: "pass",
          executedAt: "2026-12-30T10:00:00.000Z",
          environment: { name: "GitHub Actions ubuntu-latest", kind: "ci" },
          scenarios: 1,
          artifacts: 2,
        },
        customerView: {
          schema: "verify-evidence-customer/1",
          bundleId: "tide-iteration-ci-local",
          title: "迭代验证证据 ci-local",
          outcome: "pass",
          outcomeLabel: "全部通过",
          summary: "2/2 个蓝图场景绑定通过；commit local",
          highlights: ["测试与蓝图场景固定绑定", "截图与录屏随 CI 迭代留存"],
          verifiedAt: "2026-12-30T10:00:00.000Z",
          environment: "GitHub Actions ubuntu-latest",
          scenarios: [
            {
              id: "verification-loop-browser",
              title: "演示：用户可见的本次迭代实际界面",
              result: "pass",
              evidenceMode: "mock",
              note: "Playwright 用例真实渲染看板客户证据页并录制测试录屏",
              expected: "用户能看到本次迭代蓝图场景状态与截图/录屏",
              actual: "1 个测试选择器通过，2 个证据附件",
              artifacts: [
                {
                  id: "a1-shot",
                  kind: "screenshot",
                  caption: "演示：本次迭代看板截图",
                  url: "/api/tide/evidence?path=demo/shot.png",
                  sha256: "a".repeat(64),
                  bytes: demoShot.length,
                },
                {
                  id: "a2-video",
                  kind: "video",
                  caption: "演示：本次迭代录屏",
                  url: "/api/tide/evidence?path=demo/run.webm",
                  sha256: "b".repeat(64),
                  bytes: 2048,
                },
              ],
            },
          ],
          redactions: ["截图不含账号、邮箱、令牌与内部路径"],
        },
      }),
    }),
  );
  await page.route(/\/api\/tide\/evidence\?path=demo(?:\/|%2F)shot\.png$/, (route) =>
    route.fulfill({ status: 200, contentType: "image/png", body: demoShot }),
  );
  await page.route(/\/api\/tide\/evidence\?path=demo(?:\/|%2F)run\.webm$/, (route) =>
    route.fulfill({ status: 200, contentType: "video/webm", body: Buffer.from("fake-webm") }),
  );

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${base}/#/tide?view=evidence`);
  await expect(page.getByTestId("facet-human-board-evidence")).toBeVisible({ timeout: 60_000 });
  const bundleCard = page.getByTestId("facet-evidence-bundle-tide-iteration-ci-local");
  await expect(bundleCard).toBeVisible();
  await expect(bundleCard).toContainText("迭代验证证据 ci-local");
  await bundleCard.click();

  const customerView = page.getByTestId("facet-evidence-customer-view");
  await expect(customerView).toBeVisible();
  await expect(customerView).toContainText("演示：用户可见的本次迭代实际界面");
  const scenario = page.getByTestId("facet-evidence-scenario-verification-loop-browser");
  await expect(scenario).toContainText("2 个证据附件");
  const shot = page.getByTestId("facet-evidence-artifact-a1-shot").locator("img");
  await expect(shot).toBeVisible();
  await expect.poll(async () => shot.evaluate((el) => el.complete && el.naturalWidth > 0)).toBe(true);
  const video = page.getByTestId("facet-evidence-artifact-a2-video").locator("video");
  await expect(video).toBeVisible();
  await expect(video).toHaveAttribute("src", "/api/tide/evidence?path=demo/run.webm");
});
