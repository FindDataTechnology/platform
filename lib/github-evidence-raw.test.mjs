// Raw GitHub Actions evidence → Tide-side verify mapping tests.
// Run: node --test lib/github-evidence-raw.test.mjs

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";

import {
  EvidenceImportError,
  GITHUB_RAW_EVIDENCE_RECEIPT_SCHEMA,
  importGithubRawEvidence,
  selectGithubRawArtifact,
} from "./github-evidence-import.js";
import { mapRawEvidenceToBundle, VERIFY_EVIDENCE_MAP_RECEIPT_SCHEMA } from "./verify-evidence-map.js";
import { evaluateVerifyEvidenceGate } from "./verify-evidence-bundle.js";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const IMPORT_CLI = path.join(REPO_ROOT, "scripts", "tide-import-raw-evidence.mjs");
const MAP_CLI = path.join(REPO_ROOT, "scripts", "tide-map-evidence.mjs");
const COMMIT = "a".repeat(40);
const OTHER_COMMIT = "b".repeat(40);
const RUN_ID = "12345";
const RAW_ARTIFACT = "ci-evidence-raw";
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

function rawZip(files = null) {
  const zip = new JSZip();
  const entries = files ?? {
    "e2e-artifacts/shot.png": Buffer.from("fake-raw-png-bytes"),
    "report.json": Buffer.from(JSON.stringify({ ok: true, tests: 3 })),
  };
  for (const [name, buf] of Object.entries(entries)) zip.file(name, buf);
  return zip.generateAsync({ type: "nodebuffer" });
}

function baseRun(overrides = {}) {
  return {
    id: Number(RUN_ID),
    status: "completed",
    conclusion: "success",
    head_sha: COMMIT,
    head_branch: "feature/raw-evidence",
    html_url: "https://github.com/o/r/actions/runs/12345",
    name: "E2E Raw Evidence",
    path: ".github/workflows/e2e-raw-evidence.yml",
    event: "push",
    pull_requests: [],
    run_started_at: "2026-12-26T09:00:00Z",
    updated_at: "2026-12-26T09:02:00Z",
    ...overrides,
  };
}

function baseArtifact(overrides = {}) {
  return {
    id: 456,
    name: RAW_ARTIFACT,
    expired: false,
    size_in_bytes: 2048,
    archive_download_url: null,
    expires_at: "2027-01-25T08:00:00Z",
    ...overrides,
  };
}

