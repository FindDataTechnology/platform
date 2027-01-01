import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";
import { dump as dumpYaml } from "js-yaml";
import { fileURLToPath } from "node:url";
import { scenarioHash } from "./blueprint-rules.js";
import {
  ingestVerificationRun,
} from "../scripts/tide-verification.mjs";
import {
  normalizePlaywrightReport,
  parseTapTests,
  rewriteReportPaths,
  runNodeVerification,
  TIDE_NODE_TEST_DEFAULT_TIMEOUT_MS,
  syncVerificationIteration,
  validateManifest,
  verifyIterationDir,
} from "./tide-verification.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, "..", "scripts", "tide-verification.mjs");

const tmpDirs = [];
const makeTemp = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tide-verification-test-"));
  tmpDirs.push(dir);
  return dir;
};
afterEach(() => {
  while (tmpDirs.length) rmSync(tmpDirs.pop(), { recursive: true, force: true });
});

function writeFile(root, rel, content) {
  const abs = path.join(root, rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, content);
  return abs;
}

function makeWorkspace({ includeVisual = true } = {}) {
  const ws = makeTemp();
  const doc = {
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
          {
            id: "A1",
            given: "已运行演示测试",
            when: "执行 node 测试",
            // biome-ignore lint/suspicious/noThenProperty: blueprint acceptance schema uses given/when/then
            ["then"]: "结果被记录并留存证据",
          },
          {
            id: "A2",
            given: "已有客户证据包",
            when: "打开看板证据页",
            // biome-ignore lint/suspicious/noThenProperty: blueprint acceptance schema uses given/when/then
            ["then"]: "展示截图与录屏",
          },
        ],
      },
    ],
  };
  writeFile(ws, "product-blueprints/demo.yaml", dumpYaml(doc));
  writeFile(ws, "tests/demo.test.mjs", "import test from 'node:test'; test('demo', () => {});\n");
  writeFile(ws, "e2e/demo.spec.js", "test('Demo evidence screen', async () => {});\n");
  const manifest = {
    schema: "tide-verification-manifest/1",
    version: 1,
    updated: "2026-12-30",
    bindings: [
      {
        id: "demo-node",
        blueprint: "product-blueprints/demo.yaml",
        story: "us-demo",
        scenario: "A1",
        title: "演示 node 测试",
        evidenceMode: "mock",
        note: "临时夹具",
        tests: [{ kind: "node", file: "tests/demo.test.mjs" }],
      },
      ...(includeVisual
        ? [
            {
              id: "demo-browser",
              blueprint: "product-blueprints/demo.yaml",
              story: "us-demo",
              scenario: "A2",
              title: "演示浏览器证据",
              evidenceMode: "mock",
              note: "路由 mock 渲染证据页",
              visual: true,
              tests: [{ kind: "playwright", file: "e2e/demo.spec.js", titleIncludes: "Demo evidence screen" }],
            },
          ]
        : []),
    ],
  };
  writeFile(ws, "verification/verification.yaml", dumpYaml(manifest));
  return { ws, doc, manifest };
}

function writeNodeResults(ws, { ok = true, file = "tests/demo.test.mjs", logText = "TAP version 13\nok 1 - demo works\n" } = {}) {
  writeFile(ws, "results/logs/demo.tap", logText);
  const doc = {
    schema: "tide-verification-node-results/1",
    generatedAt: "2026-12-30T10:00:00.000Z",
    files: [
      {
        file,
        ok,
        exitCode: ok ? 0 : 1,
        durationMs: 42,
        tests: [{ title: "demo works", status: ok ? "passed" : "failed", ok }],
        logs: [{ name: "demo.tap", kind: "log", path: "logs/demo.tap" }],
      },
    ],
  };
  writeFile(ws, "results/node-results.json", `${JSON.stringify(doc, null, 2)}\n`);
  return path.join(ws, "results/node-results.json");
}

