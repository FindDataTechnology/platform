// FACET shared runtime leases: global ACP capacity slots + main landing lock.
// (Moved here from lib/tide-slot-pool.js; Tide is one consumer, not the owner.)
//
// The sprint loop already bounds each run with its own local worker pool. Once
// multiple workstreams/runs execute in parallel, those local pools would stack
// (2 modes × 18 = 36). This module adds a small filesystem lease layer shared
// by every runner process on the machine:
//   - slots: total concurrent ACP turns across all runs stays at 18;
//   - land locks: only one landing worktree merges/pushes a repo's main at a time.
//
// Leases are files under <dispatch>/slots and <dispatch>/locks. A lease is
// considered stale when the owning pid is no longer alive, so a crashed runner
// cannot permanently consume capacity.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";

export const DEFAULT_GLOBAL_SLOTS = 18;

export function resolveDispatchDir(env = process.env) {
  const raw = env.TIDE_DISPATCH_DIR || env.FACET_DISPATCH_DIR || "";
  return raw && String(raw).trim() ? path.resolve(String(raw).trim()) : path.join(os.homedir(), ".facet", "dispatch");
}

function pidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try { process.kill(n, 0); return true; } catch (e) { return e?.code === "EPERM"; }
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

function leaseStale(file) {
  const raw = readJson(file);
  if (!raw) {
    // A half-written/empty lease file from a crashed process is stale.
    try {
      const st = fs.statSync(file);
      return Date.now() - st.mtimeMs > 60_000;
    } catch { return true; }
  }
  if (raw.pid && !pidAlive(raw.pid)) return true;
  if (raw.expiresAt && Number(raw.expiresAt) < Date.now()) return true;
  return false;
}

function tryAcquireLease(file, payload) {
  try {
    const fd = fs.openSync(file, "wx");
    try {
      fs.writeSync(fd, JSON.stringify(payload) + "\n");
    } finally {
      fs.closeSync(fd);
    }
    return true;
  } catch (err) {
    if (err?.code !== "EEXIST") throw err;
    if (!leaseStale(file)) return false;
    // Re-check under a short-lived sibling lock to avoid two waiters deleting
    // and recreating the same stale lease concurrently.
    const guard = `${file}.reap`;
    try {
      const g = fs.openSync(guard, "wx");
      try {
        if (leaseStale(file)) {
          try { fs.rmSync(file, { force: true }); } catch { /* ignore */ }
        }
      } finally {
        fs.closeSync(g);
        try { fs.rmSync(guard, { force: true }); } catch { /* ignore */ }
      }
    } catch {
      return false;
    }
    try {
      const fd = fs.openSync(file, "wx");
      try { fs.writeSync(fd, JSON.stringify(payload) + "\n"); } finally { fs.closeSync(fd); }
      return true;
    } catch { return false; }
  }
}

function releaseLease(file, pid = process.pid) {
  try {
    const raw = readJson(file);
    if (raw && raw.pid && Number(raw.pid) !== Number(pid)) return false;
    fs.rmSync(file, { force: true });
    return true;
  } catch { return false; }
}

function slotsDirOf(dispatchDir) {
  return path.join(path.resolve(dispatchDir), "slots");
}

function listSlotLeases(dispatchDir, limit = DEFAULT_GLOBAL_SLOTS) {
  const dir = slotsDirOf(dispatchDir);
  const out = [];
  for (let i = 1; i <= limit; i += 1) {
    const file = path.join(dir, `slot-${String(i).padStart(2, "0")}.lease`);
    const raw = readJson(file);
    if (!raw) continue;
    if (leaseStale(file)) continue;
    out.push({ slot: i, file, ...raw });
  }
  return out;
}

/**
 * Acquire one global ACP slot. Waits until a slot is free or timeout/abort.
 * Returns { release(), slot, file } or null on timeout/abort.
 */
