// ── Facet work git delivery: node-side branch delivery + central integration ──
//
// Cross-machine development needs a durable handoff of code changes. A work
// task running on a remote node works in that node's project workspace (a git
// clone of the shared origin). After a successful turn, the node commits the
// workspace changes to a deterministic per-task branch and pushes it back to
// the shared origin:
//
//   refs/heads/facet-work/<safe task id>
//
// The central host (Goal Loop driver / verifier) fetches that branch and
// merges it into the canonical repo before running independent verification.
// Nothing here trusts the executor's self-report: delivery is an explicit git
// object with a sha and file list, and integration is a real git merge.

import { spawnSync } from "node:child_process";
import { domainScopeVerdict } from "../packages/facet-kernel/src/work.js";

const DEFAULT_BRANCH_PREFIX = "facet-work/";
const GIT_TIMEOUT_MS = 120_000;

function nonEmpty(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function truthy(value) {
  if (value === true) return true;
  const s = String(value ?? "").trim().toLowerCase();
  return s === "1" || s === "true" || s === "yes" || s === "on";
}

export function gitDeliveryConfig(env = process.env) {
  return {
    enabled: truthy(env?.FACET_WORK_GIT_DELIVERY),
    remote: nonEmpty(env?.FACET_WORK_GIT_REMOTE) ?? "origin",
    baseRef: nonEmpty(env?.FACET_WORK_GIT_BASE_REF) ?? "main",
    branchPrefix: nonEmpty(env?.FACET_WORK_GIT_BRANCH_PREFIX) ?? DEFAULT_BRANCH_PREFIX,
    reset: env?.FACET_WORK_GIT_RESET === "0" ? false : true,
    timeoutMs: Number.isFinite(Number(env?.FACET_WORK_GIT_TIMEOUT_MS))
      ? Math.max(1000, Math.floor(Number(env.FACET_WORK_GIT_TIMEOUT_MS)))
      : GIT_TIMEOUT_MS,
  };
}

export function safeTaskSegment(taskId) {
  const raw = String(taskId ?? "").trim();
  const safe = raw
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/\.{2,}/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "");
  if (!safe) throw Object.assign(new Error("taskId is required for a delivery branch"), { code: "TASK_ID_REQUIRED" });
  return safe;
}

export function deliveryBranchForTask(taskId, { prefix = DEFAULT_BRANCH_PREFIX } = {}) {
  const p = nonEmpty(prefix) ?? DEFAULT_BRANCH_PREFIX;
  return `${p}${safeTaskSegment(taskId)}`;
}

export function defaultGitExec(cwd, args, { env = {}, timeoutMs = GIT_TIMEOUT_MS } = {}) {
  const res = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      ...env,
    },
  });
  return {
    ok: !res.error && res.status === 0,
    code: typeof res.status === "number" ? res.status : null,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
    error: res.error ? String(res.error.message ?? res.error) : null,
  };
}

function gitError(action, res) {
  const detail = (res.stderr || res.stdout || res.error || "").trim().slice(0, 800);
  return Object.assign(
    new Error(`git ${action} failed${res.code != null ? ` (exit ${res.code})` : ""}${detail ? `: ${detail}` : ""}`),
    { code: "GIT_DELIVERY_FAILED", gitAction: action, gitExitCode: res.code, detail },
  );
}

export function inspectGitWorkspace(cwd, { exec = defaultGitExec, timeoutMs = GIT_TIMEOUT_MS } = {}) {
  const inside = exec(cwd, ["rev-parse", "--is-inside-work-tree"], { timeoutMs });
  if (!inside.ok || inside.stdout.trim() !== "true") {
    return { ok: false, code: "NOT_GIT_REPOSITORY", error: (inside.stderr || inside.stdout || "not a git work tree").trim().slice(0, 300) };
  }
  const status = exec(cwd, ["status", "--porcelain"], { timeoutMs });
  if (!status.ok) return { ok: false, code: "GIT_STATUS_FAILED", error: gitError("status", status).message };
  const dirty = status.stdout.trim().length > 0;
  const head = exec(cwd, ["rev-parse", "HEAD"], { timeoutMs });
  return {
    ok: true,
    dirty,
    head: head.ok ? head.stdout.trim() : null,
    dirtyFiles: status.stdout.split(/\r?\n/).filter(Boolean),
  };
}

