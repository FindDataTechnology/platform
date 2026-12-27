// ── Capability assembly service (host side) ────────────────────────────────
//
// The single host entry point that turns a pack catalog + goal/role/profile
// into a capability-set/1 snapshot AND its registry-version/1 digest, and (when
// a work store is available) records the assembly decision as adm-decision/1.
//
// Why this exists (openspec: ability-decision-model):
//   · resolveCapabilitySet is a pure kernel function; hosts used to call it
//     directly from five places, so no single place could attach a registry
//     version or a decision record without touching every caller differently;
//   · the capability registry changes every week (new atoms / edited triggers /
//     changed cost). registryDigestOf() hashes every declared field, unlike
//     catalogDigest (id@cost only) which stays stable by design;
//   · FACET_ADM defaults to "off": the rule snapshot is ALWAYS computed first
//     and remains the only thing returned. A future scorer (Phase 1) can only
//     propose; any error/timeout/constraint violation keeps the rule snapshot
//     and records fallback.reason. In Phase 0 there is no scorer yet, so non-off
//     modes honestly record fallback.reason="scorer_unavailable".

import {
  resolveCapabilitySet,
  registryDigestOf,
  REGISTRY_VERSION_SCHEMA,
} from "../packages/facet-kernel/src/capability-assembly.js";
import { resolveCapabilityProfile } from "../packages/facet-kernel/src/capability-profile.js";
import {
  ADM_DECISION_SCHEMA,
  ADM_MODES,
  buildAdmDecisionRecord,
  validateAdmDecisionRecord,
} from "../packages/facet-kernel/src/adm-decision.js";

export const ADM_ENV_KEY = "FACET_ADM";
export const ADM_DEFAULT_MODE = "off";
export const REGISTRY_SNAPSHOT_SCHEMA = "registry-snapshot/1";

/**
 * Parse FACET_ADM: off | shadow | canary:<0-100> | enforce.
 * Unknown values fail safe to off and report invalid=true (never throw during
 * an assembly request — a typo must not block work declaration).
 */
export function parseAdmMode(raw) {
  if (raw === undefined || raw === null || raw === "") {
    return { mode: "off", raw: null, pct: null, invalid: false };
  }
  const text = String(raw).trim().toLowerCase();
  if (ADM_MODES.includes(text)) {
    return { mode: text, raw: text, pct: null, invalid: false };
  }
  const canary = /^canary:(\d{1,3})$/.exec(text);
  if (canary) {
    const pct = Number(canary[1]);
    if (Number.isInteger(pct) && pct >= 0 && pct <= 100) {
      return { mode: "canary", raw: text, pct, invalid: false };
    }
  }
  return { mode: "off", raw: text, pct: null, invalid: true };
}

export function admModeFromEnv(env = process.env) {
  return parseAdmMode(env?.[ADM_ENV_KEY]);
}

/** Resolve a capability set and its full-field registry version together. */
export function resolveAssembly({
  goal,
  role = null,
  catalog,
  permissions = [],
  budget = {},
  required = [],
  optional = [],
  maxOptional = undefined,
  stats = null,
} = {}) {
  const capabilitySet = resolveCapabilitySet({
    goal,
    role,
    catalog,
    permissions,
    budget,
    required,
    optional,
    ...(maxOptional !== undefined ? { maxOptional } : {}),
    ...(stats ? { stats } : {}),
  });
  return { capabilitySet, registry: registryDigestOf(catalog) };
}

/** resolveCapabilityProfile + the same registry version for the whole catalog. */
export function resolveProfileAssembly({ profile, catalog, grants = {}, onlyRole = null } = {}) {
  const resolved = resolveCapabilityProfile({ profile, catalog, grants, onlyRole });
  return { ...resolved, registry: registryDigestOf(catalog) };
}

/**
 * Full catalog snapshot for one registry digest (registry-snapshot/1). Stored in
 * the SAME work book as record kind "catalog", deduped by registry digest — so
 * any decision record can later be joined back to the exact atom definitions
 * (triggers/summary/cost/roles/permissions) it was assembled from, without a
 * second database or table.
 */
export function catalogSnapshotOf(atoms) {
  const list = (Array.isArray(atoms) ? atoms : []).map((raw) => {
    const a = raw && typeof raw === "object" ? raw : {};
    return JSON.parse(JSON.stringify(a));
  });
  list.sort((x, y) => String(x.id ?? "").localeCompare(String(y.id ?? "")));
  return { schema: REGISTRY_SNAPSHOT_SCHEMA, registry: registryDigestOf(list), atoms: list };
}

