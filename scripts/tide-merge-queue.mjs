#!/usr/bin/env node
// ── tide-merge-queue: per-change merge previews + atomic landing ─────────────
//
// openspec: tide-merge-queue-preview-ci 1.1/1.2. The queue is the scheduler
// seam between "all cards/reviews passed" and "the change is an ancestor of
// main":
//
//   landing → rebase drive/<change> onto main → cut a per-change snapshot
//           → judge that snapshot → green: one squash commit on main
//                                  → red/timeout: only this change is blocked
//
// The preview snapshot names its scope in the commit subject:
// `snapshot: paas preview/<changeId> <sha>` (the cutter's explicit `--ref`).
// tide-ci-reader uses that subject to keep per-change verdicts off the shared
// main baseline — a red preview cannot freeze a peer batch or main.
//
// The engine is dependency-injected so the red/green/timeout edges are testable
// without a network, a runner or a real CI. The default preview path really
// cuts the snapshot with scripts/make-public-snapshot.mjs in an isolated
// worktree; the default judge is intentionally "unknown" unless a command is
// wired, because an unjudged preview MUST NOT land.

import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { getWaveDb, recordTaskEvent } from "../lib/wave-ledger.js";
import { DEFAULT_POLICY, loadEffectivePolicy } from "../lib/tide-policy.js";
import { evaluateAcceptance } from "../packages/facet-acceptance/src/acceptance.js";
import { loadTaskPlanFile, planCardSpecs } from "../server/tide-task-plan.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const MERGE_QUEUE_EVENT = Object.freeze({
  attempt: "merge_queue.preview_attempt",
  green: "merge_queue.preview_green",
  red: "merge_queue.preview_red",
  timeout: "merge_queue.preview_timeout",
  retry: "merge_queue.retry",
  landed: "merge_queue.landed",
  blocked: "merge_queue.blocked",
});

export const MERGE_QUEUE_STATUS = Object.freeze({
  landed: "landed",
  blocked: "blocked",
});

/** One mergeQueue policy object, with the same defaults the policy file uses. */
export function mergeQueuePolicyOf(config = null) {
  const defaults = DEFAULT_POLICY.mergeQueue;
  const raw = config?.mergeQueue ?? config ?? {};
  return {
    mode: raw.mode ?? defaults.mode,
    trainBatchSize: raw.trainBatchSize ?? defaults.trainBatchSize,
    previewTimeoutMin: raw.previewTimeoutMin ?? defaults.previewTimeoutMin,
    pinGreenBaseline: raw.pinGreenBaseline ?? defaults.pinGreenBaseline,
    maxAttemptsBeforeBlocked: raw.maxAttemptsBeforeBlocked ?? defaults.maxAttemptsBeforeBlocked,
  };
}

export function loadMergeQueuePolicy({ repoDir = REPO_ROOT, ...rest } = {}) {
  const resolved = loadEffectivePolicy({ repoDir, ...rest });
  return {
    policy: mergeQueuePolicyOf(resolved.config),
    policySha: resolved.policySha,
    warnings: resolved.warnings,
    config: resolved.config,
  };
}

export function previewTimeoutMs(policy) {
  return Math.max(1, Number(policy?.previewTimeoutMin ?? DEFAULT_POLICY.mergeQueue.previewTimeoutMin)) * 60_000;
}

export function landMessageFor(changeId, { previewSha = null, snapshotSha = null, snapshotDir = null } = {}) {
  const lines = [`land(${changeId}): merge preview green`, "", `changeId: ${changeId}`];
  if (previewSha) lines.push(`preview: ${previewSha}`);
  if (snapshotSha) lines.push(`snapshot: ${snapshotSha}`);
  if (snapshotDir) lines.push(`snapshotDir: ${snapshotDir}`);
  return lines.join("\n");
}

function safeId(value) {
  const id = String(value ?? "").trim();
  if (!id) return "change";
  return id.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "change";
}

export function gitEnv(env = process.env) {
  const clean = { ...env };
  for (const key of Object.keys(clean)) if (key.startsWith("GIT_")) delete clean[key];
  return clean;
}

function errorText(error) {
  const raw = String(error?.stderr ?? error?.message ?? error ?? "").trim();
  const lines = raw.split("\n").map((line) => line.trim()).filter(Boolean);
  const verdict = lines.find((line) => /fatal:|error:|conflict|rejected|not found/i.test(line));
  return verdict || lines.slice(-3).join(" | ") || "unknown";
}

function runGit(exec, args, { cwd, env, timeoutMs = 60_000 } = {}) {
  const argv = cwd ? ["-C", cwd, ...args] : args;
  return String(
    exec("git", argv, {
      encoding: "utf8",
      timeout: timeoutMs,
      stdio: ["ignore", "pipe", "pipe"],
      env: gitEnv(env),
    }) ?? "",
  );
}