function writePlaywrightResults(ws, { ok = true, withVideo = true, title = "Demo evidence screen" } = {}) {
  writeFile(ws, "results/shots/demo.png", "fake-png-bytes");
  if (withVideo) writeFile(ws, "results/shots/demo.webm", "fake-webm-bytes");
  const report = {
    config: { rootDir: ws },
    suites: [
      {
        title: "demo.spec.js",
        file: "e2e/demo.spec.js",
        specs: [
          {
            title,
            file: "e2e/demo.spec.js",
            ok,
            tests: [
              {
                status: ok ? "expected" : "unexpected",
                results: [
                  {
                    status: ok ? "passed" : "failed",
                    duration: 321,
                    attachments: [
                      { name: "screenshot", contentType: "image/png", path: "shots/demo.png" },
                      ...(withVideo ? [{ name: "video", contentType: "video/webm", path: "shots/demo.webm" }] : []),
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  };
  writeFile(ws, "results/playwright.json", `${JSON.stringify(report, null, 2)}\n`);
  return path.join(ws, "results/playwright.json");
}

test("validateManifest accepts valid bindings and fails closed on bad manifest", () => {
  const { ws, doc, manifest } = makeWorkspace();
  const ok = validateManifest({ workspace: ws, manifestPath: "verification/verification.yaml" });
  assert.equal(ok.ok, true);
  assert.equal(ok.bindings.length, 2);
  assert.equal(ok.bindings[0].criteriaHash, scenarioHash(doc.user_stories[0].acceptance[0]));

  const mod = (mutator) => {
    const copy = structuredClone(manifest);
    mutator(copy);
    writeFile(ws, "verification/verification.yaml", dumpYaml(copy));
    return validateManifest({ workspace: ws, manifestPath: "verification/verification.yaml" });
  };
  assert.match(mod((m) => { m.bindings[0].story = "us-missing"; }).errors.join("\n"), /unknown story us-missing/);
  assert.match(mod((m) => { m.bindings[0].scenario = "A9"; }).errors.join("\n"), /unknown scenario us-demo\.A9/);
  assert.match(mod((m) => { m.bindings[0].tests[0].file = "tests/missing.test.mjs"; }).errors.join("\n"), /test file missing/);
  assert.match(mod((m) => { delete m.bindings[0].note; }).errors.join("\n"), /note: required when evidenceMode is mock/);
  assert.match(mod((m) => { m.bindings[1].story = "us-demo"; m.bindings[1].scenario = "A1"; }).errors.join("\n"), /duplicate blueprint scenario binding us-demo\.A1/);
  assert.match(mod((m) => { m.bindings[0].tests[0].file = "../escape.test.mjs"; }).errors.join("\n"), /safe workspace-relative path/);
});

test("normalizers parse Playwright attachments and TAP results", () => {
  const root = makeTemp();
  const reportFile = path.join(root, "report.json");
  writeFile(root, "shots/a.png", "png");
  writeFile(root, "shots/a.webm", "webm");
  const norm = normalizePlaywrightReport(
    {
      suites: [
        {
          title: "suite",
          file: "e2e/a.spec.js",
          specs: [
            {
              title: "shows evidence",
              ok: true,
              tests: [{ results: [{ status: "passed", duration: 7, attachments: [{ name: "screenshot", contentType: "image/png", path: path.join(root, "shots/a.png") }, { name: "video", contentType: "video/webm", path: path.join(root, "shots/a.webm") }] }] }],
            },
          ],
        },
      ],
    },
    { reportDir: root },
  );
  assert.equal(norm.tests.length, 1);
  assert.equal(norm.tests[0].status, "passed");
  assert.deepEqual(norm.tests[0].attachments.map((a) => [a.kind, a.path]), [["screenshot", "shots/a.png"], ["video", "shots/a.webm"]]);
  assert.ok(existsSync(reportFile) === false);

  assert.deepEqual(parseTapTests("TAP version 13\nok 1 - first\nnot ok 2 - second # failing\n"), [
    { title: "first", ok: true, status: "passed" },
    { title: "second", ok: false, status: "failed" },
  ]);
});

test("normalizer maps Playwright root-relative spec paths from a foreign CI workspace", () => {
  const runnerRoot = ["", "home", "runner", "work", "platform", "platform"].join("/");
  const norm = normalizePlaywrightReport(
    {
      config: {
        configFile: `${runnerRoot}/playwright.config.js`,
        rootDir: `${runnerRoot}/e2e`,
      },
      suites: [
        {
          title: "tide-verification-evidence.spec.js",
          file: "tide-verification-evidence.spec.js",
          specs: [
            {
              title: "Tide 看板客户证据页展示迭代验证证据",
              file: "tide-verification-evidence.spec.js",
              ok: true,
              tests: [{ results: [{ status: "passed", duration: 5, attachments: [] }] }],
            },
          ],
        },
      ],
    },
    { reportDir: "/tmp" },
  );
  assert.equal(norm.tests.length, 1);
  assert.equal(norm.tests[0].file, "e2e/tide-verification-evidence.spec.js");
});

test("sync dedupes a shared node TAP log into one artifact per binding", () => {
  const { ws } = makeWorkspace({ includeVisual: false });
  const nodeResults = writeNodeResults(ws);
  const nodeDoc = JSON.parse(readFileSync(nodeResults, "utf8"));
  nodeDoc.files[0].tests = [
    { title: "demo works", status: "passed", ok: true },
    { title: "demo works too", status: "passed", ok: true },
  ];
  writeFileSync(nodeResults, `${JSON.stringify(nodeDoc, null, 2)}\n`);
  writeFile(ws, "results/logs/demo.tap", `TAP version 13\nok 1 - demo works\n# store at ${ws}/data\n`);
  const out = path.join(ws, "verification", "iterations", "node-dedupe");
  const res = syncVerificationIteration({
    workspace: ws,
    manifestPath: "verification/verification.yaml",
    resultFiles: [nodeResults],
    outDir: out,
    iterationId: "node-dedupe",
    commit: "abcdef1234567",
    force: true,
    updateWorkspace: true,
  });
  const binding = res.iteration.bindings.find((b) => b.id === "demo-node");
  assert.equal(binding.artifacts.length, 1);
  assert.deepEqual(binding.selectors, [{ kind: "node", file: "tests/demo.test.mjs" }]);
  const tap = readFileSync(path.join(out, binding.artifacts[0].path), "utf8");
  assert.equal(tap.includes(ws), false, "workspace absolute path scrubbed from copied text artifact");
  assert.ok(tap.includes("<workspace>/data"));
  const sidecar = JSON.parse(readFileSync(path.join(ws, "product-blueprints/demo.evidence.json"), "utf8"));
  assert.equal(sidecar.evidence[0].command, "node:tests/demo.test.mjs");
});

test("rewriteReportPaths makes Playwright attachment paths portable", () => {
  const root = makeTemp();
  const reportFile = path.join(root, "browser", "playwright.json");
  mkdirSync(path.dirname(reportFile), { recursive: true });
  writeFileSync(reportFile, JSON.stringify({ suites: [{ specs: [{ tests: [{ results: [{ attachments: [{ path: path.join(root, "browser", "test-results", "a.png") }] }] }] }] }] }));
  const res = rewriteReportPaths(reportFile, path.join(root, "browser"));
  assert.equal(res.rewritten, 1);
  const saved = JSON.parse(readFileSync(reportFile, "utf8"));
  assert.equal(saved.suites[0].specs[0].tests[0].results[0].attachments[0].path, "test-results/a.png");
});

test("sync writes verifiable iteration + bundle + receipt + sidecar criteriaHash", () => {
  const { ws, doc } = makeWorkspace();
  const nodeResults = writeNodeResults(ws);
  const pwResults = writePlaywrightResults(ws);
  const sidecarPath = writeFile(
    ws,
    "product-blueprints/demo.evidence.json",
    JSON.stringify({
      schema: "blueprint-evidence/v1",
      product: "demo",
      evidence: [
        { storyId: "us-demo", scenarioId: "A1", kind: "manual", source: "manual", at: "2026-01-01T00:00:00.000Z" },
        { storyId: "us-demo", scenarioId: "A1", kind: "ci-verification", source: "tide-verification", at: "2026-01-01T00:00:00.000Z", criteriaHash: "stale" },
      ],
    }),
  );
  const outDir = path.join(ws, "verification/iterations/iter-1");
  const evidenceRoot = path.join(ws, "runtime-evidence");
  const res = syncVerificationIteration({
    workspace: ws,
    manifestPath: "verification/verification.yaml",
    resultFiles: [nodeResults, pwResults],
    outDir,
    iterationId: "iter-1",
    commit: "abcdef1234567890abcdef1234567890abcdef12",
    runId: "12345",
    repo: "FindDataTechnology/platform",
    runUrl: "https://github.com/FindDataTechnology/platform/actions/runs/12345",
    executedAt: "2026-12-30T10:00:00.000Z",
    updateWorkspace: true,
    evidenceRoot,
  });
  assert.equal(res.ok, true);
  assert.equal(res.verdict, "pass");
  assert.equal(res.iteration.summary.passed, 2);
  assert.equal(res.iteration.bindings.find((b) => b.id === "demo-browser").status, "pass");
  assert.ok(res.iteration.bindings.find((b) => b.id === "demo-browser").artifacts.some((a) => a.kind === "screenshot" && a.visibility === "customer"));
  assert.ok(res.iteration.bindings.find((b) => b.id === "demo-browser").artifacts.some((a) => a.kind === "video" && a.visibility === "customer"));
  assert.equal(res.bundle.customerView.visible, true);
  assert.deepEqual(res.bundle.customerView.scenarioIds, ["demo-node", "demo-browser"]);
  const nodeView = res.customerView.scenarios.find((s) => s.id === "demo-node");
  assert.ok(nodeView, "non-visual node scenario stays in customer view");
  assert.equal(nodeView.result, "pass");
  assert.equal(nodeView.evidenceMode, "mock");
  assert.equal(nodeView.note, "临时夹具");
  assert.ok(nodeView.expected.length > 0 && nodeView.actual.includes("测试选择器"));
  assert.deepEqual(nodeView.testSelectors, ["node:tests/demo.test.mjs"]);
  assert.deepEqual(nodeView.artifacts, [], "non-visual scenario has zero customer attachments");
  const browserView = res.customerView.scenarios.find((s) => s.id === "demo-browser");
  assert.deepEqual(browserView.artifacts.map((a) => a.kind).sort(), ["screenshot", "video"]);
  assert.equal(JSON.stringify(res.customerView).includes("results/logs/demo.tap"), false, "internal TAP log path never leaks into customer view");
  assert.equal(res.bundle.verdict, "pass");
  assert.ok(existsSync(path.join(outDir, "import-receipt.json")));
  assert.ok(existsSync(path.join(outDir, "customer-view.html")));
  assert.ok(existsSync(path.join(evidenceRoot, "tide-verification-iter-1", "bundle.json")));

  const sidecar = JSON.parse(readFileSync(sidecarPath, "utf8"));
  assert.equal(sidecar.evidence.filter((e) => e.source === "manual").length, 1);
  const auto = sidecar.evidence.filter((e) => e.source === "tide-verification");
  assert.equal(auto.length, 2);
  assert.equal(auto.find((e) => e.scenarioId === "A1").criteriaHash, scenarioHash(doc.user_stories[0].acceptance[0]));
  assert.equal(auto.find((e) => e.scenarioId === "A2").criteriaHash, scenarioHash(doc.user_stories[0].acceptance[1]));
  assert.ok(auto.some((e) => e.path === "verification/iterations/iter-1/iteration.json"));

  const index = JSON.parse(readFileSync(path.join(ws, "verification/iterations/index.json"), "utf8"));
  assert.equal(index.iterations[0].iterationId, "iter-1");
  assert.equal(index.iterations[0].bundle, "verification/iterations/iter-1/bundle.json");

  const verified = verifyIterationDir({ iterationDir: outDir, workspace: ws });
  assert.equal(verified.ok, true, verified.errors.join("\n"));

  const shot = res.iteration.bindings.find((b) => b.id === "demo-browser").artifacts.find((a) => a.kind === "screenshot");
  writeFileSync(path.join(outDir, shot.path), "tampered");
  const tampered = verifyIterationDir({ iterationDir: outDir, workspace: ws });
  assert.equal(tampered.ok, false);
  assert.match(tampered.errors.join("\n"), /sha256 mismatch/);
});

test("failed or missing bindings fail the iteration and remove stale sidecar evidence", () => {
  const { ws } = makeWorkspace();
  const nodeResults = writeNodeResults(ws);
  const pwResults = writePlaywrightResults(ws);
  const sidecarPath = writeFile(
    ws,
    "product-blueprints/demo.evidence.json",
    JSON.stringify({
      schema: "blueprint-evidence/v1",
      product: "demo",
      evidence: [
        { storyId: "us-demo", scenarioId: "A1", kind: "manual", source: "manual" },
        { storyId: "us-demo", scenarioId: "A1", kind: "ci-verification", source: "tide-verification", criteriaHash: "old" },
        { storyId: "us-demo", scenarioId: "A2", kind: "ci-verification", source: "tide-verification", criteriaHash: "old" },
      ],
    }),
  );
  syncVerificationIteration({
    workspace: ws,
    manifestPath: "verification/verification.yaml",
    resultFiles: [nodeResults, pwResults],
    outDir: path.join(ws, "verification/iterations/iter-ok"),
    iterationId: "iter-ok",
    commit: "abcdef1",
    executedAt: "2026-12-30T10:00:00.000Z",
    updateWorkspace: true,
  });

  const failedResults = writePlaywrightResults(ws, { ok: false, withVideo: false });
  const res = syncVerificationIteration({
    workspace: ws,
    manifestPath: "verification/verification.yaml",
    resultFiles: [nodeResults, failedResults],
    outDir: path.join(ws, "verification/iterations/iter-bad"),
    iterationId: "iter-bad",
    commit: "abcdef2",
    executedAt: "2026-12-30T11:00:00.000Z",
    updateWorkspace: true,
  });
  assert.equal(res.ok, false);
  assert.equal(res.verdict, "fail");
  assert.equal(res.iteration.bindings.find((b) => b.id === "demo-browser").status, "fail");
  assert.equal(res.bundle.customerView?.visible ?? false, false);
  const sidecar = JSON.parse(readFileSync(sidecarPath, "utf8"));
  assert.equal(sidecar.evidence.filter((e) => e.source === "manual").length, 1);
  assert.equal(sidecar.evidence.filter((e) => e.source === "tide-verification").length, 1, "only the passing binding remains");
  assert.equal(sidecar.evidence.find((e) => e.source === "tide-verification").scenarioId, "A1");

  const missing = syncVerificationIteration({
    workspace: ws,
    manifestPath: "verification/verification.yaml",
    resultFiles: [nodeResults],
    outDir: path.join(ws, "verification/iterations/iter-missing"),
    iterationId: "iter-missing",
    commit: "abcdef3",
    executedAt: "2026-12-30T12:00:00.000Z",
    updateWorkspace: true,
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.iteration.bindings.find((b) => b.id === "demo-browser").status, "blocked");
  assert.match(missing.iteration.bindings.find((b) => b.id === "demo-browser").reason, /no matching test/);
});

test("visual binding without video is fail, not pass", () => {
  const { ws } = makeWorkspace();
  const nodeResults = writeNodeResults(ws);
  const noVideo = writePlaywrightResults(ws, { withVideo: false });
  const res = syncVerificationIteration({
    workspace: ws,
    manifestPath: "verification/verification.yaml",
    resultFiles: [nodeResults, noVideo],
    outDir: path.join(ws, "verification/iterations/iter-novideo"),
    iterationId: "iter-novideo",
    commit: "abcdef4",
    executedAt: "2026-12-30T12:00:00.000Z",
  });
  const b = res.iteration.bindings.find((x) => x.id === "demo-browser");
  assert.equal(b.status, "fail");
  assert.match(b.reason, /requires passing screenshot \+ video/);
  assert.equal(res.ok, false);
});

test("runNodeVerification executes mapped node tests and sync consumes its output", () => {
  const { ws, manifest } = makeWorkspace({ includeVisual: false });
  writeFile(ws, "tests/demo.test.mjs", "import test from 'node:test'; import assert from 'node:assert/strict'; test('demo works', () => { assert.equal(1, 1); });\n");
  writeFile(ws, "verification/verification.yaml", dumpYaml(manifest));
  const outDir = path.join(ws, "verification-artifacts/node");
  const run = runNodeVerification({ workspace: ws, manifestPath: "verification/verification.yaml", outDir });
  assert.equal(run.ok, true);
  const saved = JSON.parse(readFileSync(run.resultsFile, "utf8"));
  assert.equal(saved.files[0].ok, true);
  assert.ok(saved.files[0].tests.some((t) => t.title.includes("demo works")));
  assert.ok(existsSync(path.join(outDir, saved.files[0].logs[0].path)));

  const res = syncVerificationIteration({
    workspace: ws,
    manifestPath: "verification/verification.yaml",
    resultFiles: [run.resultsFile],
    outDir: path.join(ws, "verification/iterations/iter-node"),
    iterationId: "iter-node",
    commit: "abcdef5",
    executedAt: "2026-12-30T12:30:00.000Z",
  });
  assert.equal(res.ok, true);
  assert.equal(res.iteration.bindings[0].tests.some((t) => t.title.includes("demo works")), true);
});

test("runNodeVerification 单文件默认超时 600s，超时节点按失败留证（不误杀重型集成测试）", () => {
  assert.equal(TIDE_NODE_TEST_DEFAULT_TIMEOUT_MS, 600_000);
  const { ws, manifest } = makeWorkspace({ includeVisual: false });
  writeFile(ws, "tests/slow.test.mjs", "import test from 'node:test'; test('slow', async () => { await new Promise((r) => setTimeout(r, 5000)); });\n");
  manifest.bindings = [{ ...manifest.bindings[0], id: "slow-node", tests: [{ kind: "node", file: "tests/slow.test.mjs" }] }];
  writeFile(ws, "verification/verification.yaml", dumpYaml(manifest));
  const outDir = path.join(ws, "verification-artifacts/node");
  const run = runNodeVerification({ workspace: ws, manifestPath: "verification/verification.yaml", outDir, timeoutMs: 200 });
  assert.equal(run.ok, false);
  const saved = JSON.parse(readFileSync(run.resultsFile, "utf8"));
  assert.equal(saved.files.length, 1);
  assert.equal(saved.files[0].file, "tests/slow.test.mjs");
  assert.equal(saved.files[0].ok, false);
  assert.match(saved.files[0].error || "", /ETIMEDOUT|timed out/i);
  assert.notEqual(saved.files[0].exitCode, 0);
});

test("runNodeVerification 超时清理整棵子进程树（node --test worker 与孙进程不残留）", async () => {
  const { ws, manifest } = makeWorkspace({ includeVisual: false });
  const pidFile = path.join(ws, "grandchild.pid");
  const src = [
    "import test from 'node:test';",
    "import { spawn } from 'node:child_process';",
    "import { writeFileSync } from 'node:fs';",
    "test('hangs with child', async () => {",
    "  const p = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
    `  writeFileSync(${JSON.stringify(pidFile)}, String(p.pid));`,
    "  await new Promise((r) => setTimeout(r, 30000));",
    "});",
  ].join("\n") + "\n";
  writeFile(ws, "tests/tree.test.mjs", src);
  manifest.bindings = [{ ...manifest.bindings[0], id: "tree-node", tests: [{ kind: "node", file: "tests/tree.test.mjs" }] }];
  writeFile(ws, "verification/verification.yaml", dumpYaml(manifest));
  const run = runNodeVerification({ workspace: ws, manifestPath: "verification/verification.yaml", outDir: path.join(ws, "verification-artifacts/node"), timeoutMs: 5000 });
  assert.equal(run.ok, false);
  assert.ok(existsSync(pidFile), "测试应先写出孙进程 pid");
  const pid = Number(readFileSync(pidFile, "utf8"));
  assert.ok(Number.isInteger(pid) && pid > 0, `pid 应为正整数，实际 ${pid}`);
  const alive = () => {
    try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
  };
  try {
    for (let i = 0; i < 20 && alive(); i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(alive(), false, `超时后孙进程 ${pid} 仍存活，应被整组回收`);
  } finally {
    if (alive()) { try { process.kill(pid, "SIGKILL"); } catch {} }
  }
});

test("ingestVerificationRun downloads CI artifact layout and re-syncs into workspace", () => {
  const { ws } = makeWorkspace();
  const artifact = makeTemp();
  writeFile(artifact, "node/node-results.json", JSON.stringify({
    schema: "tide-verification-node-results/1",
    files: [{ file: "tests/demo.test.mjs", ok: true, exitCode: 0, tests: [{ title: "demo works", status: "passed", ok: true }], logs: [{ name: "demo.tap", kind: "log", path: "logs/demo.tap" }] }],
  }));
  writeFile(artifact, "node/logs/demo.tap", "ok 1 - demo works\n");
  writeFile(artifact, "browser/shots/demo.png", "png");
  writeFile(artifact, "browser/shots/demo.webm", "webm");
  writeFile(artifact, "browser/playwright.json", JSON.stringify({
    suites: [{ file: "e2e/demo.spec.js", specs: [{ title: "Demo evidence screen", ok: true, tests: [{ results: [{ status: "passed", attachments: [
      { name: "screenshot", contentType: "image/png", path: "shots/demo.png" },
      { name: "video", contentType: "video/webm", path: "shots/demo.webm" },
    ] }] }] }] }],
  }));
  const res = ingestVerificationRun({
    repo: "FindDataTechnology/platform",
    runId: "98765",
    commit: "1234567890abcdef1234567890abcdef12345678",
    workspace: ws,
    manifestPath: "verification/verification.yaml",
    evidenceRoot: path.join(ws, "evidence"),
    download: ({ dest }) => {
      writeFile(dest, "node/node-results.json", readFileSync(path.join(artifact, "node/node-results.json")));
      writeFile(dest, "node/logs/demo.tap", readFileSync(path.join(artifact, "node/logs/demo.tap")));
      writeFile(dest, "browser/shots/demo.png", readFileSync(path.join(artifact, "browser/shots/demo.png")));
      writeFile(dest, "browser/shots/demo.webm", readFileSync(path.join(artifact, "browser/shots/demo.webm")));
      writeFile(dest, "browser/playwright.json", readFileSync(path.join(artifact, "browser/playwright.json")));
      return { ok: true, nodeResults: path.join(dest, "node/node-results.json"), playwrightReport: path.join(dest, "browser/playwright.json") };
    },
  });
  assert.equal(res.ok, true);
  assert.equal(res.iteration.ciRunId, "98765");
  assert.equal(res.iteration.commit, "1234567890abcdef1234567890abcdef12345678");
  assert.equal(res.verdict, "pass");
  const idx = JSON.parse(readFileSync(path.join(ws, "verification/iterations/index.json"), "utf8"));
  assert.equal(idx.iterations[0].iterationId, "ci-98765");
  assert.ok(existsSync(path.join(ws, "verification/iterations/ci-98765/iteration.json")));
});

test("summary.md checks rows carry the bound test command selectors", () => {
  const { ws } = makeWorkspace();
  const nodeResults = writeNodeResults(ws);
  const pwResults = writePlaywrightResults(ws);
  const outDir = path.join(ws, "verification/iterations/iter-cmd");
  const res = syncVerificationIteration({
    workspace: ws,
    manifestPath: "verification/verification.yaml",
    resultFiles: [nodeResults, pwResults],
    outDir,
    iterationId: "iter-cmd",
    commit: "abcdef6",
    executedAt: "2026-12-30T12:40:00.000Z",
  });
  assert.equal(res.verdict, "pass");
  const summary = readFileSync(path.join(outDir, "summary.md"), "utf8");
  const nodeRow = summary.split("\n").find((line) => line.startsWith("| demo-node (us-demo.A1)"));
  const browserRow = summary.split("\n").find((line) => line.startsWith("| demo-browser (us-demo.A2)"));
  assert.ok(nodeRow, "node check row missing from summary.md");
  assert.ok(browserRow, "browser check row missing from summary.md");
  assert.match(nodeRow, /`node:tests\/demo\.test\.mjs`/);
  assert.match(browserRow, /`playwright:e2e\/demo\.spec\.js#~Demo evidence screen`/);
  const bundle = JSON.parse(readFileSync(path.join(outDir, "bundle.json"), "utf8"));
  assert.equal(bundle.checks.find((c) => c.name.startsWith("demo-node")).command, "node:tests/demo.test.mjs");
  assert.equal(bundle.checks.find((c) => c.name.startsWith("demo-browser")).command, "playwright:e2e/demo.spec.js#~Demo evidence screen");
  for (const c of bundle.checks) assert.ok(c.command && c.command.trim().length > 0);
});

test("verify keeps compatible exit 0 for a structurally valid blocked iteration while --require-pass exits non-zero", () => {
  const { ws } = makeWorkspace();
  const nodeResults = writeNodeResults(ws);
  // Browser result is missing -> demo-browser is blocked, iteration verdict=blocked,
  // but bundle/artifacts/provenance are structurally valid.
  const outDir = path.join(ws, "verification/iterations/iter-blocked");
  const synced = syncVerificationIteration({
    workspace: ws,
    manifestPath: "verification/verification.yaml",
    resultFiles: [nodeResults],
    outDir,
    iterationId: "iter-blocked",
    commit: "abcdef7",
    executedAt: "2026-12-30T12:50:00.000Z",
    updateWorkspace: true,
  });
  assert.equal(synced.verdict, "blocked");

  const loose = spawnSync(process.execPath, [CLI, "verify", "--iteration-dir", outDir, "--workspace", ws], { encoding: "utf8" });
  assert.equal(loose.status, 0, loose.stderr || loose.stdout);
  const looseJson = JSON.parse(loose.stdout);
  assert.equal(looseJson.ok, true);
  assert.equal(looseJson.verdict, "blocked");
  assert.equal(looseJson.errors.length, 0);

  const strict = spawnSync(process.execPath, [CLI, "verify", "--iteration-dir", outDir, "--workspace", ws, "--require-pass"], { encoding: "utf8" });
  assert.notEqual(strict.status, 0, "strict gate must fail for verdict=blocked");
  const strictJson = JSON.parse(strict.stdout);
  assert.equal(strictJson.ok, false);
  assert.equal(strictJson.requirePass, true);
  assert.equal(strictJson.strictGateFailed, true);
  assert.equal(strictJson.structuralOk, true);
  assert.equal(strictJson.verdict, "blocked");
  assert.match(strictJson.message, /严格门禁失败/);

  const passDir = path.join(ws, "verification/iterations/iter-pass");
  const pwResults = writePlaywrightResults(ws);
  syncVerificationIteration({
    workspace: ws,
    manifestPath: "verification/verification.yaml",
    resultFiles: [nodeResults, pwResults],
    outDir: passDir,
    iterationId: "iter-pass",
    commit: "abcdef8",
    executedAt: "2026-12-30T12:55:00.000Z",
    updateWorkspace: true,
  });
  const strictPass = spawnSync(process.execPath, [CLI, "verify", "--iteration-dir", passDir, "--workspace", ws, "--require-pass"], { encoding: "utf8" });
  assert.equal(strictPass.status, 0, strictPass.stderr || strictPass.stdout);
  const strictPassJson = JSON.parse(strictPass.stdout);
  assert.equal(strictPassJson.ok, true);
  assert.equal(strictPassJson.strictGateFailed, false);
  assert.equal(strictPassJson.verdict, "pass");
});

test("ingestVerificationRun updateWorkspace=false uses a temporary outDir and only copies the customer evidence package to evidenceRoot", () => {
  const { ws } = makeWorkspace({ includeVisual: false });
  const evidenceRoot = path.join(ws, "evidence-root");
  let downloadDest = null;
  const res = ingestVerificationRun({
    repo: "FindDataTechnology/platform",
    runId: "555",
    commit: "1234567890abcdef1234567890abcdef12345678",
    workspace: ws,
    manifestPath: "verification/verification.yaml",
    evidenceRoot,
    updateWorkspace: false,
    download: ({ dest }) => {
      downloadDest = dest;
      writeFile(dest, "node/node-results.json", JSON.stringify({
        schema: "tide-verification-node-results/1",
        files: [{ file: "tests/demo.test.mjs", ok: true, exitCode: 0, tests: [{ title: "demo works", status: "passed", ok: true }], logs: [{ name: "demo.tap", kind: "log", path: "logs/demo.tap" }] }],
      }));
      writeFile(dest, "node/logs/demo.tap", "ok 1 - demo works\n");
      return { ok: true, nodeResults: path.join(dest, "node/node-results.json"), playwrightReport: null };
    },
  });
  assert.equal(res.ok, true);
  assert.equal(res.verdict, "pass");
  assert.equal(res.iteration.iterationId, "ci-555");
  assert.equal(res.iterationDir, null, "ephemeral temp outDir is cleaned up after ingest");
  assert.ok(res.evidenceCopyDir);
  assert.equal(path.basename(res.evidenceCopyDir), "tide-verification-ci-555");
  assert.ok(existsSync(path.join(evidenceRoot, "tide-verification-ci-555", "bundle.json")));
  assert.ok(existsSync(path.join(evidenceRoot, "tide-verification-ci-555", "iteration.json")));
  assert.equal(existsSync(path.join(ws, "verification/iterations/ci-555")), false, "workspace iteration dir must not be written with updateWorkspace=false");
  assert.equal(existsSync(path.join(ws, "verification/iterations/index.json")), false, "workspace index must not be written with updateWorkspace=false");
  assert.equal(existsSync(path.join(ws, "product-blueprints/demo.evidence.json")), false, "workspace sidecar must not be written with updateWorkspace=false");
  assert.equal(downloadDest ? existsSync(downloadDest) : false, false, "download temp dir cleaned up");
});
