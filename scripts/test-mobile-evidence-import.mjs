import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  importMobileEvidenceFromDirectories,
  mobileCommitMatches,
  validateMobileEvidenceDirectory,
} from "../lib/mobile-evidence-import.js";
import { resolveRawEvidence } from "../lib/verify-evidence-map.js";
import { validateCatalog } from "../e2e/mobile-checkpoints.mjs";
import { evaluateVerifyEvidenceGate, verifyEvidenceProvenance } from "../lib/verify-evidence-bundle.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const COMMIT = "a".repeat(40);
const OTHER_COMMIT = "b".repeat(40);
const RUN_ID = "123456789";

function makeEvidenceRoot(platform, { omitRecordingFor = null, omitScreenshot = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `mobile-evidence-${platform}-`));
  const catalog = validateCatalog({ root: REPO }).catalog;
  for (const [flow, entry] of Object.entries(catalog.flows)) {
    const shotDir = path.join(root, flow, "run", "takeScreenshot");
    fs.mkdirSync(shotDir, { recursive: true });
    for (const cp of entry.checkpoints) {
      if (omitScreenshot && omitScreenshot.flow === flow && omitScreenshot.id === cp.id) continue;
      fs.writeFileSync(path.join(shotDir, `${cp.id}.png`), Buffer.from(`png:${platform}:${flow}:${cp.id}`));
    }
    if (omitRecordingFor !== flow) {
      const recDir = path.join(root, flow, "run", "startRecording");
      fs.mkdirSync(recDir, { recursive: true });
      fs.writeFileSync(path.join(recDir, `${flow}-walkthrough.mp4`), Buffer.from(`mp4:${platform}:${flow}`));
    }
  }
  const res = spawnSync(process.execPath, [path.join(REPO, "e2e/mobile-evidence-index.mjs"), root, platform], {
    cwd: REPO,
    encoding: "utf8",
    env: {
      ...process.env,
      GITHUB_REPOSITORY: "FindDataTechnology/platform",
      GITHUB_RUN_ID: RUN_ID,
      GITHUB_RUN_ATTEMPT: "1",
      GITHUB_WORKFLOW: "app-e2e",
      GITHUB_EVENT_NAME: "workflow_dispatch",
      GITHUB_REF: "refs/heads/main",
      GITHUB_SHA: COMMIT,
      GITHUB_JOB: "e2e",
    },
  });
  assert.equal(res.status, 0, res.stderr);
  return { root, indexPath: path.join(root, "index.json") };
}

function makeWorkspace() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "mobile-import-workspace-"));
}

