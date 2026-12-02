// Environment read face — one read-only composition for the pool/alert surface
// (openspec: virtualized-agent-environments, tasks 1.2 + 2.5).
//
// Composes: environment facts (from the durable store when present, else the
// cell registry) → per-user pool shadow (hot floor, over-sell, near-cap alerts,
// top consumers). A route/console wraps this; the logic is pure over its inputs
// so it is testable without a server.

import { readEnvironmentInventory } from "./environment-registry-read.js";
import { environmentFactsFromStore } from "./environment-pool-store.js";
import { poolShadowByUser } from "./agent-environment.js";
import { attachRecovery } from "./environment-snapshot-ledger.js";

/**
 * @param {object} args
 * @param {object|null} [args.registry] durable cell registry (fallback source)
 * @param {object|null} [args.storeDb] pool-store db (preferred source)
 * @param {object|null} [args.ledgerDb] snapshot ledger db (per-env recovery facts)
 * @param {(envId:string)=>boolean} [args.isHot]
 * @param {(userId:string)=>object} [args.poolOf]
 * @returns {{environments:Array, byUser:Record<string,object>, alerts:Array}}
 */
export function readPoolFace({ registry = null, storeDb = null, ledgerDb = null, isHot = () => false, poolOf = () => ({}) } = {}) {
  const raw = storeDb
    ? environmentFactsFromStore(storeDb, { isHot })
    : readEnvironmentInventory(registry);
  // Registry facts carry `owner`; store facts carry `userId`. Normalize so the
  // pool groups by owner regardless of source.
  let environments = raw.map((e) => ({ ...e, userId: e.userId ?? e.owner ?? "" }));
  // Per-env recovery facts (last snapshot / migration / RPO) from the real ledger.
  environments = attachRecovery(ledgerDb, environments);

  const byUser = poolShadowByUser(environments, poolOf);

  // Flatten near-cap alerts across users so the read face has one alert list,
  // each carrying its owner (the console names who is tight on capacity).
  const alerts = [];
  for (const [userId, shadow] of Object.entries(byUser)) {
    for (const a of shadow.alerts) alerts.push({ userId, ...a });
  }

  return { environments, byUser, alerts };
}
