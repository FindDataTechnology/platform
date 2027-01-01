// GitHub Actions → Tide verify evidence importer tests.
// Run: node --test lib/github-evidence-import.test.mjs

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
  downloadGithubArtifactZip,
  findBundleJson,
  importGithubEvidence,
  normalizeGithubArtifact,
  parseGithubRepo,
  safeExtractArtifactZip,
  selectGithubArtifact,
} from "./github-evidence-import.js";
import { buildBundleFromSpec, evaluateVerifyEvidenceGate } from "./verify-evidence-bundle.js";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const CLI = path.join(REPO_ROOT, "scripts", "tide-import-evidence.mjs");
const COMMIT = "a".repeat(40);
const OTHER_COMMIT = "b".repeat(40);
const MERGE_COMMIT = "c".repeat(40);
const RUN_ID = "12345";
const ARTIFACT_NAME = "verify-evidence-bundle-test-change";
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

function makeWorkspace() {
  return mkTmp("tide-import-ws-");
}

function makeBundle({
  commit = COMMIT,
  changeId = "test-change",
  bundleId = "test-change-20261226",
  ciRunId = RUN_ID,
  environmentKind = "ci",
  customerUnsafe = false,
  verdict = "pass",
  title = "GitHub CI E2E evidence",
} = {}) {
  const dir = mkTmp("tide-import-src-");
  const sourceDir = path.join(dir, "source");
  fs.mkdirSync(sourceDir, { recursive: true });
  fs.writeFileSync(path.join(sourceDir, "shot.png"), Buffer.from("fake-png-bytes-1"));
  const spec = {
    schema: "verify-evidence-bundle-spec/1",
    bundleId,
    changeId,
    title,
    commit,
    branch: "feature/evidence-import",
    ciRunId,
    environment: {
      name: "github-actions",
      kind: environmentKind,
      platform: "ubuntu-latest",
      ci: { provider: "github", repository: "o/r", workflow: "E2E Evidence", runId: String(ciRunId) },
    },
    executedAt: "2026-12-26T08:00:00+00:00",
    verifier: "github-actions",
    verdict,
    summary: "E2E flow passed on CI.",
    checks: [{ name: "e2e", status: "pass", command: "node e2e.mjs", detail: "1/1" }],
    scenarios: [
      {
        id: "ui-flow",
        title: "UI flow",
        result: "pass",
        evidenceMode: "real",
        steps: ["open page", "click save"],
        expected: "page renders and save succeeds",
        actual: "page rendered and save succeeded",
        artifacts: [
          {
            id: "shot-01",
            kind: "screenshot",
            src: "shot.png",
            file: "shots/01.png",
            caption: "main screen",
            visibility: "customer",
            redacted: true,
          },
        ],
      },
    ],
    customerView: {
      visible: true,
      title: "CI E2E evidence",
      summary: "Flow works",
      highlights: ["screenshot captured"],
      scenarioIds: ["ui-flow"],
    },
    repro: { commands: ["node e2e.mjs"] },
  };
  const specPath = path.join(sourceDir, "spec.json");
  fs.writeFileSync(specPath, `${JSON.stringify(spec, null, 2)}\n`);
  const bundleDir = path.join(dir, "bundle");
  buildBundleFromSpec({ specPath, outDir: bundleDir });
  if (customerUnsafe) {
    const manifestPath = path.join(bundleDir, "bundle.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    manifest.customerView.summary = "contact alice@example.com for details";
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  }
  return { dir, bundleDir };
}

async function zipDirectory(dir, { prefix = null, transform = null } = {}) {
  const zip = new JSZip();
  const add = (cur, rel = "") => {
    for (const name of fs.readdirSync(cur).sort()) {
      const abs = path.join(cur, name);
      const childRel = rel ? `${rel}/${name}` : name;
      if (fs.statSync(abs).isDirectory()) add(abs, childRel);
      else zip.file(prefix ? `${prefix}/${childRel}` : childRel, transform ? transform(childRel, fs.readFileSync(abs)) : fs.readFileSync(abs));
    }
  };
  add(dir);
  return zip.generateAsync({ type: "nodebuffer" });
}

function fakeFetchHandler({
  run = {},
  artifacts = [],
  zipBuffer = null,
  failZipStatus = null,
} = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(String(url));
    calls.push({ pathname: u.pathname, search: u.search, headers: init.headers ?? {} });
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
      if (failZipStatus) return new Response("nope", { status: failZipStatus });
      return new Response(zipBuffer, { status: 200, headers: { "content-type": "application/zip" } });
    }
    return new Response("not found", { status: 404 });
  };
  return { fetchImpl, calls };
}

