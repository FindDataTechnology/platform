// ── Frontend CI evidence → Tide repo/board ingest ────────────────────────────
//
// Consumes the artifact produced by .github/workflows/frontend-evidence.yml:
//   1. discover the newest completed+successful frontend-evidence run on main
//      (or accept an explicit --run-id), skip run ids already recorded;
//   2. download the `frontend-ci-evidence` docs/package artifact and validate
//      manifest schema, run/commit pin and blueprint criteriaHash fail-closed;
//   3. atomically replace docs/verification/frontend-ci/ with the generated
//      manifest/README/tutorial/customer-view + extracted json/md reports;
//   4. merge the story evidence into product-blueprints/frontend-solution.evidence.json
//      (source=frontend-ci, criteriaHash from the blueprint);
//   5. import the companion `verify-evidence-bundle-frontend-ci-evidence`
//      artifact through the canonical GitHub evidence importer so the live
//      FACET dashboard (`/api/tide/evidence-bundles`) shows the screenshots and
//      recordings with a valid import-receipt.json.
//
// All external effects are injectable for tests (gh, importBundle, now).

import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  FRONTEND_BUNDLE_ARTIFACT,
  FRONTEND_BUNDLE_CHANGE_ID,
  FRONTEND_CI_EVIDENCE_INDEX_SCHEMA,
  FRONTEND_CI_EVIDENCE_SCHEMA,
  FRONTEND_EVIDENCE_ARTIFACT,
  FRONTEND_EVIDENCE_REPO,
  FRONTEND_EVIDENCE_WORKFLOW,
  frontendCriteria,
  walkFiles,
} from "./frontend-ci-evidence.js";
import { importGithubEvidence } from "./github-evidence-import.js";

export const FRONTEND_EVIDENCE_INGEST_INDEX = "verification/frontend-ci/index.json";
export const FRONTEND_EVIDENCE_DOCS_DIR = "docs/verification/frontend-ci";
export const FRONTEND_EVIDENCE_SIDECAR = "product-blueprints/frontend-solution.evidence.json";

class IngestError extends Error {
  constructor(code, message, details = []) {
    super(message);
    this.name = "FrontendEvidenceIngestError";
    this.code = code;
    this.details = Array.isArray(details) ? details.map(String) : [String(details)];
  }
}

function fail(code, message, details = []) {
  throw new IngestError(code, message, details);
}

const isObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const nonEmpty = (v) => typeof v === "string" && v.trim().length > 0;
const toPosix = (p) => String(p).split(path.sep).join("/");

function defaultGh(args, { env = process.env } = {}) {
  const r = spawnSync("gh", args, { encoding: "utf8", env });
  return { ok: r.status === 0 && !r.error, status: r.status ?? null, stdout: String(r.stdout ?? ""), stderr: String(r.stderr ?? r.error ?? "") };
}

function ghJson(gh, args, label, env) {
  const res = gh(args, { env });
  if (!res?.ok) fail("GH_COMMAND_FAILED", `${label}: ${(res?.stderr || res?.stdout || "gh failed").trim().slice(0, 800)}`);
  try {
    return JSON.parse(res.stdout || "null");
  } catch (err) {
    fail("GH_JSON_INVALID", `${label}: ${err?.message ?? err}`);
  }
}

function resolveToken(env = process.env, gh = defaultGh) {
  for (const key of ["GITHUB_TOKEN", "GH_TOKEN", "GITHUB_EVIDENCE_TOKEN"]) {
    const value = String(env?.[key] ?? "").trim();
    if (value) return value;
  }
  const res = gh(["auth", "token"], { env });
  if (res?.ok && nonEmpty(res.stdout)) return res.stdout.trim();
  return "";
}

