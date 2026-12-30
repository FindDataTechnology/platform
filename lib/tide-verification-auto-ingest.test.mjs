import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { dump as dumpYaml } from "js-yaml";
import {
  AUTO_INGEST_INTERVAL_SECONDS,
  AUTO_INGEST_LABEL,
  autoIngestLogFile,
  buildAutoIngestArgs,
  ingestLatestVerification,
  readRecordedRunIds,
  renderAutoIngestPlist,
  selectSuccessfulRuns,
} from "./tide-verification-auto-ingest.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const AUTO_SCRIPT = path.join(ROOT, "scripts", "tide-verification-auto-ingest.mjs");
const INSTALLER = path.join(ROOT, "scripts", "install-tide-verification-auto-ingest-launchd.sh");

const tmpDirs = [];
const makeTemp = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tide-auto-ingest-test-"));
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

const ACCEPTANCE_THEN = "then";

const acceptanceCase = (id, given, when, result) => Object.fromEntries([
  ["id", id],
  ["given", given],
  ["when", when],
  [ACCEPTANCE_THEN, result],
]);

function makeWorkspace({ withVisual = false } = {}) {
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
          acceptanceCase("A1", "已运行演示测试", "执行 node 测试", "结果被记录并留存证据"),
          ...(withVisual
            ? [acceptanceCase("A2", "已有客户证据包", "打开看板证据页", "展示截图与录屏")]
            : []),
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
      ...(withVisual
        ? [{
            id: "demo-browser",
            blueprint: "product-blueprints/demo.yaml",
            story: "us-demo",
            scenario: "A2",
            title: "演示浏览器证据",
            evidenceMode: "mock",
            note: "临时夹具",
            visual: true,
            tests: [{ kind: "playwright", file: "e2e/demo.spec.js", titleIncludes: "Demo evidence screen" }],
          }]
        : []),
    ],
  };
  writeFile(ws, "verification/verification.yaml", dumpYaml(manifest));
  return ws;
}

function writeIndex(ws, iterations) {
  writeFile(
    ws,
    "verification/iterations/index.json",
    `${JSON.stringify({ schema: "tide-verification-index/1", updatedAt: "2026-12-30T00:00:00.000Z", iterations }, null, 2)}\n`,
  );
}

function fakeDownload({ nodeCount = 0 } = {}) {
  const calls = [];
  const download = ({ dest, runId }) => {
    calls.push(String(runId));
    writeFile(dest, "node/node-results.json", JSON.stringify({
      schema: "tide-verification-node-results/1",
      generatedAt: "2026-12-30T10:00:00.000Z",
      files: [{
        file: "tests/demo.test.mjs",
        ok: true,
        exitCode: 0,
        durationMs: 12,
        tests: [{ title: "demo works", status: "passed", ok: true }],
        logs: [{ name: "demo.tap", kind: "log", path: "logs/demo.tap" }],
      }],
    }));
    writeFile(dest, "node/logs/demo.tap", "TAP version 13\nok 1 - demo works\n");
    return { ok: true, nodeResults: path.join(dest, "node/node-results.json"), playwrightReport: null };
  };
  return { download, calls };
}

const fakeGh = (rows, calls = []) => (args) => {
  calls.push(args);
  return { ok: true, status: 0, stdout: JSON.stringify(rows), stderr: "" };
};

test("selectSuccessfulRuns keeps only completed+success runs newest first and readRecordedRunIds reads both ciRunId and ci-<id>", () => {
  const runs = [
    { databaseId: 1, status: "completed", conclusion: "failure", createdAt: "2026-12-30T05:00:00Z" },
    { databaseId: 2, status: "in_progress", conclusion: null, createdAt: "2026-12-30T06:00:00Z" },
    { databaseId: 3, status: "completed", conclusion: "success", createdAt: "2026-12-30T03:00:00Z" },
    { databaseId: 4, status: "completed", conclusion: "success", createdAt: "2026-12-30T04:00:00Z" },
    { databaseId: 5, status: "queued", conclusion: "success", createdAt: "2026-12-30T07:00:00Z" },
  ];
  assert.deepEqual(selectSuccessfulRuns(runs).map((r) => r.databaseId), [4, 3]);
  const ws = makeTemp();
  writeIndex(ws, [
    { iterationId: "ci-300", ciRunId: "300" },
    { iterationId: "ci-301", ciRunId: null },
    { iterationId: "local-1", ciRunId: null },
  ]);
  const recorded = readRecordedRunIds(ws);
  assert.equal(recorded.has("300"), true);
  assert.equal(recorded.has("301"), true);
  assert.equal(recorded.has("999"), false);
});

