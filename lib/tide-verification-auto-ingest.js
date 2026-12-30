// ── Tide verification auto-ingest ───────────────────────────────────────────
//
// Discovers the latest completed + successful GitHub Actions run for a workflow
// and feeds its `tide-verification-evidence` artifact through the existing
// verification sync pipeline. Idempotent: a run already recorded in
// verification/iterations/index.json is skipped and never written twice.
//
// All external effects are injectable (`gh`, `download`, `sync`) so tests can
// cover selection, skip and failure paths without GitHub credentials.

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  defaultDownloadArtifact,
  syncVerificationIteration,
  TIDE_VERIFICATION_DEFAULT_MANIFEST,
  TIDE_VERIFICATION_INDEX_SCHEMA,
} from "./tide-verification.js";

export const TIDE_VERIFICATION_DEFAULT_REPO = "FindDataTechnology/platform";
export const TIDE_VERIFICATION_DEFAULT_WORKFLOW = "ci.yml";
export const AUTO_INGEST_LABEL = "cloud.finddata.tide-verification-auto-ingest";
export const AUTO_INGEST_INTERVAL_SECONDS = 300;
export const AUTO_INGEST_LOG_BASENAME = "tide-verification-auto-ingest.log";

const GH_RUN_FIELDS = "databaseId,headSha,headBranch,status,conclusion,url,createdAt,displayTitle,workflowName";

function defaultGh(args, { env = process.env } = {}) {
  const r = spawnSync("gh", args, { encoding: "utf8", env });
  return {
    ok: r.status === 0 && !r.error,
    status: r.status ?? null,
    stdout: String(r.stdout ?? ""),
    stderr: String(r.stderr ?? r.error ?? ""),
  };
}

/** List recent runs for a workflow via `gh run list --json ...`. */
export function listWorkflowRuns({
  repo = TIDE_VERIFICATION_DEFAULT_REPO,
  workflow = TIDE_VERIFICATION_DEFAULT_WORKFLOW,
  limit = 20,
  env = process.env,
  gh = defaultGh,
} = {}) {
  const args = [
    "run", "list",
    "-R", repo,
    "--workflow", workflow,
    "--limit", String(Number(limit) > 0 ? Number(limit) : 20),
    "--json", GH_RUN_FIELDS,
  ];
  const res = gh(args, { env });
  if (!res?.ok) {
    throw new Error(`gh run list failed: ${String(res?.stderr || res?.stdout || res?.error || "unknown").trim().slice(0, 800)}`);
  }
  let rows;
  try {
    rows = JSON.parse(res.stdout || "[]");
  } catch (err) {
    throw new Error(`gh run list returned invalid JSON: ${err?.message ?? err}`);
  }
  if (!Array.isArray(rows)) throw new Error("gh run list returned a non-array payload");
  return rows.filter((row) => row && typeof row === "object");
}

/** Only completed + conclusion=success runs; newest first (createdAt, then run id). */
export function selectSuccessfulRuns(runs) {
  const ok = (Array.isArray(runs) ? runs : []).filter(
    (row) => row && row.status === "completed" && row.conclusion === "success" && row.databaseId !== undefined && row.databaseId !== null,
  );
  return ok.sort((a, b) => {
    const at = String(a.createdAt ?? "");
    const bt = String(b.createdAt ?? "");
    if (at !== bt) return bt.localeCompare(at);
    return Number(b.databaseId) - Number(a.databaseId);
  });
}

/** Run ids already recorded in verification/iterations/index.json. */
export function readRecordedRunIds(workspace) {
  const indexPath = path.resolve(workspace, "verification", "iterations", "index.json");
  const ids = new Set();
  if (!existsSync(indexPath)) return ids;
  let doc;
  try {
    doc = JSON.parse(readFileSync(indexPath, "utf8"));
  } catch {
    return ids;
  }
  if (!doc || typeof doc !== "object" || !Array.isArray(doc.iterations)) return ids;
  for (const entry of doc.iterations) {
    if (!entry || typeof entry !== "object") continue;
    if (entry.ciRunId !== undefined && entry.ciRunId !== null && String(entry.ciRunId).trim()) {
      ids.add(String(entry.ciRunId).trim());
    }
    const m = /^ci-([A-Za-z0-9._-]+)$/.exec(String(entry.iterationId ?? ""));
    if (m) ids.add(m[1]);
  }
  return ids;
}