function baseRun(overrides = {}) {
  return {
    id: Number(RUN_ID),
    status: "completed",
    conclusion: "success",
    head_sha: COMMIT,
    head_branch: "feature/evidence-import",
    html_url: "https://github.com/o/r/actions/runs/12345",
    name: "E2E Evidence",
    path: ".github/workflows/e2e-evidence.yml",
    event: "push",
    pull_requests: [],
    ...overrides,
  };
}

function baseArtifact(overrides = {}) {
  return {
    id: 456,
    name: ARTIFACT_NAME,
    expired: false,
    size_in_bytes: 1024,
    archive_download_url: "https://api.github.test/repos/o/r/actions/artifacts/456/zip",
    expires_at: "2027-01-25T08:00:00Z",
    ...overrides,
  };
}

async function callImport({
  bundle = makeBundle(),
  run = baseRun(),
  artifacts = null,
  workspace = makeWorkspace(),
  evidenceRoot = null,
  expectedCommit = null,
  changeId = "test-change",
  artifactName = ARTIFACT_NAME,
  transform = null,
  prefix = null,
  zipOverride = null,
  replace = false,
  workflowAllowlist = null,
} = {}) {
  const zipBuffer = zipOverride ?? (await zipDirectory(bundle.bundleDir, { prefix, transform }));
  const list = artifacts ?? [baseArtifact({ size_in_bytes: zipBuffer.length })];
  const { fetchImpl, calls } = fakeFetchHandler({ run, artifacts: list, zipBuffer });
  const result = await importGithubEvidence({
    repo: "o/r",
    runId: RUN_ID,
    artifactName,
    changeId,
    workspace,
    evidenceRoot,
    expectedCommit: expectedCommit ?? (bundle.commit ?? COMMIT),
    token: "test-token",
    fetchImpl,
    apiBase: "https://api.github.test",
    workflowAllowlist,
    replace,
  });
  return { result, calls, workspace, zipBuffer };
}

async function expectImportError(fn, code) {
  await assert.rejects(fn, (err) => {
    assert.ok(err instanceof EvidenceImportError, `expected EvidenceImportError, got ${err}`);
    assert.equal(err.code, code, `expected ${code}, got ${err.code}: ${err.message}`);
    return true;
  });
}

test("parseGithubRepo accepts owner/repo and github URLs, rejects malformed input", () => {
  assert.deepEqual(parseGithubRepo("FindDataTechnology/platform"), {
    owner: "FindDataTechnology",
    repo: "platform",
    fullName: "FindDataTechnology/platform",
  });
  assert.equal(parseGithubRepo("https://github.com/o/r.git").fullName, "o/r");
  assert.throws(() => parseGithubRepo("not-a-repo"), (e) => e.code === "INVALID_REPO");
});