test("ingestLatestVerification selects newest uningested success, writes iteration/index/sidecar, and is idempotent", async () => {
  const ws = makeWorkspace();
  writeIndex(ws, [
    { iterationId: "ci-111", ciRunId: "111", commit: "aaa1111", executedAt: "2026-12-29T00:00:00.000Z", verdict: "pass", path: "verification/iterations/ci-111/iteration.json", bundle: "verification/iterations/ci-111/bundle.json", customerVisible: false },
  ]);
  const ghCalls = [];
  const rows = [
    { databaseId: 500, headSha: "500aaa", headBranch: "preview/x", status: "in_progress", conclusion: null, url: "https://github.com/FindDataTechnology/platform/actions/runs/500", createdAt: "2026-12-30T06:00:00Z" },
    { databaseId: 499, headSha: "499bbb", headBranch: "preview/x", status: "completed", conclusion: "failure", url: "https://github.com/FindDataTechnology/platform/actions/runs/499", createdAt: "2026-12-30T05:00:00Z" },
    { databaseId: 498, headSha: "4980000000000000000000000000000000000000", headBranch: "preview/tide", status: "completed", conclusion: "success", url: "https://github.com/FindDataTechnology/platform/actions/runs/498", createdAt: "2026-12-30T04:00:00Z" },
    { databaseId: 497, headSha: "497ddd", headBranch: "preview/tide", status: "completed", conclusion: "failure", url: "https://github.com/FindDataTechnology/platform/actions/runs/497", createdAt: "2026-12-30T03:00:00Z" },
    { databaseId: 111, headSha: "aaa1111", headBranch: "main", status: "completed", conclusion: "success", url: "https://github.com/FindDataTechnology/platform/actions/runs/111", createdAt: "2026-12-29T00:00:00Z" },
  ];
  const fake = fakeDownload();
  const res = await ingestLatestVerification({
    workspace: ws,
    repo: "FindDataTechnology/platform",
    workflow: "ci.yml",
    gh: fakeGh(rows, ghCalls),
    download: fake.download,
    env: {},
  });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.ingested, true);
  assert.equal(res.runId, "498");
  assert.equal(res.iterationId, "ci-498");
  assert.equal(res.verdict, "pass");
  assert.equal(res.customerVisible, true);
  assert.equal(fake.calls.length, 1);
  assert.ok(ghCalls[0].join(" ").includes("--workflow ci.yml"));
  assert.ok(existsSync(path.join(ws, "verification/iterations/ci-498/iteration.json")));
  assert.ok(existsSync(path.join(ws, "verification/iterations/ci-498/bundle.json")));
  const summary = readFileSync(path.join(ws, "verification/iterations/ci-498/summary.md"), "utf8");
  assert.match(summary, /\| demo-node \(us-demo\.A1\) \| pass \| `node:tests\/demo\.test\.mjs` \|/);
  const index = JSON.parse(readFileSync(path.join(ws, "verification/iterations/index.json"), "utf8"));
  assert.deepEqual(index.iterations.map((x) => x.iterationId), ["ci-498", "ci-111"]);
  const sidecar = JSON.parse(readFileSync(path.join(ws, "product-blueprints/demo.evidence.json"), "utf8"));
  const auto = sidecar.evidence.filter((e) => e.source === "tide-verification");
  assert.equal(auto.length, 1);
  assert.equal(auto[0].iterationId, "ci-498");
  assert.equal(auto[0].command, "node:tests/demo.test.mjs");

  const second = await ingestLatestVerification({
    workspace: ws,
    gh: fakeGh(rows, ghCalls),
    download: fake.download,
    env: {},
  });
  assert.equal(second.ok, true);
  assert.equal(second.skipped, true);
  assert.equal(second.reason, "no-new-successful-run");
  assert.equal(fake.calls.length, 1, "second run must not re-download/rewrite an already recorded run");
  const indexAfter = JSON.parse(readFileSync(path.join(ws, "verification/iterations/index.json"), "utf8"));
  assert.equal(indexAfter.iterations.filter((x) => x.iterationId === "ci-498").length, 1);
});