export async function acquireGlobalSlot({
  dispatchDir = resolveDispatchDir(),
  limit = DEFAULT_GLOBAL_SLOTS,
  owner = {},
  timeoutMs = 60 * 60 * 1000,
  pollMs = 500,
  signal = null,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  const dir = slotsDirOf(dispatchDir);
  fs.mkdirSync(dir, { recursive: true });
  const max = Math.max(1, Math.min(200, Number(limit) || DEFAULT_GLOBAL_SLOTS));
  const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : 0;
  let cursor = Math.floor(Math.random() * max);
  for (;;) {
    if (signal?.aborted) return null;
    for (let i = 0; i < max; i += 1) {
      const idx = (cursor + i) % max;
      const slot = idx + 1;
      const file = path.join(dir, `slot-${String(slot).padStart(2, "0")}.lease`);
      const payload = {
        pid: process.pid,
        slot,
        ...owner,
        acquiredAt: Date.now(),
      };
      if (tryAcquireLease(file, payload)) {
        cursor = (idx + 1) % max;
        return {
          slot,
          file,
          release: () => releaseLease(file),
        };
      }
    }
    if (deadline && Date.now() >= deadline) return null;
    await sleep(Math.max(50, Number(pollMs) || 500));
  }
}

export function globalSlotStatus({ dispatchDir = resolveDispatchDir(), limit = DEFAULT_GLOBAL_SLOTS } = {}) {
  const max = Math.max(1, Math.min(200, Number(limit) || DEFAULT_GLOBAL_SLOTS));
  const active = listSlotLeases(dispatchDir, max);
  return { limit: max, active: active.length, free: Math.max(0, max - active.length), leases: active };
}

// ── 本机槽位总量：FACET 拥有，Tide 领取 ─────────────────────────────
//
// 槽位数是「这台机器同时能跑多少个 ACP 槽位」这个资源，属于 FACET（平台），
// 不属于某条 Tide workstream。以前每条 workstream 只按自己的 maxSlots 派发，
// 几条叠加就突破本机总量（实测 8GB/8 核机器上跑到 24 个会话，load 35、
// swap 9.1GB/10GB）。这里给出本机总量与按总量分配的纯函数，派发侧据此领额度。

const MEM_HEADROOM_MB = 1536; // 操作系统 + 编辑器 + 浏览器等底盘预留
const MEM_PER_SLOT_MB = 512; // 一个 ACP 槽位（会话 + node 子进程）的经验工作集

export function hardwareSlotCeiling({ cpus, totalMemMb } = {}) {
  const cores = Number(cpus) > 0 ? Math.floor(Number(cpus)) : 8;
  const memMb = Number(totalMemMb) > 0 ? Math.floor(Number(totalMemMb)) : 8192;
  // 实测：8 核机器上 24 个会话把 load 推到 35，约 1.5 负载/会话；
  // CPU 侧不放超过 1.5 倍核数，内存侧按每槽 512MB 折算。
  const cpuCeiling = Math.max(1, Math.floor(cores * 1.5));
  const memCeiling = Math.max(1, Math.floor((memMb - MEM_HEADROOM_MB) / MEM_PER_SLOT_MB));
  return Math.min(cpuCeiling, memCeiling);
}

export function hostHardware({ cpus, totalMemMb } = {}) {
  return {
    cpus: Number(cpus) > 0 ? Math.floor(Number(cpus)) : os.cpus().length,
    totalMemMb: Number(totalMemMb) > 0 ? Math.floor(Number(totalMemMb)) : Math.floor(os.totalmem() / (1024 * 1024)),
  };
}

function positiveInt(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1) return null;
  return Math.min(200, Math.floor(n));
}

/**
 * 解析本机槽位总量。
 * 优先级：显式 FACET_SLOT_TOTAL（不裁剪，是人的决定）
 *        > TIDE_SLOT_TARGET（兼容旧配置，按硬件上限裁剪）
 *        > 硬件上限。
 * FACET_SLOT_TOTAL=auto 表示直接采用硬件上限。
 */
export function hostSlotTotal(env = process.env, hw = {}) {
  const ceiling = hardwareSlotCeiling(hw);
  const explicitRaw = String(env?.FACET_SLOT_TOTAL ?? "").trim();
  if (explicitRaw && explicitRaw.toLowerCase() !== "auto") {
    const explicit = positiveInt(explicitRaw);
    if (explicit) return { total: explicit, source: "FACET_SLOT_TOTAL", ceiling, requested: explicit, clamped: false };
  }
  if (explicitRaw.toLowerCase() === "auto") {
    return { total: ceiling, source: "hardware", ceiling, requested: ceiling, clamped: false };
  }
  const legacy = positiveInt(env?.TIDE_SLOT_TARGET);
  if (legacy) {
    const total = Math.min(legacy, ceiling);
    return { total, source: "TIDE_SLOT_TARGET", ceiling, requested: legacy, clamped: total < legacy };
  }
  return { total: ceiling, source: "hardware", ceiling, requested: ceiling, clamped: false };
}

