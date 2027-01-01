import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  EXPECTED_MOBILE_FLOWS,
  EXPECTED_ROUTES,
  FRONTEND_BUNDLE_ARTIFACT,
  FRONTEND_CI_EVIDENCE_SCHEMA,
  FRONTEND_EVIDENCE_ARTIFACT,
  FRONTEND_EVIDENCE_BLUEPRINT,
  FRONTEND_EVIDENCE_REPO,
  FrontendEvidenceError,
  assessLaneValidity,
  commitMatches,
  extractPushPaths,
  frontendCriteria,
  globToRegExp,
  pathMatchesAny,
  syncFrontendCiEvidence,
  validateMobileEvidenceIndex,
  validateParityReport,
  validateViewportReport,
} from "../lib/frontend-ci-evidence.js";
import {
  FRONTEND_EVIDENCE_DOCS_DIR,
  FRONTEND_EVIDENCE_INGEST_INDEX,
  FRONTEND_EVIDENCE_SIDECAR,
  ingestFrontendCiEvidence,
  readFrontendEvidenceIndex,
} from "../lib/frontend-ci-evidence-ingest.js";
import { scenarioHash } from "../lib/blueprint-rules.js";
import { runFrontendEvidenceIngestCycle } from "../scripts/frontend-ci-evidence-ingest.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

function writeText(root, rel, content) {
  const abs = path.join(root, rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), "utf8");
  writeFileSync(abs, buf);
  return { path: rel, bytes: buf.length, sha256: sha256(buf) };
}

function runGit(cwd, args) {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
}

function makeTempRepo({ laneCommitMessage = "base", thenDocsChange = true } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "frontend-evidence-repo-"));
  mkdirSync(path.join(root, ".github/workflows"), { recursive: true });
  mkdirSync(path.join(root, "product-blueprints"), { recursive: true });
  for (const rel of [
    ".github/workflows/mobile-gates.yml",
    ".github/workflows/app-e2e.yml",
    FRONTEND_EVIDENCE_BLUEPRINT,
  ]) {
    cpSync(path.join(REPO, rel), path.join(root, rel));
  }
  runGit(root, ["init", "-q"]);
  runGit(root, ["config", "user.email", "ci@example.invalid"]);
  runGit(root, ["config", "user.name", "Frontend Evidence Test"]);
  runGit(root, ["add", "."]);
  runGit(root, ["commit", "-q", "-m", laneCommitMessage]);
  const laneSha = runGit(root, ["rev-parse", "HEAD"]);
  if (thenDocsChange) {
    writeText(root, "docs/verification/note.md", "docs-only change\n");
    runGit(root, ["add", "."]);
    runGit(root, ["commit", "-q", "-m", "docs change"]);
  }
  const sourceCommit = runGit(root, ["rev-parse", "HEAD"]);
  return { root, laneSha, sourceCommit };
}

function safeRoute(route) {
  return route === "/" ? "root" : route.replace(/^\/+/, "").replace(/[^A-Za-z0-9_-]/g, "-");
}

function makeViewportReport({ scheme, laneSha, root }) {
  const pages = EXPECTED_ROUTES.map((route) => {
    const shotRel = `viewport-audit-${scheme}/${safeRoute(route)}.png`;
    writeText(root, shotRel, Buffer.from(`png:${scheme}:${route}`, "utf8"));
    return {
      path: route,
      ok: true,
      status: 200,
      violations: [],
      metrics: {
        pageState: "ready",
        pageStateExempted: false,
        overflowPx: 0,
        smallTargetCount: 0,
        scrollWidth: 390,
        viewportWidth: 390,
        interactiveCount: 45,
        lcpMs: 900,
        initialJsBytes: 300000,
      },
      screenshot: shotRel,
      console: { errors: [], exempted: [] },
    };
  });
  return {
    schema: "mobile-viewport-audit/1",
    verdict: "pass",
    scheme,
    sourceCommit: laneSha,
    device: { name: "iPhone 13", width: 390, height: 844 },
    summary: {
      pages: EXPECTED_ROUTES.length,
      passed: EXPECTED_ROUTES.length,
      failed: 0,
      overflowPages: 0,
      worstOverflowPx: 0,
      smallTargetPages: 0,
      totalSmallTargets: 0,
      totalViolations: 0,
      consoleViolationPages: 0,
      stillLoadingPages: 0,
      pageErrorStatePages: 0,
      errorStateExemptedPages: 0,
      unmarkedPageStatePages: 0,
      lcpBudgetExceededPages: 0,
      jsBudgetExceededPages: 0,
      ratchetExceededPages: 0,
      consoleErrorPages: 11,
      consoleExemptedPages: 11,
    },
    consoleAllowlist: {
      entries: [],
      used: [],
      unused: [],
      echoExempted: { "echo-of-exempt-http": 0, "echo-of-blocked-external": 11 },
    },
    blockedExternalRequests: ["https://wanxing.finddatatech.cloud/copilot.js"],
    pages,
  };
}