test("ingestLatestVerification supports dry-run, explicit --run-id, and injected sync path", async () => {
  const ws = makeWorkspace();
  writeIndex(ws, [{ iterationId: "ci-300", ciRunId: "300" }]);
  const rows = [
    { databaseId: 401, headSha: "401aaa", headBranch: "preview/a", status: "completed", conclusion: "failure", url: "u401", createdAt: "2026-12-30T05:00:00Z" },
    { databaseId: 400, headSha: "400bbb", headBranch: "preview/b", status: "completed", conclusion: "success", url: "u400", createdAt: "2026-12-30T04:00:00Z" },
    { databaseId: 399, headSha: "399ccc", headBranch: "preview/c", status: "completed", conclusion: "success", url: "u399", createdAt: "2026-12-30T03:00:00Z" },
    { databaseId: 300, headSha: "300ddd", headBranch: "main", status: "completed", conclusion: "success", url: "u300", createdAt: "2026-12-30T02:00:00Z" },
  ];
  const ghCalls = [];
  let downloads = 0;
  const download = () => { downloads += 1; throw new Error("dry-run/fake-sync must not download"); };
  const dry = await ingestLatestVerification({
    workspace: ws,
    gh: fakeGh(rows, ghCalls),
    download,
    env: {},
    dryRun: true,
  });
  assert.equal(dry.ok, true);
  assert.equal(dry.dryRun, true);
  assert.equal(dry.runId, "400");
  assert.equal(dry.iterationId, "ci-400");
  assert.equal(dry.commit, "400bbb");
  assert.equal(dry.wouldWrite.iterationDir, "verification/iterations/ci-400");
  assert.equal(downloads, 0);
  assert.equal(existsSync(path.join(ws, "verification/iterations/ci-400")), false);

  const syncCalls = [];
  const sync = (opts) => {
    syncCalls.push(opts);
    writeFile(opts.workspace, `verification/iterations/${opts.iterationId}/iteration.json`, "{}");
    writeIndex(opts.workspace, [{ iterationId: opts.iterationId, ciRunId: opts.runId }]);
    return {
      ok: true,
      verdict: "pass",
      iteration: { iterationId: opts.iterationId, summary: { total: 1, passed: 1 }, bundle: { customerVisible: true } },
      iterationDir: opts.outDir,
      evidenceCopyDir: "/tmp/evidence/tide-verification-ci-400",
      sidecarFiles: ["product-blueprints/demo.evidence.json"],
      indexFile: path.join(opts.workspace, "verification/iterations/index.json"),
    };
  };
  const wsDownload = fakeDownload();
  const res = await ingestLatestVerification({
    workspace: ws,
    gh: fakeGh(rows, ghCalls),
    download: wsDownload.download,
    sync,
    env: {},
    evidenceRoot: "/tmp/evidence",
  });
  assert.equal(res.ok, true);
  assert.equal(res.ingested, true);
  assert.equal(syncCalls.length, 1);
  assert.equal(syncCalls[0].iterationId, "ci-400");
  assert.equal(syncCalls[0].commit, "400bbb");
  assert.equal(syncCalls[0].branch, "preview/b");
  assert.equal(syncCalls[0].runId, "400");
  assert.equal(syncCalls[0].updateWorkspace, true);
  assert.equal(syncCalls[0].evidenceRoot, "/tmp/evidence");
  assert.equal(syncCalls[0].outDir, path.join(ws, "verification/iterations/ci-400"));
  assert.equal(res.sidecarFiles[0], "product-blueprints/demo.evidence.json");

  const recordedSkip = await ingestLatestVerification({
    workspace: ws,
    gh: fakeGh(rows, ghCalls),
    download: wsDownload.download,
    sync,
    env: {},
    runId: "400",
  });
  assert.equal(recordedSkip.skipped, true);
  assert.equal(recordedSkip.reason, "already-ingested");
  assert.equal(syncCalls.length, 1);

  const explicit = await ingestLatestVerification({
    workspace: ws,
    gh: fakeGh(rows, ghCalls),
    download: wsDownload.download,
    sync,
    env: {},
    runId: "399",
  });
  assert.equal(explicit.ok, true);
  assert.equal(explicit.iterationId, "ci-399");
  assert.equal(syncCalls.length, 2);
  await assert.rejects(
    () => ingestLatestVerification({ workspace: ws, gh: fakeGh(rows, ghCalls), download: wsDownload.download, sync, env: {}, runId: "401" }),
    /is not a completed successful ci\.yml run/,
  );
});