/**
 * Node-side pre-task sync: fetch origin's base branch, discard stale working
 * tree state (dedicated work-node workspaces only) and check out the exact
 * base commit so the task diff contains only this task's changes.
 */
export function prepareGitDeliveryWorkspace({
  cwd,
  env = process.env,
  exec = defaultGitExec,
  timeoutMs = GIT_TIMEOUT_MS,
  config = null,
} = {}) {
  const cfg = { ...gitDeliveryConfig(env), ...(config && typeof config === "object" ? config : {}) };
  if (!nonEmpty(cwd)) return { ok: false, code: "WORKSPACE_REQUIRED", error: "project workspace cwd is required" };
  const inspect = inspectGitWorkspace(cwd, { exec, timeoutMs });
  if (!inspect.ok) return inspect;
  if (!cfg.enabled) return { ok: true, skipped: true, reason: "git_delivery_disabled", head: inspect.head };
  // Use a local tracking ref that is independent of the remote name: the
  // remote may be a URL (http://..., ssh://...), which is not a legal ref path.
  const remoteRef = `refs/facet-work-base/${cfg.baseRef}`;
  const fetchRef = `+refs/heads/${cfg.baseRef}:${remoteRef}`;
  const fetched = exec(cwd, ["fetch", cfg.remote, fetchRef], { timeoutMs });
  if (!fetched.ok) {
    return { ok: false, code: "GIT_FETCH_FAILED", error: gitError(`fetch ${cfg.remote} ${cfg.baseRef}`, fetched).message };
  }
  const rev = exec(cwd, ["rev-parse", remoteRef], { timeoutMs });
  if (!rev.ok) return { ok: false, code: "BASE_REF_NOT_FOUND", error: gitError(`rev-parse ${remoteRef}`, rev).message };
  const baseSha = rev.stdout.trim();
  if (cfg.reset) {
    const reset = exec(cwd, ["reset", "--hard", baseSha], { timeoutMs });
    if (!reset.ok) return { ok: false, code: "GIT_RESET_FAILED", error: gitError("reset --hard", reset).message };
    const clean = exec(cwd, ["clean", "-fd", "-e", ".facet-acp-sessions.json"], { timeoutMs });
    if (!clean.ok) return { ok: false, code: "GIT_CLEAN_FAILED", error: gitError("clean -fd", clean).message };
    // Detach HEAD so local branch names can never diverge from the shared origin.
    const detach = exec(cwd, ["checkout", "--detach", baseSha], { timeoutMs });
    if (!detach.ok) return { ok: false, code: "GIT_CHECKOUT_FAILED", error: gitError("checkout --detach", detach).message };
  }
  return { ok: true, baseSha, remote: cfg.remote, baseRef: cfg.baseRef, branchPrefix: cfg.branchPrefix, reset: cfg.reset };
}

/**
 * Node-side post-task delivery: commit dirty files (deterministic author) and
 * push refs/heads/<branchPrefix><taskId> to origin. No changes is a valid
 * outcome (`delivered:false, reason:"no_changes"`).
 */
