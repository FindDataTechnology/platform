#!/usr/bin/env node
// Central GitHub CI verifier for fast-sprint batches (Tide).
//
// WHY THIS EXISTS
// ---------------
// fast-sprint used to let every packet session run its own tests and then
// merge+push main packet-by-packet. There was no batch-wide CI verdict and no
// GitHub Actions evidence: "green" meant a local command in a private
// worktree. This script is the one central verifier for a sprint landing tree:
//
//   1. cut a public snapshot from the verified commit (make-public-snapshot)
//   2. push it to a throwaway preview branch on FindDataTechnology/platform
//   3. dispatch the fast-sprint verification workflow on that branch and wait for its conclusion
//   4. emit a single JSON verdict (run id, URL, job conclusions) on stdout
//   5. delete the preview branch and all temp dirs/refs
//
// A missing `gh`, failed snapshot, unreachable GitHub, or red CI is a hard
// failure (non-zero exit); there is deliberately NO local fallback that could
// turn an unverified batch into a green landing.
//
// The sprint kernel runs this once per batch on the landing worktree (latest
// remote main + integration branch) and stores the JSON as durable evidence in
// docs/tide/sprints/<sprintId>/central-verification-<batchId>.json.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { isEntrypoint } from "./lib/entrypoint.mjs";
import { ingestVerificationRun, TIDE_VERIFICATION_DEFAULT_MANIFEST } from "../lib/tide-verification.js";

export const CENTRAL_VERIFY_SCHEMA = "tide-sprint-central-verify/1";
const DEFAULT_REPO = "FindDataTechnology/platform";
// fast-sprint batches are verified by the same full ci.yml all landings use;
// the dedicated tide-sprint-verify.yml remains an explicit fallback via --workflow.
const DEFAULT_WORKFLOW = "ci.yml";
const DEFAULT_GITHUB_URL = "git@github.com:FindDataTechnology/platform.git";

export function safeRefPart(value, fallback = "batch") {
  const cleaned = String(value ?? "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return cleaned || fallback;
}

export function buildPreviewRef({ sprintId, batchId }) {
  return `preview/tide-sprint-${safeRefPart(sprintId, "sprint")}-${safeRefPart(batchId, "batch")}`;
}

function spawnRun(command, args, { cwd = null, env = process.env, timeoutMs = 60_000 } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, {
        cwd: cwd || undefined,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
    } catch (err) {
      resolve({ ok: false, status: null, timedOut: false, stdout: "", stderr: "", error: String(err?.message ?? err) });
      return;
    }
    let stdout = "";
    let stderr = "";
    const maxBuffer = 4 * 1024 * 1024;
    const append = (current, chunk) => {
      const next = current + chunk.toString("utf8");
      return next.length > maxBuffer ? next.slice(-maxBuffer) : next;
    };
    let settled = false;
    let timedOut = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        ok: !result.timedOut && result.status === 0,
        status: result.status ?? null,
        timedOut: Boolean(result.timedOut),
        stdout: stdout.trim(),
        stderr: stderr.trim(),
        error: result.error ? String(result.error?.message ?? result.error) : null,
      });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (child.pid && process.platform !== "win32") process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch { /* ignore */ }
      finish({ status: null, timedOut: true, error: "timeout" });
    }, Math.max(1000, Number(timeoutMs) || 60_000));
    child.stdout?.on("data", (chunk) => { stdout = append(stdout, chunk); });
    child.stderr?.on("data", (chunk) => { stderr = append(stderr, chunk); });
    child.on("error", (err) => finish({ status: null, timedOut, error: err }));
    child.on("close", (code) => finish({ status: code, timedOut, error: timedOut ? "timeout" : null }));
  });
}

function tailOf(result, max = 1200) {
  return [result?.stderr, result?.stdout].filter(Boolean).join("\n").trim().slice(-max);
}

function parseJsonOutput(result) {
  if (!result?.ok) return null;
  try {
    return JSON.parse(result.stdout);
  } catch {
    return null;
  }
}

function normalizeJobs(jobs) {
  if (!Array.isArray(jobs)) return [];
  return jobs.map((job) => ({
    name: job?.name ?? null,
    status: job?.status ?? null,
    conclusion: job?.conclusion ?? null,
  }));
}

/**
 * Cut a snapshot, run the central GitHub Actions workflow on a preview branch, wait for the
 * verdict, and return the evidence object. All side effects are injectable via
 * `run` / `sleep` / `now` so the flow can be unit-tested without GitHub.
 */