test("happy path: imports bundle into gate path and evidence root, passes existing gate", async () => {
  const bundle = makeBundle();
  const workspace = makeWorkspace();
  const evidenceRoot = mkTmp("tide-import-evidence-");
  const { result, calls } = await callImport({ bundle, workspace, evidenceRoot });

  assert.equal(result.ok, true);
  assert.equal(result.bundleId, "test-change-20261226");
  assert.equal(result.changeId, "test-change");
  assert.equal(result.commit, COMMIT);
  assert.equal(result.ciRunId, RUN_ID);
  assert.equal(result.verdict, "pass");
  assert.equal(result.artifacts.total, 1);
  assert.equal(result.artifacts.screenshot, 1);
  assert.equal(result.gatePath, path.join(workspace, "openspec", "changes", "test-change", "notes", "verify-evidence"));
  assert.equal(result.evidencePath, path.join(evidenceRoot, "test-change-20261226"));
  assert.ok(fs.existsSync(path.join(result.gatePath, "bundle.json")));
  assert.ok(fs.existsSync(path.join(result.gatePath, "shots", "01.png")));
  assert.ok(fs.existsSync(path.join(result.gatePath, "import-receipt.json")));
  assert.ok(fs.existsSync(path.join(result.evidencePath, "customer-view.html")));
  const receipt = JSON.parse(fs.readFileSync(path.join(result.gatePath, "import-receipt.json"), "utf8"));
  assert.equal(receipt.schema, "tide-evidence-import-receipt/1");
  assert.equal(receipt.source.repository, "o/r");
  assert.equal(receipt.source.runId, RUN_ID);
  assert.equal(receipt.source.artifact.archiveSha256.length, 64);
  assert.equal(receipt.bundle.commit, COMMIT);
  assert.equal(receipt.bundle.sha256.length, 64);
  assert.deepEqual(
    calls.filter((c) => c.pathname === "/repos/o/r/actions/runs/12345").map((c) => c.headers.Authorization),
    ["Bearer test-token"],
  );

  // The imported bundle satisfies Tide's existing deterministic gate, including
  // the UI-change customer-visible requirement.
  const gate = evaluateVerifyEvidenceGate({
    workspace,
    changeId: "test-change",
    headSha: COMMIT,
    acceptableCommits: [COMMIT],
    changedFiles: ["web/src/page.tsx"],
    bundlePath: path.join(result.gatePath, "bundle.json"),
  });
  assert.equal(gate.ok, true, gate.detail);
  assert.equal(gate.provenance, "legacy-ci-import");
  const gateBundlePath = path.join(result.gatePath, "bundle.json");
  const gateBundle = JSON.parse(fs.readFileSync(gateBundlePath, "utf8"));
  gateBundle.title = "edited after legacy import";
  fs.writeFileSync(gateBundlePath, JSON.stringify(gateBundle, null, 2));
  const tampered = evaluateVerifyEvidenceGate({
    workspace,
    changeId: "test-change",
    headSha: COMMIT,
    acceptableCommits: [COMMIT],
    bundlePath: gateBundlePath,
  });
  assert.equal(tampered.ok, false);
  assert.match(tampered.detail, /evidence provenance failed/);
});

test("PR merge commit run: bundle pinning the PR head is accepted, while workspace still pins the tested commit", async () => {
  const bundle = makeBundle({ commit: COMMIT });
  const workspace = makeWorkspace();
  const { result } = await callImport({
    bundle,
    workspace,
    run: baseRun({
      head_sha: MERGE_COMMIT,
      event: "pull_request",
      pull_requests: [{ number: 7, head: { sha: COMMIT, ref: "feature/evidence-import" }, base: { ref: "main" } }],
    }),
  });
  assert.equal(result.ok, true);
  assert.equal(result.commit, COMMIT);
});

test("re-import is idempotent; conflicting destination is refused unless --replace", async () => {
  const first = makeBundle({ bundleId: "test-change-v1" });
  const workspace = makeWorkspace();
  const evidenceRoot = mkTmp("tide-import-evidence-");
  const a = await callImport({ bundle: first, workspace, evidenceRoot });
  assert.equal(a.result.reused.gate, false);
  const again = await callImport({ bundle: first, workspace, evidenceRoot });
  assert.equal(again.result.ok, true);
  assert.equal(again.result.reused.gate, true);
  assert.equal(again.result.reused.evidence, true);

  const second = makeBundle({ bundleId: "test-change-v1", title: "GitHub CI E2E evidence v2" });
  await expectImportError(() => callImport({ bundle: second, workspace, evidenceRoot }), "EVIDENCE_DEST_CONFLICT");
  // Conflict must not have modified the existing gate bundle or evidence copy.
  const gateBundlePath = path.join(workspace, "openspec", "changes", "test-change", "notes", "verify-evidence", "bundle.json");
  assert.equal(JSON.parse(fs.readFileSync(gateBundlePath, "utf8")).title, "GitHub CI E2E evidence");
  assert.equal(JSON.parse(fs.readFileSync(path.join(evidenceRoot, "test-change-v1", "bundle.json"), "utf8")).title, "GitHub CI E2E evidence");
  // Explicit replace swaps both copies.
  const replaced = await callImport({ bundle: second, workspace, evidenceRoot, replace: true });
  assert.equal(replaced.result.bundleId, "test-change-v1");
  assert.equal(JSON.parse(fs.readFileSync(gateBundlePath, "utf8")).title, "GitHub CI E2E evidence v2");
  assert.equal(JSON.parse(fs.readFileSync(path.join(evidenceRoot, "test-change-v1", "bundle.json"), "utf8")).title, "GitHub CI E2E evidence v2");
});

