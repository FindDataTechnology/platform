// Tests for scripts/tide-build-ci-evidence.mjs (CI spec enrichment + build).
// Run: node --test lib/tide-build-ci-evidence.test.mjs

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const SCRIPT = path.join(REPO_ROOT, "scripts", "tide-build-ci-evidence.mjs");
const tmpDirs = [];
process.on("exit", () => {
  for (const dir of tmpDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
});
function mkTmp(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}
function writeFixtureSpec() {
  const dir = mkTmp("tide-ci-spec-");
  fs.writeFileSync(path.join(dir, "shot.png"), Buffer.from("fake-png-bytes"));
  const spec = {
    schema: "verify-evidence-bundle-spec/1",
    bundleId: "template-bundle",
    changeId: "template-change",
    title: "CI built bundle",
    commit: "0000000",
    branch: null,
    ciRunId: null,
    environment: { name: "github-actions", kind: "local", platform: "placeholder" },
    executedAt: "2026-01-01T00:00:00Z",
    verifier: "placeholder",
    verdict: "pass",
    summary: "CI E2E passed.",
    scenarios: [
      {
        id: "ui",
        title: "UI",
        result: "pass",
        evidenceMode: "real",
        steps: ["open"],
        expected: "visible",
        actual: "visible",
        artifacts: [
          { id: "shot-01", kind: "screenshot", src: "shot.png", file: "shots/01.png", caption: "screen", visibility: "customer" },
        ],
      },
    ],
    customerView: { visible: true, title: "UI", summary: "works", highlights: ["screen"], scenarioIds: ["ui"] },
    repro: { commands: ["node e2e.mjs"] },
  };
  const specPath = path.join(dir, "spec.json");
  fs.writeFileSync(specPath, `${JSON.stringify(spec, null, 2)}\n`);
  return { dir, specPath };
}

test("enriches CI provenance from git HEAD and env, ignoring GITHUB_SHA merge commit", () => {
  const { specPath } = writeFixtureSpec();
  const outDir = path.join(mkTmp("tide-ci-out-"), "bundle");
  const head = execFileSync("git", ["-C", REPO_ROOT, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const env = {
    ...process.env,
    GITHUB_SHA: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
    GITHUB_RUN_ID: "987654",
    GITHUB_REPOSITORY: "FindDataTechnology/platform",
    GITHUB_WORKFLOW: "e2e-evidence",
    GITHUB_SERVER_URL: "https://github.com",
    GITHUB_EVENT_NAME: "pull_request",
    GITHUB_HEAD_REF: "feature/ci-evidence",
    EVIDENCE_ARTIFACT_NAME: "verify-evidence-bundle-template-change",
    RUNNER_OS: "Linux",
  };
  const proc = spawnSync(
    process.execPath,
    [
      SCRIPT,
      "--spec",
      specPath,
      "--out",
      outDir,
      "--change",
      "template-change",
      "--task-id",
      "template-change--verify",
      "--bundle-id",
      "template-change-ci",
      "--run-id",
      "987654",
    ],
    { env, encoding: "utf8", timeout: 30000 },
  );
  assert.equal(proc.status, 0, `stdout=${proc.stdout}\nstderr=${proc.stderr}`);
  const summary = JSON.parse(proc.stdout);
  assert.equal(summary.ok, true);
  assert.equal(summary.commit, head);
  const bundle = JSON.parse(fs.readFileSync(path.join(outDir, "bundle.json"), "utf8"));
  assert.equal(bundle.commit, head);
  assert.equal(bundle.ciRunId, "987654");
  assert.equal(bundle.branch, "feature/ci-evidence");
  assert.equal(bundle.taskId, "template-change--verify");
  assert.equal(bundle.environment.kind, "ci");
  assert.equal(bundle.environment.ci.provider, "github");
  assert.equal(bundle.environment.ci.runId, "987654");
  assert.equal(bundle.environment.ci.artifactName, "verify-evidence-bundle-template-change");
  assert.equal(
    bundle.environment.ci.runUrl,
    "https://github.com/FindDataTechnology/platform/actions/runs/987654",
  );
  assert.equal(bundle.environment.ci.headSha, "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef");
  assert.equal(bundle.environment.ci.testedSha, head);
  assert.ok(fs.existsSync(path.join(outDir, "customer-view.html")));
});

test("refuses a missing artifact source and missing run id with structured JSON errors", () => {
  const { dir, specPath } = writeFixtureSpec();
  fs.rmSync(path.join(dir, "shot.png"));
  const proc = spawnSync(
    process.execPath,
    [SCRIPT, "--spec", specPath, "--out", path.join(dir, "out"), "--commit", "a".repeat(40), "--run-id", "1"],
    { env: { ...process.env }, encoding: "utf8", timeout: 30000 },
  );
  assert.notEqual(proc.status, 0);
  const out = JSON.parse(proc.stdout);
  assert.equal(out.ok, false);
  assert.equal(out.error.code, "EVIDENCE_ARTIFACT_MISSING");
});