export async function verifyWithGitHubPreview({
  repoRoot,
  sprintId = "sprint",
  batchId = "batch",
  repo = DEFAULT_REPO,
  workflow = DEFAULT_WORKFLOW,
  githubUrl = null,
  timeoutMs = 3_600_000,
  pollMs = 15_000,
  env = process.env,
  run = spawnRun,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = Date.now,
  log = () => {},
  keepPreviewBranch = false,
  evidenceRoot = null,
  ingestVerification = null,
  manifestPath = TIDE_VERIFICATION_DEFAULT_MANIFEST,
} = {}) {
  const startedAtMs = now();
  const startedAt = new Date(startedAtMs).toISOString();
  const deadline = startedAtMs + Math.max(60_000, Number(timeoutMs) - 120_000);
  const previewRef = buildPreviewRef({ sprintId, batchId });
  const localRef = `refs/${previewRef}`;
  const outRel = path.join("dist-opensource", "preview", safeRefPart(previewRef, "preview"));
  const snapshotDir = path.join(repoRoot, outRel);
  const ghRepo = repo || DEFAULT_REPO;
  const ghWorkflow = workflow || DEFAULT_WORKFLOW;
  const remoteUrl = githubUrl || (ghRepo === DEFAULT_REPO ? DEFAULT_GITHUB_URL : `git@github.com:${ghRepo}.git`);
  const warnings = [];
  let cloneDir = null;
  let pushed = false;
  let snapshotCreated = false;
  let runId = null;
  let verifiedCommit = null;
  let snapshotCommit = null;

  const base = () => ({
    schema: CENTRAL_VERIFY_SCHEMA,
    provider: "github-actions",
    repo: ghRepo,
    workflow: ghWorkflow,
    ref: previewRef,
    verifiedCommit,
    snapshotCommit,
    runId,
    startedAt,
    durationMs: Math.max(0, now() - startedAtMs),
  });

  const cleanup = async () => {
    if (cloneDir) {
      if (pushed && !keepPreviewBranch) {
        const del = await run("git", ["-C", cloneDir, "push", "origin", "--delete", previewRef], { env, timeoutMs: 120_000 });
        if (!del.ok) warnings.push(`preview branch delete failed: ${tailOf(del, 300)}`);
      }
      try { fs.rmSync(cloneDir, { recursive: true, force: true }); } catch { /* best effort */ }
      cloneDir = null;
    }
    if (snapshotCreated) {
      try { fs.rmSync(snapshotDir, { recursive: true, force: true }); } catch { /* best effort */ }
      snapshotCreated = false;
    }
    if (repoRoot) {
      const delRef = await run("git", ["-C", repoRoot, "update-ref", "-d", localRef], { env, timeoutMs: 15_000 });
      if (!delRef.ok) warnings.push(`local preview ref cleanup failed: ${tailOf(delRef, 200)}`);
    }
  };

  const fail = async (code, message, { status = "error", extra = {}, logTail = null } = {}) => {
    await cleanup();
    return {
      ...base(),
      ...extra,
      ok: false,
      status,
      error: { code, message: String(message).slice(0, 1200), ...(logTail ? { logTail } : {}) },
      finishedAt: new Date(now()).toISOString(),
      durationMs: Math.max(0, now() - startedAtMs),
      verifiedCommit,
      snapshotCommit,
      runId,
      ...(warnings.length ? { warnings } : {}),
    };
  };

  try {
    // 0. Verify inputs exist and pin the commit under test.
    if (!repoRoot || !fs.existsSync(repoRoot)) return fail("REPO_MISSING", `repoRoot not found: ${String(repoRoot ?? "")}`);
    const head = await run("git", ["-C", repoRoot, "rev-parse", "HEAD"], { env, timeoutMs: 15_000 });
    if (!head.ok) return fail("GIT_HEAD_FAILED", "cannot read HEAD of landing worktree", { logTail: tailOf(head) });
    verifiedCommit = head.stdout.trim();
    log(`verified commit ${verifiedCommit.slice(0, 9)}`);

    // 1. Make a temporary ref for snapshot export, then cut the snapshot. The
    // snapshot is stacked on the public repo's main (fast-forward-able commit)
    // so we can push it to an isolated preview branch without force.
    const updateRef = await run("git", ["-C", repoRoot, "update-ref", localRef, verifiedCommit], { env, timeoutMs: 15_000 });
    if (!updateRef.ok) return fail("PREVIEW_REF_FAILED", "cannot create local preview ref", { logTail: tailOf(updateRef) });
    try { fs.rmSync(snapshotDir, { recursive: true, force: true }); } catch { /* ignore */ }
    const snapshot = await run(process.execPath, [
      path.join(repoRoot, "scripts", "make-public-snapshot.mjs"),
      "--ref", localRef,
      "--out", outRel,
      "--stack", remoteUrl,
    ], {
      cwd: repoRoot,
      env: { ...env, SNAPSHOT_SKIP_FRESHNESS_CHECK: "1" },
      timeoutMs: 900_000,
    });
    snapshotCreated = true;
    if (!snapshot.ok || !fs.existsSync(path.join(snapshotDir, ".git"))) {
      return fail("SNAPSHOT_FAILED", `public snapshot failed (exit ${snapshot.status ?? snapshot.error ?? "?"})`, { logTail: tailOf(snapshot, 1600) });
    }
    log("snapshot ready");

    // 2. Clone the snapshot into an isolated throwaway repo and push only a
    // preview branch to the public CI repo (never main).
    cloneDir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-sprint-central-verify-"));
    const clone = await run("git", ["clone", "-q", "--no-hardlinks", snapshotDir, cloneDir], { env, timeoutMs: 180_000 });
    if (!clone.ok) return fail("CLONE_FAILED", "snapshot clone failed", { logTail: tailOf(clone) });
    const setUrl = await run("git", ["-C", cloneDir, "remote", "set-url", "origin", remoteUrl], { env, timeoutMs: 15_000 });
    if (!setUrl.ok) return fail("CLONE_FAILED", "cannot set snapshot remote", { logTail: tailOf(setUrl) });
    const snapHead = await run("git", ["-C", cloneDir, "rev-parse", "HEAD"], { env, timeoutMs: 15_000 });
    if (!snapHead.ok) return fail("CLONE_FAILED", "cannot read snapshot HEAD", { logTail: tailOf(snapHead) });
    snapshotCommit = snapHead.stdout.trim();
    const push = await run("git", ["-C", cloneDir, "push", "-q", "origin", `HEAD:refs/heads/${previewRef}`], { env, timeoutMs: 180_000 });
    if (!push.ok) return fail("PREVIEW_PUSH_FAILED", "pushing preview branch to public CI repo failed", { logTail: tailOf(push) });
    pushed = true;
    log(`pushed ${previewRef} (${snapshotCommit.slice(0, 9)})`);

    // 3. Dispatch the workflow on the preview branch, then find THIS commit's run.
    const dispatch = await run("gh", ["workflow", "run", ghWorkflow, "-R", ghRepo, "--ref", previewRef], { env, timeoutMs: 60_000 });
    if (!dispatch.ok) return fail("CI_DISPATCH_FAILED", `gh workflow run failed: ${tailOf(dispatch, 400)}`);
    let runRow = null;
    for (let i = 0; i < 20; i += 1) {
      const listed = await run("gh", [
        "run", "list", "-R", ghRepo,
        "--workflow", ghWorkflow,
        "--branch", previewRef,
        "--limit", "20",
        "--json", "databaseId,headSha,status,conclusion,url,event",
      ], { env, timeoutMs: 60_000 });
      const rows = parseJsonOutput(listed);
      if (Array.isArray(rows)) {
        runRow = rows.find((row) => row?.headSha === snapshotCommit && (row?.event === "workflow_dispatch" || row?.event === "push")) || null;
        if (runRow) break;
      }
      if (now() >= deadline) break;
      await sleep(Math.min(Number(pollMs) || 5000, 5000));
    }
    if (!runRow?.databaseId) return fail("CI_RUN_NOT_FOUND", `dispatched ${workflow} but could not find a run for the preview commit`);
    runId = Number(runRow.databaseId);
    log(`ci run ${runId} ${runRow.url ?? ""}`);

    // 4. Poll the run to completion (bounded by the kernel verify timeout).
    let view = null;
    for (;;) {
      const polled = await run("gh", [
        "run", "view", String(runId), "-R", ghRepo,
        "--json", "status,conclusion,url,headSha,jobs",
      ], { env, timeoutMs: 60_000 });
      view = parseJsonOutput(polled);
      if (view && view.status === "completed") break;
      if (now() >= deadline) {
        await run("gh", ["run", "cancel", String(runId), "-R", ghRepo], { env, timeoutMs: 30_000 });
        return await fail("CI_TIMEOUT", `GitHub Actions run ${runId} did not complete within ${Math.round((Number(timeoutMs) || 0) / 60000)} min`, {
          status: "timeout",
          extra: { runUrl: runRow.url ?? null, conclusion: view?.conclusion ?? null, jobs: normalizeJobs(view?.jobs) },
        });
      }
      await sleep(Math.max(1000, Number(pollMs) || 15_000));
    }
    const conclusion = view?.conclusion ?? null;
    const ok = conclusion === "success";
    const evidence = {
      ...base(),
      ok,
      status: ok ? "passed" : "failed",
      runId,
      runUrl: view?.url ?? runRow.url ?? null,
      conclusion,
      jobs: normalizeJobs(view?.jobs),
      finishedAt: new Date(now()).toISOString(),
      durationMs: Math.max(0, now() - startedAtMs),
      verifiedCommit,
      snapshotCommit,
      ...(ok ? {} : { error: { code: "CI_RED", message: `GitHub Actions ${workflow} concluded ${conclusion ?? "unknown"}` } }),
    };

    // 5. CI is green: when the repo carries the verification manifest, ingest
    // the tide-verification-evidence artifact BEFORE the preview branch is
    // cleaned up. Failure to ingest is fail-closed: an un-evidenced batch must
    // not pass central verification.
    let verificationIngest = null;
    let ingestFailure = null;
    const manifestAbs = path.join(repoRoot, manifestPath);
    if (ok && fs.existsSync(manifestAbs)) {
      const targetEvidenceRoot = evidenceRoot || env?.FACET_EVIDENCE_DIR || null;
      const ingestFn = typeof ingestVerification === "function"
        ? ingestVerification
        : (opts) => ingestVerificationRun({ ...opts, updateWorkspace: false, log });
      const ingestInput = {
        repo: ghRepo,
        runId,
        commit: snapshotCommit,
        workspace: repoRoot,
        manifestPath,
        iterationId: `ci-${runId}`,
        evidenceRoot: targetEvidenceRoot,
        updateWorkspace: false,
        runUrl: evidence.runUrl,
        log,
      };
      try {
        const res = await ingestFn(ingestInput);
        const verdict = res?.verdict ?? res?.iteration?.verdict ?? null;
        const customerVisible = Boolean(res?.iteration?.bundle?.customerVisible ?? res?.bundle?.customerView?.visible ?? false);
        verificationIngest = {
          ok: res?.ok === true && verdict === "pass",
          iterationId: res?.iteration?.iterationId ?? res?.iterationId ?? `ci-${runId}`,
          evidenceCopyDir: res?.evidenceCopyDir ?? null,
          verdict,
          customerVisible,
        };
        if (!verificationIngest.ok) {
          ingestFailure = {
            code: "VERIFICATION_INGEST_FAILED",
            message: `verification ingest did not produce a passing iteration (verdict=${verdict ?? "unknown"})`,
          };
        }
      } catch (err) {
        verificationIngest = {
          ok: false,
          iterationId: `ci-${runId}`,
          evidenceCopyDir: null,
          verdict: null,
          customerVisible: false,
        };
        ingestFailure = {
          code: "VERIFICATION_INGEST_FAILED",
          message: String(err?.message ?? err).slice(0, 1200),
        };
      }
    }

    await cleanup();
    if (warnings.length) evidence.warnings = warnings;
    if (verificationIngest) evidence.verificationIngest = verificationIngest;
    if (ingestFailure) {
      evidence.ok = false;
      evidence.status = "failed";
      evidence.error = ingestFailure;
    }
    return evidence;
  } catch (err) {
    return await fail("VERIFIER_CRASHED", String(err?.message ?? err));
  }
}

function parseCliArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--repo") out.repo = argv[++i];
    else if (arg === "--workflow") out.workflow = argv[++i];
    else if (arg === "--timeout-ms") out.timeoutMs = Number(argv[++i]);
    else if (arg === "--poll-ms") out.pollMs = Number(argv[++i]);
    else if (arg === "--keep-preview-branch") out.keepPreviewBranch = true;
    else if (arg === "--evidence-root") out.evidenceRoot = argv[++i];
    else if (arg === "--help") out.help = true;
  }
  return out;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    console.error("usage: node scripts/tide-sprint-central-verify.mjs [--repo owner/name] [--workflow ci.yml] [--timeout-ms N] [--poll-ms N] [--evidence-root <dir>]");
    process.exit(0);
  }
  const env = process.env;
  const evidence = await verifyWithGitHubPreview({
    repoRoot: process.cwd(),
    sprintId: env.TIDE_SPRINT_ID || "sprint",
    batchId: env.TIDE_SPRINT_BATCH_ID || `batch-${Date.now().toString(36)}`,
    repo: args.repo || env.TIDE_CENTRAL_VERIFY_REPO || DEFAULT_REPO,
    workflow: args.workflow || env.TIDE_CENTRAL_VERIFY_WORKFLOW || DEFAULT_WORKFLOW,
    githubUrl: env.TIDE_CENTRAL_VERIFY_GITHUB_URL || null,
    timeoutMs: args.timeoutMs || Number(env.TIDE_SPRINT_VERIFY_TIMEOUT_MS) || 3_600_000,
    pollMs: args.pollMs || Number(env.TIDE_CENTRAL_VERIFY_POLL_MS) || 15_000,
    keepPreviewBranch: Boolean(args.keepPreviewBranch),
    evidenceRoot: args.evidenceRoot || env.FACET_EVIDENCE_DIR || null,
    log: (line) => console.error(`[central-verify] ${line}`),
  });
  console.log(JSON.stringify(evidence));
  if (evidence.ok) process.exit(0);
  process.exit(evidence.status === "failed" ? 1 : 2);
}

if (isEntrypoint(import.meta.url)) main();