function buildFixtures(tmpRoot, { mgSha, aeSha }) {
  const mgRoot = path.join(tmpRoot, "mobile-gates-artifact");
  const viewportRelRoot = path.join("home", "runner", "work", "platform", "platform", "evidence", "mobile-audit", `ci-${mgSha}`);
  const viewportRoot = path.join(mgRoot, viewportRelRoot);
  mkdirSync(viewportRoot, { recursive: true });
  const light = makeViewportReport({ scheme: "light", laneSha: mgSha, root: viewportRoot });
  const dark = makeViewportReport({ scheme: "dark", laneSha: mgSha, root: viewportRoot });
  writeText(viewportRoot, "viewport-audit-light.json", JSON.stringify(light, null, 2));
  writeText(viewportRoot, "viewport-audit-dark.json", JSON.stringify(dark, null, 2));
  writeText(viewportRoot, "viewport-audit-light.md", "# light\n");
  writeText(viewportRoot, "viewport-audit-dark.md", "# dark\n");
  writeText(viewportRoot, "ci-lane.json", JSON.stringify({
    schema: "mobile-viewport-ci-lane/1",
    verdict: "pass",
    sourceCommit: mgSha,
    routes: EXPECTED_ROUTES,
    light: { exitCode: 0, verdict: "pass", pages: EXPECTED_ROUTES.length, passed: EXPECTED_ROUTES.length, failed: 0 },
    dark: { exitCode: 0, verdict: "pass", pages: EXPECTED_ROUTES.length, passed: EXPECTED_ROUTES.length, failed: 0 },
  }, null, 2));
  writeText(mgRoot, "tmp/mobile-ci/server.log", "server ready\n");

  const parityRoot = path.join(tmpRoot, "parity-artifact", "out");
  writeText(parityRoot, "parity-report.json", JSON.stringify({
    schema: "mobile-parity-report/1",
    verdict: "pass",
    sourceCommit: mgSha,
    inputs: { web: "source routes", miniapp: "pages.json", app: "app routes" },
    counts: {
      webPageRoutes: 48,
      webRedirectRoutes: 21,
      miniappPages: 66,
      appRoutes: 19,
      classified: 48,
      unclassified: 0,
      statusCounts: { "已有": 32, "计划中": 43, "明确不做": 21 },
      candidates: 0,
      agedPlanned: 0,
    },
    problems: [],
    unclassified: [],
    candidates: [],
  }, null, 2));
  writeText(parityRoot, "parity-report.md", "# parity\n");
  writeText(parityRoot, "parity-candidates.json", JSON.stringify({ count: 0, candidates: [] }, null, 2));

  const appRoots = {};
  for (const platform of ["android", "ios"]) {
    const relDir = platform === "android" ? path.join("tmp", "app-evidence") : "evidence";
    const dir = path.join(tmpRoot, `${platform}-artifact`, relDir);
    mkdirSync(dir, { recursive: true });
    const checkpoints = [];
    const recordings = [];
    const files = [];
    for (const flow of EXPECTED_MOBILE_FLOWS) {
      const shot = writeText(dir, `${flow}/shot.png`, Buffer.from(`png:${platform}:${flow}`, "utf8"));
      checkpoints.push({
        id: `${flow}-01`,
        flow,
        path: shot.path,
        bytes: shot.bytes,
        sha256: shot.sha256,
        capability: `cap-${flow}`,
        title: `${platform} ${flow} screenshot`,
        description: `Synthetic fixture checkpoint for ${flow}`,
        scheme: "light",
        language: "zh",
      });
      const rec = writeText(dir, `${flow}/rec.mp4`, Buffer.from(`mp4:${platform}:${flow}`, "utf8"));
      recordings.push({
        id: `${flow}-rec`,
        flow,
        path: rec.path,
        bytes: rec.bytes,
        sha256: rec.sha256,
        flowTitle: `${flow} flow`,
      });
      files.push({ path: shot.path, bytes: shot.bytes, sha256: shot.sha256 }, { path: rec.path, bytes: rec.bytes, sha256: rec.sha256 });
    }
    const index = {
      schema: "mobile-e2e-evidence-index/1",
      generatedAt: "2026-01-01T05:00:00.000Z",
      sourceCommit: aeSha,
      platform,
      run: { repository: FRONTEND_EVIDENCE_REPO, runId: "222", runUrl: "https://github.com/FindDataTechnology/platform/actions/runs/222", job: "maestro" },
      checkpointCatalog: {
        schema: "mobile-e2e-checkpoint-catalog/1",
        version: 1,
        validationErrors: [],
        ok: true,
        recordingsOk: true,
        missingFlows: [],
        missingCheckpoints: [],
        unexpectedCheckpoints: [],
      },
      flows: [...EXPECTED_MOBILE_FLOWS],
      checkpoints,
      recordings,
      files,
    };
    writeText(dir, "index.json", JSON.stringify(index, null, 2));
    writeText(dir, "store-listing.md", `# ${platform} store listing\n`);
    appRoots[platform] = path.join(tmpRoot, `${platform}-artifact`);
  }

  return {
    mgRun: {
      id: 111,
      databaseId: 111,
      name: "mobile-gates",
      status: "completed",
      conclusion: "success",
      head_sha: mgSha,
      headSha: mgSha,
      head_branch: "main",
      headBranch: "main",
      run_number: 23,
      html_url: "https://github.com/FindDataTechnology/platform/actions/runs/111",
      url: "https://github.com/FindDataTechnology/platform/actions/runs/111",
      event: "push",
      created_at: "2026-01-01T04:40:00Z",
      updated_at: "2026-01-01T04:42:00Z",
    },
    aeRun: {
      id: 222,
      databaseId: 222,
      name: "app-e2e",
      status: "completed",
      conclusion: "success",
      head_sha: aeSha,
      headSha: aeSha,
      head_branch: "main",
      headBranch: "main",
      run_number: 286,
      html_url: "https://github.com/FindDataTechnology/platform/actions/runs/222",
      url: "https://github.com/FindDataTechnology/platform/actions/runs/222",
      event: "push",
      created_at: "2026-01-01T04:40:00Z",
      updated_at: "2026-01-01T05:10:00Z",
    },
    mgArtifacts: [
      { id: 11, name: `mobile-viewport-evidence-ci-${mgSha}`, size_in_bytes: 4200, digest: "sha256:aaa", expires_at: "2099-01-01T00:00:00Z" },
      { id: 12, name: "mobile-gate-evidence", size_in_bytes: 800, digest: "sha256:bbb", expires_at: "2099-01-01T00:00:00Z" },
    ],
    aeArtifacts: [
      { id: 21, name: "android-e2e-evidence", size_in_bytes: 4000, digest: "sha256:ccc", expires_at: "2099-01-01T00:00:00Z" },
      { id: 22, name: "ios-e2e-evidence", size_in_bytes: 9000, digest: "sha256:ddd", expires_at: "2099-01-01T00:00:00Z" },
    ],
    downloads: {
      [`111:mobile-viewport-evidence-ci-${mgSha}`]: mgRoot,
      "111:mobile-gate-evidence": path.join(tmpRoot, "parity-artifact"),
      "222:android-e2e-evidence": appRoots.android,
      "222:ios-e2e-evidence": appRoots.ios,
    },
    roots: { mgRoot, parityRoot, android: appRoots.android, ios: appRoots.ios },
  };
}

function copyDirContents(src, dest) {
  mkdirSync(dest, { recursive: true });
  for (const name of readdirSync(src)) {
    cpSync(path.join(src, name), path.join(dest, name), { recursive: true });
  }
}

