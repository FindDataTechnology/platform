// Batch CI evidence and explicit release approvals.
//
// A batch is verified once on the exact integration commit. Individual packets
// are never landed on their own. Landing main requires:
//   1. the integration batch contains one or more integrated packets;
//   2. a passed CI run bound to the exact integration commit SHA from an
//      allowed provider; and
//   3. a recorded release approval.

import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

export const CI_RUN_SCHEMA = "tide-ci-run/1";
export const RELEASE_RECORD_SCHEMA = "tide-release-record/1";
export const RELEASE_GATE_SCHEMA = "tide-release-gate/1";

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function nowIso(ts = Date.now()) {
  return new Date(ts).toISOString();
}

function sha256(value) {
  return createHash("sha256").update(String(value ?? ""), "utf8").digest("hex");
}

function tail(value, limit = 4000) {
  const s = String(value ?? "");
  return s.length > limit ? s.slice(-limit) : s;
}

export function nextCiRunId(sprint = {}) {
  const existing = Array.isArray(sprint.ciRuns) ? sprint.ciRuns.length : 0;
  return `ci-${String(existing + 1).padStart(3, "0")}`;
}

export function nextReleaseId(sprint = {}) {
  const existing = Array.isArray(sprint.releases) ? sprint.releases.length : 0;
  return `rel-${String(existing + 1).padStart(3, "0")}`;
}

export function integrationHeadSha(sprint = {}) {
  return text(
    sprint.integration?.head
    || sprint.integration?.headSha
    || sprint.integration?.mergeSha
    || sprint.integration?.commitSha
    || sprint.integration?.landedSha
    || "",
  );
}

export function integrationWorktreeDir(sprint = {}) {
  return text(sprint.integration?.worktree || sprint.integration?.worktreeDir || sprint.integration?.dir || "");
}

export function appendCiRun(sprint, record) {
  const runs = Array.isArray(sprint.ciRuns) ? sprint.ciRuns.slice() : [];
  const entry = {
    schema: CI_RUN_SCHEMA,
    id: text(record.id) || nextCiRunId(sprint),
    provider: text(record.provider) || "local",
    sha: text(record.sha),
    integrationSha: text(record.integrationSha || record.sha),
    workflow: text(record.workflow) || null,
    branch: text(record.branch) || null,
    ref: text(record.ref) || null,
    runId: record.runId ?? null,
    runUrl: text(record.runUrl) || null,
    command: text(record.command) || null,
    status: text(record.status) || "failed",
    conclusion: text(record.conclusion) || null,
    exitCode: record.exitCode ?? null,
    startedAt: record.startedAt ?? null,
    finishedAt: record.finishedAt ?? null,
    artifactDigests: Array.isArray(record.artifactDigests) ? record.artifactDigests : [],
    logDigest: text(record.logDigest) || null,
    logTail: text(record.logTail) || null,
    error: record.error ?? null,
  };
  runs.push(entry);
  sprint.ciRuns = runs.slice(-100);
  return entry;
}

export function ciRunDigest(entry) {
  return sha256(JSON.stringify({ provider: entry.provider, sha: entry.sha, workflow: entry.workflow ?? null, status: entry.status, runId: entry.runId ?? null, logDigest: entry.logDigest ?? null }));
}