function gitHead(workspace) {
  const r = spawnSync("git", ["-C", workspace, "rev-parse", "HEAD"], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git rev-parse HEAD failed: ${String(r.stderr || r.error || "").trim()}`);
  return r.stdout.trim();
}

function runUrlFor(repo, runId, row) {
  if (row?.url) return row.url;
  return `https://github.com/${repo}/actions/runs/${runId}`;
}

/**
 * Select the newest successful run not yet present in index.json and ingest it
 * as `ci-<runId>` (writing iteration dir + index + blueprint sidecar through
 * the existing sync). With dryRun no download/sync/write occurs.
 */
export async function ingestLatestVerification({
  workspace = process.cwd(),
  manifestPath = TIDE_VERIFICATION_DEFAULT_MANIFEST,
  repo = TIDE_VERIFICATION_DEFAULT_REPO,
  workflow = TIDE_VERIFICATION_DEFAULT_WORKFLOW,
  runId = null,
  commit = null,
  evidenceRoot = null,
  dryRun = false,
  limit = 20,
  env = process.env,
  gh = defaultGh,
  download = defaultDownloadArtifact,
  sync = syncVerificationIteration,
  log = () => {},
} = {}) {
  const ws = path.resolve(workspace);
  const manifestAbs = path.isAbsolute(manifestPath) ? manifestPath : path.resolve(ws, manifestPath);
  if (!existsSync(manifestAbs)) {
    const err = new Error(`verification manifest missing: ${manifestPath}`);
    err.code = "MANIFEST_MISSING";
    throw err;
  }
  const recorded = readRecordedRunIds(ws);
  const runs = listWorkflowRuns({ repo, workflow, limit, env, gh });
  const successful = selectSuccessfulRuns(runs);
  const explicitRunId = runId === null || runId === undefined || String(runId).trim() === "" ? null : String(runId).trim();

  if (explicitRunId && recorded.has(explicitRunId)) {
    return {
      ok: true,
      skipped: true,
      reason: "already-ingested",
      repo,
      workflow,
      runId: explicitRunId,
      iterationId: `ci-${explicitRunId}`,
      checked: runs.length,
      successful: successful.length,
      recordedRunIds: [...recorded].sort(),
    };
  }

  let candidates = successful.filter((row) => !recorded.has(String(row.databaseId)));
  if (explicitRunId) {
    const exact = candidates.find((row) => String(row.databaseId) === explicitRunId);
    if (!exact) {
      const raw = runs.find((row) => String(row.databaseId) === explicitRunId);
      const detail = raw ? `status=${raw.status ?? "?"} conclusion=${raw.conclusion ?? "?"}` : "not found in recent runs";
      const err = new Error(`run ${explicitRunId} is not a completed successful ${workflow} run in ${repo} (${detail})`);
      err.code = "RUN_NOT_SUCCESSFUL";
      throw err;
    }
    candidates = [exact];
  }

  if (candidates.length === 0) {
    return {
      ok: true,
      skipped: true,
      reason: "no-new-successful-run",
      repo,
      workflow,
      runId: null,
      iterationId: null,
      checked: runs.length,
      successful: successful.length,
      recordedRunIds: [...recorded].sort(),
    };
  }

  const target = candidates[0];
  const selectedRunId = String(target.databaseId);
  const iterationId = `ci-${selectedRunId}`;
  const selectedCommit = String(target.headSha || commit || gitHead(ws)).trim();
  const selectedRunUrl = runUrlFor(repo, selectedRunId, target);
  const branch = target.headBranch || null;

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      skipped: false,
      ingested: false,
      repo,
      workflow,
      runId: selectedRunId,
      iterationId,
      commit: selectedCommit,
      branch,
      runUrl: selectedRunUrl,
      wouldWrite: {
        iterationDir: `verification/iterations/${iterationId}`,
        indexFile: "verification/iterations/index.json",
      },
      checked: runs.length,
      successful: successful.length,
      recordedRunIds: [...recorded].sort(),
    };
  }

  log(`selected run ${selectedRunId} (${selectedCommit.slice(0, 9)}) → ${iterationId}`);
  const downloadDir = mkdtempSync(path.join(os.tmpdir(), "tide-verification-ingest-latest-"));
  try {
    const dl = download({ repo, runId: selectedRunId, dest: downloadDir });
    if (!dl?.ok) throw new Error(`download failed: ${dl?.error || "unknown"}`);
    const resultFiles = [dl.nodeResults, dl.playwrightReport].filter(Boolean);
    if (resultFiles.length === 0) throw new Error("artifact contained neither node-results.json nor playwright.json");
    log(`downloaded artifact: ${resultFiles.join(", ")}`);
    const outDir = path.join(ws, "verification", "iterations", iterationId);
    const res = sync({
      workspace: ws,
      manifestPath,
      resultFiles,
      outDir,
      iterationId,
      commit: selectedCommit,
      branch,
      runId: selectedRunId,
      repo,
      runUrl: selectedRunUrl,
      force: true,
      updateWorkspace: true,
      evidenceRoot,
    });
    const verdict = res?.verdict ?? res?.iteration?.verdict ?? "unknown";
    const customerVisible = Boolean(res?.iteration?.bundle?.customerVisible ?? res?.bundle?.customerView?.visible ?? false);
    return {
      ok: res?.ok === true && verdict === "pass",
      ingested: true,
      skipped: false,
      repo,
      workflow,
      runId: selectedRunId,
      iterationId: res?.iteration?.iterationId ?? iterationId,
      commit: selectedCommit,
      runUrl: selectedRunUrl,
      verdict,
      customerVisible,
      iterationDir: res?.iterationDir ?? outDir,
      evidenceCopyDir: res?.evidenceCopyDir ?? null,
      sidecarFiles: res?.sidecarFiles ?? [],
      indexFile: res?.indexFile ?? path.join(ws, "verification", "iterations", "index.json"),
      summary: res?.iteration?.summary ?? null,
    };
  } finally {
    rmSync(downloadDir, { recursive: true, force: true });
  }
}