test("refuses failed/in-progress runs, expired/missing artifacts, and disallowed workflows", async () => {
  const bundle = makeBundle();
  await expectImportError(() => callImport({ bundle, run: baseRun({ status: "completed", conclusion: "failure" }) }), "RUN_NOT_SUCCESS");
  await expectImportError(() => callImport({ bundle, run: baseRun({ status: "in_progress", conclusion: null }) }), "RUN_NOT_SUCCESS");
  await expectImportError(
    () => callImport({ bundle, artifacts: [baseArtifact({ expired: true })] }),
    "ARTIFACT_EXPIRED",
  );
  await expectImportError(() => callImport({ bundle, artifacts: [] }), "ARTIFACT_NOT_FOUND");
  await expectImportError(() => callImport({ bundle, workflowAllowlist: ["another-workflow.yml"] }), "WORKFLOW_NOT_ALLOWED");
});

test("pins ciRunId, environment kind, commit, and workspace HEAD", async () => {
  await expectImportError(() => callImport({ bundle: makeBundle({ ciRunId: "99999" }) }), "CI_RUN_MISMATCH");
  await expectImportError(() => callImport({ bundle: makeBundle({ ciRunId: null }) }), "CI_RUN_MISSING");
  await expectImportError(() => callImport({ bundle: makeBundle({ environmentKind: "local" }) }), "ENVIRONMENT_NOT_CI");
  await expectImportError(
    () => callImport({ bundle: makeBundle({ commit: OTHER_COMMIT }) }),
    "COMMIT_MISMATCH",
  );
  await expectImportError(
    () => callImport({ bundle: makeBundle({ commit: COMMIT }), run: baseRun({ head_sha: OTHER_COMMIT }), expectedCommit: COMMIT }),
    "COMMIT_MISMATCH",
  );
  await expectImportError(
    () => callImport({ bundle: makeBundle({ commit: COMMIT }), expectedCommit: OTHER_COMMIT }),
    "WORKSPACE_COMMIT_MISMATCH",
  );
});

test("rejects tampered artifact bytes (integrity check before install)", async () => {
  const bundle = makeBundle();
  const workspace = makeWorkspace();
  await expectImportError(
    () =>
      callImport({
        bundle,
        workspace,
        expectedCommit: COMMIT,
        transform: (rel, buf) => (rel === "shots/01.png" ? Buffer.from("tampered-bytes") : buf),
      }),
    "INTEGRITY_FAILED",
  );
  assert.equal(fs.existsSync(path.join(workspace, "openspec", "changes", "test-change")), false);
});

test("safe zip extraction rejects unsafe entry names and keeps dotdot entries inside the extract root", async () => {
  for (const badName of ["/abs.txt", "shots\\..\\evil.txt"]) {
    const zip = new JSZip();
    zip.file(badName, "evil");
    zip.file("bundle.json", "{}");
    const buf = await zip.generateAsync({ type: "nodebuffer" });
    await expectImportError(() => safeExtractArtifactZip(buf, mkTmp("tide-zip-bad-")), "ZIP_UNSAFE_PATH");
  }
  // JSZip sanitizes "../evil.txt" on load; assert our extractor still never writes outside root.
  const dotdot = new JSZip();
  dotdot.file("../evil.txt", "evil");
  const buf = await dotdot.generateAsync({ type: "nodebuffer" });
  const parent = mkTmp("tide-zip-parent-");
  const dest = path.join(parent, "extract");
  await safeExtractArtifactZip(buf, dest);
  assert.equal(fs.existsSync(path.join(parent, "evil.txt")), false);
  assert.equal(fs.existsSync(path.join(dest, "evil.txt")), true);
});

test("rejects unsafe customer view content before landing", async () => {
  const bundle = makeBundle({ customerUnsafe: true });
  const workspace = makeWorkspace();
  await expectImportError(
    () => callImport({ bundle, workspace, expectedCommit: COMMIT }),
    "CUSTOMER_VIEW_UNSAFE",
  );
  assert.equal(fs.existsSync(path.join(workspace, "openspec")), false);
});