test("local directory import maps single-platform screenshots + recordings via managed mapping", () => {
  const evidence = makeEvidenceRoot("android");
  const workspace = makeWorkspace();
  try {
    const catalog = validateCatalog({ root: REPO }).catalog;
    const result = importMobileEvidenceFromDirectories({
      directories: [{ platform: "android", dir: evidence.root }],
      changeId: "mobile-evidence-fixture",
      workspace,
      expectedCommit: COMMIT,
      catalog,
      runId: RUN_ID,
      repository: "FindDataTechnology/platform",
    });
    assert.equal(result.ok, true);
    assert.equal(result.verdict, "pass");
    assert.equal(result.storyMapping.android, "us-mcd-android-cloud");
    assert.equal(result.ciRunId, RUN_ID);
    assert.equal(result.scenarios, 8);
    assert.equal(result.artifacts, 37);
    assert.equal(result.artifactCounts.screenshot, 29);
    assert.equal(result.artifactCounts.video, 8);
    assert.deepEqual(result.recordingMissing, []);

    const mapPath = path.join(workspace, "openspec/changes/mobile-evidence-fixture/notes/verify-evidence-map.json");
    assert.ok(fs.existsSync(mapPath));
    const mapping = JSON.parse(fs.readFileSync(mapPath, "utf8"));
    assert.equal(mapping.schema, "verify-evidence-map/1");
    assert.equal(mapping.verdict, "pass");
    assert.equal(mapping.scenarios.length, 8);
    assert.equal(mapping.scenarios.find((s) => s.id === "android-pairing").artifacts.length, 4);
    assert.ok(mapping.scenarios.every((s) => s.evidenceMode === "mixed" && s.note.length > 0));
    assert.ok(mapping.scenarios.every((s) => Array.isArray(s.acceptance) && s.acceptance.length === 1 && s.acceptance[0] === "us-mcd-android-cloud.A1"));

    const gateDir = path.join(workspace, "openspec/changes/mobile-evidence-fixture/notes/verify-evidence");
    const bundle = JSON.parse(fs.readFileSync(path.join(gateDir, "bundle.json"), "utf8"));
    assert.equal(bundle.storyId, "us-mcd-android-cloud");
    assert.equal(bundle.ciRunId, RUN_ID);
    assert.equal(bundle.environment.kind, "ci");
    assert.equal(bundle.environment.ci.runId, RUN_ID);
    assert.equal(bundle.environment.ci.repository, "FindDataTechnology/platform");
    assert.equal(bundle.verdict, "pass");
    assert.equal(bundle.scenarios.length, 8);
    assert.equal(bundle.scenarios.reduce((n, s) => n + s.artifacts.length, 0), 37);
    assert.ok(bundle.scenarios.every((s) => s.result === "pass"));
    assert.ok(bundle.scenarios.every((s) => s.artifacts.every((a) => a.kind === "screenshot" || a.kind === "video")));
    assert.ok(bundle.scenarios.every((s) => s.acceptance?.[0] === "us-mcd-android-cloud.A1"));

    // The imported CI bundle must now turn CI screenshots/recordings into story
    // acceptance evidence through the explicit catalog mapping.
    const gate = evaluateVerifyEvidenceGate({
      workspace,
      changeId: "mobile-evidence-fixture",
      headSha: COMMIT,
      changedFiles: [],
    });
    assert.equal(gate.ok, true, gate.detail);
    assert.deepEqual(gate.storyEvidence.map((e) => `${e.storyId}.${e.scenarioId}`), ["us-mcd-android-cloud.A1"]);
    assert.ok(gate.storyEvidence.every((e) => e.path === "openspec/changes/mobile-evidence-fixture/notes/verify-evidence/bundle.json"));

    const receipt = JSON.parse(fs.readFileSync(path.join(gateDir, "import-receipt.json"), "utf8"));
    assert.equal(receipt.schema, "tide-evidence-map-receipt/1");
    const provenance = verifyEvidenceProvenance({ bundle, bundleDir: gateDir });
    assert.equal(provenance.ok, true, provenance.errors.join("\n"));
    assert.equal(provenance.kind, "mapped-from-raw");

    const rawInfo = resolveRawEvidence(result.rawDir);
    assert.equal(rawInfo.receipt.files.length, 37);
    assert.equal(rawInfo.receipt.commit, COMMIT);
    assert.ok(fs.existsSync(path.join(gateDir, "mapping-resolution.json")));
    assert.ok(fs.existsSync(path.join(gateDir, "raw-import-receipt.json")));
  } finally {
    fs.rmSync(evidence.root, { recursive: true, force: true });
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test("combined Android + iOS import produces one bundle with platform-prefixed scenarios", () => {
  const android = makeEvidenceRoot("android");
  const ios = makeEvidenceRoot("ios");
  const workspace = makeWorkspace();
  try {
    const catalog = validateCatalog({ root: REPO }).catalog;
    const result = importMobileEvidenceFromDirectories({
      directories: [
        { platform: "android", dir: android.root },
        { platform: "ios", dir: ios.root },
      ],
      changeId: "mobile-both-fixture",
      workspace,
      expectedCommit: COMMIT,
      catalog,
      runId: RUN_ID,
      repository: "FindDataTechnology/platform",
    });
    assert.equal(result.verdict, "pass");
    assert.equal(result.scenarios, 16);
    assert.equal(result.artifacts, 74);
    assert.deepEqual(result.storyMapping, {
      android: "us-mcd-android-cloud",
      ios: "us-mcd-ios-sim-evidence",
    });
    const mapPath = path.join(workspace, "openspec/changes/mobile-both-fixture/notes/verify-evidence-map.json");
    const mapping = JSON.parse(fs.readFileSync(mapPath, "utf8"));
    assert.deepEqual(mapping.storyMapping, {
      android: "us-mcd-android-cloud",
      ios: "us-mcd-ios-sim-evidence",
    });
    const gateDir = path.join(workspace, "openspec/changes/mobile-both-fixture/notes/verify-evidence");
    const bundle = JSON.parse(fs.readFileSync(path.join(gateDir, "bundle.json"), "utf8"));
    assert.equal(bundle.storyId, undefined);
    assert.equal(bundle.scenarios.length, 16);
    assert.ok(bundle.scenarios.some((s) => s.id === "android-charts"));
    assert.ok(bundle.scenarios.some((s) => s.id === "ios-charts"));
    assert.equal(verifyEvidenceProvenance({ bundle, bundleDir: gateDir }).ok, true);
    assert.deepEqual(
      [...new Set(bundle.scenarios.map((s) => s.acceptance?.[0]).filter(Boolean))].sort(),
      ["us-mcd-android-cloud.A1", "us-mcd-ios-sim-evidence.A1"],
    );
    const gate = evaluateVerifyEvidenceGate({ workspace, changeId: "mobile-both-fixture", headSha: COMMIT, changedFiles: [] });
    assert.equal(gate.ok, true, gate.detail);
    assert.deepEqual(gate.storyEvidence.map((e) => `${e.storyId}.${e.scenarioId}`).sort(), [
      "us-mcd-android-cloud.A1",
      "us-mcd-ios-sim-evidence.A1",
    ]);
  } finally {
    fs.rmSync(android.root, { recursive: true, force: true });
    fs.rmSync(ios.root, { recursive: true, force: true });
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test("missing walkthrough recording imports honestly as blocked with the gap named", () => {
  const evidence = makeEvidenceRoot("android", { omitRecordingFor: "pairing" });
  const workspace = makeWorkspace();
  try {
    const catalog = validateCatalog({ root: REPO }).catalog;
    const validated = validateMobileEvidenceDirectory({ dir: evidence.root, platform: "android", expectedCommit: COMMIT });
    assert.equal(validated.recordings.length, 7);
    const result = importMobileEvidenceFromDirectories({
      directories: [{ platform: "android", dir: evidence.root }],
      changeId: "mobile-missing-recording",
      workspace,
      expectedCommit: COMMIT,
      catalog,
      runId: RUN_ID,
    });
    assert.equal(result.verdict, "blocked");
    assert.deepEqual(result.recordingMissing, ["android/pairing"]);
    const gateDir = path.join(workspace, "openspec/changes/mobile-missing-recording/notes/verify-evidence");
    const bundle = JSON.parse(fs.readFileSync(path.join(gateDir, "bundle.json"), "utf8"));
    assert.equal(bundle.verdict, "blocked");
    assert.equal(bundle.scenarios.find((s) => s.id === "android-pairing").result, "blocked");
    assert.match(bundle.scenarios.find((s) => s.id === "android-pairing").actual, /缺 walkthrough 录屏/);
    assert.equal(verifyEvidenceProvenance({ bundle, bundleDir: gateDir }).ok, true);
  } finally {
    fs.rmSync(evidence.root, { recursive: true, force: true });
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test("tampered artifact bytes and mismatched commits are refused before import", () => {
  const evidence = makeEvidenceRoot("android");
  const workspace = makeWorkspace();
  try {
    const catalog = validateCatalog({ root: REPO }).catalog;
    assert.equal(
      mobileCommitMatches(COMMIT, OTHER_COMMIT),
      false,
    );
    assert.throws(
      () => importMobileEvidenceFromDirectories({
        directories: [{ platform: "android", dir: evidence.root }],
        changeId: "mobile-commit-mismatch",
        workspace,
        expectedCommit: OTHER_COMMIT,
        catalog,
        runId: RUN_ID,
      }),
      (err) => err.code === "INDEX_COMMIT_MISMATCH",
    );
    const png = path.join(evidence.root, "pairing/run/takeScreenshot/pairing-01-chat-home.png");
    const original = fs.readFileSync(png);
    fs.writeFileSync(png, Buffer.concat([original, Buffer.from("x")]));
    assert.throws(
      () => importMobileEvidenceFromDirectories({
        directories: [{ platform: "android", dir: evidence.root }],
        changeId: "mobile-tampered",
        workspace,
        expectedCommit: COMMIT,
        catalog,
        runId: RUN_ID,
      }),
      (err) => err.code === "ARTIFACT_SHA_MISMATCH" || err.code === "ARTIFACT_BYTES_MISMATCH",
    );
    assert.equal(fs.existsSync(path.join(workspace, "openspec/changes/mobile-tampered")), false);
  } finally {
    fs.rmSync(evidence.root, { recursive: true, force: true });
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test("CLI --dir mode is directly runnable and writes canonical outputs", () => {
  const evidence = makeEvidenceRoot("ios");
  const workspace = makeWorkspace();
  try {
    const res = spawnSync(
      process.execPath,
      [
        path.join(REPO, "scripts/tide-import-mobile-evidence.mjs"),
        "--dir", evidence.root,
        "--platform", "ios",
        "--change", "mobile-cli-fixture",
        "--workspace", workspace,
        "--expected-commit", COMMIT,
        "--run-id", RUN_ID,
      ],
      { cwd: REPO, encoding: "utf8" },
    );
    assert.equal(res.status, 0, res.stdout + res.stderr);
    const out = JSON.parse(res.stdout);
    assert.equal(out.ok, true);
    assert.equal(out.verdict, "pass");
    assert.equal(out.storyMapping.ios, "us-mcd-ios-sim-evidence");
    assert.equal(out.scenarios, 8);
    assert.equal(out.artifacts, 37);
    assert.ok(fs.existsSync(path.join(workspace, "openspec/changes/mobile-cli-fixture/notes/verify-evidence/bundle.json")));
  } finally {
    fs.rmSync(evidence.root, { recursive: true, force: true });
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

import JSZip from "jszip";
import { importGithubMobileEvidence } from "../lib/mobile-evidence-import.js";

function zipDirectory(root) {
  const zip = new JSZip();
  const walk = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(abs, rel);
      else zip.file(`evidence/${rel}`, fs.readFileSync(abs));
    }
  };
  walk(root, "");
  return zip.generateAsync({ type: "nodebuffer" });
}

test("GitHub run mode downloads both artifacts with provenance and refuses failed runs", async () => {
  const android = makeEvidenceRoot("android");
  const ios = makeEvidenceRoot("ios");
  const workspace = makeWorkspace();
  try {
    const catalog = validateCatalog({ root: REPO }).catalog;
    const zips = {
      "android-e2e-evidence": await zipDirectory(android.root),
      "ios-e2e-evidence": await zipDirectory(ios.root),
    };
    const requests = [];
    const fetchImpl = async (url, init) => {
      requests.push({ url, auth: init?.headers?.Authorization ?? init?.headers?.authorization ?? null });
      if (url.endsWith("/actions/runs/123456789")) {
        return new Response(JSON.stringify({
          id: 123456789,
          status: "completed",
          conclusion: "success",
          head_sha: COMMIT,
          head_branch: "main",
          html_url: "https://github.com/FindDataTechnology/platform/actions/runs/123456789",
          name: "app-e2e",
          path: ".github/workflows/app-e2e.yml",
          event: "push",
          created_at: "2026-12-29T01:00:00Z",
          updated_at: "2026-12-29T01:20:00Z",
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url.includes("/artifacts?per_page=100&page=1")) {
        return new Response(JSON.stringify({
          total_count: 2,
          artifacts: [
            { id: 111, name: "android-e2e-evidence", size_in_bytes: zips["android-e2e-evidence"].length, expired: false, archive_download_url: "https://api.github.test/repos/FindDataTechnology/platform/actions/artifacts/111/zip" },
            { id: 112, name: "ios-e2e-evidence", size_in_bytes: zips["ios-e2e-evidence"].length, expired: false, archive_download_url: "https://api.github.test/repos/FindDataTechnology/platform/actions/artifacts/112/zip" },
          ],
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url.endsWith("/actions/artifacts/111/zip")) return new Response(zips["android-e2e-evidence"], { status: 200 });
      if (url.endsWith("/actions/artifacts/112/zip")) return new Response(zips["ios-e2e-evidence"], { status: 200 });
      return new Response("not found", { status: 404 });
    };
    const result = await importGithubMobileEvidence({
      repo: "FindDataTechnology/platform",
      runId: "123456789",
      changeId: "mobile-github-fixture",
      workspace,
      platforms: ["android", "ios"],
      expectedCommit: COMMIT,
      catalog,
      token: "test-token",
      fetchImpl,
      apiBase: "https://api.github.test",
    });
    assert.equal(result.verdict, "pass");
    assert.equal(result.scenarios, 16);
    assert.equal(result.artifacts, 74);
    assert.equal(result.run.conclusion, "success");
    assert.equal(result.artifactsSource.length, 2);
    assert.ok(requests.every((r) => r.auth === "Bearer test-token"), "every GitHub request carries the token");
    const gateDir = path.join(workspace, "openspec/changes/mobile-github-fixture/notes/verify-evidence");
    const receipt = JSON.parse(fs.readFileSync(path.join(gateDir, "import-receipt.json"), "utf8"));
    assert.equal(receipt.schema, "tide-evidence-map-receipt/1");
    assert.equal(receipt.source.repository, "FindDataTechnology/platform");
    assert.equal(receipt.source.runId, "123456789");
    const bundle = JSON.parse(fs.readFileSync(path.join(gateDir, "bundle.json"), "utf8"));
    assert.equal(bundle.ciRunId, "123456789");
    assert.equal(bundle.environment.ci.provider, "github");
    assert.equal(verifyEvidenceProvenance({ bundle, bundleDir: gateDir }).ok, true);

    const failedFetch = async (url) => {
      if (url.endsWith("/actions/runs/123456790")) {
        return new Response(JSON.stringify({
          id: 123456790,
          status: "completed",
          conclusion: "failure",
          head_sha: COMMIT,
          name: "app-e2e",
          path: ".github/workflows/app-e2e.yml",
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response("not found", { status: 404 });
    };
    await assert.rejects(
      () => importGithubMobileEvidence({
        repo: "FindDataTechnology/platform",
        runId: "123456790",
        changeId: "mobile-github-failed",
        workspace,
        expectedCommit: COMMIT,
        catalog,
        token: "test-token",
        fetchImpl: failedFetch,
        apiBase: "https://api.github.test",
      }),
      (err) => err.code === "RUN_NOT_SUCCESS",
    );
    assert.equal(fs.existsSync(path.join(workspace, "openspec/changes/mobile-github-failed")), false);
  } finally {
    fs.rmSync(android.root, { recursive: true, force: true });
    fs.rmSync(ios.root, { recursive: true, force: true });
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});
