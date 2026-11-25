// ── Run workbench: one private working directory per run ─────────────────────
//
// (openspec: fleet-run-workbench, tasks 1.1–1.5; spec capability run-workbench)
//
// Two runs of the same post must never share a directory — concurrent runs that
// write the same filename overwrite each other, and the overwrite is silent. The
// workspace used to be a single deployment-wide cwd, so "parallel" had no
// physical precondition.
//
// This module is ONLY the primitive: detect the backend, create a workbench,
// release it with a retention window, sweep orphans, and measure usage. Wiring
// it into the worker/cell spawn path is section 2 of the same change and lives
// in server/worker-slots.js — keeping the filesystem/git mechanics here means
// that wiring has nothing to invent and this file can be tested without a
// cluster.
//
// Backend selection is the PLATFORM's call, never the user's (spec: "不由使用者
// 选择"): a directory inside a git repo gets `git worktree` (isolation plus a
// branch/commit as the promotion exit), everything else gets a plain directory.
// Both have the same contract to the user: exclusive, lifecycle-bound, has a
// promotion exit.
//
// Failure discipline (spec: "建不起来就以失败收口"): create() throws a structured
// error naming the reason; the caller MUST close the run as failed. Falling back
// to the shared directory is indistinguishable, after the fact, from "ran on
// someone else's desk", so it is never an option here.

import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

// git can hang on a network filesystem or a lock held by another run; every
// invocation is bounded so a wedged repo cannot wedge a run's start.
const GIT_TIMEOUT_MS = 10_000;

async function git(args, cwd) {
  const { stdout } = await run("git", args, { cwd, timeout: GIT_TIMEOUT_MS, windowsHide: true });
  return stdout.trim();
}

/**
 * Which backend a base directory supports.
 *
 * `rev-parse --absolute-git-dir` succeeds exactly when `base` is inside a
 * working tree. A failure of ANY kind (not a repo, git absent, timeout) reads
 * as `directory` — the spec's "非仓库自动退化为普通目录", and the reason it must
 * not throw: a deployment without git is a supported deployment, not an error.
 *
 * @returns {Promise<"worktree"|"directory">}
 */
export async function detectBackend({ base } = {}) {
  if (typeof base !== "string" || !base) return "directory";
  try {
    await git(["rev-parse", "--absolute-git-dir"], base);
    return "worktree";
  } catch {
    return "directory";
  }
}