export function runLocalCi(sprint = {}, { command = null, cwd = null, timeoutMs = 1800000, env = process.env } = {}) {
  const verifyCommand = text(command) || text(sprint.integration?.verifyCommand) || text(sprint.verifyCommand);
  const sha = integrationHeadSha(sprint);
  const startedAt = nowIso();
  const started = Date.now();
  if (!verifyCommand) {
    const entry = appendCiRun(sprint, { provider: "local", sha, command: null, status: "failed", startedAt, finishedAt: nowIso(), error: { code: "CI_COMMAND_MISSING", message: "no batch CI/verify command configured" } });
    return { ok: false, run: entry, error: entry.error };
  }
  const workdir = cwd || integrationWorktreeDir(sprint) || sprint.repoRoot || process.cwd();
  if (!fs.existsSync(workdir)) {
    const error = { code: "CI_WORKTREE_MISSING", message: `integration worktree does not exist: ${workdir}` };
    const entry = appendCiRun(sprint, { provider: "local", sha, command: verifyCommand, status: "failed", startedAt, finishedAt: nowIso(), error });
    return { ok: false, run: entry, error };
  }
  const res = spawnSync(verifyCommand, { cwd: workdir, shell: true, encoding: "utf8", timeout: timeoutMs, env: { ...env, TIDE_CI_SHA: sha || "", TIDE_CI_PROVIDER: "local" }, maxBuffer: 32 * 1024 * 1024 });
  const finishedAt = nowIso();
  const output = `${res.stdout || ""}\n${res.stderr || ""}`;
  const ok = res.status === 0 && !res.error;
  const entry = appendCiRun(sprint, {
    provider: "local",
    sha,
    command: verifyCommand,
    status: ok ? "passed" : "failed",
    conclusion: ok ? "success" : (res.error?.code || `exit-${res.status}`),
    exitCode: res.status ?? null,
    startedAt,
    finishedAt,
    logDigest: `sha256:${sha256(output)}`,
    logTail: tail(output),
    error: ok ? null : { code: "CI_COMMAND_FAILED", message: res.error?.message || `verify command exited with ${res.status}`, exitCode: res.status ?? null },
  });
  return { ok, run: entry, error: entry.error, durationMs: Date.now() - started };
}

function execGhDefault(args, { cwd = null, timeoutMs = 60000 } = {}) {
  const res = spawnSync("gh", args, { cwd: cwd || undefined, encoding: "utf8", timeout: timeoutMs });
  return { status: res.status ?? 1, stdout: res.stdout || "", stderr: res.stderr || "", error: res.error ? { code: res.error.code, message: res.error.message } : null };
}

function parseGhJson(stdout, fallback) {
  try { return JSON.parse(String(stdout || "").trim()); } catch { return fallback; }
}

function remoteUrlFor(repoDir, remote = "origin") {
  const res = spawnSync("git", ["-C", repoDir, "remote", "get-url", remote], { encoding: "utf8" });
  if (res.status !== 0) return null;
  return text(res.stdout);
}

function isGithubUrl(url) {
  return /github\.com[:/]/i.test(String(url || ""));
}

/**
 * Trigger and observe a GitHub Actions workflow for the exact integration SHA.
 * The workflow must be runnable via `workflow_dispatch` and accept a `sha`
 * input (or check out the pushed ref); the run is matched by `headSha === sha`.
 */
