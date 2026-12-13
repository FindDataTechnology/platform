// ── Per-cell disk usage and budget (budget-cell-disk-usage 2.1/2.2) ─────────
//
// 2026-11-09 实测：宿主机 30 GiB 托管 48 个 cell，cell 的 workspace 与会话历史**没有任何上限**。
// 一个内容生产租户的 workspace 长到 1051 MiB，加上会话历史，节点长期悬在 kubelet 的驱逐线上
// （nodefs 5% 硬阈值 / 10% 回收目标）反复抖动——facet 因 hostPath 钉在同机，被驱逐后停摆 15 分钟。
//
// 这一层回答"用了多少、离上限多远"，并且**可以**删 `workspace/`——但这个"可以"
// 是有范围的，不是通则：
//
//   2026-12-03 环境所有者裁决：当前部署只有测试用户，允许删除。`workspace/` 是
//   `platform-cell-state-protection` 三类里唯一声明为可再生的（cell 唤醒时 spawner
//   会 mkdir 一个空目录，所以删掉不阻断启动）。
//
//   **对真实用户数据不得这么做。** 上面 budget-cell-disk-usage 的原始判断
//   （「workspace 里是用户的真产出，平台帮你删都是事故」，见 archive 2026-11-20）
//   对真实用户依然成立；本裁决只覆盖这个测试环境，真实用户上线前必须重新决策。
//
// 删除因此是**显式开关**：`CELL_WORKSPACE_EVICT=on` 才会真的 unlink（默认 off，
// 此时只测量并报告"会淘汰谁"）。没有任何启动路径或状态读取会自动触发它。
//
// 读取是带 TTL 的：48 个 cell × 递归遍历不可能挂在每个状态请求上。

import { lstat, readdir, rm, stat as statFs } from "node:fs/promises";
import path from "node:path";
import { redactDetail } from "../lib/error-redaction.js";

// Defaults sized from the production measurement. The original "single heavy
// cell ≈ 1 GiB" guess locked users out (2026-12-05: aloadtree's cell measured
// 3.9 GiB against a 2 GiB hard cap — spawn refused, every API 502, and the user
// could not clean up without a cell). 8 GiB hard keeps every observed cell
// startable; 4 GiB soft warns long before that. Per-deployment tuning via env.
export const DISK_DEFAULTS = Object.freeze({
  softBytes: 4 * 1024 * 1024 * 1024,
  hardBytes: 8 * 1024 * 1024 * 1024,
});

/** Read the budget knobs; `hard` never below `soft` (a hard cap under soft is a config error, not a trap). */
export function diskBudgets(env = process.env) {
  const mb = (name, fallback) => {
    const raw = Number(env?.[name]);
    return Number.isFinite(raw) && raw > 0 ? Math.round(raw * 1024 * 1024) : fallback;
  };
  const softBytes = mb("CELL_DISK_SOFT_MB", DISK_DEFAULTS.softBytes);
  const hardBytes = Math.max(softBytes, mb("CELL_DISK_HARD_MB", DISK_DEFAULTS.hardBytes));
  return { softBytes, hardBytes };
}

/**
 * Three states, because two cannot say "stop growing" before "stop working":
 * `ok` under soft, `near` between (warn, still writable), `over` at/above hard.
 */
export function classifyDisk(totalBytes, { softBytes, hardBytes }) {
  if (!(totalBytes >= 0)) return "ok";
  if (totalBytes >= hardBytes) return "over";
  if (totalBytes >= softBytes) return "near";
  return "ok";
}

/**
 * The refusal a WRITE gate (not the spawn gate) raises while a cell is over:
 * growth is stopped at the write that would grow it — refusing startup locks
 * the user out of their own cell and makes cleanup impossible (2026-12-05).
 */
export function overDiskError(d, userId = null) {
  const err = new Error(
    `cell ${userId ?? "?"} is over its disk limit: ` +
      `${Math.round((d?.totalBytes ?? 0) / 1048576)} MiB used, ` +
      `soft ${Math.round((d?.softBytes ?? 0) / 1048576)} MiB / hard ${Math.round((d?.hardBytes ?? 0) / 1048576)} MiB. ` +
      "Clean up the workspace to accept new writes.",
  );
  err.code = "cell_disk_over_limit";
  err.status = 429;
  err.friendly = "工作区占用已超过磁盘上限，请清理后再试";
  err.userId = userId;
  err.disk = d;
  return err;
}

