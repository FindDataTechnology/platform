// ── Ability runtime resolution (host glue) ───────────────────────────────────
//
// Resolves abilityRefs against the pack DB. Used by resident (ACP chat) and
// spawn (work-session) runtimes at session start / turn boundary. Every call is
// failure-tolerant at call sites: if the registry cannot be opened or a binding
// cannot be resolved, the runtime keeps its pre-ability behavior instead of
// crashing the session.

import path from "node:path";
import { openFacetDatabase } from "./facet-pg-store.js";
import { createAbilityStore } from "./ability-store.js";

let cached = null;

export function abilityDataRoot(env = process.env) {
  if (env.FACET_DATA_ROOT) return env.FACET_DATA_ROOT;
  if (env.DATA_ROOT) return env.DATA_ROOT;
  if (env.PLATFORM_DATA_DIR) return path.join(env.PLATFORM_DATA_DIR, "facet");
  return path.resolve("data");
}

export function getAbilityRuntimeStore({ env = process.env, dataRoot = null } = {}) {
  const root = dataRoot || abilityDataRoot(env);
  const file = path.join(root, "packs.db");
  if (cached && cached.file === file) return cached.store;
  const { db } = openFacetDatabase({ file, label: "packs" });
  const store = createAbilityStore({ db });
  cached = { file, store };
  return store;
}

export function resetAbilityRuntimeCache() {
  cached = null;
}

/**
 * Resolve `refs` (or `packId`) into a snapshot and record the mount.
 * Returns `{ ok, snapshot, mountId, prompt, mounted, error }`; never throws.
 */
export function resolveAbilityRuntime({ refs = null, packId = null, agentId = null, mode = "spawn", record = true, store = null, env = process.env } = {}) {
  const hasRefs = Array.isArray(refs) ? refs.length > 0 : Boolean(refs);
  if (!hasRefs && !packId) return { ok: true, snapshot: null, mountId: null, prompt: "", mounted: [] };
  try {
    const s = store || getAbilityRuntimeStore({ env });
    const resolved = s.resolve({ bindings: refs || null, packId, agentId, mode, record });
    return { ok: true, snapshot: resolved.snapshot, mountId: resolved.mountId, error: null };
  } catch (err) {
    return { ok: false, snapshot: null, mountId: null, prompt: "", mounted: [], error: err?.feedback?.message || err?.message || String(err), code: err?.code || "ABILITY_RESOLVE_FAILED" };
  }
}

/** Re-resolve an existing mount at a turn boundary; returns changed + snapshot. */
export function refreshAbilityRuntime({ mountId, store = null, env = process.env } = {}) {
  if (!mountId) return { ok: true, changed: false, snapshot: null };
  try {
    const s = store || getAbilityRuntimeStore({ env });
    const res = s.refreshMount(mountId);
    return { ok: true, changed: res.changed, snapshot: res.snapshot, previousDigest: res.previousDigest, mountId };
  } catch (err) {
    return { ok: false, changed: false, snapshot: null, error: err?.message || String(err) };
  }
}

/**
 * Persist the immutable spawn execution snapshot (mount snapshot + effective
 * runtime assembly + task/session linkage). Failure-tolerant: recording must
 * never prevent a session from starting, but callers surface the error on the
 * returned abilityContext.
 */
export function recordAbilitySpawnExecution({ store = null, env = process.env, ...record } = {}) {
  try {
    const s = store || getAbilityRuntimeStore({ env });
    const execution = s.recordSpawnExecution(record);
    return { ok: true, execution, error: null, code: null };
  } catch (err) {
    return { ok: false, execution: null, error: err?.message || String(err), code: err?.code || "ABILITY_EXECUTION_SNAPSHOT_FAILED" };
  }
}

/**
 * Record the observed outcome/cost of a spawn execution. Failure-tolerant:
 * missing metrics stay null, and observability must never fail the turn.
 */
export function recordAbilityExecutionOutcome({ store = null, env = process.env, executionId, ...fields } = {}) {
  try {
    const s = store || getAbilityRuntimeStore({ env });
    const execution = s.recordSpawnOutcome(executionId, fields);
    return { ok: true, execution, error: null, code: null };
  } catch (err) {
    return { ok: false, execution: null, error: err?.message || String(err), code: err?.code || "ABILITY_OUTCOME_RECORD_FAILED" };
  }
}

/**
 * Look up persisted product-level grants (agent/pack scope) from the runtime DB.
 * Returns a sorted permission array, `[]` for an explicit empty grant, or null
 * when no grant row exists. Never throws.
 */
export function resolveAbilityGrantedPermissions({ agentId = null, packId = null, store = null, env = process.env } = {}) {
  if (!agentId && !packId) return null;
  try {
    const s = store || getAbilityRuntimeStore({ env });
    return s.getGrantedPermissions({ agentId, packId });
  } catch {
    return null;
  }
}

/**
 * Persist a contract evaluation event (success or blocking violation).
 * Failure-tolerant: observability must never block or break a session.
 */
export function recordAbilityContractEvent({ store = null, env = process.env, ...record } = {}) {
  try {
    const s = store || getAbilityRuntimeStore({ env });
    const event = s.recordContractEvent(record);
    return { ok: true, event, error: null, code: null };
  } catch (err) {
    return { ok: false, event: null, error: err?.message || String(err), code: "ABILITY_CONTRACT_EVENT_FAILED" };
  }
}
