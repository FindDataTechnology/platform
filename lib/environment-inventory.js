// Environment inventory — map existing cell registry rows to environment facts
// (openspec: virtualized-agent-environments, task 1.1).
//
// The platform already models the execution body as a *cell* (lib/cell-registry.js)
// with a durable registry row per cell: cellId, ownerEmail, state, and the
// calibrated `lastFootprintBytes` sampled at last residency. The "environment"
// of this change is that same cell, viewed as a pool member. So the inventory
// is a pure translation — no new state, no IO.
//
// This is read-only: it feeds the shadow pool (computePoolShadow) and never
// drives a migration.

const BYTES_PER_MB = 1024 * 1024;

// Cell lifecycle states (gateway/spawner.js): unbound → starting → running →
// stopping → error. Only `running` occupies real physical memory; `starting`
// is coming up and not yet a resident footprint.
const HOT_STATES = new Set(["running"]);

export function bytesToMB(bytes) {
  const n = Number(bytes);
  return Number.isFinite(n) && n > 0 ? Math.round(n / BYTES_PER_MB) : 0;
}

/**
 * Map one cell registry row to an environment fact. Returns null for a row
 * without a usable id (never invent an env from a half row).
 *
 * @param {object} row a lib/cell-registry.js row
 * @returns {{envId:string, owner:string|null, state:string, hot:boolean, dims:{memMB:number}}|null}
 */
export function environmentFactFromCell(row) {
  const envId = String(row?.cellId ?? "").trim();
  if (!envId) return null;
  const state = String(row?.state ?? "unbound");
  return {
    envId,
    owner: row?.ownerEmail ?? null,
    state,
    hot: HOT_STATES.has(state),
    dims: { memMB: bytesToMB(row?.lastFootprintBytes) },
  };
}

/**
 * Map a list of cell registry rows to environment facts, dropping unusable
 * rows. Deterministic order (by envId) so read faces and tests don't flake on
 * object iteration order.
 *
 * @param {Array<object>} rows
 * @returns {Array<object>}
 */
export function environmentFactsFromCells(rows = []) {
  return rows
    .map(environmentFactFromCell)
    .filter((f) => f !== null)
    .sort((a, b) => a.envId.localeCompare(b.envId));
}
