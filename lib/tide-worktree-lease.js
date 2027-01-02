// Central worktree lease ledger for Tide runs.
//
// Worktrees are runtime resources. Every created packet/integration/landing
// worktree must hold a lease in <dispatch>/worktrees/leases.json. Terminal
// packets, canceled runs and runner startup sweep release leases so worktrees
// cannot silently accumulate across runs.

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { resolveSlotTarget } from "./tide-concurrency.js";

export const WORKTREE_LEASE_SCHEMA = "tide-worktree-leases/1";
const LOCK_RETRY_MS = 50;
const LOCK_TIMEOUT_MS = 5000;
const HISTORY_LIMIT = 300;

function sleepMs(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* best effort */ }
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

export function leaseStorePath(dispatchDir) {
  return path.join(path.resolve(dispatchDir || process.env.FACET_DISPATCH_DIR || path.join(process.env.HOME || ".", ".facet", "dispatch")), "worktrees", "leases.json");
}

function lockPath(dispatchDir) {
  return `${leaseStorePath(dispatchDir)}.lock`;
}

function withLeaseLock(dispatchDir, fn) {
  const file = leaseStorePath(dispatchDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lock = lockPath(dispatchDir);
  const started = Date.now();
  let fd = null;
  while (fd === null) {
    try {
      fd = fs.openSync(lock, "wx");
      fs.writeSync(fd, `${process.pid}\n${Date.now()}\n`);
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;
      try {
        const stat = fs.statSync(lock);
        if (Date.now() - stat.mtimeMs > 30000) { try { fs.unlinkSync(lock); } catch { /* race */ } continue; }
      } catch { /* lock disappeared */ continue; }
      if (Date.now() - started > LOCK_TIMEOUT_MS) {
        throw Object.assign(new Error(`worktree lease ledger is locked: ${lock}`), { code: "WORKTREE_LEASE_LOCKED" });
      }
      sleepMs(LOCK_RETRY_MS);
    }
  }
  try {
    return fn();
  } finally {
    try { fs.closeSync(fd); } catch { /* ignore */ }
    try { fs.unlinkSync(lock); } catch { /* ignore */ }
  }
}

function readStoreUnlocked(dispatchDir) {
  const file = leaseStorePath(dispatchDir);
  if (!fs.existsSync(file)) return { schema: WORKTREE_LEASE_SCHEMA, leases: [] };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (parsed && Array.isArray(parsed.leases)) return { schema: WORKTREE_LEASE_SCHEMA, leases: parsed.leases };
  } catch { /* corrupt ledger is handled by caller as empty with backup below */ }
  try { fs.copyFileSync(file, `${file}.corrupt-${Date.now()}`); } catch { /* ignore */ }
  return { schema: WORKTREE_LEASE_SCHEMA, leases: [] };
}

function writeStoreUnlocked(dispatchDir, store) {
  const file = leaseStorePath(dispatchDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const released = store.leases.filter((l) => l.state !== "active").slice(-HISTORY_LIMIT);
  const active = store.leases.filter((l) => l.state === "active");
  const payload = { schema: WORKTREE_LEASE_SCHEMA, updatedAt: Date.now(), leases: [...released, ...active] };
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2));
  fs.renameSync(tmp, file);
}

export function listLeases({ dispatchDir = null, activeOnly = false } = {}) {
  const store = readStoreUnlocked(dispatchDir);
  return activeOnly ? store.leases.filter((l) => l.state === "active") : store.leases;
}

export function readLeaseStore(dispatchDir = null) {
  return readStoreUnlocked(dispatchDir);
}

export function activeLeaseCount({ dispatchDir = null, runId = null, kind = null } = {}) {
  return listLeases({ dispatchDir, activeOnly: true }).filter((l) => (!runId || l.runId === runId) && (!kind || l.kind === kind)).length;
}

export function quotaForRun({ dispatchDir = null, runId = null, maxPerRun = null, env = process.env } = {}) {
  const configured = maxPerRun === null || maxPerRun === undefined ? resolveSlotTarget(env) : Math.max(1, Math.floor(Number(maxPerRun) || 1));
  const active = activeLeaseCount({ dispatchDir, runId, kind: "packet" });
  return { limit: configured, active, remaining: Math.max(0, configured - active) };
}

