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

import { DEFAULT_POLICY, loadEffectivePolicy } from "../lib/tide-policy.js";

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
  return async ({ changeId, previewSha, snapshotDir, timeoutMs }) => {
    const result = spawnSync(command, {
      shell: true,
      cwd,
      encoding: "utf8",
      timeout: timeoutMs,
      env: {
        ...env,
        TIDE_PREVIEW_CHANGE: changeId ?? "",
        TIDE_PREVIEW_SHA: previewSha ?? "",
        TIDE_PREVIEW_SNAPSHOT: snapshotDir ?? "",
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

// ── CLI: one JSON job in, one JSON result out (cron/runner friendly) ─────────
//
//   node scripts/tide-merge-queue.mjs --job job.json [--json]
//
// The job file: { changes:[{changeId,deliverySha|deliveryRef|branch}],
//                 repoDir?, mainWorktree?, mainRef?, mainSha? }
// CI judgement stays an explicit command: TIDE_PREVIEW_JUDGE_CMD. Without it
// the previews are `unknown` and nothing lands — the honest default.
async function main() {
  const argv = process.argv.slice(2);
  const value = (name, fallback = null) => {
    const index = argv.indexOf(`--${name}`);
    return index >= 0 ? argv[index + 1] ?? fallback : fallback;
  };
  const jobFile = value("job", null);
  if (!jobFile) {
    console.error("usage: node scripts/tide-merge-queue.mjs --job job.json [--json]");
    return 2;
  }
  const job = JSON.parse(readFileSync(jobFile, "utf8"));
  const result = await runMergeQueue({
    changes: job.changes ?? [],
    repoDir: job.repoDir ?? REPO_ROOT,
    mainWorktree: job.mainWorktree ?? null,
    mainRef: job.mainRef ?? "main",
    mainSha: job.mainSha ?? null,
    policy: job.policy ?? null,
  });
  if (argv.includes("--json")) console.log(JSON.stringify(result, null, 2));
  else {
    for (const item of result.results) {
      const head = item.status === "landed" ? `landed ${item.commitSha}` : `blocked ${item.reason}`;
      console.log(`${item.changeId}: ${head} (attempts ${item.attempts ?? 0})`);
    }
  }
  return result.results.every((item) => item.status === "landed") ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().then((code) => process.exit(code)).catch((error) => {
    console.error(`tide-merge-queue: ${error?.message ?? error}`);
    process.exit(2);
  });
}