function makeFakeGh(fixtures, calls = []) {
  return (args) => {
    calls.push(args);
    const s = args.join(" ");
    if (args[0] === "run" && args[1] === "list") {
      if (s.includes("mobile-gates")) return { ok: true, status: 0, stdout: JSON.stringify([fixtures.mgRun]), stderr: "" };
      if (s.includes("app-e2e")) return { ok: true, status: 0, stdout: JSON.stringify([fixtures.aeRun]), stderr: "" };
      return { ok: true, status: 0, stdout: "[]", stderr: "" };
    }
    if (args[0] === "api") {
      const ep = args[1];
      if (ep.endsWith("/actions/runs/111")) return { ok: true, status: 0, stdout: JSON.stringify(fixtures.mgRun), stderr: "" };
      if (ep.endsWith("/actions/runs/222")) return { ok: true, status: 0, stdout: JSON.stringify(fixtures.aeRun), stderr: "" };
      if (ep.endsWith("/actions/runs/111/jobs?per_page=100")) {
        return { ok: true, status: 0, stdout: JSON.stringify({ jobs: [{ id: 1, name: "parity → web build → api-backed viewport (light + dark)", conclusion: "success", html_url: "https://github.com/FindDataTechnology/platform/actions/runs/111/job/1" }] }), stderr: "" };
      }
      if (ep.endsWith("/actions/runs/222/jobs?per_page=100")) {
        return { ok: true, status: 0, stdout: JSON.stringify({ jobs: [{ id: 2, name: "maestro ios", conclusion: "success", html_url: "https://github.com/FindDataTechnology/platform/actions/runs/222/job/2" }] }), stderr: "" };
      }
      if (ep.endsWith("/actions/runs/111/artifacts?per_page=100")) return { ok: true, status: 0, stdout: JSON.stringify({ artifacts: fixtures.mgArtifacts }), stderr: "" };
      if (ep.endsWith("/actions/runs/222/artifacts?per_page=100")) return { ok: true, status: 0, stdout: JSON.stringify({ artifacts: fixtures.aeArtifacts }), stderr: "" };
      return { ok: false, status: 1, stdout: "", stderr: `unexpected api ${ep}` };
    }
    if (args[0] === "run" && args[1] === "download") {
      const runId = args[2];
      const name = args[args.indexOf("-n") + 1];
      const dest = args[args.indexOf("-D") + 1];
      const src = fixtures.downloads[`${runId}:${name}`];
      if (!src) return { ok: false, status: 1, stdout: "", stderr: `unexpected download ${runId}:${name}` };
      copyDirContents(src, dest);
      return { ok: true, status: 0, stdout: "", stderr: "" };
    }
    return { ok: false, status: 1, stdout: "", stderr: `unexpected gh args: ${s}` };
  };
}

test("extractPushPaths parses the real lane workflows and globs match trigger semantics", () => {
  const mobile = extractPushPaths(readFileSync(path.join(REPO, ".github/workflows/mobile-gates.yml"), "utf8"));
  const app = extractPushPaths(readFileSync(path.join(REPO, ".github/workflows/app-e2e.yml"), "utf8"));
  assert.ok(mobile.includes("web/**"));
  assert.ok(mobile.includes("scripts/mobile-*.mjs"));
  assert.ok(mobile.includes("product-blueprints/mobile-clients.yaml"));
  assert.ok(!mobile.includes("docs/**"));
  assert.deepEqual(app, ["app/**", "packages/core/**", ".github/workflows/app-e2e.yml"]);
  assert.ok(globToRegExp("scripts/mobile-*.mjs").test("scripts/mobile-parity-gate.mjs"));
  assert.ok(pathMatchesAny(mobile, "scripts/mobile-viewport-gate.mjs"));
  assert.ok(pathMatchesAny(mobile, "test/mobile-viewport-budget-policy.test.mjs"));
  assert.ok(!pathMatchesAny(mobile, "docs/verification/frontend-ci/README.md"));
  assert.ok(!pathMatchesAny(mobile, "test/frontend-ci-evidence.test.mjs"));
  assert.ok(pathMatchesAny(app, "app/src/App.tsx"));
  assert.ok(!pathMatchesAny(app, "docs/tide/note.md"));
});