export function deliverGitWorkspaceChanges({
  cwd,
  taskId,
  nodeId = null,
  env = process.env,
  exec = defaultGitExec,
  message = null,
  timeoutMs = GIT_TIMEOUT_MS,
  config = null,
  baseSha = null,
} = {}) {
  const cfg = { ...gitDeliveryConfig(env), ...(config && typeof config === "object" ? config : {}) };
  if (!nonEmpty(cwd)) return { ok: false, code: "WORKSPACE_REQUIRED", error: "project workspace cwd is required" };
  const inspect = inspectGitWorkspace(cwd, { exec, timeoutMs });
  if (!inspect.ok) return inspect;
  const headAdvanced = Boolean(baseSha && inspect.head && inspect.head !== baseSha);
  // Stage workspace changes but never the harness's own session bookkeeping
  // file. An agent/harness may also commit its edits itself, so the stage step
  // is only one of two legitimate delivery paths.
  const add = exec(cwd, ["add", "-A", "--", ".", ":(exclude).facet-acp-sessions.json"], { timeoutMs });
  if (!add.ok) return { ok: false, code: "GIT_ADD_FAILED", error: gitError("add -A", add).message };
  const names = exec(cwd, ["diff", "--cached", "--name-only"], { timeoutMs });
  let files = names.ok ? names.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : [];
  let stagedCommit = false;
  if (files.length > 0) {
    const commitMsg = nonEmpty(message) ?? `facet-work(${nodeId ?? "node"}): deliver ${taskId}`;
    const commitEnv = {
      GIT_AUTHOR_NAME: "Facet Work Node",
      GIT_AUTHOR_EMAIL: "facet-work@local",
      GIT_COMMITTER_NAME: "Facet Work Node",
      GIT_COMMITTER_EMAIL: "facet-work@local",
    };
    const commit = exec(cwd, ["commit", "-m", commitMsg], { env: commitEnv, timeoutMs });
    if (!commit.ok) return { ok: false, code: "GIT_COMMIT_FAILED", error: gitError("commit", commit).message };
    stagedCommit = true;
  } else if (!headAdvanced) {
    return { ok: true, delivered: false, reason: "no_changes", files: [] };
  }
  const shaRes = exec(cwd, ["rev-parse", "HEAD"], { timeoutMs });
  const sha = shaRes.ok ? shaRes.stdout.trim() : null;
  if (!sha) return { ok: false, code: "GIT_REV_PARSE_FAILED", error: gitError("rev-parse HEAD", shaRes).message };
  if (headAdvanced) {
    const range = exec(cwd, ["diff", "--name-only", `${baseSha}..HEAD`], { timeoutMs });
    if (range.ok) {
      const rangeFiles = range.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      files = [...new Set([...files, ...rangeFiles])];
    }
  }
  const branch = deliveryBranchForTask(taskId, { prefix: cfg.branchPrefix });
  // Same task id always owns the same delivery ref; force lets an idempotent
  // retry replace a previous partial delivery instead of failing non-fast-forward.
  const push = exec(cwd, ["push", "--force", cfg.remote, `HEAD:refs/heads/${branch}`], { timeoutMs });
  if (!push.ok) return { ok: false, code: "GIT_PUSH_FAILED", branch, sha, files, error: gitError("push delivery", push).message };
  return { ok: true, delivered: true, branch, sha, files, remote: cfg.remote, commit: stagedCommit ? "created" : "existing_head" };
}

/**
 * Wrap the object returned by openWorkHarnessSession: after a normal turn,
 * commit the workspace diff and push the delivery branch; attach delivery
 * outcome to facts/evidence. Push/commit failure turns the turn into an error
 * so a task whose code did not reach the shared origin is never committed.
 */
export function wrapSessionForGitDelivery({
  opened,
  cwd,
  taskId,
  nodeId = null,
  env = process.env,
  exec = defaultGitExec,
  timeoutMs = GIT_TIMEOUT_MS,
  config = null,
  baseSha = null,
} = {}) {
  const cfg = { ...gitDeliveryConfig(env), ...(config && typeof config === "object" ? config : {}) };
  if (!cfg.enabled) return opened;
  if (!opened || !opened.session || typeof opened.session.turn !== "function") return opened;
  const original = opened.session;
  const wrapped = Object.create(original);
  wrapped.turn = async (prompt, meta = {}) => {
    const raw = await original.turn(prompt, meta);
    const result = raw && typeof raw === "object" ? raw : { text: raw };
    const stopReason = result.stopReason ?? null;
    const hasError = result.error !== undefined && result.error !== null && result.error !== false;
    const normalEnd = stopReason === null || stopReason === undefined || stopReason === "end_turn";
    if (!normalEnd || hasError || result.cancelled === true) return result;
    const delivery = deliverGitWorkspaceChanges({
      cwd,
      taskId,
      nodeId,
      env,
      exec,
      timeoutMs,
      config: cfg,
      baseSha,
    });
    const next = {
      ...result,
      facts: { ...(result.facts && typeof result.facts === "object" ? result.facts : {}), delivery },
      evidence: { ...(result.evidence && typeof result.evidence === "object" ? result.evidence : {}), delivery },
    };
    if (!delivery.ok) {
      return {
        ...next,
        stopReason: "error",
        error: `git delivery failed: ${delivery.error ?? delivery.code ?? "unknown"}`,
      };
    }
    return next;
  };
  return { ...opened, session: wrapped };
}

/**
 * Central-side integration: fetch the node delivery branch from the shared
 * origin and merge it into the current repo branch before verification.
 */