test("artifact selection prefers change-specific name and refuses ambiguity; redirect download never leaks token", async () => {
  const artifacts = [
    baseArtifact({ id: 1, name: "verify-evidence-bundle", expired: false }),
    baseArtifact({ id: 2, name: ARTIFACT_NAME, expired: false }),
  ].map(normalizeGithubArtifact);
  assert.equal(selectGithubArtifact(artifacts, { changeId: "test-change" }).id, "2");
  assert.equal(selectGithubArtifact(artifacts, { artifactName: "verify-evidence-bundle" }).id, "1");
  assert.throws(
    () =>
      selectGithubArtifact(
        [baseArtifact({ id: 3, name: "verify-evidence-bundle-a" }), baseArtifact({ id: 4, name: "verify-evidence-bundle-b" })].map(normalizeGithubArtifact),
        {},
      ),
    (e) => e.code === "ARTIFACT_AMBIGUOUS",
  );
  assert.throws(
    () => selectGithubArtifact([normalizeGithubArtifact(baseArtifact({ expired: true }))], { changeId: "test-change" }),
    (e) => e.code === "ARTIFACT_EXPIRED",
  );

  const zipBuffer = await zipDirectory(makeBundle().bundleDir);
  const seen = [];
  const redirectFetch = async (url, init = {}) => {
    seen.push({ url: String(url), headers: init.headers ?? {} });
    if (String(url).includes("api.github.test")) {
      return new Response(null, {
        status: 302,
        headers: { location: "https://blob.example.invalid/signed-artifact.zip" },
      });
    }
    return new Response(zipBuffer, { status: 200, headers: { "content-type": "application/zip" } });
  };
  const downloaded = await downloadGithubArtifactZip({
    repo: "o/r",
    artifact: normalizeGithubArtifact(baseArtifact()),
    token: "secret-token",
    fetchImpl: redirectFetch,
    apiBase: "https://api.github.test",
  });
  assert.equal(downloaded.length, zipBuffer.length);
  assert.equal(seen.length, 2);
  assert.match(seen[0].headers.Authorization, /^Bearer secret-token$/);
  assert.equal(seen[1].headers.Authorization, undefined, "token must not be sent to the cross-origin signed blob URL");
  assert.equal(seen[1].headers["User-Agent"], "tide-evidence-import/1");
});

test("findBundleJson accepts prefixed artifact dirs and explicit nested path", async () => {
  const dir = mkTmp("tide-find-bundle-");
  fs.mkdirSync(path.join(dir, "verify-evidence-bundle", "shots"), { recursive: true });
  fs.writeFileSync(path.join(dir, "verify-evidence-bundle", "bundle.json"), JSON.stringify({ changeId: "test-change" }));
  const found = findBundleJson(dir, { changeId: "test-change" });
  assert.equal(found, path.join(dir, "verify-evidence-bundle", "bundle.json"));
  assert.throws(() => findBundleJson(dir, { bundlePath: "../bundle.json" }), (e) => e.code === "BUNDLE_PATH_UNSAFE");
});

test("CLI imports a zip from a fake GitHub API over real HTTP and emits JSON", async () => {
  const bundle = makeBundle();
  const zipBuffer = await zipDirectory(bundle.bundleDir, { prefix: "verify-evidence-bundle" });
  const run = baseRun({ head_sha: COMMIT });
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
  const workspace = makeWorkspace();
  const evidenceRoot = mkTmp("tide-cli-evidence-");
  try {
    const env = { ...process.env, GITHUB_TOKEN: "cli-test-token" };
    delete env.GH_TOKEN;
    const proc = await new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [
          CLI,
          "--repo",
          "o/r",
          "--run-id",
          RUN_ID,
          "--artifact",
          ARTIFACT_NAME,
          "--change",
          "test-change",
          "--workspace",
          workspace,
          "--evidence-root",
          evidenceRoot,
          "--expected-commit",
          COMMIT,
          "--api-base",
          `http://127.0.0.1:${port}`,
        ],
        { env, stdio: ["ignore", "pipe", "pipe"] },
      );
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
    assert.equal(proc.status, 0, `stderr=${proc.stderr}\nstdout=${proc.stdout}`);
    const doc = JSON.parse(proc.stdout);
    assert.equal(doc.ok, true);
    assert.equal(doc.bundleId, "test-change-20261226");
    assert.ok(fs.existsSync(path.join(doc.gatePath, "bundle.json")));
    assert.ok(fs.existsSync(path.join(evidenceRoot, "test-change-20261226", "bundle.json")));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});