export { TIDE_VERIFICATION_INDEX_SCHEMA };

// ── LaunchAgent plist / command assembly ───────────────────────────────────
// Kept pure so tests can assert the generated plist and ProgramArguments
// without touching ~/Library/LaunchAgents or launchctl.

export function autoIngestLogFile({ homeDir = os.homedir() } = {}) {
  return path.join(homeDir, ".facet", "logs", AUTO_INGEST_LOG_BASENAME);
}

export function buildAutoIngestArgs({
  nodeBin = process.execPath,
  scriptPath,
  workspace,
  evidenceRoot = null,
  repo = null,
  workflow = null,
  dryRun = false,
  noPush = false,
} = {}) {
  const args = [nodeBin, scriptPath, "--workspace", path.resolve(workspace)];
  if (evidenceRoot) args.push("--evidence-root", path.resolve(evidenceRoot));
  if (repo) args.push("--repo", repo);
  if (workflow) args.push("--workflow", workflow);
  if (dryRun) args.push("--dry-run");
  if (noPush) args.push("--no-push");
  return args;
}

const xmlEscape = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");

export function renderAutoIngestPlist({
  label = AUTO_INGEST_LABEL,
  nodeBin = process.execPath,
  scriptPath,
  workspace,
  evidenceRoot = null,
  repo = null,
  workflow = null,
  intervalSeconds = AUTO_INGEST_INTERVAL_SECONDS,
  homeDir = os.homedir(),
  logFile = autoIngestLogFile({ homeDir }),
  pathEnv = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
} = {}) {
  const args = buildAutoIngestArgs({ nodeBin, scriptPath, workspace, evidenceRoot, repo, workflow });
  const argXml = args.map((a) => `    <string>${xmlEscape(a)}</string>`).join("\n");
  const envLines = [
    `    <key>HOME</key><string>${xmlEscape(homeDir)}</string>`,
    `    <key>PATH</key><string>${xmlEscape(pathEnv)}</string>`,
    ...(evidenceRoot ? [`    <key>FACET_EVIDENCE_DIR</key><string>${xmlEscape(path.resolve(evidenceRoot))}</string>`] : []),
  ].join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${xmlEscape(label)}</string>
  <key>ProgramArguments</key>
  <array>
${argXml}
  </array>
  <key>WorkingDirectory</key><string>${xmlEscape(path.resolve(workspace))}</string>
  <key>EnvironmentVariables</key>
  <dict>
${envLines}
  </dict>
  <key>StartInterval</key><integer>${Number(intervalSeconds) > 0 ? Number(intervalSeconds) : AUTO_INGEST_INTERVAL_SECONDS}</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>${xmlEscape(logFile)}</string>
  <key>StandardErrorPath</key><string>${xmlEscape(logFile)}</string>
</dict>
</plist>
`;
}