export function runGithubActionsCi(sprint = {}, {
  workflow = null,
  ref = null,
  remote = "origin",
  repoDir = null,
  runner = null,
  timeoutMs = 30 * 60 * 1000,
  pollMs = 5000,
  wait = true,
  env = process.env,
} = {}) {
  const sha = integrationHeadSha(sprint);
  const startedAt = nowIso();
  const gh = runner || ((args, opts) => execGhDefault(args, opts));
  const workflowFile = text(workflow) || text(sprint.integration?.ciWorkflow) || text(env.TIDE_CI_WORKFLOW);
  if (!sha) {
    const error = { code: "CI_SHA_MISSING", message: "integration head SHA is missing" };
    const entry = appendCiRun(sprint, { provider: "github-actions", sha: "", workflow: workflowFile || null, status: "failed", startedAt, finishedAt: nowIso(), error });
    return { ok: false, run: entry, error };
  }
  if (!workflowFile) {
    const error = { code: "CI_WORKFLOW_MISSING", message: "github-actions provider requires --workflow or integration.ciWorkflow" };
    const entry = appendCiRun(sprint, { provider: "github-actions", sha, workflow: null, status: "failed", startedAt, finishedAt: nowIso(), error });
    return { ok: false, run: entry, error };
  }
  const workdir = repoDir || integrationWorktreeDir(sprint) || sprint.repoRoot || process.cwd();
  const remoteName = text(remote) || text(sprint.integration?.ciRemote) || text(sprint.integration?.landRemote) || "origin";
  const remoteUrl = runner ? text(env.TIDE_CI_REMOTE_URL || "https://github.com/example/repo.git") : remoteUrlFor(workdir, remoteName);
  if (!remoteUrl || !isGithubUrl(remoteUrl)) {
    const error = { code: "CI_REMOTE_NOT_GITHUB", message: `CI provider github-actions requires a GitHub remote (${remoteName}: ${remoteUrl || "missing"})` };
    const entry = appendCiRun(sprint, { provider: "github-actions", sha, workflow: workflowFile, status: "failed", startedAt, finishedAt: nowIso(), error });
    return { ok: false, run: entry, error };
  }
  const refName = text(ref) || `tide-ci/${sha.slice(0, 12)}`;
  if (runner) {
    // Tests inject a runner; no real push is performed.
  } else {
    const push = spawnSync("git", ["-C", workdir, "push", "--force", remoteName, `HEAD:refs/heads/${refName}`], { encoding: "utf8", timeout: 120000 });
    if (push.status !== 0) {
      const error = { code: "CI_PUSH_FAILED", message: `failed to push integration head to ${remoteName}/${refName}: ${tail(push.stderr || push.stdout, 1000)}` };
      const entry = appendCiRun(sprint, { provider: "github-actions", sha, workflow: workflowFile, branch: refName, ref: refName, status: "failed", startedAt, finishedAt: nowIso(), error });
      return { ok: false, run: entry, error };
    }
  }
  const dispatch = gh(["workflow", "run", workflowFile, "--ref", refName, "-f", `sha=${sha}`], { cwd: workdir });
  if (dispatch.status !== 0) {
    const error = { code: "CI_DISPATCH_FAILED", message: `gh workflow run failed: ${tail(dispatch.stderr || dispatch.stdout, 1000)}`, detail: dispatch.error ?? null };
    const entry = appendCiRun(sprint, { provider: "github-actions", sha, workflow: workflowFile, branch: refName, ref: refName, status: "failed", startedAt, finishedAt: nowIso(), error });
    return { ok: false, run: entry, error };
  }
  let run = null;
  const deadline = Date.now() + Math.max(0, Number(timeoutMs) || 0);
  const queryRuns = () => {
    const listed = gh(["run", "list", "--workflow", workflowFile, "--branch", refName, "--limit", "10", "--json", "databaseId,headSha,status,conclusion,url,createdAt,updatedAt"], { cwd: workdir });
    if (listed.status !== 0) return { ok: false, raw: listed };
    const items = parseGhJson(listed.stdout, []);
    if (!Array.isArray(items)) return { ok: true, items: [] };
    const matching = items
      .filter((item) => text(item.headSha) === sha)
      .sort((a, b) => Number(b.databaseId || 0) - Number(a.databaseId || 0));
    return { ok: true, items: matching };
  };
  while (true) {
    const listed = queryRuns();
    if (listed.ok && listed.items.length) {
      const item = listed.items[0];
      const status = text(item.status);
      if (status === "completed") {
        run = { runId: item.databaseId ?? null, runUrl: text(item.url) || null, conclusion: text(item.conclusion) || "", status: text(item.conclusion) === "success" ? "passed" : "failed" };
        break;
      }
      run = { runId: item.databaseId ?? null, runUrl: text(item.url) || null, conclusion: null, status: "running" };
      if (!wait) break;
      if (Date.now() >= deadline) {
        const entry = appendCiRun(sprint, { provider: "github-actions", sha, workflow: workflowFile, branch: refName, ref: refName, runId: run.runId, runUrl: run.runUrl, status: "failed", startedAt, finishedAt: nowIso(), error: { code: "CI_TIMEOUT", message: `GitHub Actions run did not complete within ${timeoutMs}ms` } });
        return { ok: false, run: entry, error: entry.error };
      }
      spawnSync(process.execPath, ["-e", `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${Math.max(100, Number(pollMs) || 5000)})`], { timeout: (Number(pollMs) || 5000) + 1000 });
      continue;
    }
    if (!wait) break;
    if (Date.now() >= deadline) {
      const error = { code: "CI_RUN_NOT_FOUND", message: listed.ok ? "no GitHub Actions run found for integration SHA" : `gh run list failed: ${tail(listed.raw?.stderr || listed.raw?.stdout, 1000)}` };
      const entry = appendCiRun(sprint, { provider: "github-actions", sha, workflow: workflowFile, branch: refName, ref: refName, status: "failed", startedAt, finishedAt: nowIso(), error });
      return { ok: false, run: entry, error };
    }
    spawnSync(process.execPath, ["-e", `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${Math.max(100, Number(pollMs) || 5000)})`], { timeout: (Number(pollMs) || 5000) + 1000 });
  }
  if (!run) {
    const error = { code: "CI_RUN_NOT_FOUND", message: "GitHub Actions run was not observed yet; re-run `facet sprint ci --observe` after it starts" };
    const entry = appendCiRun(sprint, { provider: "github-actions", sha, workflow: workflowFile, branch: refName, ref: refName, status: "failed", startedAt, finishedAt: nowIso(), error });
    return { ok: false, run: entry, error };
  }
  const passed = run.status === "passed";
  const entry = appendCiRun(sprint, {
    provider: "github-actions",
    sha,
    workflow: workflowFile,
    branch: refName,
    ref: refName,
    runId: run.runId,
    runUrl: run.runUrl,
    status: run.status,
    conclusion: run.conclusion || null,
    exitCode: passed ? 0 : 1,
    startedAt,
    finishedAt: nowIso(),
    logDigest: `sha256:${sha256(JSON.stringify({ runId: run.runId, sha, conclusion: run.conclusion, runUrl: run.runUrl }))}`,
    error: passed ? null : { code: "CI_RUN_FAILED", message: `GitHub Actions run concluded ${run.conclusion || run.status}` },
  });
  return { ok: passed, run: entry, error: entry.error };
}

