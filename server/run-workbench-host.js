// ── Run workbench host (fleet-run-workbench §2) ─────────────────────────────
//
// The server-side half of the run workbench: it owns the deployment facts
// (base directory, data root, backend) and hands the primitive in
// lib/run-worktree.js the arguments it needs. The worker/cell spawn path
// (server/worker-slots.js) consumes it as `ctx.runWorkbench`; that consumer
// only knows `acquire` / `release` / `sweep`, never git or paths — keeping the
// filesystem mechanics in the primitive lets both be tested apart.
//
// Backend is the PLATFORM's call (spec: 不由使用者选择): a base inside a git
// repo runs each run in a `git worktree`, everything else in a plain directory.
// Detection is per base and cached — the base is fixed for the life of a cell —
// so it runs at most one `git rev-parse` per process, and a failure reads as
// `directory` (a deployment without git is supported, not an error).

import { create as createWorkbench, release as releaseWorkbench, sweep as sweepWorkbenches, usageOf, detectBackend, diffSince, sanitizeRef, preserve as preserveWorkbench } from "../lib/run-worktree.js";
import { branchForWorkbench } from "../lib/workspace-artifacts.js";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

// A run reference that does NOT fall back to the bare task id. Without a claim
// handle (no claim store, non-fleet callers) `task.id` is stable across that
// task's rounds, so with WORKBENCH_KEEP_DAYS>0 the next round would reuse the
// same directory (worktree "already exists", or a directory backend silently
// inheriting last round's files). A unique suffix makes each acquire a new bench.
// sanitizeRef still validates the task id, so an empty/invalid id fails as before.
function fallbackRef(taskId) {
  return `${sanitizeRef(taskId)}-${randomUUID().slice(0, 8)}`;
}