test("assessLaneValidity accepts fresh/reused lanes and fails closed when a trigger path changed", () => {
  const ws = mkdtempSync(path.join(os.tmpdir(), "frontend-lane-"));
  try {
    mkdirSync(path.join(ws, ".github/workflows"), { recursive: true });
    cpSync(path.join(REPO, ".github/workflows/mobile-gates.yml"), path.join(ws, ".github/workflows/mobile-gates.yml"));
    const a = "a".repeat(40);
    const b = "b".repeat(40);
    const fresh = assessLaneValidity({ workspace: ws, lane: "mobileGates", run: { headSha: a }, sourceCommit: a });
    assert.equal(fresh.mode, "fresh");
    const reused = assessLaneValidity({
      workspace: ws, lane: "mobileGates", run: { headSha: a }, sourceCommit: b,
      git: () => ({ ok: true, status: 0, stdout: "docs/tide/guide.md\ndocs/verification/frontend-ci/manifest.json\n", stderr: "" }),
    });
    assert.equal(reused.mode, "reused");
    assert.equal(reused.reason, "no-trigger-paths-changed");
    assert.deepEqual(reused.changedPaths, ["docs/tide/guide.md", "docs/verification/frontend-ci/manifest.json"]);
    assert.throws(
      () => assessLaneValidity({
        workspace: ws, lane: "mobileGates", run: { headSha: a }, sourceCommit: b,
        git: () => ({ ok: true, status: 0, stdout: "web/src/App.tsx\ndocs/x.md\n", stderr: "" }),
      }),
      (err) => err instanceof FrontendEvidenceError && err.code === "LANE_STALE" && err.details.includes("web/src/App.tsx"),
    );
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test("validateViewportReport passes a complete green report and rejects defect/allowlist reports fail-closed", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "frontend-viewport-"));
  try {
    const laneSha = "c".repeat(40);
    const report = makeViewportReport({ scheme: "light", laneSha, root: tmp });
    const summary = validateViewportReport(report, { scheme: "light", dir: tmp, laneSha });
    assert.equal(summary.verdict, "pass");
    assert.equal(summary.pages.length, EXPECTED_ROUTES.length);
    assert.equal(summary.consoleAllowlist.entries.length, 0);
    assert.deepEqual(summary.blockedExternalRequests, ["https://wanxing.finddatatech.cloud/copilot.js"]);
    assert.equal(summary.pages[0].screenshotSha256.length, 64);

    // Defect after green: a 40px button shows up as smallTargetCount > 0 on a named route.
    const smallTarget = structuredClone(report);
    smallTarget.pages[2].metrics.smallTargetCount = 1;
    smallTarget.summary.smallTargetPages = 1;
    smallTarget.summary.totalSmallTargets = 1;
    assert.throws(
      () => validateViewportReport(smallTarget, { scheme: "light", dir: tmp, laneSha }),
      (err) => err instanceof FrontendEvidenceError && err.code === "VIEWPORT_GATE_FAILED" && err.message.includes("/chat") && err.message.includes("smallTargetCount"),
    );

    // Dark white-background style regressions surface as overflow/violation metrics.
    const overflow = structuredClone(report);
    overflow.pages[4].metrics.overflowPx = 16;
    overflow.summary.overflowPages = 1;
    overflow.summary.worstOverflowPx = 16;
    assert.throws(
      () => validateViewportReport(overflow, { scheme: "light", dir: tmp, laneSha }),
      (err) => err instanceof FrontendEvidenceError && err.code === "VIEWPORT_GATE_FAILED" && err.message.includes("/settings"),
    );

    const allowlisted = structuredClone(report);
    allowlisted.consoleAllowlist.entries = ["some-console-error"];
    assert.throws(
      () => validateViewportReport(allowlisted, { scheme: "light", dir: tmp, laneSha }),
      (err) => err instanceof FrontendEvidenceError && err.code === "VIEWPORT_GATE_FAILED" && err.message.includes("consoleAllowlist.entries"),
    );

    const nonEcho = structuredClone(report);
    nonEcho.pages[0].console.exempted = [{ rule: "arbitrary-allowlist", detail: "x" }];
    assert.throws(
      () => validateViewportReport(nonEcho, { scheme: "light", dir: tmp, laneSha }),
      (err) => err instanceof FrontendEvidenceError && err.code === "VIEWPORT_GATE_FAILED" && err.message.includes("non-echo"),
    );

    const missingShot = structuredClone(report);
    rmSync(path.join(tmp, missingShot.pages[0].screenshot));
    assert.throws(
      () => validateViewportReport(missingShot, { scheme: "light", dir: tmp, laneSha }),
      (err) => err instanceof FrontendEvidenceError && err.code === "VIEWPORT_GATE_FAILED" && err.message.includes("screenshot missing"),
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("validateParityReport and validateMobileEvidenceIndex fail closed on stale/inconsistent artifacts", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "frontend-mobile-"));
  try {
    const laneSha = "d".repeat(40);
    const fixtures = buildFixtures(tmp, { mgSha: laneSha, aeSha: laneSha });
    const parity = JSON.parse(readFileSync(path.join(fixtures.roots.parityRoot, "parity-report.json"), "utf8"));
    assert.equal(validateParityReport(parity, { laneSha }).verdict, "pass");
    const badParity = structuredClone(parity);
    badParity.counts.unclassified = 2;
    assert.throws(() => validateParityReport(badParity, { laneSha }), (err) => err instanceof FrontendEvidenceError && err.code === "PARITY_GATE_FAILED");

    const indexFile = path.join(fixtures.roots.android, "tmp", "app-evidence", "index.json");
    const index = JSON.parse(readFileSync(indexFile, "utf8"));
    const dir = path.dirname(indexFile);
    const summary = validateMobileEvidenceIndex({ index, platform: "android", dir, laneSha, runId: "222" });
    assert.equal(summary.counts.flows, EXPECTED_MOBILE_FLOWS.length);
    assert.equal(summary.counts.screenshots, EXPECTED_MOBILE_FLOWS.length);
    assert.equal(summary.counts.recordings, EXPECTED_MOBILE_FLOWS.length);
    assert.equal(summary.checkpointCatalog.ok, true);

    const tampered = structuredClone(index);
    tampered.checkpoints[0].sha256 = "0".repeat(64);
    assert.throws(
      () => validateMobileEvidenceIndex({ index: tampered, platform: "android", dir, laneSha, runId: "222" }),
      (err) => err instanceof FrontendEvidenceError && err.code === "MOBILE_EVIDENCE_FAILED" && err.message.includes("sha256 mismatch"),
    );
    const missingFlow = structuredClone(index);
    missingFlow.flows = missingFlow.flows.filter((f) => f !== "zhiyu");
    assert.throws(
      () => validateMobileEvidenceIndex({ index: missingFlow, platform: "android", dir, laneSha, runId: "222" }),
      (err) => err instanceof FrontendEvidenceError && err.code === "MOBILE_EVIDENCE_FAILED" && err.message.includes("missing flow zhiyu"),
    );
    const badRun = structuredClone(index);
    badRun.run.runId = "999";
    assert.throws(
      () => validateMobileEvidenceIndex({ index: badRun, platform: "android", dir, laneSha, runId: "222" }),
      (err) => err instanceof FrontendEvidenceError && err.code === "MOBILE_EVIDENCE_FAILED" && err.message.includes("run.runId"),
    );
    assert.ok(commitMatches(laneSha.slice(0, 12), laneSha));
    assert.ok(!commitMatches("e".repeat(40), laneSha));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("frontendCriteria derives the same story/scenario criteriaHash from the blueprint text", () => {
  const criteria = frontendCriteria(REPO);
  assert.equal(criteria.blueprint, FRONTEND_EVIDENCE_BLUEPRINT);
  assert.equal(criteria.storyId, "us-frontend-ci-evidence");
  assert.equal(criteria.scenarioId, "A1");
  const scenario = {
    id: "A1",
    given: "一次 push 到主干或公开快照",
    when: "GitHub Actions 完成 app-e2e / miniapp-ci / mobile-gates 与视口证据链",
  };
  // biome-ignore lint/suspicious/noThenProperty: blueprint acceptance criterion field is literally named then
  Object.defineProperty(scenario, "then", {
    value: "11/11 路由在浅色与深色下均零横向溢出、零过小控件、页面态全 ready，截图与录屏作为 artifact 落 docs/verification 且带 sourceCommit 与可复跑命令",
    enumerable: true,
    writable: true,
    configurable: true,
  });
  const expected = scenarioHash(scenario);
  assert.equal(criteria.criteriaHash, expected);
});

test("syncFrontendCiEvidence builds the docs package + verify bundle from fake GitHub artifacts", async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "frontend-sync-"));
  try {
    const repo = makeTempRepo();
    const fixtures = buildFixtures(tmp, { mgSha: repo.laneSha, aeSha: repo.laneSha });
    const ghCalls = [];
    const gh = makeFakeGh(fixtures, ghCalls);
    const outDir = path.join(tmp, "package");
    const bundleOut = path.join(tmp, "bundle");
    const res = await syncFrontendCiEvidence({
      workspace: repo.root,
      outDir,
      bundleOut,
      repo: FRONTEND_EVIDENCE_REPO,
      sourceCommit: repo.sourceCommit,
      runId: "333",
      generatedAt: "2026-01-01T06:00:00.000Z",
      gh,
    });
    assert.equal(res.ok, true);
    assert.equal(res.verdict, "pass");
    assert.equal(res.mobileGatesRunId, "111");
    assert.equal(res.appE2eRunId, "222");
    assert.equal(res.routes, EXPECTED_ROUTES.length);
    assert.equal(res.androidFlows, EXPECTED_MOBILE_FLOWS.length);
    assert.equal(res.iosFlows, EXPECTED_MOBILE_FLOWS.length);
    assert.equal(res.bundle.bundleId, "frontend-ci-evidence-333");
    assert.equal(res.bundle.verdict, "pass");
    assert.equal(res.bundle.scenarioCount, 2 + 2 * EXPECTED_MOBILE_FLOWS.length);
    assert.equal(res.bundle.artifactCount, 2 * EXPECTED_ROUTES.length + 2 * 2 * EXPECTED_MOBILE_FLOWS.length);

    const manifest = JSON.parse(readFileSync(path.join(outDir, "manifest.json"), "utf8"));
    assert.equal(manifest.schema, FRONTEND_CI_EVIDENCE_SCHEMA);
    assert.equal(manifest.verdict, "pass");
    assert.equal(manifest.sourceMainCommit, repo.sourceCommit);
    assert.equal(manifest.verification.criteriaHash, frontendCriteria(REPO).criteriaHash);
    assert.equal(manifest.runs.mobileGates.validity.mode, "reused");
    assert.equal(manifest.runs.appE2e.validity.mode, "reused");
    assert.deepEqual(manifest.runs.mobileGates.validity.matchedStalePaths, []);
    assert.equal(manifest.runs.mobileGates.schemes.light.summary.passed, EXPECTED_ROUTES.length);
    assert.equal(manifest.runs.mobileGates.schemes.dark.summary.passed, EXPECTED_ROUTES.length);
    assert.equal(manifest.runs.mobileGates.schemes.light.pages[0].screenshotSha256.length, 64);
    assert.equal(manifest.runs.appE2e.platforms.android.counts.screenshots, EXPECTED_MOBILE_FLOWS.length);
    assert.equal(manifest.runs.appE2e.platforms.ios.counts.recordings, EXPECTED_MOBILE_FLOWS.length);
    assert.equal(manifest.bundle.bundleId, "frontend-ci-evidence-333");
    assert.equal(manifest.bundle.artifactName, FRONTEND_BUNDLE_ARTIFACT);

    for (const rel of [
      "README.md",
      "tutorial.md",
      "customer-view.json",
      "manifest.json",
      `mobile-gates-111/ci-lane.json`,
      `mobile-gates-111/viewport-audit-light.json`,
      `mobile-gates-111/viewport-audit-dark.json`,
      `mobile-gates-111/parity-report.json`,
      `mobile-gates-111/parity-candidates.json`,
      `mobile-gates-111/artifact-files.json`,
      `app-e2e-222/android/index.json`,
      `app-e2e-222/android/store-listing.md`,
      `app-e2e-222/ios/index.json`,
      `app-e2e-222/ios/store-listing.md`,
    ]) {
      assert.ok(existsSync(path.join(outDir, rel)), `expected package file ${rel}`);
    }
    const tutorial = readFileSync(path.join(outDir, "tutorial.md"), "utf8");
    assert.ok(tutorial.includes(repo.sourceCommit));
    assert.ok(tutorial.includes("111"));
    assert.ok(tutorial.includes("222"));
    assert.ok(tutorial.includes("11/11"));
    assert.ok(!/TODO|TBD/.test(tutorial));
    const customer = JSON.parse(readFileSync(path.join(outDir, "customer-view.json"), "utf8"));
    assert.equal(customer.routes.length, EXPECTED_ROUTES.length);
    assert.equal(customer.runs.mobileGates.runId, "111");

    const bundle = JSON.parse(readFileSync(path.join(bundleOut, "bundle.json"), "utf8"));
    assert.equal(bundle.schema, "verify-evidence-bundle/1");
    assert.equal(bundle.bundleId, "frontend-ci-evidence-333");
    assert.equal(bundle.commit, repo.sourceCommit);
    assert.equal(bundle.ciRunId, "333");
    assert.equal(bundle.environment.kind, "ci");
    assert.equal(bundle.environment.ci.runId, "333");
    assert.equal(bundle.verdict, "pass");
    assert.ok(existsSync(path.join(bundleOut, "customer-view.html")));
    const bundleFiles = bundle.scenarios.flatMap((s) => s.artifacts);
    assert.equal(bundleFiles.length, res.bundle.artifactCount);
    for (const a of bundleFiles) {
      assert.equal(a.visibility, "customer");
      assert.equal(a.sha256.length, 64);
      assert.ok(existsSync(path.join(bundleOut, a.path)));
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("syncFrontendCiEvidence refuses stale lane evidence (network download never happens)", async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "frontend-sync-stale-"));
  try {
    const repo = makeTempRepo();
    // Introduce a change on a mobile-gates trigger path AFTER the lane ran.
    writeText(repo.root, "web/src/Changed.tsx", "export default 1;\n");
    runGit(repo.root, ["add", "."]);
    runGit(repo.root, ["commit", "-q", "-m", "web change"]);
    const newHead = runGit(repo.root, ["rev-parse", "HEAD"]);
    const fixtures = buildFixtures(tmp, { mgSha: repo.laneSha, aeSha: repo.laneSha });
    const gh = makeFakeGh(fixtures);
    await assert.rejects(
      () => syncFrontendCiEvidence({
        workspace: repo.root,
        outDir: path.join(tmp, "out"),
        repo: FRONTEND_EVIDENCE_REPO,
        sourceCommit: newHead,
        runId: "333",
        generatedAt: "2026-01-01T06:00:00.000Z",
        gh,
      }),
      (err) => err instanceof FrontendEvidenceError && err.code === "LANE_STALE",
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("ingestFrontendCiEvidence refreshes docs/index/sidecar and imports the bundle idempotently", async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "frontend-ingest-"));
  try {
    const repo = makeTempRepo();
    const fixtures = buildFixtures(tmp, { mgSha: repo.laneSha, aeSha: repo.laneSha });
    const sync = await syncFrontendCiEvidence({
      workspace: repo.root,
      outDir: path.join(tmp, "package"),
      bundleOut: path.join(tmp, "bundle"),
      repo: FRONTEND_EVIDENCE_REPO,
      sourceCommit: repo.sourceCommit,
      runId: "333",
      generatedAt: "2026-01-01T06:00:00.000Z",
      gh: makeFakeGh(fixtures),
    });
    assert.equal(sync.ok, true);

    const workspace = path.join(tmp, "tide-workspace");
    mkdirSync(path.join(workspace, "product-blueprints"), { recursive: true });
    cpSync(path.join(REPO, FRONTEND_EVIDENCE_BLUEPRINT), path.join(workspace, FRONTEND_EVIDENCE_BLUEPRINT));
    mkdirSync(path.join(workspace, "docs"), { recursive: true });
    writeText(workspace, "docs/keep.txt", "preserve\n");
    writeFileSync(path.join(workspace, FRONTEND_EVIDENCE_SIDECAR), JSON.stringify({
      schema: "blueprint-evidence/v1",
      product: "frontend-solution",
      evidence: [{ storyId: "us-frontend-ci-evidence", scenarioId: "A1", source: "tide-verification", iterationId: "keep-me", criteriaHash: "old" }],
    }, null, 2));

    const evidenceRun = {
      id: 333,
      name: "frontend-evidence",
      path: ".github/workflows/frontend-evidence.yml",
      status: "completed",
      conclusion: "success",
      head_sha: repo.sourceCommit,
      head_branch: "main",
      html_url: "https://github.com/FindDataTechnology/platform/actions/runs/333",
      event: "workflow_run",
      created_at: "2026-01-01T06:01:00Z",
      updated_at: "2026-01-01T06:03:00Z",
    };
    const ingestCalls = [];
    const ingestGh = (args) => {
      ingestCalls.push(args);
      const s = args.join(" ");
      if (args[0] === "run" && args[1] === "list") {
        return { ok: true, status: 0, stdout: JSON.stringify([{ databaseId: 333, headSha: repo.sourceCommit, headBranch: "main", status: "completed", conclusion: "success", url: evidenceRun.html_url, updatedAt: evidenceRun.updated_at, createdAt: evidenceRun.created_at, event: "workflow_run" }]), stderr: "" };
      }
      if (args[0] === "api" && args[1].endsWith("/actions/runs/333")) return { ok: true, status: 0, stdout: JSON.stringify(evidenceRun), stderr: "" };
      if (args[0] === "run" && args[1] === "download") {
        const dest = args[args.indexOf("-D") + 1];
        assert.equal(args[args.indexOf("-n") + 1], FRONTEND_EVIDENCE_ARTIFACT);
        copyDirContents(path.join(tmp, "package"), dest);
        return { ok: true, status: 0, stdout: "", stderr: "" };
      }
      return { ok: false, status: 1, stdout: "", stderr: `unexpected ingest gh call: ${s}` };
    };
    const importCalls = [];
    const importStub = async (args) => {
      importCalls.push(args);
      return {
        ok: true,
        bundleId: "frontend-ci-evidence-333",
        changeId: "frontend-ci-evidence",
        title: "前端 CI 验收证据",
        verdict: "pass",
        evidencePath: path.join(tmp, "facet-evidence", "frontend-ci-evidence-333"),
        gatePath: path.join(tmp, "gate"),
        artifact: { name: args.artifactName },
      };
    };

    const res = await ingestFrontendCiEvidence({
      workspace,
      repo: FRONTEND_EVIDENCE_REPO,
      evidenceRoot: path.join(tmp, "facet-evidence"),
      env: { GITHUB_TOKEN: "test-token" },
      gh: ingestGh,
      importBundle: importStub,
    });
    assert.equal(res.ok, true);
    assert.equal(res.ingested, true);
    assert.equal(res.runId, "333");
    assert.equal(res.bundle.bundleId, "frontend-ci-evidence-333");
    assert.equal(importCalls.length, 1);
    assert.equal(importCalls[0].artifactName, FRONTEND_BUNDLE_ARTIFACT);
    assert.equal(importCalls[0].changeId, "frontend-ci-evidence");
    assert.equal(importCalls[0].expectedCommit, repo.sourceCommit);
    assert.equal(importCalls[0].runId, "333");
    assert.equal(importCalls[0].token, "test-token");
    assert.equal(importCalls[0].replace, true);

    const docsDir = path.join(workspace, FRONTEND_EVIDENCE_DOCS_DIR);
    assert.ok(existsSync(path.join(docsDir, "manifest.json")));
    assert.ok(existsSync(path.join(docsDir, "tutorial.md")));
    assert.ok(existsSync(path.join(docsDir, "customer-view.json")));
    assert.ok(existsSync(path.join(docsDir, "mobile-gates-111", "viewport-audit-light.json")));
    assert.ok(existsSync(path.join(docsDir, "app-e2e-222", "ios", "index.json")));
    assert.equal(readFileSync(path.join(workspace, "docs/keep.txt"), "utf8"), "preserve\n");

    const index = readFrontendEvidenceIndex(workspace);
    assert.equal(index.schema, "frontend-ci-evidence-index/1");
    assert.equal(index.iterations.length, 1);
    assert.equal(index.iterations[0].runId, "333");
    assert.equal(index.iterations[0].sourceMainCommit, repo.sourceCommit);
    assert.equal(index.iterations[0].bundleId, "frontend-ci-evidence-333");
    assert.equal(index.iterations[0].criteriaHash, frontendCriteria(REPO).criteriaHash);
    assert.ok(existsSync(path.join(workspace, FRONTEND_EVIDENCE_INGEST_INDEX)));

    const sidecar = JSON.parse(readFileSync(path.join(workspace, FRONTEND_EVIDENCE_SIDECAR), "utf8"));
    const keep = sidecar.evidence.find((e) => e.iterationId === "keep-me");
    const fresh = sidecar.evidence.find((e) => e.source === "frontend-ci");
    assert.ok(keep, "unrelated sidecar evidence must be preserved");
    assert.ok(fresh);
    assert.equal(fresh.storyId, "us-frontend-ci-evidence");
    assert.equal(fresh.scenarioId, "A1");
    assert.equal(fresh.commit, repo.sourceCommit);
    assert.equal(fresh.ciRunId, "333");
    assert.equal(fresh.path, `${FRONTEND_EVIDENCE_DOCS_DIR}/manifest.json`);
    assert.equal(fresh.criteriaHash, frontendCriteria(REPO).criteriaHash);

    // Idempotent: second pass sees the new run already recorded and skips without network.
    const res2 = await ingestFrontendCiEvidence({
      workspace,
      repo: FRONTEND_EVIDENCE_REPO,
      evidenceRoot: path.join(tmp, "facet-evidence"),
      env: { GITHUB_TOKEN: "test-token" },
      gh: ingestGh,
      importBundle: importStub,
    });
    assert.equal(res2.ok, true);
    assert.equal(res2.skipped, true);
    assert.equal(res2.reason, "no-new-successful-run");
    assert.equal(importCalls.length, 1);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("ingestFrontendCiEvidence refuses a manifest whose criteriaHash no longer matches the blueprint", async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "frontend-ingest-stale-"));
  try {
    const workspace = path.join(tmp, "ws");
    mkdirSync(path.join(workspace, "product-blueprints"), { recursive: true });
    // Copy blueprint with modified A1 then text so criteriaHash differs.
    const blueprint = readFileSync(path.join(REPO, FRONTEND_EVIDENCE_BLUEPRINT), "utf8").replace(
      "11/11 路由在浅色与深色下均零横向溢出、零过小控件、页面态全 ready",
      "11/11 路由在浅色与深色下均零横向溢出、零过小控件、页面态全 ready（changed）",
    );
    writeText(workspace, FRONTEND_EVIDENCE_BLUEPRINT, blueprint);
    const commit = "f".repeat(40);
    const artifactRoot = path.join(tmp, "artifact");
    writeText(artifactRoot, "manifest.json", JSON.stringify({
      schema: FRONTEND_CI_EVIDENCE_SCHEMA,
      repository: FRONTEND_EVIDENCE_REPO,
      sourceMainCommit: commit,
      generatedAt: "2026-01-01T06:00:00.000Z",
      verdict: "pass",
      verification: {
        blueprint: FRONTEND_EVIDENCE_BLUEPRINT,
        storyId: "us-frontend-ci-evidence",
        scenarioId: "A1",
        criteriaHash: "0000000000000000",
      },
      runs: { mobileGates: {}, appE2e: {} },
      lightPages: [],
    }));
    const gh = (args) => {
      if (args[0] === "run" && args[1] === "list") {
        return { ok: true, status: 0, stdout: JSON.stringify([{ databaseId: 444, headSha: commit, headBranch: "main", status: "completed", conclusion: "success", url: "https://github.com/FindDataTechnology/platform/actions/runs/444", updatedAt: "2026-01-01T06:03:00Z" }]), stderr: "" };
      }
      if (args[0] === "api" && args[1].endsWith("/actions/runs/444")) {
        return { ok: true, status: 0, stdout: JSON.stringify({ id: 444, name: "frontend-evidence", path: ".github/workflows/frontend-evidence.yml", status: "completed", conclusion: "success", head_sha: commit, head_branch: "main", html_url: "https://github.com/FindDataTechnology/platform/actions/runs/444" }), stderr: "" };
      }
      if (args[0] === "run" && args[1] === "download") {
        const dest = args[args.indexOf("-D") + 1];
        copyDirContents(artifactRoot, dest);
        return { ok: true, status: 0, stdout: "", stderr: "" };
      }
      return { ok: false, status: 1, stdout: "", stderr: `unexpected gh: ${args.join(" ")}` };
    };
    await assert.rejects(
      () => ingestFrontendCiEvidence({ workspace, repo: FRONTEND_EVIDENCE_REPO, gh, env: {}, importBundle: async () => ({}) }),
      (err) => err?.code === "CRITERIA_HASH_STALE",
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("runFrontendEvidenceIngestCycle fast-forwards, commits evidence paths and pushes HEAD to the remote branch", async () => {
  const calls = [];
  const git = async (args) => {
    calls.push(args.join(" "));
    if (args[0] === "diff") return { ok: false, status: 1, stdout: "", stderr: "" };
    return { ok: true, status: 0, stdout: "", stderr: "" };
  };
  const ingest = async () => ({
    ok: true,
    ingested: true,
    runId: "999",
    verdict: "pass",
    bundle: { bundleId: "frontend-ci-evidence-999", verdict: "pass" },
    producedPaths: ["docs/verification/frontend-ci", "verification/frontend-ci/index.json", "product-blueprints/frontend-solution.evidence.json"],
  });
  const res = await runFrontendEvidenceIngestCycle({
    workspace: "/tmp/frontend-ci-cycle-test",
    remote: "origin",
    branch: "main",
    ingest,
    git,
    pushRetries: 2,
    pushRetryDelayMs: 1,
  });
  assert.equal(res.ok, true);
  assert.equal(res.committed, true);
  assert.equal(res.pushed, true);
  assert.equal(res.iterationId, "frontend-ci-999");
  assert.deepEqual(calls.slice(0, 6), [
    "fetch origin main",
    "merge --ff-only FETCH_HEAD",
    "rev-list --count FETCH_HEAD..HEAD",
    "add -- docs/verification/frontend-ci verification/frontend-ci/index.json product-blueprints/frontend-solution.evidence.json",
    "diff --cached --quiet -- docs/verification/frontend-ci verification/frontend-ci/index.json product-blueprints/frontend-solution.evidence.json",
    "commit -m chore(frontend-ci): ingest frontend CI evidence frontend-ci-999 -- docs/verification/frontend-ci verification/frontend-ci/index.json product-blueprints/frontend-solution.evidence.json",
  ]);
  assert.equal(calls.at(-1), "push --no-verify origin HEAD:refs/heads/main");
  assert.equal(calls.at(-2), "rev-parse --git-path hooks/pre-push");
});

test("runFrontendEvidenceIngestCycle replays and pushes a pending evidence commit after a failed push", async () => {
  const calls = [];
  const git = async (args) => {
    calls.push(args.join(" "));
    if (args[0] === "merge") return { ok: false, status: 1, stdout: "", stderr: "fatal: Not possible to fast-forward" };
    if (args[0] === "rev-list") return { ok: true, status: 0, stdout: "1\n", stderr: "" };
    return { ok: true, status: 0, stdout: "", stderr: "" };
  };
  const ingest = async () => ({ ok: true, ingested: false, skipped: true, reason: "no-new-successful-run", checked: 1 });
  const res = await runFrontendEvidenceIngestCycle({
    workspace: "/tmp/frontend-ci-pending-test",
    remote: "origin",
    branch: "main",
    ingest,
    git,
    pushRetries: 2,
    pushRetryDelayMs: 1,
  });
  assert.equal(res.ok, true);
  assert.equal(res.skipped, true);
  assert.equal(res.pushedPending, true);
  assert.deepEqual(calls, [
    "fetch origin main",
    "merge --ff-only FETCH_HEAD",
    "rebase FETCH_HEAD",
    "rev-list --count FETCH_HEAD..HEAD",
    "rev-parse --git-path hooks/pre-push",
    "push --no-verify origin HEAD:refs/heads/main",
  ]);
});

test("runFrontendEvidenceIngestCycle runs the repo pre-push hook before opening the push and bypasses the hook during push", async () => {
  const ws = mkdtempSync(path.join(os.tmpdir(), "frontend-ci-hook-"));
  try {
    mkdirSync(path.join(ws, ".githooks"), { recursive: true });
    const marker = path.join(ws, "hook-marker.txt");
    const hook = path.join(ws, ".githooks", "pre-push");
    writeFileSync(hook, `#!/bin/sh\nprintf '%s\\n%s\\n' "$1" "$2" > "$HOOK_MARKER"\ncat >> "$HOOK_MARKER"\nexit 0\n`);
    chmodSync(hook, 0o755);
    const calls = [];
    const git = async (args) => {
      calls.push(args.join(" "));
      if (args[0] === "merge") return { ok: false, status: 1, stdout: "", stderr: "not ff" };
      if (args[0] === "rev-list") return { ok: true, status: 0, stdout: "1\n", stderr: "" };
      if (args[0] === "rev-parse" && args[1] === "--git-path") return { ok: true, status: 0, stdout: ".githooks/pre-push\n", stderr: "" };
      if (args[0] === "rev-parse" && args[1] === "HEAD") return { ok: true, status: 0, stdout: "abc123\n", stderr: "" };
      if (args[0] === "rev-parse" && args[1] === "FETCH_HEAD") return { ok: true, status: 0, stdout: "def456\n", stderr: "" };
      if (args[0] === "symbolic-ref") return { ok: true, status: 0, stdout: "frontend-ci-evidence-ingest\n", stderr: "" };
      if (args[0] === "remote") return { ok: true, status: 0, stdout: "git@gitee.com:FindDataTechnology/example-private.git\n", stderr: "" };
      return { ok: true, status: 0, stdout: "", stderr: "" };
    };
    const res = await runFrontendEvidenceIngestCycle({
      workspace: ws,
      remote: "origin",
      branch: "main",
      env: { ...process.env, HOOK_MARKER: marker },
      ingest: async () => ({ ok: true, ingested: false, skipped: true, reason: "no-new-successful-run", checked: 1 }),
      git,
      pushRetries: 2,
      pushRetryDelayMs: 1,
    });
    assert.equal(res.ok, true);
    assert.equal(res.pushedPending, true);
    assert.match(readFileSync(marker, "utf8"), /^origin\ngit@gitee\.com:FindDataTechnology\/example-private\.git\nrefs\/heads\/frontend-ci-evidence-ingest abc123 refs\/heads\/main def456\n$/);
    assert.equal(calls.at(-1), "push --no-verify origin HEAD:refs/heads/main");
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test("runFrontendEvidenceIngestCycle stops without pushing when the repo pre-push hook fails", async () => {
  const ws = mkdtempSync(path.join(os.tmpdir(), "frontend-ci-hook-fail-"));
  try {
    mkdirSync(path.join(ws, ".githooks"), { recursive: true });
    const hook = path.join(ws, ".githooks", "pre-push");
    writeFileSync(hook, "#!/bin/sh\necho 'policy failure from hook' >&2\nexit 1\n");
    chmodSync(hook, 0o755);
    const calls = [];
    const git = async (args) => {
      calls.push(args.join(" "));
      if (args[0] === "merge") return { ok: false, status: 1, stdout: "", stderr: "not ff" };
      if (args[0] === "rev-list") return { ok: true, status: 0, stdout: "1\n", stderr: "" };
      if (args[0] === "rev-parse" && args[1] === "--git-path") return { ok: true, status: 0, stdout: ".githooks/pre-push\n", stderr: "" };
      if (args[0] === "rev-parse" && args[1] === "HEAD") return { ok: true, status: 0, stdout: "abc123\n", stderr: "" };
      if (args[0] === "rev-parse" && args[1] === "FETCH_HEAD") return { ok: true, status: 0, stdout: "def456\n", stderr: "" };
      if (args[0] === "symbolic-ref") return { ok: true, status: 0, stdout: "frontend-ci-evidence-ingest\n", stderr: "" };
      if (args[0] === "remote") return { ok: true, status: 0, stdout: "git@gitee.com:FindDataTechnology/example-private.git\n", stderr: "" };
      return { ok: true, status: 0, stdout: "", stderr: "" };
    };
    const res = await runFrontendEvidenceIngestCycle({
      workspace: ws,
      remote: "origin",
      branch: "main",
      ingest: async () => ({ ok: true, ingested: false, skipped: true, reason: "no-new-successful-run", checked: 1 }),
      git,
      pushRetries: 3,
      pushRetryDelayMs: 1,
    });
    assert.equal(res.ok, false);
    assert.equal(res.stage, "git-push-pending");
    assert.equal(res.pushed, false);
    assert.match(res.error, /pre-push hook failed/);
    assert.match(res.error, /policy failure from hook/);
    assert.equal(calls.some((call) => call.startsWith("push ")), false);
    assert.equal(calls.filter((call) => call === "rev-parse --git-path hooks/pre-push").length, 1);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});