export function integrateGitDelivery({
  repoRoot,
  taskId,
  remoteUrl = null,
  env = process.env,
  exec = defaultGitExec,
  timeoutMs = GIT_TIMEOUT_MS,
  config = null,
  domainId = null,
  scopePaths = null,
} = {}) {
  const cfg = { ...gitDeliveryConfig(env), ...(config && typeof config === "object" ? config : {}) };
  const remote = nonEmpty(remoteUrl) ?? nonEmpty(env?.FACET_GOAL_DELIVERY_REMOTE);
  if (!nonEmpty(repoRoot)) return { ok: false, code: "REPO_REQUIRED", error: "repoRoot is required" };
  if (!remote) return { ok: false, code: "DELIVERY_REMOTE_REQUIRED", error: "FACET_GOAL_DELIVERY_REMOTE is required to integrate delivery" };
  const inspect = inspectGitWorkspace(repoRoot, { exec, timeoutMs });
  if (!inspect.ok) return inspect;
  // Sync the canonical repo with the shared origin's base branch BEFORE merging.
  // The origin can move ahead of this clone (another controller, a manual
  // merge, a re-created clone). Merging the delivery branch into a stale HEAD
  // produces a merge that cannot be pushed back (non-fast-forward) and a
  // verification tree that misses the newer base. 2026-12-31 hit for real:
  // fleet-git/central sat at ac9869b while origin/main was already 772a2b2.
  const baseRef = nonEmpty(cfg.baseRef) ?? "main";
  const baseLocalRef = `refs/facet-delivery-base/${baseRef}`;
  const fetchedBase = exec(repoRoot, ["fetch", remote, `+refs/heads/${baseRef}:${baseLocalRef}`], { timeoutMs });
  if (!fetchedBase.ok) {
    return { ok: false, code: "DELIVERY_BASE_FETCH_FAILED", baseRef, error: gitError(`fetch base ${baseRef}`, fetchedBase).message };
  }
  const baseRev = exec(repoRoot, ["rev-parse", baseLocalRef], { timeoutMs });
  if (!baseRev.ok) return { ok: false, code: "DELIVERY_BASE_REF_MISSING", baseRef, error: gitError("rev-parse base ref", baseRev).message };
  const baseSha = baseRev.stdout.trim();
  let baseFastForwardedFrom = null;
  if (inspect.head && baseSha && inspect.head !== baseSha) {
    const headIsAncestor = exec(repoRoot, ["merge-base", "--is-ancestor", inspect.head, baseSha], { timeoutMs });
    if (headIsAncestor.ok) {
      if (inspect.dirty) {
        return { ok: false, code: "INTEGRATION_WORKTREE_DIRTY", baseRef, sha: baseSha, error: "canonical repo is behind the shared origin and has uncommitted changes; refusing to fast-forward before merge" };
      }
      const ff = exec(repoRoot, ["merge", "--ff-only", baseSha], { timeoutMs });
      if (!ff.ok) return { ok: false, code: "DELIVERY_BASE_SYNC_FAILED", baseRef, sha: baseSha, error: gitError(`fast-forward ${baseRef} to shared origin`, ff).message };
      baseFastForwardedFrom = inspect.head;
    } else {
      const baseIsAncestor = exec(repoRoot, ["merge-base", "--is-ancestor", baseSha, inspect.head], { timeoutMs });
      if (!baseIsAncestor.ok) {
        return { ok: false, code: "DELIVERY_BASE_DIVERGED", baseRef, sha: baseSha, head: inspect.head, error: `canonical repo ${baseRef} diverged from the shared origin; refusing to merge delivery onto an unrelated base` };
      }
    }
  }
  const syncInfo = { baseRef, baseSha, ...(baseFastForwardedFrom ? { baseFastForwardedFrom } : {}) };
  const safe = safeTaskSegment(taskId);
  const branch = deliveryBranchForTask(taskId, { prefix: cfg.branchPrefix });
  const localRef = `refs/facet-delivery/${safe}`;
  const fetched = exec(repoRoot, ["fetch", remote, `+refs/heads/${branch}:${localRef}`], { timeoutMs });
  if (!fetched.ok) {
    return { ok: true, integrated: false, reason: "branch_not_found", branch, remote, ...syncInfo };
  }
  const rev = exec(repoRoot, ["rev-parse", localRef], { timeoutMs });
  if (!rev.ok) return { ok: false, code: "DELIVERY_REF_MISSING", branch, error: gitError("rev-parse delivery ref", rev).message };
  const sha = rev.stdout.trim();
  const ancestor = exec(repoRoot, ["merge-base", "--is-ancestor", sha, "HEAD"], { timeoutMs });
  if (ancestor.ok) {
    return { ok: true, integrated: true, alreadyIntegrated: true, branch, sha, files: [], ...syncInfo };
  }
  // Domain code-scope gate: when the task belongs to a domain that declares
  // module path globs, the delivery branch must stay inside those globs. Run
  // before touching the canonical worktree so a violating branch is refused
  // without leaving a half-merged tree. (Domains with no paths are unscoped.)
  if (Array.isArray(scopePaths) && scopePaths.length > 0) {
    const scopedDiff = exec(repoRoot, ["diff", "--name-only", "--no-renames", `${baseSha}...${sha}`], { timeoutMs });
    if (!scopedDiff.ok) {
      return {
        ok: false,
        code: "DOMAIN_SCOPE_DIFF_FAILED",
        domainId,
        branch,
        sha,
        error: gitError("diff delivery branch for domain scope", scopedDiff).message,
        ...syncInfo,
      };
    }
    const scopedFiles = scopedDiff.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const verdict = domainScopeVerdict({ id: domainId ?? "domain", paths: scopePaths }, scopedFiles);
    if (!verdict.ok) {
      return {
        ok: false,
        code: "DOMAIN_SCOPE_VIOLATION",
        domainId,
        branch,
        sha,
        files: scopedFiles,
        outside: verdict.outside,
        error: `domain '${domainId ?? "unknown"}' owns ${scopePaths.join(", ")}; delivery touches outside paths: ${verdict.outside.join(", ")}`,
        ...syncInfo,
      };
    }
  }
  if (inspect.dirty) {
    return { ok: false, code: "INTEGRATION_WORKTREE_DIRTY", branch, sha, error: "canonical repo has uncommitted changes; refusing to merge delivery branch" };
  }
  const mergeEnv = {
    GIT_AUTHOR_NAME: "Facet Work Node",
    GIT_AUTHOR_EMAIL: "facet-work@local",
    GIT_COMMITTER_NAME: "Facet Work Node",
    GIT_COMMITTER_EMAIL: "facet-work@local",
  };
  const merge = exec(repoRoot, ["merge", "--no-ff", "--no-edit", "-m", `facet delivery: ${taskId}`, sha], { env: mergeEnv, timeoutMs });
  if (!merge.ok) {
    // Best-effort abort so the canonical worktree returns to its pre-merge state.
    try { exec(repoRoot, ["merge", "--abort"], { timeoutMs }); } catch { /* ignore */ }
    return { ok: false, code: "MERGE_CONFLICT", branch, sha, error: gitError("merge delivery branch", merge).message };
  }
  const mergeShaRes = exec(repoRoot, ["rev-parse", "HEAD"], { timeoutMs });
  const mergeSha = mergeShaRes.ok ? mergeShaRes.stdout.trim() : null;
  // 合并提交的 diff-tree 默认是空的（merge 要 -m 才有输出），所以这里按「合并结果相对第一父」
  // 取交付进来的文件清单。2026-12-31 实测：integrateGitDelivery 回 files: []，明明改了两个文件。
  const names = mergeSha
    ? exec(repoRoot, ["diff", "--name-only", `${mergeSha}^1`, mergeSha], { timeoutMs })
    : { ok: false };
  const files = names.ok ? names.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : [];
  // Publish the integrated base back to the shared origin so the NEXT work
  // round (and any other node) branches from the merged tree instead of the
  // pre-delivery main. Without this "continuous iteration" would re-branch
  // from stale code every round and conflict on the same files.
  if (env?.FACET_GOAL_DELIVERY_PUSH_BACK !== "0") {
    const pushBase = exec(repoRoot, ["push", remote, `HEAD:refs/heads/${cfg.baseRef}`], { timeoutMs });
    if (!pushBase.ok) {
      return {
        ok: false,
        code: "DELIVERY_PUSH_BACK_FAILED",
        branch,
        sha,
        mergeSha,
        files,
        error: gitError(`push integrated ${cfg.baseRef} to ${remote}`, pushBase).message,
      };
    }
  }
  return { ok: true, integrated: true, alreadyIntegrated: false, branch, sha, mergeSha, files, ...(domainId ? { domainId } : {}), ...syncInfo };
}