export function latestValidCiRun(sprint = {}, { sha = null, allowedProviders = null, workflow = null } = {}) {
  const targetSha = sha || integrationHeadSha(sprint);
  if (!targetSha) return null;
  const allowed = Array.isArray(allowedProviders) && allowedProviders.length ? new Set(allowedProviders) : null;
  const runs = Array.isArray(sprint.ciRuns) ? sprint.ciRuns : [];
  return runs
    .filter((run) => text(run.status) === "passed" && text(run.sha) === targetSha && run.conclusion !== "cancelled" && run.conclusion !== "cancelled")
    .filter((run) => !allowed || allowed.has(text(run.provider)))
    .filter((run) => !workflow || text(run.workflow) === text(workflow))
    .sort((a, b) => Number(new Date(b.finishedAt || 0)) - Number(new Date(a.finishedAt || 0)))[0] ?? null;
}

export function recordReleaseApproval(sprint, { by = "", note = "", ciRun = null, sha = null, source = "facet sprint release" } = {}) {
  const approver = text(by);
  if (!approver) return { ok: false, error: { code: "RELEASE_APPROVER_REQUIRED", message: "release approval requires --by <approver>" } };
  const integrationSha = text(sha) || integrationHeadSha(sprint);
  const record = {
    schema: RELEASE_RECORD_SCHEMA,
    id: nextReleaseId(sprint),
    approvedBy: approver,
    approvedAt: nowIso(),
    note: text(note) || null,
    sha: integrationSha || null,
    ciRunId: ciRun?.id ?? null,
    ciProvider: ciRun?.provider ?? null,
    ciRunUrl: ciRun?.runUrl ?? null,
    source,
  };
  sprint.releases = [...(Array.isArray(sprint.releases) ? sprint.releases : []), record].slice(-100);
  return { ok: true, approval: record };
}