export function acquireLease({
  dispatchDir = null,
  repoRoot = null,
  worktree,
  branch = null,
  runId = null,
  workstreamId = null,
  packetId = null,
  kind = "packet",
  ownerPid = process.pid,
  maxPerRun = null,
  env = process.env,
  metadata = null,
} = {}) {
  if (!text(worktree)) throw Object.assign(new Error("worktree path is required for a lease"), { code: "WORKTREE_LEASE_INVALID" });
  const absWorktree = path.resolve(String(worktree));
  return withLeaseLock(dispatchDir, () => {
    const store = readStoreUnlocked(dispatchDir);
    const now = Date.now();
    const existing = store.leases.find((l) => l.state === "active" && l.worktree === absWorktree);
    if (existing) {
      if ((runId && existing.runId === runId) || (!runId && existing.packetId === (packetId ?? null) && existing.kind === kind)) {
        existing.heartbeatAt = now;
        existing.ownerPid = Number(ownerPid) || existing.ownerPid;
        writeStoreUnlocked(dispatchDir, store);
        return { ...existing, reused: true };
      }
      throw Object.assign(new Error(`worktree already leased by ${existing.runId || "another run"}/${existing.packetId || existing.kind}: ${absWorktree}`), {
        code: "WORKTREE_LEASE_CONFLICT",
        details: { worktree: absWorktree, existing },
      });
    }
    if (runId && kind === "packet") {
      const activeForRun = store.leases.filter((l) => l.state === "active" && l.runId === runId && l.kind === "packet").length;
      const limit = maxPerRun === null || maxPerRun === undefined ? resolveSlotTarget(env) : Math.max(1, Math.floor(Number(maxPerRun) || 1));
      if (activeForRun >= limit) {
        throw Object.assign(new Error(`worktree lease quota exceeded for run ${runId}: ${activeForRun}/${limit}`), {
          code: "WORKTREE_LEASE_QUOTA",
          details: { runId, active: activeForRun, limit },
        });
      }
    }
    const lease = {
      schema: WORKTREE_LEASE_SCHEMA,
      leaseId: `wt-${randomUUID().slice(0, 12)}`,
      repoRoot: repoRoot ? path.resolve(String(repoRoot)) : null,
      worktree: absWorktree,
      branch: text(branch) || null,
      runId: text(runId) || null,
      workstreamId: text(workstreamId) || null,
      packetId: text(packetId) || null,
      kind: text(kind) || "packet",
      ownerPid: Number(ownerPid) || process.pid,
      state: "active",
      createdAt: now,
      heartbeatAt: now,
      terminalAt: null,
      releasedAt: null,
      metadata: metadata && typeof metadata === "object" ? metadata : null,
    };
    store.leases.push(lease);
    writeStoreUnlocked(dispatchDir, store);
    return lease;
  });
}

export function renewLease(leaseId, { dispatchDir = null, ownerPid = process.pid } = {}) {
  return withLeaseLock(dispatchDir, () => {
    const store = readStoreUnlocked(dispatchDir);
    const lease = store.leases.find((l) => l.leaseId === leaseId && l.state === "active");
    if (!lease) return null;
    lease.heartbeatAt = Date.now();
    if (ownerPid) lease.ownerPid = Number(ownerPid) || lease.ownerPid;
    writeStoreUnlocked(dispatchDir, store);
    return lease;
  });
}

export function findActiveLease({ dispatchDir = null, worktree = null, packetId = null, runId = null } = {}) {
  const abs = worktree ? path.resolve(String(worktree)) : null;
  return listLeases({ dispatchDir, activeOnly: true }).find((l) =>
    (abs && l.worktree === abs)
    || (packetId && l.packetId === packetId && (!runId || l.runId === runId))) ?? null;
}

export function markLeaseTerminal({ dispatchDir = null, leaseId = null, worktree = null, packetId = null, runId = null, terminalAt = Date.now() } = {}) {
  return withLeaseLock(dispatchDir, () => {
    const store = readStoreUnlocked(dispatchDir);
    const abs = worktree ? path.resolve(String(worktree)) : null;
    const matches = store.leases.filter((l) => l.state === "active" && (
      (leaseId && l.leaseId === leaseId)
      || (abs && l.worktree === abs)
      || (packetId && l.packetId === packetId && (!runId || l.runId === runId))
    ));
    for (const lease of matches) {
      lease.state = "terminal";
      lease.terminalAt = terminalAt;
    }
    if (matches.length) writeStoreUnlocked(dispatchDir, store);
    return matches;
  });
}

export function releaseLease({ dispatchDir = null, leaseId = null, worktree = null, packetId = null, runId = null } = {}) {
  return withLeaseLock(dispatchDir, () => {
    const store = readStoreUnlocked(dispatchDir);
    const abs = worktree ? path.resolve(String(worktree)) : null;
    const matches = store.leases.filter((l) => l.state !== "released" && (
      (leaseId && l.leaseId === leaseId)
      || (abs && l.worktree === abs)
      || (packetId && l.packetId === packetId && (!runId || l.runId === runId))
    ));
    const now = Date.now();
    for (const lease of matches) {
      lease.state = "released";
      lease.releasedAt = now;
    }
    if (matches.length) writeStoreUnlocked(dispatchDir, store);
    return matches;
  });
}

function pidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try { process.kill(n, 0); return true; } catch (err) { return err?.code === "EPERM"; }
}

function removeWorktreeFromDisk({ repoRoot, worktree }) {
  const abs = path.resolve(String(worktree));
  if (repoRoot) {
    const res = spawnSync("git", ["-C", String(repoRoot), "worktree", "remove", "--force", abs], { encoding: "utf8", timeout: 30000 });
    if (res.status === 0) {
      spawnSync("git", ["-C", String(repoRoot), "worktree", "prune"], { encoding: "utf8", timeout: 30000 });
      return true;
    }
  }
  if (fs.existsSync(abs)) {
    try { fs.rmSync(abs, { recursive: true, force: true }); } catch { return false; }
  }
  if (repoRoot) spawnSync("git", ["-C", String(repoRoot), "worktree", "prune"], { encoding: "utf8", timeout: 30000 });
  return !fs.existsSync(abs);
}

/**
 * Sweep active leases that are terminal, owned by a dead process, or whose
 * worktree disappeared. Optionally removes the orphaned worktree directory.
 */
export function sweepOrphanLeases({ dispatchDir = null, removeWorktrees = true, isAlive = pidAlive, now = Date.now(), staleMs = null, keepWorktrees = null } = {}) {
  const keepSet = keepWorktrees instanceof Set
    ? new Set([...keepWorktrees].map((p) => path.resolve(String(p))))
    : Array.isArray(keepWorktrees)
      ? new Set(keepWorktrees.map((p) => path.resolve(String(p))))
      : typeof keepWorktrees === "string"
        ? new Set([path.resolve(keepWorktrees)])
        : null;
  const keepFn = typeof keepWorktrees === "function" ? keepWorktrees : null;
  const candidates = [];
  const swept = [];
  withLeaseLock(dispatchDir, () => {
    const store = readStoreUnlocked(dispatchDir);
    for (const lease of store.leases) {
      const terminalState = lease.state === "terminal" && !lease.releasedAt;
      if (lease.state !== "active" && !terminalState) continue;
      const alivePid = terminalState ? true : isAlive(lease.ownerPid);
      const terminal = terminalState || Boolean(lease.terminalAt);
      const missing = Boolean(lease.worktree) && !fs.existsSync(lease.worktree);
      const stale = staleMs !== null && Number.isFinite(Number(staleMs)) && now - Number(lease.heartbeatAt || lease.createdAt || now) > Number(staleMs);
      if (terminal || !alivePid || missing || stale) {
        lease.state = "orphaned";
        lease.orphanedAt = now;
        lease.orphanReason = terminal ? "terminal" : missing ? "missing-worktree" : stale ? "stale-heartbeat" : "dead-owner";
        candidates.push({ ...lease });
      }
    }
    if (candidates.length) writeStoreUnlocked(dispatchDir, store);
  });
  for (const lease of candidates) {
    const wtAbs = lease.worktree ? path.resolve(String(lease.worktree)) : null;
    const keep = Boolean(wtAbs && (keepFn ? keepFn(lease, wtAbs) : keepSet?.has(wtAbs)));
    let removed = false;
    if (keep) {
      // Resumable sprint packets keep their worktree (and any uncommitted WIP)
      // after a crashed runner; the next runner re-attaches the same checkout
      // and resumes the same ACP session with "继续" instead of losing files.
      removed = false;
    } else if (removeWorktrees && lease.worktree && fs.existsSync(lease.worktree)) {
      removed = removeWorktreeFromDisk({ repoRoot: lease.repoRoot, worktree: lease.worktree });
    } else {
      removed = true;
    }
    swept.push({ ...lease, worktreeRemoved: removed, ...(keep ? { worktreeKept: true } : {}) });
  }
  return {
    schema: "tide-worktree-sweep/1",
    swept,
    active: listLeases({ dispatchDir, activeOnly: true }).length,
  };
}

export function leaseSweepSummary(dispatchDir = null) {
  const leases = listLeases({ dispatchDir });
  const active = leases.filter((l) => l.state === "active");
  return {
    schema: WORKTREE_LEASE_SCHEMA,
    file: leaseStorePath(dispatchDir),
    activeCount: active.length,
    active: active.map((l) => ({ leaseId: l.leaseId, worktree: l.worktree, branch: l.branch, runId: l.runId, packetId: l.packetId, kind: l.kind, ownerPid: l.ownerPid, createdAt: l.createdAt })),
  };
}

export default {
  WORKTREE_LEASE_SCHEMA,
  leaseStorePath,
  listLeases,
  readLeaseStore,
  activeLeaseCount,
  quotaForRun,
  acquireLease,
  renewLease,
  findActiveLease,
  markLeaseTerminal,
  releaseLease,
  sweepOrphanLeases,
  leaseSweepSummary,
};