function gitHead(workspace) {
  const r = spawnSync("git", ["-C", workspace, "rev-parse", "HEAD"], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

export function readFrontendEvidenceIndex(workspace) {
  const abs = path.resolve(workspace, FRONTEND_EVIDENCE_INGEST_INDEX);
  const empty = { schema: FRONTEND_CI_EVIDENCE_INDEX_SCHEMA, updatedAt: null, iterations: [] };
  if (!existsSync(abs)) return empty;
  let doc;
  try {
    doc = JSON.parse(readFileSync(abs, "utf8"));
  } catch (err) {
    fail("INDEX_UNREADABLE", `${FRONTEND_EVIDENCE_INGEST_INDEX} is not valid JSON: ${err?.message ?? err}`);
  }
  if (!isObject(doc) || !Array.isArray(doc.iterations)) {
    fail("INDEX_INVALID", `${FRONTEND_EVIDENCE_INGEST_INDEX} must have iterations[]`);
  }
  return doc;
}

function listFrontendEvidenceRuns({ repo, branch = "main", limit = 20, gh = defaultGh, env = process.env }) {
  const rows = ghJson(
    gh,
    [
      "run", "list", "-R", repo, "--workflow", FRONTEND_EVIDENCE_WORKFLOW, "--branch", branch,
      "--limit", String(limit),
      "--json", "databaseId,headSha,headBranch,status,conclusion,url,createdAt,updatedAt,workflowName,event,attempt,displayTitle",
    ],
    `list ${FRONTEND_EVIDENCE_WORKFLOW} runs`,
    env,
  );
  return (Array.isArray(rows) ? rows : []).filter((r) => r && typeof r === "object");
}

export function selectLatestFrontendEvidenceRun(runs, recordedIds, { branch = "main" } = {}) {
  const skip = new Set([...recordedIds].map(String));
  const ok = (Array.isArray(runs) ? runs : []).filter(
    (r) =>
      r &&
      r.status === "completed" &&
      r.conclusion === "success" &&
      (!branch || !r.headBranch || r.headBranch === branch) &&
      !skip.has(String(r.databaseId)),
  );
  ok.sort((a, b) => {
    const at = String(a.updatedAt ?? a.createdAt ?? "");
    const bt = String(b.updatedAt ?? b.createdAt ?? "");
    if (at !== bt) return bt.localeCompare(at);
    return Number(b.databaseId) - Number(a.databaseId);
  });
  return ok[0] ?? null;
}

function runInfoFromGh({ repo, runId, gh, env }) {
  const run = ghJson(gh, ["api", `repos/${repo}/actions/runs/${String(runId)}`], `run ${runId}`, env);
  if (!isObject(run) || !run.id) fail("RUN_NOT_FOUND", `run ${runId} not found in ${repo}`);
  if (run.status !== "completed" || run.conclusion !== "success") {
    fail("RUN_NOT_SUCCESS", `frontend-evidence run ${runId} is ${run.status}/${run.conclusion}`);
  }
  const workflowOk =
    run.name === "frontend-evidence" ||
    String(run.path ?? "").endsWith(`/${FRONTEND_EVIDENCE_WORKFLOW}`) ||
    String(run.path ?? "") === `.github/workflows/${FRONTEND_EVIDENCE_WORKFLOW}`;
  if (!workflowOk) fail("RUN_WORKFLOW_MISMATCH", `run ${runId} belongs to ${JSON.stringify(run.name ?? run.path ?? null)}, not ${FRONTEND_EVIDENCE_WORKFLOW}`);
  return {
    id: String(run.id),
    headSha: String(run.head_sha ?? "").toLowerCase(),
    headBranch: run.head_branch ?? null,
    url: run.html_url ?? `https://github.com/${repo}/actions/runs/${run.id}`,
    event: run.event ?? null,
    createdAt: run.created_at ?? null,
    updatedAt: run.updated_at ?? null,
    workflowName: run.name ?? "frontend-evidence",
  };
}

function findManifest(root) {
  const hits = walkFiles(root).filter((abs) => path.basename(abs) === "manifest.json");
  for (const abs of hits) {
    try {
      const doc = JSON.parse(readFileSync(abs, "utf8"));
      if (doc?.schema === FRONTEND_CI_EVIDENCE_SCHEMA) return { abs, dir: path.dirname(abs), manifest: doc };
    } catch {
      /* ignore unrelated/invalid manifest */
    }
  }
  return null;
}

function validateManifestForRun({ manifest, run, repo, workspace }) {
  if (!isObject(manifest)) fail("MANIFEST_INVALID", "manifest must be an object");
  if (manifest.schema !== FRONTEND_CI_EVIDENCE_SCHEMA) fail("MANIFEST_SCHEMA", `unexpected manifest schema ${manifest.schema}`);
  if (manifest.verdict !== "pass") fail("MANIFEST_NOT_PASS", `manifest verdict=${manifest.verdict}`);
  if (manifest.repository && manifest.repository !== repo) {
    fail("MANIFEST_REPO_MISMATCH", `manifest repository ${manifest.repository} != ${repo}`);
  }
  if (!manifest.sourceMainCommit || String(manifest.sourceMainCommit).toLowerCase() !== run.headSha) {
    fail(
      "MANIFEST_COMMIT_MISMATCH",
      `manifest sourceMainCommit=${manifest.sourceMainCommit} != run head_sha=${run.headSha}`,
    );
  }
  const ver = manifest.verification;
  if (!isObject(ver) || !nonEmpty(ver.storyId) || !nonEmpty(ver.scenarioId) || !nonEmpty(ver.criteriaHash)) {
    fail("MANIFEST_VERIFICATION_MISSING", "manifest.verification storyId/scenarioId/criteriaHash missing");
  }
  const current = frontendCriteria(workspace, ver.blueprint || "product-blueprints/frontend-solution.yaml");
  if (current.storyId !== ver.storyId || current.scenarioId !== ver.scenarioId) {
    fail("MANIFEST_VERIFICATION_MISMATCH", `manifest verification ${ver.storyId}.${ver.scenarioId} != blueprint ${current.storyId}.${current.scenarioId}`);
  }
  if (current.criteriaHash !== ver.criteriaHash) {
    fail(
      "CRITERIA_HASH_STALE",
      `manifest criteriaHash ${ver.criteriaHash} != current blueprint ${current.criteriaHash}; rerun frontend-evidence after blueprint change`,
    );
  }
  return current;
}

export function mergeFrontendSidecar({ workspace, manifest, run }) {
  const sidecarAbs = path.resolve(workspace, FRONTEND_EVIDENCE_SIDECAR);
  let prior = {};
  if (existsSync(sidecarAbs)) {
    try {
      prior = JSON.parse(readFileSync(sidecarAbs, "utf8"));
    } catch (err) {
      fail("SIDECAR_UNREADABLE", `${FRONTEND_EVIDENCE_SIDECAR} is not valid JSON: ${err?.message ?? err}`);
    }
    if (Array.isArray(prior)) prior = { evidence: prior };
    if (!isObject(prior)) prior = {};
  }
  const keep = (Array.isArray(prior.evidence) ? prior.evidence : []).filter(
    (e) => !(isObject(e) && e.source === "frontend-ci" && e.storyId === manifest.verification.storyId && e.scenarioId === manifest.verification.scenarioId),
  );
  const mg = manifest.runs?.mobileGates;
  const ae = manifest.runs?.appE2e;
  const entry = {
    storyId: manifest.verification.storyId,
    scenarioId: manifest.verification.scenarioId,
    kind: "ci-verification",
    source: "frontend-ci",
    iterationId: `frontend-ci-${run.id}`,
    at: manifest.generatedAt,
    commit: manifest.sourceMainCommit,
    ciRunId: run.id,
    runUrl: run.url,
    path: `${FRONTEND_EVIDENCE_DOCS_DIR}/manifest.json`,
    artifact: `${FRONTEND_EVIDENCE_DOCS_DIR}/manifest.json`,
    command: `gh workflow run ${FRONTEND_EVIDENCE_WORKFLOW} -R ${manifest.repository || FRONTEND_EVIDENCE_REPO}`,
    result: [
      `viewport light/dark ${manifest.lightPages?.length ?? 0}/${manifest.lightPages?.length ?? 0} pass`,
      `android ${ae?.platforms?.android?.flows?.length ?? 0} flows/${ae?.platforms?.android?.counts?.screenshots ?? 0} shots`,
      `ios ${ae?.platforms?.ios?.flows?.length ?? 0} flows/${ae?.platforms?.ios?.counts?.screenshots ?? 0} shots`,
      `mobile-gates ${mg?.runId ?? "?"}, app-e2e ${ae?.runId ?? "?"}`,
    ].join("; "),
    criteriaHash: manifest.verification.criteriaHash,
  };
  const doc = {
    ...prior,
    schema: prior.schema ?? "blueprint-evidence/v1",
    product: prior.product ?? "frontend-solution",
    generatedAt: manifest.generatedAt,
    evidence: [...keep, entry],
  };
  mkdirSync(path.dirname(sidecarAbs), { recursive: true });
  writeFileSync(sidecarAbs, `${JSON.stringify(doc, null, 2)}\n`);
  return { sidecarAbs, entry };
}

function copyDocsPackage({ packageRoot, workspace }) {
  const docsAbs = path.resolve(workspace, FRONTEND_EVIDENCE_DOCS_DIR);
  for (const required of ["manifest.json", "README.md", "tutorial.md", "customer-view.json"]) {
    const src = path.join(packageRoot, required);
    if (!existsSync(src) || !statSync(src).isFile()) fail("PACKAGE_FILE_MISSING", `frontend-ci-evidence artifact missing ${required}`);
  }
  const tmp = `${docsAbs}.tmp-${process.pid}`;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(path.dirname(docsAbs), { recursive: true });
  cpSync(packageRoot, tmp, { recursive: true });
  rmSync(docsAbs, { recursive: true, force: true });
  mkdirSync(path.dirname(docsAbs), { recursive: true });
  cpSync(tmp, docsAbs, { recursive: true });
  rmSync(tmp, { recursive: true, force: true });
  return docsAbs;
}

function updateIndex({ workspace, run, manifest }) {
  const doc = readFrontendEvidenceIndex(workspace);
  const entry = {
    iterationId: `frontend-ci-${run.id}`,
    runId: run.id,
    runUrl: run.url,
    sourceMainCommit: manifest.sourceMainCommit,
    generatedAt: manifest.generatedAt,
    ingestedAt: new Date().toISOString(),
    verdict: manifest.verdict,
    bundleId: manifest.bundle?.bundleId ?? null,
    path: `${FRONTEND_EVIDENCE_DOCS_DIR}/manifest.json`,
    mobileGatesRunId: String(manifest.runs?.mobileGates?.runId ?? ""),
    appE2eRunId: String(manifest.runs?.appE2e?.runId ?? ""),
    criteriaHash: manifest.verification?.criteriaHash ?? null,
  };
  const iterations = [entry, ...doc.iterations.filter((x) => String(x?.runId ?? "") !== run.id)];
  const next = {
    schema: FRONTEND_CI_EVIDENCE_INDEX_SCHEMA,
    updatedAt: entry.ingestedAt,
    iterations,
  };
  const abs = path.resolve(workspace, FRONTEND_EVIDENCE_INGEST_INDEX);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, `${JSON.stringify(next, null, 2)}\n`);
  return { indexAbs: abs, entry };
}

/**
 * Run one ingest cycle. Returns a structured summary; throws on fail-closed
 * validation errors. Writes only when `dryRun` is false.
 */
export async function ingestFrontendCiEvidence({
  workspace = process.cwd(),
  repo = FRONTEND_EVIDENCE_REPO,
  runId = null,
  branch = "main",
  evidenceRoot = null,
  force = false,
  dryRun = false,
  env = process.env,
  gh = defaultGh,
  importBundle = importGithubEvidence,
  now = () => new Date(),
  log = () => {},
} = {}) {
  const ws = path.resolve(workspace);
  const index = readFrontendEvidenceIndex(ws);
  const recorded = new Set(index.iterations.map((x) => String(x?.runId ?? "")).filter(Boolean));
  let run;
  if (runId) {
    const id = String(runId).trim();
    if (!/^\d+$/.test(id)) fail("RUN_ID_INVALID", `invalid run id ${JSON.stringify(runId)}`);
    if (recorded.has(id) && !force) {
      return { ok: true, skipped: true, reason: "already-ingested", runId: id, workspace: ws };
    }
    run = runInfoFromGh({ repo, runId: id, gh, env });
  } else {
    const runs = listFrontendEvidenceRuns({ repo, branch, limit: 20, gh, env });
    const picked = selectLatestFrontendEvidenceRun(runs, recorded, { branch });
    if (!picked) return { ok: true, skipped: true, reason: "no-new-successful-run", workspace: ws, checked: runs.length };
    run = runInfoFromGh({ repo, runId: picked.databaseId, gh, env });
  }

  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "frontend-evidence-ingest-"));
  try {
    const artifactDir = path.join(tempRoot, "frontend-ci-evidence");
    mkdirSync(artifactDir, { recursive: true });
    const dl = gh(["run", "download", run.id, "-R", repo, "-n", FRONTEND_EVIDENCE_ARTIFACT, "-D", artifactDir], { env });
    if (!dl?.ok) {
      fail("DOC_ARTIFACT_DOWNLOAD_FAILED", `gh run download ${run.id} -n ${FRONTEND_EVIDENCE_ARTIFACT}: ${(dl?.stderr || dl?.stdout || "").trim().slice(0, 600)}`);
    }
    const found = findManifest(artifactDir);
    if (!found) fail("MANIFEST_MISSING", `artifact ${FRONTEND_EVIDENCE_ARTIFACT} from run ${run.id} has no ${FRONTEND_CI_EVIDENCE_SCHEMA} manifest.json`);
    validateManifestForRun({ manifest: found.manifest, run, repo, workspace: ws });
    const manifest = found.manifest;

    if (dryRun) {
      return {
        ok: true,
        dryRun: true,
        ingested: false,
        runId: run.id,
        runUrl: run.url,
        sourceMainCommit: manifest.sourceMainCommit,
        verdict: manifest.verdict,
        manifest,
        workspace: ws,
      };
    }

    const docsAbs = copyDocsPackage({ packageRoot: found.dir, workspace: ws });
    const { sidecarAbs, entry: sidecarEntry } = mergeFrontendSidecar({ workspace: ws, manifest, run });
    const { indexAbs, entry: indexEntry } = updateIndex({ workspace: ws, run, manifest });
    log(`docs/evidence/sidecar updated for frontend-evidence run ${run.id}`);

    let bundle = null;
    if (evidenceRoot) {
      const token = resolveToken(env, gh);
      if (!token) fail("TOKEN_MISSING", "GITHUB_TOKEN/GH_TOKEN or gh auth login is required to import the evidence bundle");
      const bundleWorkspace = path.join(tempRoot, "bundle-workspace");
      mkdirSync(bundleWorkspace, { recursive: true });
      const imported = await importBundle({
        repo,
        runId: run.id,
        artifactName: FRONTEND_BUNDLE_ARTIFACT,
        changeId: FRONTEND_BUNDLE_CHANGE_ID,
        workspace: bundleWorkspace,
        evidenceRoot,
        expectedCommit: manifest.sourceMainCommit,
        replace: true,
        token,
      });
      bundle = {
        bundleId: imported.bundleId,
        changeId: imported.changeId,
        title: imported.title,
        verdict: imported.verdict,
        evidenceDir: imported.evidencePath ?? null,
        gatePath: imported.gatePath ?? null,
        artifact: imported.artifact ?? null,
      };
      log(`verify-evidence bundle imported: ${bundle.bundleId}`);
    }

    const producedPaths = [
      FRONTEND_EVIDENCE_DOCS_DIR,
      FRONTEND_EVIDENCE_INGEST_INDEX,
      FRONTEND_EVIDENCE_SIDECAR,
    ];
    return {
      ok: true,
      ingested: true,
      runId: run.id,
      runUrl: run.url,
      sourceMainCommit: manifest.sourceMainCommit,
      verdict: manifest.verdict,
      bundle,
      docsDir: docsAbs,
      indexFile: indexAbs,
      sidecarFile: sidecarAbs,
      sidecarEntry,
      indexEntry,
      producedPaths,
      manifest,
      workspace: ws,
    };
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

export const __test__ = {
  copyDocsPackage,
  findManifest,
  runInfoFromGh,
  validateManifestForRun,
};
