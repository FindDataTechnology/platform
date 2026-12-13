// ── Tide Work Pool: ordered read face over the wave ledger ──────────────────
//
// The ledger answers "what rows exist" in *insertion* order (listTaskLedger:
// priority DESC, created_at, task_id). That is not the pool: a queued card with
// priority 9 sorts above a running card with priority 0, so anything that reads
// the ledger directly and calls it "the pool" mis-states both the work order and
// the free-slot count.
//
// This module is the one place that turns ledger rows into a pool read:
//   rows    — dispatchable states, state-ranked first, then priority/age
//   blocked — stuck work, reported but NOT counted against the pool ceiling
//   slots   — ceiling / reserved / free, floored at 0
//
// Pure functions own the ordering so the CLI, a test and any future consumer
// agree without a second implementation. `readPoolFace` is the only IO.

import { getWaveDb, listWaves, getWaveLedger, listTaskLedger } from "./wave-ledger.js";

/**
 * Pool order: work already in motion first (running → leased), then work that
 * can be taken (offered → ready → queued). States not listed here are not pool
 * work (blocked/done/failed/cancelled).
 */
export const POOL_RANK = Object.freeze({
  running: 0,
  leased: 1,
  offered: 2,
  ready: 3,
  queued: 4,
});

/** Dispatch-mode precedence for cross-change ordering: rework unsticks chains
 *  > steward frees waves > ignition > pool. Single source for tide-drive too. */
export const MODE_RANK = Object.freeze({
  rework: 0,
  steward: 1,
  first_dispatch: 2,
  pool: 3,
});

/** The states this read face treats as pool work, in rank order. */
export const POOL_STATES = Object.freeze(
  Object.keys(POOL_RANK).sort((a, b) => POOL_RANK[a] - POOL_RANK[b]),
);

/** The wave's hard ceiling: no more than this many pool cards may be active. */
export function poolCeiling(wave) {
  if (!wave) return 0;
  if (Number.isFinite(wave.wipLimit)) return wave.wipLimit;
  return (wave.capacity ?? 0) * 2;
}

/** Reserved capacity: cards already committed to a runner (running/leased). */
export function reservedSlots(tasks = []) {
  let n = 0;
  for (const t of tasks ?? []) {
    if (t?.status === "running" || t?.status === "leased") n += 1;
  }
  return n;
}

/**
 * Rank pool rows: state rank, then priority DESC, then created_at ASC, then
 * task_id ASC. The last key is not cosmetic — two cards created in the same
 * millisecond otherwise order by whatever the input iteration happened to be,
 * and a read face that answers differently on identical ledgers is un-testable.
 */
export function rankPoolRows(tasks = []) {
  const rows = (tasks ?? []).filter((t) => POOL_RANK[t?.status] !== undefined);
  return [...rows].sort((a, b) => {
    const ra = POOL_RANK[a.status];
    const rb = POOL_RANK[b.status];
    if (ra !== rb) return ra - rb;
    const pa = Number(a.priority ?? 0);
    const pb = Number(b.priority ?? 0);
    if (pb !== pa) return pb - pa;
    const ca = Number(a.createdAt ?? 0);
    const cb = Number(b.createdAt ?? 0);
    if (ca !== cb) return ca - cb;
    return String(a.taskId ?? "").localeCompare(String(b.taskId ?? ""));
  });
}

/**
 * Split ledger rows into the two faces the pool has: ranked work and blocked
 * work. Blocked cards cannot be dispatched, so counting them as active would
 * let a stuck card hold a slot it will never use.
 */
export function splitPoolRows(tasks = []) {
  const rows = rankPoolRows(tasks);
  const blocked = (tasks ?? [])
    .filter((t) => t?.status === "blocked")
    .sort((a, b) => String(a.taskId ?? "").localeCompare(String(b.taskId ?? "")));
  return { rows, blocked };
}

/**
 * Slot arithmetic for a wave.
 *   freeToPool  = ceiling − ranked rows (blocked rows excluded by construction)
 *   freeToOffer = capacity − reserved (what may still be handed to a runner)
 * Both floor at 0: an over-full wave reads 0, never negative.
 */
export function poolSlots(wave, tasks = []) {
  const { rows } = splitPoolRows(tasks);
  const ceiling = poolCeiling(wave);
  const reserved = reservedSlots(rows);
  const freeToPool = Math.max(0, ceiling - rows.length);
  const freeToOffer = Math.max(0, (wave?.capacity ?? 0) - reserved);
  return { ceiling, reserved, active: rows.length, freeToPool, freeToOffer };
}

/** Format one pool read as the compact JSON/CLI consumers share. */
export function poolFaceView(face) {
  const { wave, rows, blocked, slots } = face;
  return {
    wave: wave ? { waveId: wave.waveId, capacity: wave.capacity, wipLimit: wave.wipLimit, status: wave.status } : null,
    rows: rows.map((r) => ({
      taskId: r.taskId,
      changeId: r.changeId ?? null,
      status: r.status,
      priority: r.priority ?? 0,
      kind: r.kind ?? "implement",
      role: r.card?.source?.tide?.role ?? null,
      createdAt: r.createdAt ?? null,
    })),
    blocked: blocked.map((r) => ({
      taskId: r.taskId,
      changeId: r.changeId ?? null,
      priority: r.priority ?? 0,
    })),
    slots,
  };
}

/**
 * Read the pool face for a wave (default: newest open wave).
 * Returns { wave, rows, blocked, slots }; empty-wave reads return zeros rather
 * than throwing, because "no wave yet" is a normal state of the fleet.
 */
export async function readPoolFace({ waveId = null, dbPath = null } = {}) {
  if (dbPath) {
    const { configureWaveLedgerDb } = await import("./wave-ledger.js");
    configureWaveLedgerDb(dbPath);
  }
  const db = getWaveDb(); // fail fast when the ledger is unconfigured
  void db;

  let targetWaveId = waveId;
  if (!targetWaveId) {
    const waves = listWaves({});
    for (const wid of waves) {
      const w = getWaveLedger(wid);
      if (w && w.status === "open") {
        targetWaveId = wid;
        break;
      }
    }
    if (!targetWaveId && waves.length > 0) targetWaveId = waves[0];
  }
  if (!targetWaveId) {
    return { wave: null, rows: [], blocked: [], slots: poolSlots(null, []) };
  }

  const wave = getWaveLedger(targetWaveId);
  const tasks = listTaskLedger(targetWaveId);
  const { rows, blocked } = splitPoolRows(tasks);
  return {
    wave: { waveId: wave.waveId, capacity: wave.capacity, wipLimit: wave.wipLimit, status: wave.status },
    rows,
    blocked,
    slots: poolSlots(wave, tasks),
  };
}