// A turn/run reference is caller-supplied and lands in a path, so keep only
// characters that cannot escape the parent or confuse a shell. Collisions are
// avoided by the caller's uniqueness (run ids), not by this mapping.
function sanitizeRef(ref) {
  const s = String(ref ?? "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "");
  if (!s) throw workbenchError("a non-empty run/turn reference is required");
  return s;
}

function workbenchError(message, cause) {
  const err = new Error(`工作台未建立: ${message}`, cause ? { cause } : undefined);
  err.code = "WORKBENCH_CREATE_FAILED";
  return err;
}

/**
 * Create this run's workbench.
 *
 * Directory backend: `<dataRoot>/workbenches/<ref>/`.
 * Worktree backend: `git worktree add --detach <dir> <baseRef>` — detached so a
 * release can never leave a stray branch behind; the promotion exit is an
 * explicit commit/branch the caller creates, not a side effect of creation.
 *
 * @param {object} opts
 * @param {string} opts.base      the repository (or plain) directory the run works against
 * @param {string} opts.run       unique run/turn reference (becomes the directory name)
 * @param {string} opts.dataRoot  root under which `workbenches/` lives
 * @param {"worktree"|"directory"} opts.backend   from detectBackend()
 * @param {string} [opts.baseRef] worktree only; defaults to the repo's current HEAD
 * @returns {Promise<{cwd: string, backend: string, workbenchRef: string}>}
 */
export async function create({ base, run: runRef, dataRoot, backend, baseRef } = {}) {
  const workbenchRef = sanitizeRef(runRef);
  if (typeof dataRoot !== "string" || !dataRoot) throw workbenchError("dataRoot is required");
  const dir = path.join(dataRoot, "workbenches", workbenchRef);
  try {
    if (backend === "worktree") {
      if (typeof base !== "string" || !base) throw new Error("base is required for the worktree backend");
      // --detach needs an explicit start point; resolve HEAD once so a caller
      // that passes nothing gets "what the repo is on now", not a failure.
      const startPoint = baseRef || (await git(["rev-parse", "HEAD"], base));
      await git(["worktree", "add", "--detach", dir, startPoint], base);
    } else if (backend === "directory") {
      await fs.mkdir(dir, { recursive: true });
    } else {
      throw new Error(`unknown backend '${backend}' (known: worktree, directory)`);
    }
  } catch (err) {
    throw workbenchError(err?.message || String(err), err);
  }
  return { cwd: dir, backend, workbenchRef };
}

/**
 * Release a workbench: keep it for `keepDays` for inspection, then delete.
 *
 * Deletion happens NOW when keepDays <= 0 (the caller is done inspecting, or the
 * retention is explicitly zero); otherwise the directory is left in place for
 * the sweeper (see sweep()) to reap once it ages out. That split is what makes
 * a crash survivable: a killed run never calls release(), and the sweeper finds
 * it by absence of a live run — not by trusting this call to have happened.
 *
 * Deletion failure MUST NOT throw (spec: slot return wins over cleanup); it is
 * reported in `leftovers` so the caller can log it.
 *
 * @returns {Promise<{removed: string[], leftovers: string[], deferred: boolean}>}
 */
export async function release({ workbenchRef, backend, dataRoot, keepDays = 0 } = {}) {
  const dir = path.join(String(dataRoot), "workbenches", sanitizeRef(workbenchRef));
  const deferred = Number(keepDays) > 0;
  if (deferred) return { removed: [], leftovers: [], deferred };
  return removeDir(dir, backend === "worktree" ? await repoOf(dir) : null);
}

async function repoOf(dir) {
  try {
    return await git(["rev-parse", "--show-toplevel"], dir);
  } catch {
    return null;
  }
}

async function removeDir(dir, repo) {
  const removed = [];
  const leftovers = [];
  try {
    if (repo) {
      // Detach the worktree before removing its directory, or git keeps a stale
      // registration and `worktree list` grows forever (spec: 元数据不得无限增长).
      try {
        await git(["worktree", "remove", "--force", dir], repo);
        removed.push(dir);
        return { removed, leftovers, deferred: false };
      } catch {
        // fall through to plain rm + prune
      }
    }
    await fs.rm(dir, { recursive: true, force: true });
    removed.push(dir);
    if (repo) await git(["worktree", "prune"], repo).catch(() => {});
  } catch (err) {
    // Slot return wins over cleanup (spec): report, never rethrow.
    console.warn(`[workbench] could not remove ${dir}: ${err?.message || err}`);
    leftovers.push(dir);
  }
  return { removed, leftovers, deferred: false };
}

/**
 * Reap workbenches whose run no longer exists.
 *
 * `isLive(ref)` answers "is a run with this reference still running?" — the
 * caller owns that knowledge (the run ledger); this module owns only the
 * filesystem. Something older than `keepDays` that isLive() says is dead is
 * removed; anything younger, or that isLive() claims, is kept.
 *
 * @param {object} opts
 * @param {string} opts.dataRoot
 * @param {(ref: string) => boolean} [opts.isLive]  defaults to "nothing is live"
 * @param {number} [opts.keepDays]   retention window; <=0 reaps every dead one
 * @param {number} [opts.now]        epoch ms, injectable for tests
 * @param {string} [opts.repo]       worktree repos are pruned once after the pass
 * @returns {Promise<{removed: string[], kept: string[], failed: string[]}>}
 */
export async function sweep({ dataRoot, isLive = () => false, keepDays = 0, now = Date.now(), repo = null } = {}) {
  const root = path.join(String(dataRoot), "workbenches");
  const removed = [];
  const kept = [];
  const failed = [];
  let entries = [];
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return { removed, kept, failed };
  }
  const keep = Math.max(0, Number(keepDays) || 0);
  // keepDays=0 means "no inspection window" — reap every dead workbench
  // regardless of how recently it was touched. Comparing ages against a cutoff
  // equal to `now` would spare a directory created in the same millisecond
  // (mtime is fractional and can land a hair past `now`), so the age check is
  // skipped entirely rather than left to a boundary comparison.
  const cutoff = now - keep * 24 * 60 * 60 * 1000;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const ref = entry.name;
    const dir = path.join(root, ref);
    if (isLive(ref)) { kept.push(dir); continue; }
    if (keep > 0) {
      let age = 0;
      try {
        age = (await fs.stat(dir)).mtimeMs;
      } catch {
        failed.push(dir);
        continue;
      }
      if (age > cutoff) { kept.push(dir); continue; }
    }
    const result = await removeDir(dir, repo);
    if (result.leftovers.length) failed.push(dir);
    else removed.push(dir);
  }
  if (repo && removed.length) await git(["worktree", "prune"], repo).catch(() => {});
  return { removed, kept, failed };
}

/**
 * Disk usage of one workbench, in MiB.
 *
 * `WORKBENCH_MAX_MB` bounds a single run. The caller decides what to do when it
 * is exceeded — and MUST do it at END OF TURN, never mid-write: a half-written
 * artifact reported as complete is worse than a failed run (spec: MUST NOT 静默
 * 截断). This function only measures.
 *
 * @returns {Promise<{bytes: number, mb: number, limitMb: number|null, over: boolean}>}
 */
export async function usageOf({ workbenchRef, dataRoot, limitMb = Number(process.env.WORKBENCH_MAX_MB) || null } = {}) {
  const dir = path.join(String(dataRoot), "workbenches", sanitizeRef(workbenchRef));
  const bytes = await dirBytes(dir);
  const mb = Math.round((bytes / (1024 * 1024)) * 100) / 100;
  return { bytes, mb, limitMb, over: limitMb != null && mb > limitMb };
}

async function dirBytes(dir) {
  let total = 0;
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) total += await dirBytes(p);
    else if (entry.isFile()) {
      try {
        total += (await fs.stat(p)).size;
      } catch {
        // a file removed between readdir and stat contributes nothing
      }
    }
  }
  return total;
}