/** Throw when this reading is `over`; readable numbers in the message. */
export function refuseDiskOverWrite(d, userId = null) {
  if (d?.state === "over") throw overDiskError(d, userId);
}

/**
 * The readable warning an over cell logs when it still starts: cell id, current
 * bytes vs soft/hard limits, and the action that ends the warning.
 */
export function overDiskWarningMessage(d, userId = null) {
  return (
    `[cell-disk] cell ${userId ?? "?"} is over its limit — ` +
    `${Math.round((d?.totalBytes ?? 0) / 1048576)} MiB of ${Math.round((d?.hardBytes ?? 0) / 1048576)} MiB ` +
    `(soft ${Math.round((d?.softBytes ?? 0) / 1048576)} MiB). Starting anyway; new writes will be refused. ` +
    "Clean up the workspace to stop the warning."
  );
}

/**
 * Recursive byte sum. A missing directory is 0, not an error: cells are created
 * lazily and a status read must never fail because a subdir does not exist yet.
 */
export async function measureDirBytes(dir) {
  let total = 0;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      total += await measureDirBytes(full);
      continue;
    }
    // lstat, not stat: a symlink must contribute nothing. Following it would let
    // one cell's usage report bytes that live outside the cell (or in another
    // cell) — the 2026-11-09 measurement would have been meaningless.
    try {
      const info = await lstat(full);
      if (info.isSymbolicLink()) continue;
      total += Number(info.size) || 0;
    } catch {
      /* vanished mid-walk — count what we saw */
    }
  }
  return total;
}

/**
 * Size of the SQLite session index and its WAL companions in one cell's data
 * dir (`data/data/app.db*`). Walks only this directory's top level — the index
 * lives at a fixed path, so a recursive walk would just re-count the same
 * small set of files. A missing dir is 0 for the same reason as measureDirBytes.
 */
export async function measureIndexBytes(dir) {
  let total = 0;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.startsWith("app.db")) continue;
    try {
      const info = await lstat(path.join(dir, entry.name));
      if (!info.isSymbolicLink()) total += Number(info.size) || 0;
    } catch {
      /* vanished mid-walk — count what we saw */
    }
  }
  return total;
}

/**
 * Cached meter. `read(root)` returns `{ workspaceBytes, sessionsBytes, indexBytes,
 * measuredAt, state }`; repeated reads inside the TTL reuse the last measurement
 * so a status poll cannot turn into 48 directory walks.
 */
export function createDiskMeter({ ttlMs = 5 * 60_000, budgets = null, now = Date.now } = {}) {
  const cache = new Map(); // root → { at, value }
  const effective = () => budgets ?? diskBudgets();

  return {
    ttlMs,
    /** Measure (or reuse) one cell root. */
    async read(root) {
      const hit = cache.get(root);
      const at = now();
      if (hit && at - hit.at < ttlMs) return hit.value;
      const workspaceBytes = await measureDirBytes(path.join(root, "workspace"));
      const sessionsBytes = await measureDirBytes(path.join(root, "dsh", "sessions"));
      // retain-chat-history 5.4: the session index (`app.db`) was the one growth
      // store this meter could not see — on the heaviest cell it was 1.7 GiB,
      // larger than the transcripts beside it. Bound it by retention (that is
      // the fix); count it here so the budget stops under-reporting.
      const indexBytes = await measureIndexBytes(path.join(root, "data", "data"));
      const totalBytes = workspaceBytes + sessionsBytes + indexBytes;
      const b = effective();
      const value = {
        workspaceBytes,
        sessionsBytes,
        indexBytes,
        totalBytes,
        measuredAt: new Date(at).toISOString(),
        state: classifyDisk(totalBytes, b),
        softBytes: b.softBytes,
        hardBytes: b.hardBytes,
      };
      cache.set(root, { at, value });
      return value;
    },
    /** Drop one cell's cached measurement (after an operator cleanup, say). */
    invalidate(root) {
      cache.delete(root);
    },
    /** Measured entries — the board's input. */
    snapshot() {
      return [...cache.entries()].map(([root, hit]) => ({ root, ...hit.value }));
    },
  };
}