test("ingestLatestVerification fails closed on download failure or missing manifest", async () => {
  const ws = makeWorkspace();
  const rows = [{ databaseId: 700, headSha: "700aaa", status: "completed", conclusion: "success", url: "u700", createdAt: "2026-12-30T04:00:00Z" }];
  await assert.rejects(
    () => ingestLatestVerification({
      workspace: ws,
      gh: fakeGh(rows),
      download: () => ({ ok: false, error: "artifact expired" }),
      env: {},
    }),
    /download failed: artifact expired/,
  );
  const missing = makeTemp();
  await assert.rejects(
    () => ingestLatestVerification({ workspace: missing, gh: fakeGh(rows), download: fakeDownload().download, env: {} }),
    /verification manifest missing/,
  );
});

test("runAutoIngest: no new record exits successfully without touching git; commit only stages produced evidence paths and pushes with retries", async () => {
  const { runAutoIngest, parseAutoIngestArgs } = await import("../scripts/tide-verification-auto-ingest.mjs");
  const parsed = parseAutoIngestArgs(["--workspace", "/tmp/ws", "--evidence-root", "/tmp/ev", "--dry-run", "--no-push", "--repo", "a/b", "--workflow", "ci.yml"]);
  assert.equal(parsed.workspace, "/tmp/ws");
  assert.equal(parsed["evidence-root"], "/tmp/ev");
  assert.equal(parsed["dry-run"], true);
  assert.equal(parsed["no-push"], true);

  const neverGit = () => { throw new Error("git must not be called when there is no new record"); };
  const noNew = await runAutoIngest({
    workspace: makeWorkspace(),
    ingest: async () => ({ ok: true, skipped: true, reason: "no-new-successful-run" }),
    git: neverGit,
  });
  assert.equal(noNew.ok, true);
  assert.equal(noNew.skipped, true);
  assert.equal(noNew.iterationId, null);

  const gitCalls = [];
  let pushAttempt = 0;
  const fakeGit = async (args) => {
    gitCalls.push(args);
    if (args[0] === "diff") return { ok: false, status: 1, stdout: "", stderr: "" };
    if (args[0] === "push") {
      pushAttempt += 1;
      if (pushAttempt < 3) return { ok: false, status: 1, stdout: "", stderr: "non-fast-forward" };
    }
    return { ok: true, status: 0, stdout: "", stderr: "" };
  };
  const sleeps = [];
  const ingestResult = {
    ok: true,
    ingested: true,
    skipped: false,
    iterationId: "ci-400",
    runId: "400",
    verdict: "pass",
    sidecarFiles: ["product-blueprints/demo.evidence.json"],
  };
  const committed = await runAutoIngest({
    workspace: "/tmp/ws-auto",
    ingest: async () => ingestResult,
    git: fakeGit,
    sleep: async (ms) => { sleeps.push(ms); },
    pushRetries: 3,
    pushRetryDelayMs: 10,
  });
  assert.equal(committed.ok, true, JSON.stringify(committed));
  assert.equal(committed.committed, true);
  assert.equal(committed.pushed, true);
  assert.equal(committed.attempts, 3);
  assert.equal(sleeps.length, 2);
  const addCall = gitCalls.find((c) => c[0] === "add");
  assert.deepEqual(addCall.slice(2), [
    "verification/iterations/ci-400",
    "verification/iterations/index.json",
    "product-blueprints/demo.evidence.json",
  ]);
  const commitCall = gitCalls.find((c) => c[0] === "commit");
  assert.ok(commitCall.includes("--"));
  assert.ok(commitCall.includes("verification/iterations/ci-400"));
  assert.ok(commitCall.includes("verification/iterations/index.json"));
  assert.ok(commitCall.includes("product-blueprints/demo.evidence.json"));
  assert.equal(commitCall.includes("README.md"), false);
  assert.equal(gitCalls.filter((c) => c[0] === "push").length, 3);

  gitCalls.length = 0;
  const noPush = await runAutoIngest({
    workspace: "/tmp/ws-auto",
    ingest: async () => ingestResult,
    git: async (args) => {
      gitCalls.push(args);
      if (args[0] === "diff") return { ok: false, status: 1, stdout: "", stderr: "" };
      return { ok: true, status: 0, stdout: "", stderr: "" };
    },
    noPush: true,
  });
  assert.equal(noPush.ok, true);
  assert.equal(noPush.committed, true);
  assert.equal(noPush.pushed, false);
  assert.equal(gitCalls.some((c) => c[0] === "push"), false);
});

