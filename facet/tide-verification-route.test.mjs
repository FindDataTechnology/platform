// ── Tide verification iteration -> customer evidence route integration ──────
//
// Proves the fixed link between verification/verification.yaml, sync output
// (iteration + bundle + CI provenance receipt) and the real facet evidence API:
// the customer board can list the iteration bundle and serve its screenshot +
// video bytes without leaking internal/log artifacts.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import express from "express";
import { dump as dumpYaml } from "js-yaml";
import { syncVerificationIteration } from "../lib/tide-verification.js";
import { registerTideOverviewRoutes } from "./tide-overview-routes.js";

const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const WEBM_BYTES = Buffer.from("fake-webm-evidence-bytes");

function writeFile(root, rel, content) {
  const abs = path.join(root, rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, content);
  return abs;
}

function makeSyncedEvidence(workspace, evidenceRoot) {
  const blueprint = {
    schema: "product-blueprint/v1",
    version: 1,
    updated: "2026-12-30",
    product: "demo",
    user_stories: [
      {
        id: "us-demo",
        title: "演示故事",
        status: "ready",
        acceptance: [
          // biome-ignore lint/suspicious/noThenProperty: blueprint acceptance schema uses given/when/then
          { id: "A1", given: "已有 node 测试", when: "运行测试", ["then"]: "结果固化" },
          // biome-ignore lint/suspicious/noThenProperty: blueprint acceptance schema uses given/when/then
          { id: "A2", given: "已有截图和录屏", when: "打开客户证据页", ["then"]: "用户能看到演示实际状态" },
        ],
      },
    ],
  };
  writeFile(workspace, "product-blueprints/demo.yaml", dumpYaml(blueprint));
  writeFile(workspace, "tests/demo.test.mjs", "// fixture\n");
  writeFile(workspace, "e2e/demo.spec.js", "// fixture\n");
  writeFile(
    workspace,
    "verification/verification.yaml",
    dumpYaml({
      schema: "tide-verification-manifest/1",
      version: 1,
      updated: "2026-12-30",
      bindings: [
        {
          id: "demo-node",
          blueprint: "product-blueprints/demo.yaml",
          story: "us-demo",
          scenario: "A1",
          title: "演示 node 验证",
          evidenceMode: "mock",
          note: "临时夹具",
          tests: [{ kind: "node", file: "tests/demo.test.mjs" }],
        },
        {
          id: "demo-browser",
          blueprint: "product-blueprints/demo.yaml",
          story: "us-demo",
          scenario: "A2",
          title: "演示客户证据页",
          customerTitle: "演示：用户可见的本次迭代实际界面",
          evidenceMode: "mock",
          note: "路由 mock 渲染",
          visual: true,
          tests: [{ kind: "playwright", file: "e2e/demo.spec.js", titleIncludes: "Demo screen" }],
        },
      ],
    }),
  );
  writeFile(workspace, "results/logs/demo.tap", "ok 1 - demo works\n");
  writeFile(
    workspace,
    "results/node-results.json",
    JSON.stringify({
      schema: "tide-verification-node-results/1",
      files: [
        {
          file: "tests/demo.test.mjs",
          ok: true,
          exitCode: 0,
          tests: [{ title: "demo works", status: "passed", ok: true }],
          logs: [{ name: "demo.tap", kind: "log", path: "logs/demo.tap" }],
        },
      ],
    }),
  );
  writeFile(workspace, "results/shots/demo.png", PNG_1PX);
  writeFile(workspace, "results/shots/demo.webm", WEBM_BYTES);
  writeFile(
    workspace,
    "results/playwright.json",
    JSON.stringify({
      suites: [
        {
          file: "e2e/demo.spec.js",
          specs: [
            {
              title: "Demo screen",
              ok: true,
              tests: [
                {
                  results: [
                    {
                      status: "passed",
                      attachments: [
                        { name: "screenshot", contentType: "image/png", path: "shots/demo.png" },
                        { name: "video", contentType: "video/webm", path: "shots/demo.webm" },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    }),
  );
  mkdirSync(evidenceRoot, { recursive: true });
  const res = syncVerificationIteration({
    workspace,
    manifestPath: "verification/verification.yaml",
    resultFiles: ["results/node-results.json", "results/playwright.json"],
    outDir: path.join(workspace, "verification/iterations/ci-777"),
    iterationId: "ci-777",
    commit: "1234567890abcdef1234567890abcdef12345678",
    runId: "777",
    repo: "FindDataTechnology/platform",
    runUrl: "https://github.com/FindDataTechnology/platform/actions/runs/777",
    executedAt: "2026-12-30T10:00:00.000Z",
    updateWorkspace: true,
    evidenceRoot,
  });
  assert.equal(res.ok, true);
  return { res, evidenceRoot };
}

async function withServer(fn) {
  const dir = mkdtempSync(path.join(tmpdir(), "tide-verification-route-"));
  const prev = process.env.FACET_EVIDENCE_DIR;
  process.env.FACET_EVIDENCE_DIR = dir;
  const app = express();
  app.use(express.json());
  registerTideOverviewRoutes(app, { resolveUser: () => ({ email: "t@local", via: "local" }) });
  const srv = app.listen(0);
  const port = srv.address().port;
  try {
    await fn(`http://127.0.0.1:${port}`, dir);
  } finally {
    srv.close();
    if (prev === undefined) delete process.env.FACET_EVIDENCE_DIR;
    else process.env.FACET_EVIDENCE_DIR = prev;
    rmSync(dir, { recursive: true, force: true });
  }
}

test("sync iteration bundle is listed and served by customer evidence APIs with real screenshot/video bytes", async () => {
  await withServer(async (base, evidenceDir) => {
    const ws = mkdtempSync(path.join(tmpdir(), "tide-verification-ws-"));
    try {
      const { res } = makeSyncedEvidence(ws, evidenceDir);
      assert.equal(res.iteration.bundle.customerVisible, true);

    const listRes = await fetch(`${base}/api/tide/evidence-bundles`);
    assert.equal(listRes.status, 200);
    const list = await listRes.json();
    assert.equal(list.ok, true);
    assert.equal(list.count, 1);
    assert.equal(list.skipped, 0);
    const listed = list.bundles[0];
    assert.equal(listed.path, "tide-verification-ci-777/bundle.json");
    assert.equal(listed.bundleId, "tide-iteration-ci-777");
    assert.equal(listed.title, "迭代验证证据 ci-777");
    assert.equal(listed.verdict, "pass");
    assert.equal(listed.customerVisible, true);
    assert.equal(listed.scenarioCount, 2, "all bound pass scenarios are counted, including non-visual ones");
    assert.equal(listed.artifactCount, 2, "only customer screenshot + video count; internal TAP log excluded");

    const detailRes = await fetch(`${base}/api/tide/evidence-bundle?path=${encodeURIComponent(listed.path)}`);
    assert.equal(detailRes.status, 200);
    const detail = await detailRes.json();
    assert.equal(detail.ok, true);
    assert.equal(detail.bundle.scenarios, 2);
    assert.equal(detail.bundle.artifacts, 2);
    assert.equal(detail.customerView.schema, "verify-evidence-customer/1");
    assert.equal(detail.customerView.scenarios.length, 2);
    const nodeScenario = detail.customerView.scenarios.find((sc) => sc.id === "demo-node");
    assert.ok(nodeScenario, "non-visual node scenario appears in customer view");
    assert.equal(nodeScenario.result, "pass");
    assert.equal(nodeScenario.evidenceMode, "mock");
    assert.equal(nodeScenario.note, "临时夹具");
    assert.ok(nodeScenario.expected.length > 0);
    assert.match(nodeScenario.actual, /测试选择器/);
    assert.deepEqual(nodeScenario.testSelectors, ["node:tests/demo.test.mjs"]);
    assert.deepEqual(nodeScenario.artifacts, [], "non-visual scenario has zero customer attachments");
    const browserScenario = detail.customerView.scenarios.find((sc) => sc.id === "demo-browser");
    assert.equal(browserScenario.title, "演示：用户可见的本次迭代实际界面");
    assert.deepEqual(browserScenario.artifacts.map((a) => a.kind).sort(), ["screenshot", "video"]);
    assert.equal(JSON.stringify(detail.customerView).includes("demo.tap"), false, "internal node log never leaks to customer view");

    const shot = browserScenario.artifacts.find((a) => a.kind === "screenshot");
    const img = await fetch(`${base}${shot.url}`);
    assert.equal(img.status, 200);
    assert.equal(img.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await img.arrayBuffer()), PNG_1PX);

    const video = browserScenario.artifacts.find((a) => a.kind === "video");
    const vid = await fetch(`${base}${video.url}`);
    assert.equal(vid.status, 200);
    assert.match(vid.headers.get("content-type") ?? "", /video\/webm/);
    assert.deepEqual(Buffer.from(await vid.arrayBuffer()), WEBM_BYTES);

    // Editing the bundle after sync breaks the CI provenance receipt -> skipped/fail closed.
    const bundlePath = path.join(evidenceDir, "tide-verification-ci-777", "bundle.json");
    const tampered = JSON.parse(readFileSync(bundlePath, "utf8"));
    tampered.title = "edited after sync";
    writeFileSync(bundlePath, JSON.stringify(tampered, null, 2));
    const tamperedRes = await fetch(`${base}/api/tide/evidence-bundle?path=${encodeURIComponent(listed.path)}`);
    assert.equal(tamperedRes.status, 409);
    assert.equal((await tamperedRes.json()).error.reason, "evidence_provenance_failed");
      const listAfter = await (await fetch(`${base}/api/tide/evidence-bundles`)).json();
      assert.equal(listAfter.count, 0);
      assert.equal(listAfter.skipped, 1);
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });
});