export function parseChangedFiles(output) {
  return String(output ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

export function landResultOf(raw, { changeId, message, preview = null } = {}) {
  if (raw === false || raw == null) {
    return { ok: false, status: "blocked", reason: "land_failed", commitSha: null, mainSha: null };
  }
  if (raw === true) {
    return {
      ok: true,
      status: "landed",
      changeId,
      commitSha: null,
      mainSha: null,
      message,
      preview,
    };
  }
  const status = raw.status ?? (raw.ok === false ? "blocked" : "landed");
  const ok = raw.ok !== false && status === "landed";
  return {
    ok,
    ...raw,
    status: ok ? "landed" : "blocked",
    changeId: raw.changeId ?? changeId,
    commitSha: raw.commitSha ?? raw.sha ?? null,
    mainSha: raw.mainSha ?? raw.commitSha ?? raw.sha ?? null,
    message: raw.message ?? message,
    preview: raw.preview ?? preview,
  };
}

export function normalizePreviewResult(raw) {
  if (raw === true) return { status: "green" };
  if (raw === false || raw == null) return { status: "red", reason: "preview_failed" };
  if (typeof raw !== "object") return { status: "red", reason: "preview_result_invalid", raw };
  if (raw.timedOut === true) return { ...raw, status: "timeout", reason: raw.reason ?? "preview_timeout" };
  const word = String(raw.status ?? "").trim().toLowerCase();
  if (["green", "pass", "passed", "ok", "success"].includes(word) || (raw.ok === true && !word)) {
    return { ...raw, status: "green" };
  }
  if (word === "unknown" || raw.unknown === true) {
    return { ...raw, status: "red", reason: raw.reason ?? "preview_unknown" };
  }
  if (["timeout", "timed_out", "timed-out"].includes(word)) {
    return { ...raw, status: "timeout", reason: raw.reason ?? "preview_timeout" };
  }
  if (["red", "fail", "failed", "failure"].includes(word) || raw.ok === false) {
    return { ...raw, status: "red", reason: raw.reason ?? "preview_red", statusWord: raw.status ?? null };
  }
  return { ...raw, status: "red", reason: raw.reason ?? `preview_unknown:${word || "missing_status"}` };
}

async function previewWithTimeout(previewFor, input, timeoutMs) {
  let timer = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ status: "timeout", reason: "preview_timeout_elapsed" }), timeoutMs);
  });
  try {
    const result = await Promise.race([
      Promise.resolve().then(() => previewFor(input)),
      timeout,
    ]);
    return normalizePreviewResult(result);
  } catch (error) {
    return { status: "red", reason: "preview_threw", error: errorText(error) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function emit(recordEvent, changeId, kind, detail) {
  if (typeof recordEvent !== "function") return;
  try {
    recordEvent(changeId, kind, detail);
  } catch {
    // A ledger write failure must not turn a real CI red into a land.
  }
}

export function resolveDeliverySha({ repoDir = REPO_ROOT, change, exec = execFileSync, env } = {}) {
  if (change?.deliverySha) return String(change.deliverySha).trim();
  const ref = String(change?.deliveryRef ?? change?.branch ?? "").trim() || `drive/${change?.changeId ?? ""}`;
  if (!ref || ref === "drive/") return null;
  try {
    return runGit(exec, ["rev-parse", `${ref}^{commit}`], { cwd: repoDir, env }).trim() || null;
  } catch {
    return null;
  }
}

async function processChange({
  change,
  policy,
  repoDir,
  mainRef,
  mainSha,
  previewFor,
  land,
  recordEvent,
  exec,
  env,
  now,
}) {
  const changeId = String(change?.changeId ?? "").trim();
  const deliverySha = resolveDeliverySha({ repoDir, change, exec, env });
  const timeoutMs = previewTimeoutMs(policy);
  const maxAttempts = Math.max(1, Number(policy.maxAttemptsBeforeBlocked) || 1);
  const base = { changeId, deliverySha, branch: change?.branch ?? null, attempts: 0 };


  if (!changeId) return { ...base, status: MERGE_QUEUE_STATUS.blocked, reason: "change_id_required" };
  if (!deliverySha) {
    emit(recordEvent, changeId, MERGE_QUEUE_EVENT.blocked, { reason: "delivery_ref_unresolved", changeId });
    return { ...base, status: MERGE_QUEUE_STATUS.blocked, reason: "delivery_ref_unresolved" };
  }

  let lastPreview = null;
  // The spec says preview red OR timeout retries up to maxAttemptsBeforeBlocked
  // before the change is blocked. A land failure after a green preview is not a
  // preview verdict and blocks immediately.
  let attempts = 0;
  for (;;) {
    attempts += 1;
    const attempt = attempts;
    const attemptBase = { ...base, attempts: attempt };
    emit(recordEvent, changeId, MERGE_QUEUE_EVENT.attempt, {
      changeId,
      attempt,
      maxAttempts,
      deliverySha,
      mainRef,
      mainSha,
      timeoutMs,
      pinGreenBaseline: policy.pinGreenBaseline,
      at: now(),
    });

    const preview = await previewWithTimeout(
      previewFor,
      {
        changeId,
        deliverySha,
        branch: change?.branch ?? null,
        mainRef,
        mainSha,
        baselineSha: policy.pinGreenBaseline ? mainSha : null,
        attempt,
        maxAttempts,
        timeoutMs,
        repoDir,
        exec,
        env,
      },
      timeoutMs,
    );
    lastPreview = preview;

    if (preview.status === "green") {
      const message = landMessageFor(changeId, {
        previewSha: preview.previewSha ?? preview.headSha ?? null,
        snapshotSha: preview.snapshotSha ?? null,
        snapshotDir: preview.snapshotDir ?? null,
      });
      emit(recordEvent, changeId, MERGE_QUEUE_EVENT.green, {
        changeId,
        attempt,
        previewSha: preview.previewSha ?? preview.headSha ?? null,
        snapshotSha: preview.snapshotSha ?? null,
        snapshotDir: preview.snapshotDir ?? null,
      });
      const landed = landResultOf(
        await land({
          changeId,
          deliverySha,
          branch: change?.branch ?? null,
          mainRef,
          mainSha,
          preview,
          message,
          attempt,
          repoDir,
          mainWorktree: change?.mainWorktree ?? null,
          exec,
          env,
        }),
        { changeId, message, preview },
      );
      if (landed.ok && landed.commitSha) {
        emit(recordEvent, changeId, MERGE_QUEUE_EVENT.landed, {
          changeId,
          commitSha: landed.commitSha,
          mainSha: landed.mainSha,
          previewSha: preview.previewSha ?? preview.headSha ?? null,
          snapshotSha: preview.snapshotSha ?? null,
          snapshotDir: preview.snapshotDir ?? null,
          message,
          attempt,
        });
        return {
          ...attemptBase,
          status: MERGE_QUEUE_STATUS.landed,
          commitSha: landed.commitSha,
          mainSha: landed.mainSha ?? landed.commitSha,
          preview,
          message,
        };
      }
      lastPreview = { ...preview, status: "red", reason: landed.reason ?? "land_failed", land: landed };
      emit(recordEvent, changeId, MERGE_QUEUE_EVENT.red, {
        changeId,
        attempt,
        reason: lastPreview.reason,
        land: landed,
      });
    } else {
      const kind = preview.status === "timeout" ? MERGE_QUEUE_EVENT.timeout : MERGE_QUEUE_EVENT.red;
      emit(recordEvent, changeId, kind, {
        changeId,
        attempt,
        reason: preview.reason ?? preview.status,
        preview,
      });
    }

    if ((preview.status === "red" || preview.status === "timeout") && attempt < maxAttempts) {
      emit(recordEvent, changeId, MERGE_QUEUE_EVENT.retry, {
        changeId,
        nextAttempt: attempt + 1,
        maxAttempts,
        reason: lastPreview?.reason ?? lastPreview?.status ?? "preview_timeout",
      });
      continue;
    }
    break;
  }

  const reason = lastPreview?.status === "timeout" ? "preview_timeout" : (lastPreview?.reason ?? "preview_red");
  emit(recordEvent, changeId, MERGE_QUEUE_EVENT.blocked, {
    changeId,
    reason,
    attempts,
    preview: lastPreview,
  });
  return {
    ...base,
    status: MERGE_QUEUE_STATUS.blocked,
    reason,
    attempts,
    preview: lastPreview,
  };
}

/**
 * Run the landing queue. Changes are processed in policy.trainBatchSize groups,
 * one at a time (batch-internal parallelism is the P2 change, not this one).
 *
 * `previewFor` and `land` are required seams for tests and for the runner. A
 * real run supplies a dedicated `mainWorktree` (never a shared checkout); a
 * per-change `change.mainWorktree` overrides it. The defaults are real: previews
 * cut a snapshot from an isolated rebased worktree, landings squash onto that
 * worktree.
 */
export async function runMergeQueue({
  changes = [],
  policy = null,
  repoDir = REPO_ROOT,
  mainWorktree = null,
  mainRef = "main",
  mainSha = null,
  previewFor = null,
  land = null,
  recordEvent = null,
  exec = execFileSync,
  env = process.env,
  now = Date.now,
} = {}) {
  const effectivePolicy = policy ? mergeQueuePolicyOf(policy) : loadMergeQueuePolicy({ repoDir, env }).policy;
  const resolvedPreviewFor = previewFor
    ?? createPreviewForChange({ repoDir, judge: createJudgeFromEnv({ env }), exec, env });
  const resolvedLand = land ?? createDefaultLand({ repoDir, exec, env });

  const results = [];
  let currentMainSha = mainSha;
  const batchSize = Math.max(1, Number(effectivePolicy.trainBatchSize) || 1);

  for (let offset = 0; offset < changes.length; offset += batchSize) {
    const batch = changes.slice(offset, offset + batchSize);
    for (const change of batch) {
      const result = await processChange({
        change,
        policy: effectivePolicy,
        repoDir,
        mainRef,
        mainSha: currentMainSha,
        previewFor: resolvedPreviewFor,
        land: resolvedLand,
        recordEvent,
        exec,
        env,
        now,
      });
      results.push(result);
      if (result.status === MERGE_QUEUE_STATUS.landed && result.mainSha) currentMainSha = result.mainSha;
    }
  }

  return {
    policy: effectivePolicy,
    mainSha: currentMainSha,
    results,
    landed: results.filter((result) => result.status === MERGE_QUEUE_STATUS.landed),
    blocked: results.filter((result) => result.status === MERGE_QUEUE_STATUS.blocked),
  };
}

/** Persist a preview snapshot outside the temporary worktree before cleanup. */
export function persistSnapshot({ fromDir, repoDir = REPO_ROOT, changeId, snapshotRoot = null } = {}) {
  const root = snapshotRoot ?? path.join(repoDir, "dist-opensource", "previews");
  const target = path.join(root, `${safeId(changeId)}-snapshot`);
  if (path.resolve(target) === path.resolve(fromDir)) return target;
  rmSync(target, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  cpSync(fromDir, target, { recursive: true });
  return target;
}

/** Create an isolated worktree at main, replay the delivery on top, and report its tree. */
export function preparePreviewWorktree({
  repoDir = REPO_ROOT,
  changeId,
  deliverySha,
  mainRef = "main",
  exec = execFileSync,
  env,
  workRoot = null,
} = {}) {
  const root = workRoot ?? null;
  if (root) mkdirSync(root, { recursive: true });
  const parent = root
    ? mkdtempSync(path.join(root, `${safeId(changeId)}-`))
    : mkdtempSync(path.join(os.tmpdir(), `tide-preview-${safeId(changeId)}-`));
  const worktree = path.join(parent, "wt");
  const cleanup = () => {
    try { runGit(exec, ["rebase", "--abort"], { cwd: worktree, env }); } catch { /* no rebase in progress */ }
    try {
      runGit(exec, ["worktree", "remove", "--force", worktree], { cwd: repoDir, env });
    } catch {
      rmSync(worktree, { recursive: true, force: true });
    }
    rmSync(parent, { recursive: true, force: true });
  };

  try {
    runGit(exec, ["worktree", "add", "--detach", worktree, mainRef], { cwd: repoDir, env });
    runGit(exec, ["checkout", "--detach", deliverySha], { cwd: worktree, env });
    runGit(exec, ["rebase", mainRef], { cwd: worktree, env });
    const head = runGit(exec, ["rev-parse", "HEAD"], { cwd: worktree, env }).trim();
    const treeSha = runGit(exec, ["rev-parse", "HEAD^{tree}"], { cwd: worktree, env }).trim();
    return { ok: true, worktree, parent, head, treeSha, cleanup };
  } catch (error) {
    let files = [];
    try {
      files = parseChangedFiles(runGit(exec, ["diff", "--name-only", "--diff-filter=U"], { cwd: worktree, env }));
    } catch { /* not a conflict, or the worktree never got created */ }
    cleanup();
    return { ok: false, reason: files.length ? "rebase_conflict" : "preview_worktree_failed", files, error: errorText(error) };
  }
}

/** Run the repository's real snapshot cutter inside the preview worktree. */
export function defaultRunSnapshot({
  worktree,
  outDir,
  ref = "HEAD",
  timeoutMs = previewTimeoutMs(DEFAULT_POLICY.mergeQueue),
  extraArgs = [],
  env = process.env,
} = {}) {
  const script = path.join(worktree, "scripts", "make-public-snapshot.mjs");
  if (!existsSync(script)) {
    return { status: 2, stderr: `snapshot script missing: ${script}`, stdout: "" };
  }
  // The snapshot script only accepts an --out under ITS dist-opensource/; on
  // macOS /var is a symlink to /private/var, so an absolute path computed here
  // can read as "outside the repo" after the script realpaths its root. A path
  // relative to the worktree is the same directory and has no symlink prefix.
  const relOut = path.relative(worktree, outDir);
  const outArg = relOut && !relOut.startsWith("..") && !path.isAbsolute(relOut) ? relOut : outDir;
  const argv = [script, "--ref", ref, "--out", outArg, ...extraArgs];
  const result = spawnSync(process.execPath, argv, {
    cwd: worktree,
    encoding: "utf8",
    timeout: timeoutMs,
    env: {
      ...gitEnv(env),
      ...env,
      SNAPSHOT_SKIP_LINE_CHECK: "1",
      SNAPSHOT_SKIP_LINEAGE_CHECK: "1",
    },
  });
  const timedOut = result.error?.code === "ETIMEDOUT";
  return {
    status: result.status ?? (timedOut ? 124 : 2),
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    signal: result.signal ?? null,
    timedOut,
    error: result.error?.message ?? null,
  };
}

/** A judge command is opt-in: no command means "unknown", never a fake green. */
export function createJudgeFromEnv({ env = process.env, cwd = REPO_ROOT } = {}) {
  const command = String(env.TIDE_PREVIEW_JUDGE_CMD ?? "").trim();
  if (!command) return null;
  return async ({ changeId, previewSha, snapshotDir, timeoutMs, worktree = null }) => {
    // The judge runs IN the previewed tree when one is available: a judge that
    // only sees the shared checkout can never judge a rebase candidate.
    const runCwd = worktree ?? cwd;
    const result = spawnSync(command, {
      shell: true,
      cwd: runCwd,
      encoding: "utf8",
      timeout: timeoutMs,
      env: {
        ...env,
        TIDE_PREVIEW_CHANGE: changeId ?? "",
        TIDE_PREVIEW_SHA: previewSha ?? "",
        TIDE_PREVIEW_SNAPSHOT: snapshotDir ?? "",
        TIDE_PREVIEW_WORKTREE: worktree ?? "",
      },
    });
    const status = result.status ?? 2;
    return {
      status: status === 0 ? "green" : "red",
      reason: status === 0 ? null : `judge_exit_${status}`,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
    };
  };
}

/**
 * Default per-change preview: rebase in a real worktree → cut the real snapshot →
 * ask the wired judge → persist the snapshot for evidence. The worktree is
 * always removed; a missing judge yields `unknown`, which the queue treats as red.
 */
export function createPreviewForChange({
  repoDir = REPO_ROOT,
  judge = null,
  runSnapshot = defaultRunSnapshot,
  prepareWorktree = preparePreviewWorktree,
  snapshotArgs = [],
  snapshotRoot = null,
  exec = execFileSync,
  env = process.env,
} = {}) {
  return async ({ changeId, deliverySha, mainRef = "main", timeoutMs = previewTimeoutMs(DEFAULT_POLICY.mergeQueue) } = {}) => {
    const prepared = prepareWorktree({ repoDir, changeId, deliverySha, mainRef, exec, env });
    if (!prepared.ok) return { status: "red", reason: prepared.reason, files: prepared.files ?? [], error: prepared.error };

    try {
      // The snapshot subject is the reader's only way to tell a per-change
      // preview from a main baseline. Name the ref deliberately: `snapshot:
      // paas preview/<changeId> <sha>` can never be mistaken for main, and
      // `make-public-snapshot` accepts an explicit ref (its HEAD-from-branch
      // guard is for accidental branch checkouts, not this deliberate pin).
      const previewRef = `preview/${safeId(changeId)}`;
      // refs/preview/<id> (not refs/heads): the name resolves for the cutter,
      // but it never looks like a live branch in the shared repo's branch list.
      // It is deleted in the finally block once the snapshot (and its subject)
      // exist — the subject is the durable evidence, the ref is not.
      runGit(exec, ["update-ref", `refs/${previewRef}`, prepared.head], { cwd: prepared.worktree, env });
      const outDir = path.join(prepared.worktree, "dist-opensource", "previews", "snapshot");
      rmSync(outDir, { recursive: true, force: true });
      const snapshot = runSnapshot({
        worktree: prepared.worktree,
        outDir,
        ref: previewRef,
        timeoutMs,
        extraArgs: snapshotArgs,
        env,
      });
      let snapshotDir = null;
      if (existsSync(outDir)) {
        snapshotDir = persistSnapshot({ fromDir: outDir, repoDir, changeId, snapshotRoot });
      }
      if ((snapshot.status ?? 2) !== 0) {
        return {
          status: snapshot.timedOut ? "timeout" : "red",
          reason: snapshot.timedOut ? "preview_timeout_elapsed" : "preview_snapshot_failed",
          previewSha: prepared.head,
          treeSha: prepared.treeSha,
          snapshotDir,
          snapshot,
        };
      }
      let verdict = { status: "unknown", reason: "no_preview_judge" };
      if (typeof judge === "function") {
        try {
          verdict = normalizePreviewResult(await judge({
            changeId,
            previewSha: prepared.head,
            treeSha: prepared.treeSha,
            snapshotDir,
            timeoutMs,
            repoDir,
            worktree: prepared.worktree,
          }));
        } catch (error) {
          verdict = { status: "red", reason: "preview_judge_threw", error: errorText(error) };
        }
      }
      return {
        ...verdict,
        previewSha: prepared.head,
        treeSha: prepared.treeSha,
        snapshotDir,
        snapshot,
      };
    } finally {
      try { runGit(exec, ["update-ref", "-d", `refs/preview/${safeId(changeId)}`], { cwd: prepared.worktree, env }); } catch { /* already gone with the worktree */ }
      prepared.cleanup();
    }
  };
}

/**
 * Squash one delivery onto a dedicated main worktree and prove the resulting
 * tree is exactly the previewed tree. Never runs in a shared checkout unless
 * the caller explicitly passes it as mainWorktree.
 */
export function landChangeAtomic({
  mainWorktree = null,
  repoDir = REPO_ROOT,
  changeId,
  deliverySha,
  mainRef = "main",
  preview = null,
  message = null,
  exec = execFileSync,
  env,
} = {}) {
  if (!mainWorktree || !existsSync(mainWorktree)) {
    return { ok: false, status: "blocked", reason: "no_main_worktree", changeId, commitSha: null, mainSha: null };
  }
  const cwd = mainWorktree;
  const commitMessage = message ?? landMessageFor(changeId, {
    previewSha: preview?.previewSha ?? null,
    snapshotSha: preview?.snapshotSha ?? null,
    snapshotDir: preview?.snapshotDir ?? null,
  });

  try {
    const branch = runGit(exec, ["symbolic-ref", "--short", "HEAD"], { cwd, env }).trim();
    if (branch !== mainRef) {
      return { ok: false, status: "blocked", reason: "main_worktree_not_on_main", branch, mainRef, changeId };
    }
    const dirty = runGit(exec, ["status", "--porcelain"], { cwd, env }).trim();
    if (dirty) {
      return { ok: false, status: "blocked", reason: "main_worktree_dirty", dirty: dirty.split("\n").slice(0, 20), changeId };
    }
  } catch (error) {
    return { ok: false, status: "blocked", reason: "main_worktree_unreadable", error: errorText(error), changeId };
  }

  try {
    runGit(exec, ["merge", "--squash", deliverySha], { cwd, env });
  } catch (error) {
    let files = [];
    try { files = parseChangedFiles(runGit(exec, ["diff", "--name-only", "--diff-filter=U"], { cwd, env })); } catch { /* no index */ }
    try { runGit(exec, ["reset", "--hard", "HEAD"], { cwd, env }); } catch { /* leave the dedicated worktree for inspection */ }
    return {
      ok: false,
      status: "blocked",
      reason: files.length ? "merge_conflict" : "merge_failed",
      files,
      error: errorText(error),
      changeId,
    };
  }

  let treeSha;
  try {
    treeSha = runGit(exec, ["write-tree"], { cwd, env }).trim();
  } catch (error) {
    try { runGit(exec, ["reset", "--hard", "HEAD"], { cwd, env }); } catch { /* ignore */ }
    return { ok: false, status: "blocked", reason: "write_tree_failed", error: errorText(error), changeId };
  }

  if (preview?.treeSha && treeSha !== preview.treeSha) {
    try { runGit(exec, ["reset", "--hard", "HEAD"], { cwd, env }); } catch { /* ignore */ }
    return {
      ok: false,
      status: "blocked",
      reason: "preview_tree_mismatch",
      previewTreeSha: preview.treeSha,
      treeSha,
      changeId,
    };
  }

  const staged = runGit(exec, ["diff", "--cached", "--name-only"], { cwd, env }).trim();
  if (!staged) {
    return { ok: false, status: "blocked", reason: "empty_delivery", changeId };
  }

  try {
    runGit(exec, ["commit", "-m", commitMessage], { cwd, env });
  } catch (error) {
    try { runGit(exec, ["reset", "--hard", "HEAD"], { cwd, env }); } catch { /* ignore */ }
    return { ok: false, status: "blocked", reason: "commit_failed", error: errorText(error), changeId };
  }

  const commitSha = runGit(exec, ["rev-parse", "HEAD"], { cwd, env }).trim();
  return {
    ok: true,
    status: "landed",
    changeId,
    commitSha,
    mainSha: commitSha,
    treeSha,
    message: commitMessage,
  };
}

export function createDefaultLand({ repoDir = REPO_ROOT, exec = execFileSync, env } = {}) {
  return async (input) => landChangeAtomic({ ...input, repoDir, exec, env });
}

// ── scheduler read side: who is landing-ready, and the tick that lands them ──
//
// `tide-merge-queue-preview-ci` shipped this ENGINE with no caller. Measured 2026-12-24:
// `grep -rn tide-merge-queue scripts/*.mjs scripts/*.sh` found comments only,
// PG `task_events` had 0 rows with kind `merge_queue.%`, and merge_backlog_hours
// only grew. An engine nobody calls is not a queue. This block is the wiring:
//
//   ledger rows → discovery (all cards done + merge card still open)
//               → preview (rebase + snapshot + judge) → atomic land on main
//               → `merge_queue.*` events written onto `bl-<change>--merge`
//
// so the operator's read face is the ledger itself:
//   node scripts/tide.mjs events bl-<change>--merge --json

export const MERGE_CARD_SUFFIX = "--merge";
/** Merge-card statuses that mean "this change is waiting to land". */
export const MERGE_CARD_OPEN_STATUSES = Object.freeze(["ready", "offered", "blocked", "failed", "queued"]);
/** Non-merge statuses that need no more implementation work (cancelled is terminal for superseded duplicate cards). */
export const NON_MERGE_TERMINAL_STATUSES = Object.freeze(["done", "cancelled"]);

export function mergeCardIdOf(changeId) {
  const id = String(changeId ?? "").trim();
  return id ? `bl-${id}${MERGE_CARD_SUFFIX}` : "";
}

export function rowTaskId(row) {
  return String(row?.task_id ?? row?.taskId ?? "").trim();
}

/** Same convention tide-gate / tide-ci-reader use: explicit column, else `bl-<change>--<seg>`. */
export function rowChangeId(row) {
  const explicit = row?.change_id ?? row?.changeId ?? null;
  if (typeof explicit === "string" && explicit.trim()) return explicit.trim();
  const m = /^bl-(.+)--.+$/.exec(rowTaskId(row));
  return m ? m[1] : null;
}

export function rowKindOf(row) {
  return String(row?.kind ?? "implement").trim() || "implement";
}

export function rowStatusOf(row) {
  return String(row?.status ?? "").trim();
}

export function deliveryRefFor(changeId) {
  const id = String(changeId ?? "").trim();
  return id ? `drive/${id}` : null;
}

/**
 * Pure discovery over ledger card rows. A change is landing-ready when
 *
 *   · its merge placeholder `bl-<change>--merge` exists and is still open
 *     (ready / offered / blocked / failed / queued), and
 *   · EVERY non-merge card of the change is terminal (`done` or `cancelled`).
 *
 * Skipped changes are returned WITH a reason and the offending cards — a
 * silently dropped change is how a 47-card merge backlog becomes invisible.
 * The archived-but-merge-open case is deliberately a candidate: archive proves
 * the change dir moved, it does not prove the merge card closed.
 */
export function landingReadyChangesOf(rows = []) {
  const groups = new Map();
  for (const row of rows ?? []) {
    const changeId = rowChangeId(row);
    const taskId = rowTaskId(row);
    if (!changeId || !taskId) continue;
    let group = groups.get(changeId);
    if (!group) {
      group = { changeId, cards: [], mergeCards: [] };
      groups.set(changeId, group);
    }
    const card = { taskId, kind: rowKindOf(row), status: rowStatusOf(row) };
    (taskId.endsWith(MERGE_CARD_SUFFIX) ? group.mergeCards : group.cards).push(card);
  }

  const candidates = [];
  const skips = [];
  for (const group of groups.values()) {
    const mergeCard = group.mergeCards[0] ?? null;
    if (!mergeCard) {
      skips.push({ changeId: group.changeId, reason: "no_merge_card" });
      continue;
    }
    if (!MERGE_CARD_OPEN_STATUSES.includes(mergeCard.status)) {
      skips.push({
        changeId: group.changeId,
        reason: `merge_card_${mergeCard.status || "unknown"}`,
        mergeCardId: mergeCard.taskId,
      });
      continue;
    }
    const pending = group.cards.filter((card) => !NON_MERGE_TERMINAL_STATUSES.includes(card.status));
    if (pending.length > 0) {
      skips.push({
        changeId: group.changeId,
        reason: "pending_cards",
        mergeCardId: mergeCard.taskId,
        pending: pending.slice(0, 8),
      });
      continue;
    }
    candidates.push({
      changeId: group.changeId,
      mergeCardId: mergeCard.taskId,
      mergeCardStatus: mergeCard.status,
      deliveryRef: deliveryRefFor(group.changeId),
      cards: group.cards.map((card) => card.taskId),
    });
  }
  return { candidates, skips };
}

/** `git merge-base --is-ancestor`; an unreadable repo answers false (= not landed). */
export function isAncestorOf({ repoDir = REPO_ROOT, sha, ref = "main", exec = execFileSync, env } = {}) {
  if (!sha || !ref) return false;
  try {
    runGit(exec, ["merge-base", "--is-ancestor", sha, ref], { cwd: repoDir, env, timeoutMs: 30_000 });
    return true;
  } catch {
    return false;
  }
}

function eventKindOf(event) {
  return String(event?.kind ?? event?.event ?? "").trim();
}

/** The queue's landed event for one change, or null. */
export function mergeCardLandedOf({ events = [] } = {}) {
  for (const event of events ?? []) {
    if (eventKindOf(event) === MERGE_QUEUE_EVENT.landed) return event.detail ?? {};
  }
  return null;
}

/**
 * The merge card's done gate. Both faces are required:
 *
 *   · P1 (`tide-landing-truthful`) — the delivery is an ancestor of main. admit
 *     going green only proves the OTHER cards are done; it never proves the
 *     delivery is in main (12-22: that closed a merge card falsely).
 *   · the queue's `merge_queue.landed` record — the card's done is driven by the
 *     LANDING QUEUE, never by a quiet CI. `already_ancestor` counts: the queue
 *     writes that event when it finds a delivery already in main, so a card whose
 *     branch is gone still gets its evidence instead of stalling forever.
 */
export function mergeCardDoneGateOf({ events = [], deliveryOnMain = false } = {}) {
  if (deliveryOnMain !== true) return { allowed: false, reason: "delivery_not_on_main", evidence: null };
  const landed = mergeCardLandedOf({ events });
  if (!landed) return { allowed: false, reason: "merge_queue_not_landed", evidence: null };
  return {
    allowed: true,
    reason: landed.reason === "already_ancestor" ? "already_ancestor" : "landed",
    evidence: MERGE_QUEUE_EVENT.landed,
    landed,
  };
}

/** All card rows, read through the ledger handle the host already configured. */
export function readLedgerCardRows({ db = null } = {}) {
  const conn = db ?? getWaveDb();
  if (!conn || typeof conn.prepare !== "function") return [];
  return conn
    .prepare("SELECT task_id, change_id, kind, status FROM task_ledger WHERE task_id LIKE 'bl-%'")
    .all()
    .map((row) => ({ ...row }));
}

/**
 * The change's own declared acceptance, read from the CURRENT tree of the preview
 * worktree (not a card snapshot frozen at dispatch time). Machine assertions only
 * run for real: `evaluateAcceptance` executes `command-succeeds` in the workspace.
 *
 * The plan loader synthesizes a `review-verify` card (its acceptance is the
 * `openspec validate … --strict` gate) when a change declares `review_verify:
 * combined`. That gate belongs to the REVIEW card, which has already run by the
 * time a change is landing-ready; re-running it here would judge the preview
 * with a toolchain (`npx openspec`) that the preview tree may not carry, turning
 * every preview into a false red. So the queue runs the workers' declared
 * criteria and names the dropped synthesized ones in its verdict.
 */
export function acceptanceOfChange({ treeRoot, changeId } = {}) {
  const SYNTHESIZED_CARDS = new Set(["review-verify"]);
  const planFile = path.join(String(treeRoot ?? ""), "openspec", "changes", String(changeId ?? ""), "tasks.yaml");
  if (!existsSync(planFile)) return { found: false, acceptance: [], dropped: [] };
  try {
    const plan = loadTaskPlanFile(planFile, { changeId });
    const specs = planCardSpecs({ plan, changeId });
    const acceptance = [];
    const dropped = [];
    for (const spec of specs) {
      const items = spec.acceptance ?? [];
      if (SYNTHESIZED_CARDS.has(String(spec.id))) {
        dropped.push({ card: spec.id, ids: items.map((item) => item.id ?? "(unnamed)") });
        continue;
      }
      for (const item of items) acceptance.push({ ...item, card: spec.id });
    }
    return { found: true, acceptance, dropped };
  } catch {
    return { found: false, acceptance: [], dropped: [] };
  }
}

/**
 * Judge a preview by running the change's declared acceptance IN the previewed
 * tree. This is the only real CI available to a per-change preview commit: the
 * preview ref (`refs/preview/<change>`) is local by design and never pushed, so
 * upstream CI cannot see it — the machine acceptance commands are the judge.
 * `unknown` (env-gated / llm-judged / not declared) is RED, never a fake green.
 */
export function createAcceptanceJudge({ timeoutMs = 120_000 } = {}) {
  return async ({ changeId, worktree }) => {
    if (!changeId) return { status: "red", reason: "acceptance_change_required" };
    if (!worktree || !existsSync(worktree)) return { status: "red", reason: "acceptance_no_preview_tree" };
    const decl = acceptanceOfChange({ treeRoot: worktree, changeId });
    if (!decl.found) return { status: "red", reason: "acceptance_plan_missing" };
    if (decl.acceptance.length === 0) return { status: "red", reason: "acceptance_not_declared" };
    const declared = decl.acceptance.map((item) => (item.timeoutMs ? item : { ...item, timeoutMs }));
    // `evaluateAcceptance` reads `facts.runCommand` / `facts.workspace` (see
    // packages/facet-acceptance/src/acceptance.js::machineAssertionPasses and
    // server/tide-acceptance-probe.js::evaluatorEvidence). Passing them at the
    // top level silently sends every command-succeeds to the "turn flag" branch,
    // which is false here — an all-red judge that looks configured.
    const result = evaluateAcceptance(declared, { facts: { runCommand: true, workspace: worktree } }, { judge: null });
    const failed = (result.failed ?? []).map((item) => item.id);
    const unknown = (result.unknown ?? []).map((item) => item.id);
    const machine = (result.machine ?? []).map((item) => item.id);
    const dropped = decl.dropped ?? [];
    if (failed.length > 0) return { status: "red", reason: "acceptance_red", failed, machine, dropped };
    if (unknown.length > 0) return { status: "red", reason: "acceptance_unknown", unknown, machine, dropped };
    if (machine.length === 0) return { status: "red", reason: "acceptance_not_machine", machine, dropped };
    return { status: "green", reason: null, machine, dropped };
  };
}

/**
 * A labelled CI seam for tests and demos: `a:green,b:red`, or `*:green`.
 * It never touches a real judge — `injected: true` is carried on every result
 * and the CLI prints a warning, so an injected green can never be mistaken for
 * a CI verdict in the ledger (`detail.preview.injected`).
 */
export function previewForInjectedVerdicts(spec, { fallback = "red" } = {}) {
  const map = new Map();
  for (const part of String(spec ?? "").split(",")) {
    const [rawId, rawStatus] = part.split(":");
    const id = String(rawId ?? "").trim();
    if (!id) continue;
    map.set(id, String(rawStatus ?? "").trim() || fallback);
  }
  if (map.size === 0) throw new Error("preview_verdict_spec_empty");
  return async ({ changeId, deliverySha } = {}) => {
    const status = map.get(changeId) ?? map.get("*") ?? fallback;
    return {
      status,
      reason: status === "green" ? null : `preview_injected_${status}`,
      previewSha: deliverySha ?? null,
      treeSha: null,
      injected: true,
    };
  };
}

/**
 * A dedicated main worktree at `mainRef`. Landing NEVER runs in a shared checkout
 * (P1 / tide-landing-truthful): the pump tree is detached and the shared repo has
 * main checked out by someone else. `--force` is deliberate: the worktree is
 * ours, and refusing because another checkout holds `main` would silently
 * disable landing.
 */
export function ensureMainWorktree({
  repoDir = REPO_ROOT,
  mainRef = "main",
  dir = null,
  exec = execFileSync,
  env,
} = {}) {
  const target = dir ?? path.join(repoDir, ".mq-main");
  if (existsSync(target)) {
    try {
      const branch = runGit(exec, ["symbolic-ref", "--short", "HEAD"], { cwd: target, env }).trim();
      if (branch === mainRef) return { ok: true, dir: target, created: false };
    } catch { /* not a worktree (or gone) — fall through and (re)create */ }
  }
  try {
    mkdirSync(path.dirname(target), { recursive: true });
    runGit(exec, ["worktree", "add", "--force", target, mainRef], { cwd: repoDir, env, timeoutMs: 120_000 });
    return { ok: true, dir: target, created: true };
  } catch (error) {
    return { ok: false, reason: "main_worktree_unavailable", dir: target, error: errorText(error) };
  }
}

/**
 * ONE dispatch tick: read the ledger, discover landing-ready changes, land them
 * atomically, write `merge_queue.*` onto the merge card.
 *
 * Everything that talks to the outside world is a seam (`readRows`, `readEvents`,
 * `resolveShaFor`, `isAncestorFor`, `previewFor`, `land`, `judge`), so the red
 * edges are provable without a network — and the CLI path supplies the real ones.
 */
export async function runMergeQueueTick({
  rows = null,
  readRows = null,
  readEvents = null,
  repoDir = REPO_ROOT,
  mainWorktree = null,
  mainRef = "main",
  mainSha = null,
  policy = null,
  maxChanges = null,
  planOnly = false,
  previewFor,
  land,
  judge,
  recordEvent = null,
  exec = execFileSync,
  env = process.env,
  now = Date.now,
  isAncestorFor = null,
  resolveShaFor = null,
} = {}) {
  const effectivePolicy = policy ? mergeQueuePolicyOf(policy) : loadMergeQueuePolicy({ repoDir, env }).policy;
  const cardRows = Array.isArray(rows) ? rows : (typeof readRows === "function" ? readRows() : readLedgerCardRows());
  const discovery = landingReadyChangesOf(cardRows);

  const events = [];
  const shaOf = new Map();
  const writeEvent = typeof recordEvent === "function"
    ? recordEvent
    : (changeId, kind, detail) => {
      // A ledger miss (merge card row absent) must never decide a land — it is
      // reported in the tick's own `events` array either way.
      try {
        recordTaskEvent(mergeCardIdOf(changeId), kind, { detail: { ...detail, changeId }, now: now() });
      } catch { /* see above */ }
    };
  const emit = (changeId, kind, detail = {}) => {
    const enriched = { ...detail, changeId, ...(detail.deliverySha ? {} : (shaOf.get(changeId) ? { deliverySha: shaOf.get(changeId) } : {})) };
    events.push({ taskId: mergeCardIdOf(changeId), changeId, kind, detail: enriched, at: now() });
    try { writeEvent(changeId, kind, enriched); } catch { /* see above */ }
  };

  const eventsOf = typeof readEvents === "function" ? readEvents : null;
  const resolveSha = resolveShaFor ?? ((change) => {
    const branchSha = resolveDeliverySha({ repoDir, change, exec, env });
    if (branchSha) return branchSha;
    // The lane branch is often deleted once its delivery is in main. The ledger
    // still records the delivery sha (`task.delivery_landed.laneSha`); without
    // this fallback every such merge card would read "delivery_ref_unresolved"
    // and never receive its landed evidence.
    if (!eventsOf) return null;
    for (const taskId of change.cards ?? []) {
      for (const event of eventsOf(taskId) ?? []) {
        if (eventKindOf(event) !== "task.delivery_landed") continue;
        const sha = String(event?.detail?.laneSha ?? event?.detail?.sha ?? "").trim();
        if (sha) return sha;
      }
    }
    return null;
  });
  const ancestorOfMain = isAncestorFor ?? ((sha) => isAncestorOf({ repoDir, sha, ref: mainRef, exec, env }));

  const cap = Number.isFinite(Number(maxChanges)) && Number(maxChanges) > 0 ? Number(maxChanges) : Infinity;
  const skipped = [];
  const alreadyLanded = [];
  const planned = [];
  const queueable = [];

  for (const candidate of discovery.candidates) {
    if (queueable.length + planned.length >= cap) {
      skipped.push({ changeId: candidate.changeId, reason: "round_cap" });
      continue;
    }
    const change = {
      changeId: candidate.changeId,
      deliveryRef: candidate.deliveryRef,
      mergeCardId: candidate.mergeCardId,
      cards: candidate.cards,
      mainWorktree,
    };
    const deliverySha = resolveSha(change);
    if (!deliverySha) {
      skipped.push({ changeId: candidate.changeId, reason: "delivery_ref_unresolved", ref: candidate.deliveryRef });
      continue;
    }
    shaOf.set(candidate.changeId, deliverySha);
    if (planOnly) {
      planned.push({
        changeId: candidate.changeId,
        mergeCardId: candidate.mergeCardId,
        deliverySha,
        alreadyInMain: ancestorOfMain(deliverySha),
      });
      continue;
    }
    if (eventsOf) {
      // One blocked verdict per delivery sha. Without this, a still-open merge
      // card writes the same `merge_queue.blocked` every round — measured shape
      // of every event-flood this repo has had.
      const prior = eventsOf(candidate.mergeCardId) ?? [];
      const blockedSame = prior.find((event) => eventKindOf(event) === MERGE_QUEUE_EVENT.blocked
        && (event?.detail?.deliverySha ?? null) === deliverySha);
      if (blockedSame) {
        skipped.push({ changeId: candidate.changeId, reason: "already_blocked_same_delivery", deliverySha });
        continue;
      }
    }
    if (ancestorOfMain(deliverySha)) {
      // The delivery is already in main (a predecessor path landed it). Record
      // the landed fact so the merge card's done gate has its evidence; do NOT
      // run a preview for work that is already in main.
      emit(candidate.changeId, MERGE_QUEUE_EVENT.landed, {
        reason: "already_ancestor",
        deliverySha,
        mergeCardId: candidate.mergeCardId,
        mainRef,
      });
      alreadyLanded.push({ changeId: candidate.changeId, deliverySha, reason: "already_ancestor" });
      continue;
    }
    queueable.push({ ...change, deliverySha });
  }

  let queue = null;
  if (!planOnly && queueable.length > 0) {
    const judgeSeam = judge === undefined ? createJudgeFromEnv({ env }) : judge;
    const resolvedPreview = previewFor
      ?? createPreviewForChange({ repoDir, judge: judgeSeam, exec, env });
    const resolvedLand = land ?? createDefaultLand({ repoDir, exec, env });
    queue = await runMergeQueue({
      changes: queueable,
      policy: effectivePolicy,
      repoDir,
      mainWorktree,
      mainRef,
      mainSha,
      previewFor: resolvedPreview,
      land: resolvedLand,
      recordEvent: (changeId, kind, detail) => emit(changeId, kind, detail),
      exec,
      env,
      now,
    });
  }

  const landed = [
    ...alreadyLanded,
    ...(queue ? queue.landed.map((item) => ({ changeId: item.changeId, deliverySha: item.deliverySha, commitSha: item.commitSha, reason: "landed" })) : []),
  ];
  const blocked = queue ? queue.blocked.map((item) => ({ changeId: item.changeId, reason: item.reason, attempts: item.attempts })) : [];

  return {
    policy: effectivePolicy,
    discovery,
    skipped,
    planned,
    alreadyLanded,
    queue,
    landed,
    blocked,
    events,
  };
}

// ── CLI: one JSON job in, one JSON result out (cron/runner friendly) ─────────
//
//   node scripts/tide-merge-queue.mjs --job job.json [--json]
//
// The job file: { changes:[{changeId,deliverySha|deliveryRef|branch}],
//                 repoDir?, mainWorktree?, mainRef?, mainSha? }
// CI judgement stays an explicit command: TIDE_PREVIEW_JUDGE_CMD. Without it
// the previews are `unknown` and nothing lands — the honest default.
const USAGE = [
  "usage: node scripts/tide-merge-queue.mjs --dry  [--json] [options]   # discovery only (no landing)",
  "       node scripts/tide-merge-queue.mjs --run  [--json] [options]   # preview + atomic land",
  "       node scripts/tide-merge-queue.mjs --job job.json [--json]     # explicit change list (legacy)",
  "",
  "options: --repo <dir> --main-worktree <dir> --main-ref <ref> --max <n> --db <path>",
  "         --tasks <rows.json>          # ledger rows to discover from (tests/inspection)",
  "         --preview-verdict <spec>     # LABELLED CI seam, e.g. 'a:green,b:red' (tests/demos)",
  "         --push <remote> | --no-push  # push main after a land (default: push when 'gitee' exists)",
  "",
  "judge:  TIDE_PREVIEW_JUDGE=acceptance (default; runs the change's declared acceptance in the preview tree)",
  "        TIDE_PREVIEW_JUDGE=cmd        (TIDE_PREVIEW_JUDGE_CMD, run inside the previewed tree)",
  "        none                          → --run refuses with judge_unconfigured (never a fake verdict)",
].join("\n");

function flagReader(argv) {
  const value = (name, fallback = null) => {
    const index = argv.indexOf(`--${name}`);
    return index >= 0 ? argv[index + 1] ?? fallback : fallback;
  };
  const has = (name) => argv.includes(`--${name}`);
  return { value, has };
}

/** Resolve the judge the CLI will run. Returns null = unconfigured (refuse --run). */
function judgeForCli({ env = process.env } = {}) {
  const mode = String(env.TIDE_PREVIEW_JUDGE ?? "acceptance").trim().toLowerCase();
  if (mode === "none" || mode === "off") return null;
  if (mode === "cmd") return createJudgeFromEnv({ env });
  if (mode === "acceptance") return createAcceptanceJudge();
  return null;
}

/**
 * The scheduler entry. `tide merge-queue --run` (wired into tide-launch.sh) and
 * `node scripts/tide-merge-queue.mjs --run` are the same code path on purpose:
 * a test that drives this entry is a test of the real dispatch round.
 */
export async function main(argv = process.argv.slice(2)) {
  const { value, has } = flagReader(argv);
  const json = has("json");

  // legacy: one explicit JSON job (cron/runner friendly)
  const jobFile = value("job", null);
  if (jobFile) {
    const job = JSON.parse(readFileSync(jobFile, "utf8"));
    const result = await runMergeQueue({
      changes: job.changes ?? [],
      repoDir: job.repoDir ?? REPO_ROOT,
      mainWorktree: job.mainWorktree ?? null,
      mainRef: job.mainRef ?? "main",
      mainSha: job.mainSha ?? null,
      policy: job.policy ?? null,
    });
    if (json) console.log(JSON.stringify(result, null, 2));
    else {
      for (const item of result.results) {
        const head = item.status === "landed" ? `landed ${item.commitSha}` : `blocked ${item.reason}`;
        console.log(`${item.changeId}: ${head} (attempts ${item.attempts ?? 0})`);
      }
    }
    return result.results.every((item) => item.status === "landed") ? 0 : 1;
  }

  const dry = has("dry");
  const run = has("run");
  if (!dry && !run) {
    console.error(USAGE);
    return 2;
  }

  const repoDir = path.resolve(value("repo", REPO_ROOT));
  const mainRef = value("main-ref", "main");
  const dbPath = value("db", process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db"));
  const tasksFile = value("tasks", null);
  const verdictSpec = value("preview-verdict", null);
  const maxChanges = value("max", null);

  // Ledger: the tick writes `merge_queue.*` onto the merge card, so the backend
  // must be configured exactly like every other tide verb (TIDE_DB / --db).
  const ledger = await import("../lib/wave-ledger.js");
  ledger.configureWaveLedgerDb(dbPath, { explicit: has("db") });

  const rows = tasksFile ? JSON.parse(readFileSync(tasksFile, "utf8")) : readLedgerCardRows();

  if (dry) {
    const result = await runMergeQueueTick({
      rows,
      repoDir,
      mainRef,
      maxChanges,
      planOnly: true, // discovery only: a dry round previews nothing and writes nothing
      readRows: () => rows,
      recordEvent: () => {},
    });
    const summary = {
      mode: "dry",
      policy: result.policy,
      candidates: result.discovery.candidates,
      planned: result.planned,
      skipped: result.skipped,
      skippedByReason: countBy(result.skipped.map((item) => item.reason)),
    };
    if (json) console.log(JSON.stringify(summary, null, 2));
    else {
      console.log(`tide merge-queue (dry): landing-ready ${result.discovery.candidates.length}, skipped ${result.skipped.length}`);
      for (const candidate of result.discovery.candidates) {
        console.log(`  · ${candidate.changeId}  merge=${candidate.mergeCardStatus}  ref=${candidate.deliveryRef}  cards=${candidate.cards.length}`);
      }
      for (const [reason, n] of Object.entries(summary.skippedByReason)) console.log(`  ⊘ ${reason}: ${n}`);
    }
    return 0;
  }

  // ── real round ────────────────────────────────────────────────────────────
  let previewFor;
  if (verdictSpec) {
    console.error(`tide merge-queue: ⚠ preview verdicts INJECTED (${verdictSpec}) — this is a labelled CI seam, not a CI verdict`);
    previewFor = previewForInjectedVerdicts(verdictSpec);
  }
  const judge = previewFor ? null : judgeForCli();
  if (!previewFor && !judge) {
    console.error("tide merge-queue: judge_unconfigured — set TIDE_PREVIEW_JUDGE=acceptance (default) "
      + "or TIDE_PREVIEW_JUDGE_CMD; an unjudged preview MUST NOT land");
    return 2;
  }

  // Landing never runs in a shared checkout: use --main-worktree or a dedicated
  // worktree we own (`<repo>/.mq-main`, or TIDE_MERGE_QUEUE_MAIN_WT).
  let mainWorktree = value("main-worktree", process.env.TIDE_MERGE_QUEUE_MAIN_WT || null);
  if (!mainWorktree) {
    const ensured = ensureMainWorktree({ repoDir, mainRef, dir: path.join(repoDir, ".mq-main") });
    if (!ensured.ok) {
      console.error(`tide merge-queue: ${ensured.reason} (${ensured.error ?? ""}) — pass --main-worktree`);
      return 2;
    }
    mainWorktree = ensured.dir;
  }

  const pushTo = has("no-push") ? null : (value("push", null) ?? defaultPushRemote({ repoDir, mainRef }));
  const land = async (input) => {
    const before = (() => {
      try { return runGit(execFileSync, ["rev-parse", "HEAD"], { cwd: input.mainWorktree, env: process.env }).trim(); } catch { return null; }
    })();
    const landed = await landChangeAtomic(input);
    if (!landed.ok || !pushTo) return landed;
    // An atomic land that only exists on one machine is not "in main". Push,
    // and on failure roll the local branch back so the next round is a retry,
    // not a duplicate land.
    try {
      runGit(execFileSync, ["push", pushTo, `HEAD:${input.mainRef ?? mainRef}`], {
        cwd: input.mainWorktree,
        env: process.env,
        timeoutMs: 180_000,
      });
      return { ...landed, pushed: pushTo };
    } catch (error) {
      if (before) { try { runGit(execFileSync, ["reset", "--hard", before], { cwd: input.mainWorktree, env: process.env }); } catch { /* leave for inspection */ } }
      return { ok: false, status: "blocked", reason: "push_failed", error: errorText(error), changeId: input.changeId };
    }
  };

  const result = await runMergeQueueTick({
    rows,
    readRows: () => rows,
    readEvents: (taskId) => {
      try { return ledger.listTaskEvents(taskId); } catch { return []; }
    },
    repoDir,
    mainWorktree,
    mainRef,
    policy: null,
    maxChanges,
    previewFor,
    judge,
    land,
    exec: execFileSync,
    env: process.env,
  });

  if (json) console.log(JSON.stringify({ mode: "run", mainWorktree, push: pushTo, ...result }, null, 2));
  else {
    console.log(`tide merge-queue: landing-ready ${result.discovery.candidates.length}, skipped ${result.skipped.length}`);
    for (const item of result.landed) console.log(`  ✔ ${item.changeId}: landed ${item.commitSha ?? item.reason}`);
    for (const item of result.blocked) console.log(`  ⊘ ${item.changeId}: blocked ${item.reason} (attempts ${item.attempts ?? 0})`);
  }
  return result.blocked.length > 0 ? 1 : 0;
}

function countBy(values) {
  const out = {};
  for (const v of values ?? []) out[v] = (out[v] ?? 0) + 1;
  return out;
}

/** Push after a land when the deployment remote exists; `--no-push` overrides. */
export function defaultPushRemote({ repoDir = REPO_ROOT, mainRef = "main", exec = execFileSync, env } = {}) {
  try {
    const remotes = runGit(exec, ["remote"], { cwd: repoDir, env }).split("\n").map((line) => line.trim());
    if (remotes.includes("gitee")) return "gitee";
    if (remotes.includes("origin")) return "origin";
  } catch { /* no repo → no push */ }
  return null;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().then((code) => process.exit(code)).catch((error) => {
    console.error(`tide-merge-queue: ${error?.message ?? error}`);
    process.exit(2);
  });
}