// Keep a finished run's bench long enough to inspect, then let the sweeper reap
// it. 0 deletes on release (no post-run inspection window); the sweeper still
// converges a killed run's orphan within one interval. Operators raise this
// once the §4 inspection surface is live.
//
// Persistence is independent of the inspection window: before release removes a
// worktree bench, its commits/changes are landed on `workbench/<ref>` with the
// agent/task identity, so the artifacts are recoverable from the branch/record
// after the directory is gone (us-cw-artifacts-persist A1/A2).
function keepDaysFromEnv() {
  const n = Number(process.env.WORKBENCH_KEEP_DAYS || 0);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function createRunWorkbenchHost({ base, dataRoot }) {
  let backendPromise = null;
  const backendOf = () => (backendPromise ??= detectBackend({ base }));
  const keepDays = () => keepDaysFromEnv();
  // Which benches a live run holds RIGHT NOW. This is the process's own truth:
  // a killed process forgets it, so its orphan reads as dead and the sweeper
  // reaps it — exactly the convergence the spec wants. Anything in the set is
  // skipped by sweep() no matter its age.
  const live = new Set();
  // Who acquired each bench: attribution for the branch/record written on
  // preserve/release. Kept in-process like `live` — a killed process cannot be
  // attributed after the fact anyway, and the record says so honestly.
  const owners = new Map();
  // Durable per-bench metadata under dataRoot (outside the workbench directory
  // so it never pollutes the run's change list). A killed process forgets
  // `owners`, but the sweeper still needs the start commit (accurate diff base)
  // and task/agent attribution to land orphaned artifacts on a branch instead
  // of wiping them (us-cw-isolated-workspace A2).
  const metaDir = dataRoot ? path.join(dataRoot, "workbench-meta") : null;
  const metaFile = (ref) => path.join(metaDir, `${ref}.json`);
  async function readMeta(ref) {
    if (!metaDir) return null;
    try {
      const rec = JSON.parse(await fs.readFile(metaFile(ref), "utf8"));
      return rec && typeof rec === "object" ? rec : null;
    } catch {
      return null;
    }
  }
  async function writeMeta(wb, owner) {
    if (!metaDir) return;
    try {
      await fs.mkdir(metaDir, { recursive: true });
      await fs.writeFile(
        metaFile(wb.workbenchRef),
        JSON.stringify({
          workbenchRef: wb.workbenchRef,
          backend: wb.backend,
          cwd: wb.cwd,
          startSha: wb.startSha ?? null,
          agentId: owner?.agentId ?? null,
          taskId: owner?.taskId ?? null,
          createdAt: new Date().toISOString(),
        }),
        "utf8",
      );
    } catch (err) {
      console.warn(`[workbench] could not write meta for ${wb.workbenchRef}: ${err?.message || err}`);
    }
  }
  async function deleteMeta(ref) {
    if (!metaDir) return;
    try {
      await fs.unlink(metaFile(ref));
    } catch { /* absent is fine */ }
  }
  function ownerOfTask(task) {
    const src = task?.sourceTag ?? {};
    const origin = task?.origin?.fleet ?? {};
    return {
      taskId: task?.id ?? null,
      agentId: src.memberId ?? origin.memberId ?? task?.preset ?? task?.agent ?? null,
    };
  }
  async function preserveFor(wb, opts = {}) {
    if (!wb?.workbenchRef) return { ok: false, reason: "no workbench" };
    const owner = owners.get(wb.workbenchRef) ?? {};
    const meta = owner.taskId || owner.agentId ? null : await readMeta(wb.workbenchRef);
    try {
      return await preserveWorkbench({
        workbenchRef: wb.workbenchRef,
        backend: wb.backend,
        dataRoot,
        branch: opts.branch || branchForWorkbench(wb.workbenchRef),
        agentId: opts.agentId ?? owner.agentId ?? meta?.agentId ?? null,
        taskId: opts.taskId ?? owner.taskId ?? meta?.taskId ?? null,
        turnId: opts.turnId ?? null,
        message: opts.message ?? null,
        baseRef: opts.baseRef ?? wb.startSha ?? meta?.startSha ?? null,
        recordFile: opts.recordFile ?? null,
        exclude: opts.exclude,
      });
    } catch (err) {
      return { ok: false, reason: err?.message || String(err) };
    }
  }

  return {
    base,
    dataRoot,

    /**
     * Create this run's bench. `handle` is the run-ledger handle whose
     * `claimRef` is the one address shared with the claim row (design D1).
     * A handle without a claimRef gets a UNIQUE ref derived from the task id —
     * never the bare id, because that would reuse one directory across the same
     * task's rounds once a retention window keeps it.
     *
     * Throws `WORKBENCH_CREATE_FAILED` on failure — the caller MUST close the
     * run as interrupted; falling back to a shared directory is never right.
     */
    async acquire(task, handle) {
      const ref = handle?.claimRef || fallbackRef(task?.id);
      const backend = await backendOf();
      // Mark LIVE before create() touches the filesystem. sweep() with
      // keepDays=0 skips the age check, so a directory that exists but is not
      // yet in `live` would be reaped on sight — the bench would vanish
      // mid-spawn. sanitizeRef is the exact key create() will use, so the mark
      // and the returned workbenchRef agree. A failed create unmarks.
      let key = null;
      try {
        key = sanitizeRef(ref);
      } catch { /* empty/invalid ref: create() throws the same, handled below */ }
      if (key) live.add(key);
      try {
        const wb = await createWorkbench({ base, run: ref, dataRoot, backend });
        live.add(wb.workbenchRef); // belt-and-braces: same key, in case create normalized differently
        const owner = ownerOfTask(task);
        owners.set(wb.workbenchRef, owner);
        await writeMeta(wb, owner);
        return wb;
      } catch (err) {
        if (key) live.delete(key);
        throw err;
      }
    },

    /**
     * Land a worktree bench's artifacts on its branch + record (idempotent).
     * Callers may do this explicitly before measuring/releasing; release()
     * does it automatically as the backstop when the session never did.
     */
    async preserve(wb, opts = {}) {
      if (wb?.backend !== "worktree") {
        return { ok: false, backend: wb?.backend ?? null, reason: "工作台不是 git worktree，没有分支可落" };
      }
      return preserveFor(wb, opts);
    },

    /** Non-blocking by contract (spec: slot return wins). Errors are swallowed. */
    async release(wb, opts = {}) {
      if (wb?.workbenchRef) live.delete(wb.workbenchRef);
      let preserved = opts.preserved ?? null;
      if (!preserved && wb?.backend === "worktree" && opts.preserve !== false) {
        preserved = await preserveFor(wb, opts);
      }
      // us-cw-isolated-workspace A2: a bench that still holds uncollected
      // artifacts MUST NOT be wiped blindly. A worktree lands them on its
      // branch first (above); if that could not happen, or the backend has no
      // branch (plain directory), keep the directory and name its retention
      // path in the result instead of deleting it. `opts.collected === true`
      // (caller promoted/collected the output) or `opts.preserve === false`
      // with an empty bench are the only ways past this guard.
      if (keepDays() <= 0) {
        let uncollected = null;
        if (wb?.backend === "worktree") {
          if (opts.preserve === false) {
            if (opts.collected !== true) {
              const changes = opts.changes ?? (await diffSince({ dir: wb.cwd, backend: "worktree" }).catch((e) => ({ ok: false, reason: e?.message || String(e) })));
              if (changes?.ok === false) uncollected = { reason: changes.reason || "cannot inspect workbench" };
              else if ((changes?.files?.length ?? 0) > 0) uncollected = { reason: `uncollected artifacts (${changes.files.length} files)` };
            }
          } else if (preserved && preserved.ok === false) {
            uncollected = { reason: preserved.reason || "preserve failed" };
          }
        } else if (wb?.backend === "directory" && opts.collected !== true) {
          let changes = opts.changes ?? null;
          if (!changes) {
            try {
              changes = await diffSince({ dir: wb.cwd, backend: "directory" });
            } catch (e) {
              changes = { ok: false, files: [], reason: e?.message || String(e) };
            }
          }
          if (changes?.ok === false) uncollected = { reason: changes.reason || "cannot inspect workbench" };
          else if ((changes?.files?.length ?? 0) > 0) {
            uncollected = { reason: `uncollected artifacts (${changes.files.length} files): no git branch to land on` };
          }
        }
        if (uncollected) {
          if (wb?.workbenchRef) owners.delete(wb.workbenchRef);
          return {
            removed: [],
            leftovers: [],
            deferred: false,
            retained: {
              path: wb.cwd,
              workbenchRef: wb?.workbenchRef ?? null,
              backend: wb?.backend ?? null,
              reason: uncollected.reason,
              retainedAt: new Date().toISOString(),
            },
            ...(preserved ? { preserved } : {}),
          };
        }
      }
      const result = await releaseWorkbench({
        workbenchRef: wb.workbenchRef,
        backend: wb.backend,
        dataRoot,
        keepDays: keepDays(),
      });
      if (wb?.workbenchRef) owners.delete(wb.workbenchRef);
      if (!result.deferred && !result.leftovers?.length && wb?.workbenchRef) await deleteMeta(wb.workbenchRef);
      if (preserved && (preserved.ok === false || !preserved.skipped)) return { ...result, preserved };
      return result;
    },

    async usage(wb) {
      return usageOf({ workbenchRef: wb.workbenchRef, dataRoot });
    },

    /**
     * What this run changed (spec: 每回合的改动可归属到那一次运行). Host-side —
     * the workbench is the run's own worktree/empty dir, so the answer needs no
     * child cooperation. MUST be called BEFORE release() (a released worktree is
     * gone). Returns the diffSince() shape; `ok:false` MUST surface as
     * "未取得 + 原因", never as "no changes".
     */
    async changes(wb) {
      return diffSince({ dir: wb.cwd, backend: wb.backend });
    },

    /** Reap dead benches older than the retention window; worktree metadata too. */
    async sweep() {
      const backend = await backendOf();
      // Orphaned benches (kill -9, deferred release) are reaped by the sweeper.
      // Before anything is deleted, land its uncollected artifacts on a branch
      // (worktree) or keep the directory and report it as retained (plain
      // directory, no branch to land on) — never an indiscriminate wipe
      // (us-cw-isolated-workspace A2).
      const preserveBeforeRemove = async ({ ref, dir }) => {
        const meta = await readMeta(ref);
        const hasGitFile = await fs.stat(path.join(dir, ".git")).then(() => true, () => false);
        const benchBackend = meta?.backend ?? (hasGitFile ? "worktree" : "directory");
        if (benchBackend === "worktree") {
          try {
            const out = await preserveWorkbench({
              workbenchRef: ref,
              backend: "worktree",
              dataRoot,
              branch: branchForWorkbench(ref),
              agentId: meta?.agentId ?? null,
              taskId: meta?.taskId ?? null,
              baseRef: meta?.startSha ?? null,
            });
            if (out?.ok === false) return { ok: false, reason: out.reason || "preserve failed", retentionPath: dir };
            if (out?.ok === true) await deleteMeta(ref);
            return out;
          } catch (err) {
            return { ok: false, reason: err?.message || String(err), retentionPath: dir };
          }
        }
        let changes;
        try {
          changes = await diffSince({ dir, backend: "directory" });
        } catch (err) {
          return { ok: false, reason: err?.message || String(err), retentionPath: dir };
        }
        if (changes?.ok === false) return { ok: false, reason: changes.reason || "cannot inspect workbench", retentionPath: dir };
        if ((changes?.files?.length ?? 0) > 0) {
          return {
            ok: false,
            reason: `uncollected artifacts (${changes.files.length} files): no git branch to land on`,
            retentionPath: dir,
          };
        }
        await deleteMeta(ref);
        return { ok: true, skipped: true };
      };
      return sweepWorkbenches({
        dataRoot,
        keepDays: keepDays(),
        isLive: (ref) => live.has(ref),
        repo: backend === "worktree" ? base : null,
        preserve: preserveBeforeRemove,
      });
    },
  };
}