export function evaluateReleaseGate(sprint = {}, governance = null, { allowNoRelease = false } = {}) {
  const errors = [];
  const releasePolicy = governance?.release ?? {};
  const mode = text(releasePolicy.mode) || "manual";
  const base = { schema: RELEASE_GATE_SCHEMA, checkedAt: nowIso(), integrationSha: integrationHeadSha(sprint), mode };
  if (releasePolicy.allowPerPacketLand) {
    errors.push({ code: "RELEASE_POLICY_INVALID", message: "per-packet land is forbidden" });
  }
  const integratedPackets = (Array.isArray(sprint.packets) ? sprint.packets : []).filter((p) => p.status === "integrated" || p.workflowState === "integrated" || p.workflowState === "ci_passed" || p.workflowState === "awaiting_release");
  if (!sprint.integration || !text(sprint.integration.mergeSha) && !text(sprint.integration.headSha) && !text(sprint.integration.branch)) {
    errors.push({ code: "RELEASE_INTEGRATION_MISSING", message: "no integration batch exists to release" });
  }
  if (!integratedPackets.length && !text(sprint.integration?.headSha)) {
    errors.push({ code: "RELEASE_NO_PACKETS", message: "integration has no integrated packets" });
  }
  const sha = integrationHeadSha(sprint);
  if (!sha) errors.push({ code: "RELEASE_SHA_MISSING", message: "integration head SHA is missing" });
  if (mode === "none") {
    errors.push({ code: "RELEASE_NOT_ALLOWED", message: "governance.release.mode=none: this workflow does not release to main" });
  }
  const allowedProviders = Array.isArray(releasePolicy.allowedCiProviders) ? releasePolicy.allowedCiProviders : null;
  const ciRun = mode === "none" ? null : latestValidCiRun(sprint, { sha, allowedProviders });
  if (mode !== "none" && releasePolicy.requiresBatchCi !== false && !ciRun) {
    const anyShaMatch = (Array.isArray(sprint.ciRuns) ? sprint.ciRuns : []).filter((r) => text(r.sha) === sha);
    if (anyShaMatch.length) {
      const last = anyShaMatch[anyShaMatch.length - 1];
      errors.push({ code: "RELEASE_CI_NOT_PASSED", message: `latest CI run on ${sha.slice(0, 12)} is ${last.status} (${last.provider})`, details: { ciRunId: last.id, status: last.status, provider: last.provider } });
    } else {
      const staleRuns = (Array.isArray(sprint.ciRuns) ? sprint.ciRuns : []).filter((r) => text(r.status) === "passed" && text(r.sha) && text(r.sha) !== sha);
      errors.push({ code: staleRuns.length ? "RELEASE_CI_SHA_MISMATCH" : "RELEASE_CI_REQUIRED", message: staleRuns.length ? `CI evidence is bound to ${text(staleRuns[staleRuns.length - 1].sha).slice(0, 12)}, not current integration head ${sha.slice(0, 12)}` : "no batch CI evidence for integration commit", details: staleRuns.length ? { expectedSha: sha, ciSha: staleRuns[staleRuns.length - 1].sha } : null });
    }
  }
  let approval = null;
  if (mode !== "none" && releasePolicy.requiresApproval !== false) {
    const approvals = (Array.isArray(sprint.releases) ? sprint.releases : []).filter((r) => r.approvedAt && (!r.sha || r.sha === sha));
    approval = approvals[approvals.length - 1] ?? null;
    if (!approval) errors.push({ code: "RELEASE_APPROVAL_REQUIRED", message: `explicit release approval required; run \`facet sprint release --id ${sprint.sprintId || "<sprintId>"} --approve --by <name>\`` });
  }
  if (mode !== "none" && approval && text(approval.sha) && sha && text(approval.sha) !== sha) {
    errors.push({ code: "RELEASE_APPROVAL_SHA_MISMATCH", message: "release approval was for a different integration commit" });
  }
  const ok = errors.length === 0 || (allowNoRelease && errors.every((e) => e.code === "RELEASE_NOT_ALLOWED"));
  return { ...base, ok, errors, code: ok ? null : errors[0].code, ciRun, approval, allowedProviders };
}

export function summarizeReleaseState(sprint = {}, governance = null) {
  const gate = evaluateReleaseGate(sprint, governance);
  return {
    integrationSha: integrationHeadSha(sprint),
    releaseMode: governance?.release?.mode ?? null,
    ciRuns: Array.isArray(sprint.ciRuns) ? sprint.ciRuns.slice(-10).map((r) => ({ id: r.id, provider: r.provider, sha: r.sha, status: r.status, runId: r.runId, runUrl: r.runUrl, finishedAt: r.finishedAt })) : [],
    releases: Array.isArray(sprint.releases) ? sprint.releases.slice(-10).map((r) => ({ id: r.id, approvedBy: r.approvedBy, approvedAt: r.approvedAt, sha: r.sha })) : [],
    gate,
  };
}

export default {
  CI_RUN_SCHEMA,
  RELEASE_RECORD_SCHEMA,
  RELEASE_GATE_SCHEMA,
  integrationHeadSha,
  integrationWorktreeDir,
  appendCiRun,
  ciRunDigest,
  runLocalCi,
  runGithubActionsCi,
  latestValidCiRun,
  recordReleaseApproval,
  evaluateReleaseGate,
  summarizeReleaseState,
};