export function archiveCatalogSnapshot({ store, atoms, now = Date.now() } = {}) {
  const snapshot = catalogSnapshotOf(atoms);
  if (!store || typeof store.append !== "function" || typeof store.listRecords !== "function") {
    return { archived: false, deduped: false, reason: "no_store", registry: snapshot.registry };
  }
  const existing = store.listRecords("catalog").find(
    (row) => row && row.schema === REGISTRY_SNAPSHOT_SCHEMA && row.registry?.digest === snapshot.registry.digest,
  );
  if (existing) return { archived: false, deduped: true, registry: snapshot.registry };
  store.append("catalog", { ...snapshot, at: Number.isFinite(Number(now)) ? Number(now) : Date.now() });
  return { archived: true, deduped: false, registry: snapshot.registry };
}

export function findCatalogSnapshot({ store, registryDigest } = {}) {
  if (!store || typeof store.listRecords !== "function" || typeof registryDigest !== "string") return null;
  const hit = store.listRecords("catalog").find(
    (row) => row && row.schema === REGISTRY_SNAPSHOT_SCHEMA && row.registry?.digest === registryDigest,
  );
  return hit ?? null;
}

/**
 * Append an adm-decision/1 record idempotently. Same task + same snapshot
 * digest + same registry digest ⇒ same decisionId; replay returns the existing
 * record without appending a duplicate. Returns { persisted, deduped, record }.
 */
export function appendAdmDecision({
  store,
  taskId,
  snapshot,
  registry,
  mode = "off",
  now = Date.now(),
  domain = "coding",
  admProposal = null,
  fallback = null,
  exploration = false,
} = {}) {
  const modeSpec = typeof mode === "object" && mode ? mode : parseAdmMode(mode);
  const record = buildAdmDecisionRecord({
    taskId,
    snapshot,
    registry,
    mode: modeSpec.mode,
    now,
    domain,
    admProposal,
    fallback,
    exploration,
  });
  const check = validateAdmDecisionRecord(record);
  if (!check.ok) {
    throw Object.assign(new Error(`invalid adm-decision/1 record: ${check.errors.join("; ")}`), { code: "INVALID_ADM_DECISION" });
  }
  if (!store || typeof store.append !== "function" || typeof store.listRecords !== "function") {
    return { persisted: false, deduped: false, record };
  }
  const existing = store.listRecords("decision", { taskId });
  const dup = existing.find((row) => row && row.decisionId === record.decisionId);
  if (dup) return { persisted: false, deduped: true, record: dup };
  store.append("decision", record);
  return { persisted: true, deduped: false, record };
}

/**
 * Record the rule assembly decision for a declared task. Reads FACET_ADM:
 *   · off     → mode=off, no proposal, no fallback;
 *   · shadow/canary/enforce → rule snapshot still returned; until the phase-1
 *     scorer sidecar exists the record honestly carries
 *     fallback={reason:"scorer_unavailable"} (never silently claims a score).
 */
export function recordRuleDecisionForTask({
  store,
  taskId,
  snapshot,
  registry,
  env = process.env,
  now = Date.now(),
  domain = "coding",
} = {}) {
  const modeSpec = admModeFromEnv(env);
  const fallback = modeSpec.mode === "off" ? null : { reason: "scorer_unavailable" };
  const result = appendAdmDecision({
    store,
    taskId,
    snapshot,
    registry,
    mode: modeSpec,
    now,
    domain,
    admProposal: null,
    fallback,
  });
  return { ...result, mode: modeSpec.mode, invalidMode: modeSpec.invalid, rawMode: modeSpec.raw };
}

/** Compact summary for CLI output (never the full decision record). */
export function summarizeAdmDecision(result) {
  if (!result?.record) return null;
  const record = result.record;
  return {
    decisionId: record.decisionId,
    schema: record.schema ?? ADM_DECISION_SCHEMA,
    mode: record.mode,
    persisted: Boolean(result.persisted),
    deduped: Boolean(result.deduped),
    registryDigest: record.registry?.digest ?? null,
    registrySchema: record.registry?.schema ?? REGISTRY_VERSION_SCHEMA,
    snapshotDigest: record.snapshot?.digest ?? null,
    fallback: record.fallback ?? null,
  };
}