function fakeFetchHandler({ run = baseRun(), artifacts = [], zipBuffer = null } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(String(url));
    calls.push({ pathname: u.pathname, headers: init.headers ?? {} });
    if (u.pathname === "/repos/o/r/actions/runs/12345") {
      return new Response(JSON.stringify(run), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.pathname === "/repos/o/r/actions/runs/12345/artifacts") {
      return new Response(JSON.stringify({ total_count: artifacts.length, artifacts }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (u.pathname === "/repos/o/r/actions/artifacts/456/zip") {
      return new Response(zipBuffer, { status: 200, headers: { "content-type": "application/zip" } });
    }
    return new Response("not found", { status: 404 });
  };
  return { fetchImpl, calls };
}

async function callRawImport({
  workspace = mkTmp("tide-raw-ws-"),
  changeId = "test-change",
  zipBuffer = null,
  run = baseRun(),
  artifacts = null,
  artifactName = undefined,
  expectedCommit = COMMIT,
  replace = false,
  workflowAllowlist = null,
} = {}) {
  const zip = zipBuffer ?? (await rawZip());
  const list = artifacts ?? [baseArtifact({ size_in_bytes: zip.length })];
  const { fetchImpl } = fakeFetchHandler({ run, artifacts: list, zipBuffer: zip });
  const result = await importGithubRawEvidence({
    repo: "o/r",
    runId: RUN_ID,
    artifactName,
    changeId,
    workspace,
    expectedCommit,
    replace,
    token: "test-token",
    fetchImpl,
    apiBase: "https://api.github.test",
    workflowAllowlist,
    now: () => new Date("2026-12-26T10:00:00Z"),
  });
  return { result, workspace, zip };
}

async function expectImportError(fn, code) {
  await assert.rejects(fn, (err) => {
    assert.ok(err instanceof EvidenceImportError, `expected EvidenceImportError, got ${err}`);
    assert.equal(err.code, code, `expected ${code}, got ${err.code}: ${err.message}`);
    return true;
  });
}

function writeMap(overrides = {}) {
  const dir = mkTmp("tide-raw-map-");
  const map = {
    schema: "verify-evidence-bundle-spec/1",
    bundleId: "test-change-ci",
    changeId: "test-change",
    title: "Mapped raw CI evidence",
    commit: "0000000000000000000000000000000000000000",
    environment: { name: "GitHub Actions ubuntu-latest", kind: "local", platform: "ubuntu-latest / raw smoke" },
    verifier: "tide-verifier-review",
    verdict: "pass",
    summary: "Raw CI materials mapped on the Tide side.",
    scenarios: [
      {
        id: "ui-flow",
        title: "UI flow",
        result: "pass",
        evidenceMode: "mock",
        note: "Synthetic raw screenshot; tests the raw→verify mapping pipeline.",
        steps: ["run E2E", "upload raw artifact"],
        expected: "raw materials exist",
        actual: "raw materials mapped",
        artifacts: [
          {
            id: "shot-01",
            kind: "screenshot",
            src: "e2e-artifacts/shot.png",
            file: "shots/shot.png",
            caption: "raw screenshot",
            visibility: "customer",
          },
          {
            id: "log-01",
            kind: "log",
            src: "report.json",
            file: "traces/report.json",
            caption: "report",
            visibility: "internal",
          },
        ],
      },
    ],
    customerView: {
      visible: true,
      title: "Mapped CI evidence",
      summary: "Mapping works",
      highlights: ["raw screenshot"],
      scenarioIds: ["ui-flow"],
    },
    repro: { commands: ["gh workflow run e2e-raw-evidence.yml"] },
    ...overrides,
  };
  const mapPath = path.join(dir, "verify-evidence-map.json");
  fs.writeFileSync(mapPath, `${JSON.stringify(map, null, 2)}\n`);
  return { mapPath, map };
}

test("selectGithubRawArtifact defaults to raw names and refuses ambiguous/missing", () => {
  const picked = selectGithubRawArtifact([baseArtifact()], { changeId: "test-change" });
  assert.equal(picked.name, RAW_ARTIFACT);
  const specific = selectGithubRawArtifact(
    [baseArtifact({ id: 1, name: RAW_ARTIFACT }), baseArtifact({ id: 2, name: `${RAW_ARTIFACT}-test-change` })],
    { changeId: "test-change" },
  );
  assert.equal(String(specific.id), "2");
  assert.throws(
    () => selectGithubRawArtifact([baseArtifact({ name: "verify-evidence-bundle-test-change" })], { changeId: "test-change" }),
    (e) => e.code === "ARTIFACT_NOT_FOUND",
  );
  assert.throws(
    () => selectGithubRawArtifact([baseArtifact({ id: 1, expired: true })], { changeId: "test-change" }),
    (e) => e.code === "ARTIFACT_EXPIRED",
  );
});

test("raw import accepts a plain E2E artifact with no bundle.json, stores inventory receipt and is idempotent", async () => {
  const workspace = mkTmp("tide-raw-ws-");
  const { result } = await callRawImport({ workspace });
  assert.equal(result.ok, true);
  assert.equal(result.mode, "raw");
  assert.equal(result.changeId, "test-change");
  assert.equal(result.commit, COMMIT);
  assert.equal(result.ciRunId, RUN_ID);
  assert.equal(result.fileCount, 2);
  assert.equal(result.reused, false);
  assert.ok(result.rawDir.startsWith(path.join(workspace, ".tide", "evidence-raw", "test-change")));
  assert.ok(fs.existsSync(path.join(result.rawRoot, "e2e-artifacts", "shot.png")));
  assert.ok(fs.existsSync(path.join(result.rawRoot, "report.json")));
  assert.equal(fs.existsSync(path.join(result.rawDir, "bundle.json")), false);
  assert.equal(fs.existsSync(path.join(workspace, "openspec")), false, "raw import must not write the gate path");
  const receipt = JSON.parse(fs.readFileSync(result.receiptPath, "utf8"));
  assert.equal(receipt.schema, GITHUB_RAW_EVIDENCE_RECEIPT_SCHEMA);
  assert.equal(receipt.rawRoot, "files");
  assert.equal(receipt.commit, COMMIT);
  assert.equal(receipt.source.repository, "o/r");
  assert.equal(receipt.source.runId, RUN_ID);
  assert.equal(receipt.source.workflowName, "E2E Raw Evidence");
  assert.equal(receipt.source.runUpdatedAt, "2026-12-26T09:02:00Z");
  assert.equal(receipt.files.length, 2);
  assert.ok(receipt.files.every((f) => /^[0-9a-f]{64}$/.test(f.sha256)));

  const again = await callRawImport({ workspace });
  assert.equal(again.result.reused, true);

  const conflictZip = await rawZip({ "other.txt": Buffer.from("different") });
  await expectImportError(() => callRawImport({ workspace, zipBuffer: conflictZip }), "EVIDENCE_DEST_CONFLICT");
  const replaced = await callRawImport({ workspace, zipBuffer: conflictZip, replace: true });
  assert.equal(replaced.result.fileCount, 1);
});

test("raw import refuses failed runs, wrong commits, missing raw artifacts and disallowed workflows", async () => {
  await expectImportError(() => callRawImport({ run: baseRun({ conclusion: "failure" }) }), "RUN_NOT_SUCCESS");
  await expectImportError(() => callRawImport({ run: baseRun({ head_sha: OTHER_COMMIT }), expectedCommit: COMMIT }), "COMMIT_MISMATCH");
  await expectImportError(
    () => callRawImport({ artifacts: [baseArtifact({ name: "verify-evidence-bundle-test-change" })], expectedCommit: COMMIT }),
    "ARTIFACT_NOT_FOUND",
  );
  await expectImportError(
    () => callRawImport({ artifacts: [baseArtifact({ expired: true })] }),
    "ARTIFACT_EXPIRED",
  );
  await expectImportError(() => callRawImport({ workflowAllowlist: ["another.yml"] }), "WORKFLOW_NOT_ALLOWED");
  await expectImportError(() => callRawImport({ workspace: mkTmp("tide-raw-ws-"), changeId: "../bad" }), "INVALID_CHANGE_ID");
});

test("mapper builds verify-evidence-bundle from raw files, pins CI provenance from receipt, and passes the gate", async () => {
  const workspace = mkTmp("tide-raw-ws-");
  const evidenceRoot = mkTmp("tide-raw-evidence-root-");
  const { result: raw } = await callRawImport({ workspace });
  const { mapPath } = writeMap();
  const mapped = mapRawEvidenceToBundle({
    raw: raw.rawDir,
    mapPath,
    workspace,
    evidenceRoot,
    expectedCommit: COMMIT,
    now: () => new Date("2026-12-26T10:05:00Z"),
  });
  assert.equal(mapped.ok, true);
  assert.equal(mapped.mode, "mapped");
  assert.equal(mapped.bundleId, "test-change-ci");
  assert.equal(mapped.commit, COMMIT);
  assert.equal(mapped.ciRunId, RUN_ID);
  assert.equal(mapped.verdict, "pass");
  assert.equal(mapped.artifacts.total, 2);
  assert.equal(mapped.gatePath, path.join(workspace, "openspec", "changes", "test-change", "notes", "verify-evidence"));
  assert.equal(mapped.evidencePath, path.join(evidenceRoot, "test-change-ci"));
  const bundle = JSON.parse(fs.readFileSync(path.join(mapped.gatePath, "bundle.json"), "utf8"));
  assert.equal(bundle.commit, COMMIT);
  assert.equal(bundle.ciRunId, RUN_ID);
  assert.equal(bundle.branch, "feature/raw-evidence");
  assert.equal(bundle.executedAt, "2026-12-26T09:02:00Z");
  assert.equal(bundle.verifier, "tide-verifier-review");
  assert.equal(bundle.environment.kind, "ci");
  assert.equal(bundle.environment.name, "GitHub Actions ubuntu-latest");
  assert.equal(bundle.environment.ci.repository, "o/r");
  assert.equal(bundle.environment.ci.workflow, "E2E Raw Evidence");
  assert.equal(bundle.environment.ci.runId, RUN_ID);
  assert.equal(bundle.environment.ci.runUrl, "https://github.com/o/r/actions/runs/12345");
  assert.equal(bundle.environment.ci.artifactName, RAW_ARTIFACT);
  assert.equal(bundle.environment.ci.testedSha, COMMIT);
  const receipt = JSON.parse(fs.readFileSync(path.join(mapped.gatePath, "import-receipt.json"), "utf8"));
  assert.equal(receipt.schema, VERIFY_EVIDENCE_MAP_RECEIPT_SCHEMA);
  assert.equal(receipt.source.runId, RUN_ID);
  assert.equal(receipt.map.sha256.length, 64);
  assert.equal(receipt.source.raw.receiptSha256.length, 64);
  assert.equal(receipt.bundle.commit, COMMIT);
  assert.equal(receipt.bundle.sha256.length, 64);
  assert.equal(receipt.mappedArtifacts.length, 2);
  assert.deepEqual(
    receipt.mappedArtifacts.map((m) => [m.scenarioId, m.artifactId, m.rawPath]),
    [
      ["ui-flow", "shot-01", "e2e-artifacts/shot.png"],
      ["ui-flow", "log-01", "report.json"],
    ],
  );
  assert.equal(receipt.source.raw.snapshot, "raw-import-receipt.json");
  assert.equal(receipt.map.snapshot, "mapping-spec.json");
  assert.ok(fs.existsSync(path.join(mapped.gatePath, "raw-import-receipt.json")));
  assert.ok(fs.existsSync(path.join(mapped.gatePath, "mapping-spec.json")));
  assert.ok(fs.existsSync(path.join(mapped.evidencePath, "customer-view.html")));

  const gate = evaluateVerifyEvidenceGate({
    workspace,
    changeId: "test-change",
    headSha: COMMIT,
    acceptableCommits: [COMMIT],
    changedFiles: ["web/src/page.tsx"],
  });
  assert.equal(gate.ok, true, gate.detail);
  assert.equal(gate.status, "pass");
  assert.equal(gate.provenance, "mapped-from-raw");

  const again = mapRawEvidenceToBundle({ raw: raw.rawRoot, mapPath, workspace, evidenceRoot, expectedCommit: COMMIT });
  assert.equal(again.reused.gate, true);
  assert.equal(again.reused.evidence, true);
});

test("gate provenance fails closed on modified mapped bundle, snapshots, receipt or raw mapping", async () => {
  const setup = async () => {
    const workspace = mkTmp("tide-prov-ws-");
    const { result: raw } = await callRawImport({ workspace });
    const { mapPath } = writeMap();
    const mapped = mapRawEvidenceToBundle({ raw: raw.rawDir, mapPath, workspace, expectedCommit: COMMIT });
    const gate = () =>
      evaluateVerifyEvidenceGate({
        workspace,
        changeId: "test-change",
        headSha: COMMIT,
        acceptableCommits: [COMMIT],
        changedFiles: ["web/src/page.tsx"],
      });
    return { workspace, mapped, gate };
  };

  // Baseline passes and reports mapped provenance.
  let env = await setup();
  assert.equal(env.gate().provenance, "mapped-from-raw");

  // Editing bundle.json after mapping breaks the pinned bundle sha256.
  const bundlePath = path.join(env.mapped.gatePath, "bundle.json");
  const bundle = JSON.parse(fs.readFileSync(bundlePath, "utf8"));
  bundle.summary = "edited after mapping";
  fs.writeFileSync(bundlePath, `${JSON.stringify(bundle, null, 2)}\n`);
  let res = env.gate();
  assert.equal(res.ok, false);
  assert.match(res.detail, /evidence provenance failed/);
  assert.ok(res.errors.some((e) => /sha256 mismatch/.test(e)));

  // Editing the raw receipt snapshot breaks the snapshot sha256.
  env = await setup();
  fs.appendFileSync(path.join(env.mapped.gatePath, "raw-import-receipt.json"), "\n");
  res = env.gate();
  assert.equal(res.ok, false);
  assert.match(res.detail, /evidence provenance failed/);
  assert.ok(res.errors.some((e) => /raw import receipt snapshot sha256 mismatch/.test(e)));

  // Editing the mapping spec snapshot breaks its sha256.
  env = await setup();
  fs.appendFileSync(path.join(env.mapped.gatePath, "mapping-spec.json"), "\n");
  res = env.gate();
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => /mapping spec snapshot sha256 mismatch/.test(e)));

  // Removing the receipt entirely is refused for a CI bundle (fail closed).
  env = await setup();
  fs.rmSync(path.join(env.mapped.gatePath, "import-receipt.json"));
  res = env.gate();
  assert.equal(res.ok, false);
  assert.match(res.detail, /missing import-receipt\.json/);

  // Pointing a mapped artifact at a different raw path breaks inventory binding.
  env = await setup();
  const receiptPath = path.join(env.mapped.gatePath, "import-receipt.json");
  const receipt = JSON.parse(fs.readFileSync(receiptPath, "utf8"));
  receipt.mappedArtifacts[0].rawPath = "not-in-raw.png";
  fs.writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`);
  res = env.gate();
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => /rawPath not in raw receipt inventory/.test(e)));
});

test("mapper refuses tampered raw files, escaping/missing map artifacts, wrong change and wrong commit", async () => {
  const workspace = mkTmp("tide-raw-ws-");
  const { result: raw } = await callRawImport({ workspace });
  const { mapPath } = writeMap();

  const escaping = writeMap({
    scenarios: [
      {
        ...writeMap().map.scenarios[0],
        artifacts: [{ id: "x", kind: "screenshot", src: "../outside.png", file: "shots/x.png", visibility: "customer" }],
      },
    ],
  });
  assert.throws(() => mapRawEvidenceToBundle({ raw: raw.rawDir, mapPath: escaping.mapPath, workspace, expectedCommit: COMMIT }), (e) => e.code === "MAP_PATH_UNSAFE");
  const missing = writeMap({
    scenarios: [
      {
        ...writeMap().map.scenarios[0],
        artifacts: [{ id: "x", kind: "screenshot", src: "nope.png", file: "shots/x.png", visibility: "customer" }],
      },
    ],
  });
  assert.throws(() => mapRawEvidenceToBundle({ raw: raw.rawDir, mapPath: missing.mapPath, workspace, expectedCommit: COMMIT }), (e) => e.code === "MAP_ARTIFACT_MISSING");
  const wrongChange = writeMap({ changeId: "other-change" });
  assert.throws(() => mapRawEvidenceToBundle({ raw: raw.rawDir, mapPath: wrongChange.mapPath, workspace, expectedCommit: COMMIT }), (e) => e.code === "MAP_CHANGE_MISMATCH");
  assert.throws(
    () => mapRawEvidenceToBundle({ raw: raw.rawDir, mapPath, workspace, expectedCommit: OTHER_COMMIT }),
    (e) => e.code === "WORKSPACE_COMMIT_MISMATCH",
  );

  // tamper a raw file after import → mapper re-verifies sha256 before building
  fs.writeFileSync(path.join(raw.rawRoot, "report.json"), "tampered");
  assert.throws(
    () => mapRawEvidenceToBundle({ raw: raw.rawDir, mapPath, workspace, expectedCommit: COMMIT }),
    (e) => e.code === "RAW_INTEGRITY_FAILED",
  );
});

test("raw CLIs import from a fake GitHub HTTP API and map into the verify gate path", async () => {
  const zipBuffer = await rawZip();
  const run = baseRun();
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (u.pathname === "/repos/o/r/actions/runs/12345") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(run));
      return;
    }
    if (u.pathname === "/repos/o/r/actions/runs/12345/artifacts") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          total_count: 1,
          artifacts: [baseArtifact({ size_in_bytes: zipBuffer.length, archive_download_url: null })],
        }),
      );
      return;
    }
    if (u.pathname === "/repos/o/r/actions/artifacts/456/zip") {
      res.writeHead(200, { "content-type": "application/zip" });
      res.end(zipBuffer);
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const workspace = mkTmp("tide-raw-cli-ws-");
  const evidenceRoot = mkTmp("tide-raw-cli-ev-");
  const { mapPath } = writeMap();
  const runCli = (script, args) =>
    new Promise((resolve, reject) => {
      const env = { ...process.env, GITHUB_TOKEN: "cli-test-token" };
      delete env.GH_TOKEN;
      delete env.FACET_EVIDENCE_DIR;
      const child = spawn(process.execPath, [script, ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => {
        stdout += chunk;
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk;
      });
      child.on("error", reject);
      child.on("close", (status) => resolve({ status, stdout, stderr }));
    });
  try {
    const rawProc = await runCli(IMPORT_CLI, [
      "--repo", "o/r",
      "--run-id", RUN_ID,
      "--change", "test-change",
      "--workspace", workspace,
      "--expected-commit", COMMIT,
      "--api-base", `http://127.0.0.1:${port}`,
    ]);
    assert.equal(rawProc.status, 0, `stderr=${rawProc.stderr}\nstdout=${rawProc.stdout}`);
    const rawDoc = JSON.parse(rawProc.stdout);
    assert.equal(rawDoc.ok, true);
    assert.equal(rawDoc.mode, "raw");
    assert.equal(rawDoc.fileCount, 2);

    const mapProc = await runCli(MAP_CLI, [
      "--raw", rawDoc.rawDir,
      "--map", mapPath,
      "--workspace", workspace,
      "--evidence-root", evidenceRoot,
      "--expected-commit", COMMIT,
    ]);
    assert.equal(mapProc.status, 0, `stderr=${mapProc.stderr}\nstdout=${mapProc.stdout}`);
    const mapped = JSON.parse(mapProc.stdout);
    assert.equal(mapped.ok, true);
    assert.equal(mapped.commit, COMMIT);
    assert.equal(mapped.ciRunId, RUN_ID);
    assert.ok(fs.existsSync(path.join(mapped.gatePath, "bundle.json")));
    assert.ok(fs.existsSync(path.join(evidenceRoot, "test-change-ci", "bundle.json")));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