test("gallery: LaunchAgent plist generator and installer --print emit 300s interval and ~/.facet/logs/tide-verification-auto-ingest.log", () => {
  assert.equal(AUTO_INGEST_INTERVAL_SECONDS, 300);
  assert.equal(AUTO_INGEST_LABEL, "cloud.finddata.tide-verification-auto-ingest");
  const home = "/Users/tester";
  const logFile = autoIngestLogFile({ homeDir: home });
  assert.equal(logFile, path.join(home, ".facet", "logs", "tide-verification-auto-ingest.log"));

  const args = buildAutoIngestArgs({
    nodeBin: "/usr/bin/node",
    scriptPath: "/repo/scripts/tide-verification-auto-ingest.mjs",
    workspace: "/Users/tester/finddata/paas",
    evidenceRoot: "/Users/tester/.facet/evidence",
    repo: "FindDataTechnology/platform",
    workflow: "ci.yml",
  });
  assert.deepEqual(args.slice(0, 5), [
    "/usr/bin/node",
    "/repo/scripts/tide-verification-auto-ingest.mjs",
    "--workspace",
    "/Users/tester/finddata/paas",
    "--evidence-root",
  ]);
  assert.ok(args.includes("--repo"));
  assert.ok(args.includes("ci.yml"));

  const plist = renderAutoIngestPlist({
    nodeBin: "/usr/bin/node",
    scriptPath: "/repo/scripts/tide-verification-auto-ingest.mjs",
    workspace: "/Users/tester/finddata/paas",
    evidenceRoot: "/Users/tester/.facet/evidence",
    homeDir: home,
  });
  assert.match(plist, /<key>Label<\/key><string>cloud\.finddata\.tide-verification-auto-ingest<\/string>/);
  assert.match(plist, /<key>StartInterval<\/key><integer>300<\/integer>/);
  assert.match(plist, /<key>RunAtLoad<\/key><true\/>/);
  assert.ok(plist.includes(`<string>${logFile}</string>`));
  assert.ok(plist.includes("<key>StandardOutPath</key>"));
  assert.ok(plist.includes("<key>StandardErrorPath</key>"));
  assert.ok(plist.includes("<string>--workspace</string>"));
  assert.ok(plist.includes("<string>/Users/tester/finddata/paas</string>"));
  assert.ok(plist.includes("<key>FACET_EVIDENCE_DIR</key>"));
  assert.ok(plist.includes("<string>/Users/tester/.facet/evidence</string>"));

  assert.equal(execFileSync("bash", ["-n", INSTALLER], { encoding: "utf8" }), "");
  const printed = execFileSync("bash", [
    INSTALLER, "--print",
    "--workspace", "/tmp/ws-print",
    "--evidence-root", "/tmp/ev-print",
    "--node-bin", "/usr/bin/node",
  ], { encoding: "utf8", env: { ...process.env, HOME: "/tmp/fake-home-auto-ingest" } });
  assert.match(printed, /cloud\.finddata\.tide-verification-auto-ingest/);
  assert.match(printed, /<key>StartInterval<\/key><integer>300<\/integer>/);
  assert.match(printed, /\/tmp\/fake-home-auto-ingest\/\.facet\/logs\/tide-verification-auto-ingest\.log/);
  assert.match(printed, /<string>--workspace<\/string>/);
  assert.match(printed, /<string>\/tmp\/ws-print<\/string>/);
  assert.match(printed, /<string>--evidence-root<\/string>/);
  assert.match(printed, /<string>\/tmp\/ev-print<\/string>/);
  assert.match(printed, /tide-verification-auto-ingest\.mjs/);

  const help = spawnSync(process.execPath, [AUTO_SCRIPT, "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /tide-verification-auto-ingest/);
  assert.match(help.stdout, /--no-push/);
});