// ── Workspace cap and eviction (park-platform-cells 0.2) ────────────────────
//
// 2026-12-03 measured on the live pod: `cells/` is 7.7G of which `workspace/`
// is the only part `platform-cell-state-protection` declares regenerable. The
// largest single workspace was 1060 MB; the node's whole disk is 30G shared
// with containerd, and it hit kubelet's eviction line three times in one day.
//
// So: cap each cell's workspace, and when a cell is over, delete the whole
// directory of the least-recently-used cell (never the one being spawned).
// A cell that wakes with no workspace gets an empty one — spawner's mkdir
// already makes that path work, which is why deleting is safe at all.
//
// The default is 2× the measured max so ordinary use never hits it; override
// with CELL_WORKSPACE_LIMIT_MB.


/** Measured 2026-12-03: the heaviest cell's workspace was 1060 MB. */
export const WORKSPACE_LIMIT_DEFAULT_MB = 2120;

export function workspaceLimitBytes(env = process.env) {
  const raw = Number(env?.CELL_WORKSPACE_LIMIT_MB);
  const mb = Number.isFinite(raw) && raw > 0 ? raw : WORKSPACE_LIMIT_DEFAULT_MB;
  return Math.round(mb * 1024 * 1024);
}

/** Deletion is opt-in: only an explicit `CELL_WORKSPACE_EVICT=on` unlinks (see the header). */
export function workspaceEvictEnabled(env = process.env) {
  return String(env?.CELL_WORKSPACE_EVICT ?? "").trim().toLowerCase() === "on";
}

/**
 * Evict whole workspaces, smallest set of least-recently-used first, until the
 * total is under `limitBytes`. `cells` are `{userId, root, workspaceBytes,
 * lastActiveMs}`; `protectUserId` is never evicted (the one waking now).
 *
 * **Deletes nothing unless `evict: true` is passed** — with it false (the
 * default) this is a dry run that reports the same `wouldEvict` order, so a
 * caller can log "these would go" without any data loss. The one caller passes
 * `workspaceEvictEnabled()`; nothing else may flip it on.
 *
 * A workspace that cannot be removed is skipped and reported, never fatal: one
 * undeletable directory must not block freeing the others.
 */
export async function evictLeastRecentlyUsed(cells, limitBytes, { protectUserId = null, removeDir = rm, log = () => {}, evict = false } = {}) {
  let total = cells.reduce((n, c) => n + (c.workspaceBytes || 0), 0);
  if (total <= limitBytes) return { totalBytes: total, evicted: [], failed: [], wouldEvict: [] };
  const order = [...cells]
    .filter((c) => c.userId !== protectUserId)
    .sort((a, b) => (a.lastActiveMs || 0) - (b.lastActiveMs || 0));
  const evicted = [];
  const failed = [];
  const wouldEvict = [];
  for (const c of order) {
    if (total <= limitBytes) break;
    if (!evict) {
      // Dry run: the list a human needs to decide, with no unlink.
      wouldEvict.push(c.userId);
      total -= c.workspaceBytes || 0;
      continue;
    }
    try {
      await removeDir(path.join(c.root, "workspace"), { recursive: true, force: true });
      total -= c.workspaceBytes || 0;
      evicted.push(c.userId);
      log(`[cell-disk] evicted workspace of ${c.userId} (freed ${Math.round((c.workspaceBytes || 0) / 1048576)} MB)`);
    } catch (e) {
      failed.push({ userId: c.userId, error: redactDetail(e?.message || e) });
    }
  }
  return { totalBytes: total, evicted, failed, wouldEvict };
}