/**
 * 从本机总量里给一条 workstream 领额度。
 * reservations 是「已经派出去、还没结束」的额度占位（每条 run 一条），
 * 保证 Σ 已派发额度 ≤ 本机总量。
 */
export function allocateSlotCapacity({ total, reservations = [], want = 0, excludeWorkstreamId = null } = {}) {
  const cap = positiveInt(total) ?? DEFAULT_GLOBAL_SLOTS;
  const reservedTotal = reservations
    .filter((r) => !excludeWorkstreamId || r.workstreamId !== excludeWorkstreamId)
    .reduce((sum, r) => sum + Math.max(0, Math.floor(Number(r.capacity) || 0)), 0);
  const free = Math.max(0, cap - reservedTotal);
  const wanted = Math.max(0, Math.floor(Number(want) || 0));
  return { total: cap, reservedTotal, free, granted: Math.min(wanted, free) };
}

// ── 占用槽位的判定：只认「有活着的 runner 在带」的 run ──────────────
//
// A run 记录里的 `running` 包只有在它自己的 runner 进程还活着时才算一个
// 在跑的 ACP 会话。runner 被杀 / 机器重启 / 孤儿 sprint（没有 workstream 认领、
// 也不会有 runner 去接手）留下的 running 是陈旧标记：重起该 run 时
// `resetStaleRunningPackets` 会把它复位成 interrupted，但没人重起的记录会一直
// 挂着 running，如果照样计入占用，整台机器就「看起来永远派满」——实测
// sprint-1798700663133 从 2026-12-31T07:17Z 起挂着 17 个 running，把 8 核 8GB
// 机器的 12 个槽位全吃光，paradigm-consolidation 一直 slot_budget_exhausted。
//
// 三条登记文件任一命中且 pid 活着就算在跑：workstream-runners.json（runId）、
// sprint-runners.json（sprintId）、sprint-runner.json（legacy 单 runner）。
export function liveRunnerSprintIds(dispatchDir = resolveDispatchDir(), { isAlive = pidAlive } = {}) {
  const ids = new Set();
  const add = (id, pid) => {
    const key = id ? String(id) : "";
    if (key && isAlive(Number(pid))) ids.add(key);
  };
  for (const name of ["workstream-runners.json", "sprint-runners.json"]) {
    const raw = readJson(path.join(dispatchDir, name));
    for (const r of Array.isArray(raw?.runners) ? raw.runners : []) {
      add(r?.runId, r?.pid);
      add(r?.sprintId, r?.pid);
    }
  }
  const legacy = readJson(path.join(dispatchDir, "sprint-runner.json"));
  if (legacy?.sprintId) add(legacy.sprintId, legacy.pid);
  return ids;
}


/**
 * Global landing lock keyed by repo + remote + branch. Serializes the
 * merge+verify+push critical section across workstreams/runs.
 */
export async function withLandLock({
  repoRoot,
  remote = "gitee",
  branch = "main",
  dispatchDir = resolveDispatchDir(),
  timeoutMs = 30 * 60 * 1000,
  pollMs = 1000,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  fn,
} = {}) {
  if (typeof fn !== "function") throw new Error("withLandLock requires fn");
  const dir = path.join(path.resolve(dispatchDir), "locks");
  fs.mkdirSync(dir, { recursive: true });
  const key = createHash("sha1").update(`${path.resolve(String(repoRoot || "."))}\n${remote}\n${branch}`).digest("hex").slice(0, 16);
  const file = path.join(dir, `land-${key}.lock`);
  const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : 0;
  const payload = { pid: process.pid, repoRoot: path.resolve(String(repoRoot || ".")), remote, branch, acquiredAt: Date.now() };
  for (;;) {
    if (tryAcquireLease(file, payload)) {
      try {
        return await fn();
      } finally {
        releaseLease(file);
      }
    }
    if (deadline && Date.now() >= deadline) {
      const err = new Error(`timed out waiting for global landing lock (${path.basename(file)})`);
      err.code = "TIDE_LAND_LOCK_TIMEOUT";
      throw err;
    }
    await sleep(Math.max(50, Number(pollMs) || 1000));
  }
}

export function landLockStatus({ dispatchDir = resolveDispatchDir() } = {}) {
  const dir = path.join(path.resolve(dispatchDir), "locks");
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith(".lock")); } catch { return []; }
  return names.map((name) => {
    const file = path.join(dir, name);
    return { file, ...(readJson(file) ?? {}), stale: leaseStale(file) };
  });
}
