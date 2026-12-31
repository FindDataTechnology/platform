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