/**
 * Free an over-limit cell's own workspace so it can wake. Its workspace is the
 * only regenerable part of a cell (platform-cell-state-protection); a cell that
 * wakes with none gets an empty one from the spawner's mkdir. Gated by
 * `CELL_WORKSPACE_EVICT` like the plateau eviction: with the switch off this is
 * a dry run and the caller still refuses, so deletion never happens by default.
 */
export async function evictOverCellWorkspace({
  root,
  userId,
  reading,
  evict = workspaceEvictEnabled(),
  removeDir = rm,
  log = () => {},
}) {
  if (reading?.state !== "over") return { evicted: false, wouldEvict: false };
  const r = await evictLeastRecentlyUsed(
    [{ userId, root, workspaceBytes: reading.workspaceBytes || 0, lastActiveMs: 0 }],
    0,
    { removeDir, log, evict },
  );
  return { ...r, evicted: r.evicted.length > 0 };
}

// ── /data capacity budget (park-platform-cells 0.3) ─────────────────────────
// Refuse a heavy write while there is still headroom, instead of letting the
// node walk to kubelet's eviction line. The line is ~10% of the disk
// (2.9G on this 30G node); the reserve is deliberately larger than that so the
// refusal fires first.
//
// The budget is AVAILABLE BYTES, not a fixed byte count — a fixed number is
// wrong on every node of a different size. CELL_DATA_RESERVE_MB overrides.
//
// Refusing a write is the same 2026-12-03 test-environment decision as the
// workspace eviction above: refusing breaks a user's action, which was the
// original objection (budget-cell-disk-usage, archive 2026-11-20). It is
// accepted here because every current user is a test user; revisit before real
// user data exists.

// The reserve is the threshold the write path refuses on. It is env-sourced
// (CELL_DATA_RESERVE_MB) and MUST be present in the deployment manifest —
// a default constant that no manifest carries means the refusal depends on a
// number nobody set, and a test can pass while production never refuses
// (0.3.4). The default is only a safety floor for a node whose manifest is
// missing the knob.
export const DATA_RESERVE_DEFAULT_MB = 4096;

export function dataReserveBytes(env = process.env) {
  const raw = Number(env?.CELL_DATA_RESERVE_MB);
  const mb = Number.isFinite(raw) && raw > 0 ? raw : DATA_RESERVE_DEFAULT_MB;
  return Math.round(mb * 1024 * 1024);
}

/**
 * `{ availableBytes, reserveBytes, ok }` for the filesystem holding `dir`.
 * Unknown (statfs failed) is reported as `ok: true` with `unknown: true`:
 * refusing every write because the stat failed would turn a read problem into
 * an outage, and the node's own eviction is still the backstop.
 */
export async function dataBudget(dir, { reserveBytes = dataReserveBytes(), statfs = statFs } = {}) {
  let s;
  try {
    s = await statfs(dir);
  } catch (e) {
    // Stat failed (ENOSYS on an exotic FS, or the dir vanished). That is a read
    // problem, not a full disk — refusing every write because of it turns an
    // observation failure into an outage, so it degrades to "unknown" and the
    // node's own eviction stays the backstop.
    return { availableBytes: null, reserveBytes, ok: true, unknown: true, error: redactDetail(e?.message || e) };
  }
  const availableBytes = Number(s.bavail) * Number(s.bsize);
  // A shape we cannot read is the same "unknown" case; NaN must never become a
  // refusal (that is what "NaN MB available" was).
  if (!Number.isFinite(availableBytes)) {
    return { availableBytes: null, reserveBytes, ok: true, unknown: true };
  }
  return { availableBytes, reserveBytes, ok: availableBytes >= reserveBytes, unknown: false };
}

/** Thrown by the write path when the budget says stop. Carries the numbers a caller needs to report. */
export class DataBudgetError extends Error {
  constructor({ availableBytes, reserveBytes }) {
    const mb = (n) => (n === null ? "unknown" : `${Math.round(n / 1048576)} MB`);
    super(`insufficient disk budget: ${mb(availableBytes)} available, ${mb(reserveBytes)} reserved for the node`);
    this.code = "insufficient_disk_budget";
    this.availableBytes = availableBytes;
    this.reserveBytes = reserveBytes;
  }
}
