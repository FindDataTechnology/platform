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
//     and remains the only thing returned unless FACET_ADM=enforce accepts a
//     constraint-clean proposal. In shadow mode the sidecar proposal is scored,
//     validated and recorded (decision.mode="rule", admProposal non-null) while
//     the effective snapshot stays byte-identical to the rule snapshot; any
//     error/timeout/invalid/constraint-violating proposal records fallback.reason
//     and keeps the rule snapshot. In off mode no sidecar is called and the
//     returned shape is unchanged from v0.

import { createHash } from "node:crypto";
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
import {
  ADM_PROPOSAL_REQUEST_SCHEMA,
  buildSnapshotFromAdmProposal,
  checkAdmProposalConstraints,
  validateAdmProposal,
} from "../packages/facet-kernel/src/adm-proposal.js";
import {
  TASK_PLAN_EVENT_SCHEMA,
  TASK_PLAN_OUTCOME_SCHEMA,
  buildTaskPlanEvent,
  buildTaskPlanOutcomeEvent,
  validateTaskPlanDecision,
  validateTaskPlanOutcome,
} from "../packages/facet-kernel/src/task-plan.js";
import {
  ADM_SIDECAR_URL_ENV,
  ADM_SIDECAR_CMD_ENV,
  ADM_TIMEOUT_ENV,
  requestAdmProposal,
} from "./adm-sidecar.js";

export const ADM_ENV_KEY = "FACET_ADM";
export const ADM_DEFAULT_MODE = "off";
export const REGISTRY_SNAPSHOT_SCHEMA = "registry-snapshot/1";
export { ADM_SIDECAR_URL_ENV, ADM_SIDECAR_CMD_ENV, ADM_TIMEOUT_ENV };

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

function canaryBucket({ goal, role, registry }) {
  const hex = createHash("sha256")
    .update(`${String(goal ?? "")}\n${role ?? ""}\n${registry?.digest ?? ""}`)
    .digest("hex")
    .slice(0, 8);
  return Number.parseInt(hex, 16) % 100;
}

/**
 * Run the ADM sidecar for one rule snapshot when mode != off. Pure with respect
 * to the rule snapshot: returns a metadata object (never mutates the snapshot):
 *   { mode, rawMode, invalid, pct, decisionMode, admProposal, fallback, applied, snapshot? }
 * `snapshot` is only present when enforce (or a sampled canary) accepted a
 * constraint-clean proposal; shadow always returns decisionMode="rule".
 */
export function evaluateAdmOptionScorer({
  modeSpec,
  goal,
  role = null,
  catalog,
  permissions = [],
  budget = {},
  required = [],
  optional = [],
  maxOptional = undefined,
  ruleSnapshot,
  registry,
  env = process.env,
} = {}) {
  const mode = modeSpec?.mode ?? "off";
  if (mode === "off") return null;
  const base = {
    mode,
    rawMode: modeSpec?.raw ?? null,
    invalid: Boolean(modeSpec?.invalid),
    pct: modeSpec?.pct ?? null,
    decisionMode: "rule",
    admProposal: null,
    fallback: null,
    applied: false,
  };
  const request = {
    schema: ADM_PROPOSAL_REQUEST_SCHEMA,
    mode,
    goal: typeof goal === "string" ? goal.trim() : "",
    role: typeof role === "string" && role.trim() ? role.trim() : null,
    permissions: [...new Set((Array.isArray(permissions) ? permissions : []).map(String))],
    budget: {
      ...(Number.isFinite(Number(budget?.maxTokens)) && Number(budget.maxTokens) > 0 ? { maxTokens: Math.floor(Number(budget.maxTokens)) } : {}),
      ...(Number.isInteger(maxOptional) && maxOptional >= 0 ? { maxOptional } : {}),
    },
    required: Array.isArray(required) ? required.map(String) : [],
    optional: Array.isArray(optional) ? optional.map(String) : [],
    maxOptional: Number.isInteger(maxOptional) && maxOptional >= 0 ? maxOptional : null,
    registryDigest: registry?.digest ?? null,
    ruleSnapshot: {
      digest: ruleSnapshot?.digest ?? null,
      selectedIds: (Array.isArray(ruleSnapshot?.selected) ? ruleSnapshot.selected : [])
        .map((row) => (row && typeof row === "object" ? row.id : null))
        .filter((id) => typeof id === "string" && id),
    },
    catalog: Array.isArray(catalog) ? catalog : [],
  };
  const response = requestAdmProposal({ request, env });
  if (!response.ok) {
    return {
      ...base,
      fallback: { reason: response.reason, ...(response.detail ? { detail: response.detail } : {}) },
    };
  }
  const proposal = response.proposal;
  const shape = validateAdmProposal(proposal);
  if (!shape.ok) {
    return {
      ...base,
      fallback: { reason: "invalid_proposal", detail: shape.errors.slice(0, 3).join("; ") },
    };
  }
  const constraints = checkAdmProposalConstraints({
    proposal,
    catalog,
    goal,
    role,
    permissions,
    budget,
    required,
    maxOptional,
  });
  if (!constraints.ok) {
    return {
      ...base,
      admProposal: proposal,
      fallback: { reason: "constraint_violation", violations: constraints.violations },
    };
  }
  let apply = mode === "enforce";
  if (mode === "canary") {
    const pct = Number.isInteger(modeSpec?.pct) ? modeSpec.pct : 0;
    apply = pct > 0 && canaryBucket({ goal, role, registry }) < pct;
  }
  if (!apply) {
    return { ...base, decisionMode: "rule", admProposal: proposal, fallback: null, applied: false };
  }
  const snapshot = buildSnapshotFromAdmProposal({
    proposal,
    catalog,
    goal,
    role,
    permissions,
    budget,
    required,
    maxOptional,
    catalogDigest: ruleSnapshot?.catalogDigest ?? null,
  });
  return { ...base, decisionMode: "model", admProposal: proposal, fallback: null, applied: true, snapshot };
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
  env = process.env,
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
  const registry = registryDigestOf(catalog);
  const modeSpec = admModeFromEnv(env);
  if (modeSpec.mode === "off") return { capabilitySet, registry };
  const adm = evaluateAdmOptionScorer({
    modeSpec,
    goal,
    role,
    catalog,
    permissions,
    budget,
    required,
    optional,
    maxOptional,
    ruleSnapshot: capabilitySet,
    registry,
    env,
  });
  if (adm?.applied && adm.snapshot) {
    const { snapshot, ...meta } = adm;
    return { capabilitySet: snapshot, registry, adm: { ...meta, ruleDigest: capabilitySet.digest } };
  }
  return { capabilitySet, registry, adm };
}

/** resolveCapabilityProfile + the same registry version for the whole catalog. */
export function resolveProfileAssembly({ profile, catalog, grants = {}, onlyRole = null, env = process.env } = {}) {
  const resolved = resolveCapabilityProfile({ profile, catalog, grants, onlyRole });
  const registry = registryDigestOf(catalog);
  const modeSpec = admModeFromEnv(env);
  if (modeSpec.mode === "off") return { ...resolved, registry };
  const roleDefs = new Map((Array.isArray(profile?.roles) ? profile.roles : []).map((r) => [r?.id, r]));
  const roles = resolved.roles.map((entry) => {
    const roleDef = roleDefs.get(entry.roleId) ?? {};
    const budgetIn = {
      ...(profile?.budget && typeof profile.budget === "object" ? profile.budget : {}),
      ...(roleDef.budget && typeof roleDef.budget === "object" ? roleDef.budget : {}),
    };
    const budget = {};
    if (budgetIn.maxTokens !== undefined) budget.maxTokens = budgetIn.maxTokens;
    const adm = evaluateAdmOptionScorer({
      modeSpec,
      goal: entry.goal,
      role: entry.roleId,
      catalog,
      permissions: entry.grantedPermissions ?? [],
      budget,
      required: roleDef.required ?? [],
      optional: roleDef.optional ?? [],
      maxOptional: budgetIn.maxOptional,
      ruleSnapshot: entry.snapshot,
      registry,
      env,
    });
    if (!adm) return entry;
    if (adm.applied && adm.snapshot) {
      const { snapshot, ...meta } = adm;
      return {
        ...entry,
        snapshot,
        context: snapshot.selected.map((s) => ({
          id: s.id,
          pack: s.pack,
          kind: s.kind,
          ref: s.ref,
          summary: s.summary,
          cost: s.cost,
          why: s.why,
        })),
        adm: { ...meta, ruleDigest: entry.snapshot.digest },
      };
    }
    const { snapshot: _unused, ...meta } = adm;
    return { ...entry, adm: meta };
  });
  const digests = {};
  const referenced = new Set();
  for (const entry of roles) {
    digests[entry.roleId] = entry.snapshot.digest;
    for (const s of entry.snapshot.selected ?? []) referenced.add(s.id);
  }
  return { ...resolved, roles, digests, atomsReferenced: [...referenced].sort(), registry };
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
  decisionMode = "rule",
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
    decisionMode,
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
 * Append a task_plan_event/1 decision snapshot idempotently. Same task + same
 * selected plan + same catalog digest ⇒ same event_id; replay returns the
 * existing record without appending a duplicate. Best-effort callers treat a
 * failure as telemetry degradation, never as a task-declaration failure.
 */
export function appendTaskPlanEvent({
  store,
  taskId,
  capabilitySet,
  registry = null,
  source = "facet.work",
  domain = "coding",
  tenantId = "default",
  now = Date.now(),
  acceptanceIds = null,
  constraints = null,
  splitGroup = null,
  candidates = null,
  decision = null,
  generationSource = "rule",
  catalogMeta = null,
} = {}) {
  const record = buildTaskPlanEvent({
    taskId,
    capabilitySet,
    registry,
    source,
    domain,
    tenantId,
    now,
    acceptanceIds,
    constraints,
    splitGroup,
    candidates,
    decision,
    generationSource,
    catalogMeta,
  });
  const errors = validateTaskPlanDecision(record);
  if (errors.length > 0) {
    throw Object.assign(new Error(`invalid task_plan_event/1 record: ${errors.join("; ")}`), {
      code: "INVALID_TASK_PLAN_EVENT",
      errors,
    });
  }
  if (!store || typeof store.append !== "function" || typeof store.listRecords !== "function") {
    return { persisted: false, deduped: false, record };
  }
  const existing = store.listRecords("task_plan", { taskId });
  const dup = existing.find(
    (row) => row && row.schema === TASK_PLAN_EVENT_SCHEMA && row.event_id === record.event_id,
  );
  if (dup) return { persisted: false, deduped: true, record: dup };
  store.append("task_plan", record);
  return { persisted: true, deduped: false, record };
}

/** Compact summary for CLI/event output (never the whole snapshot). */
export function summarizeTaskPlanEvent(result) {
  if (!result?.record) return null;
  const record = result.record;
  return {
    eventId: record.event_id,
    schema: record.schema ?? TASK_PLAN_EVENT_SCHEMA,
    planId: record.decision?.plan_id ?? null,
    planHash: (record.candidates ?? []).find((c) => c.plan_id === record.decision?.plan_id)?.plan_hash ?? null,
    candidateCount: Array.isArray(record.candidates) ? record.candidates.length : 0,
    selectorSource: record.decision?.selector_source ?? null,
    fallbackRequired: Boolean(record.decision?.fallback_required),
    catalogDigest: record.catalog_snapshot?.digest ?? null,
    candidateSource: record.catalog_snapshot?.candidate_source ?? null,
    captureReason: record.catalog_snapshot?.capture_reason ?? null,
    persisted: Boolean(result.persisted),
    deduped: Boolean(result.deduped),
  };
}

/**
 * Append an append-only task_plan_outcome/1 envelope linked to a decision
 * event (`event_id` === the decision event_id). Outcome rows live in the SAME
 * work-book kind ("task_plan") as decision snapshots and are told apart by
 * schema, so `facet work task-plan-events` exports one ledger file that the
 * Python exporter splits into decision_snapshots / outcome_segments.
 *
 * Deliberately NOT deduped: a resumed session can finish the same decision
 * event again, and each run is a real outcome observation. Readers take the
 * latest appended row per event_id (listRecords is seq-ordered).
 */
export function appendTaskPlanOutcome({
  store,
  eventId,
  taskId,
  runId = null,
  source = "facet.chat",
  domain = null,
  tenantId = "default",
  now = Date.now(),
  execution,
  verification = null,
  measurements = null,
  attribution = null,
} = {}) {
  const record = buildTaskPlanOutcomeEvent({
    eventId,
    taskId,
    runId,
    source,
    occurredAt: now,
    domain,
    tenantId,
    execution,
    verification,
    measurements,
    attribution,
  });
  const errors = validateTaskPlanOutcome(record);
  if (errors.length > 0) {
    throw Object.assign(new Error(`invalid task_plan_outcome/1 record: ${errors.join("; ")}`), {
      code: "INVALID_TASK_PLAN_OUTCOME",
      errors,
    });
  }
  if (!store || typeof store.append !== "function" || typeof store.listRecords !== "function") {
    return { persisted: false, record };
  }
  store.append("task_plan", record);
  return { persisted: true, record };
}

/** Compact summary for CLI/event output (never the whole envelope). */
export function summarizeTaskPlanOutcome(result) {
  if (!result?.record) return null;
  const record = result.record;
  return {
    eventId: record.event_id,
    schema: record.schema ?? TASK_PLAN_OUTCOME_SCHEMA,
    taskId: record.task_id,
    executionStatus: record.execution?.status ?? null,
    harness: record.execution?.harness ?? null,
    verificationVerdict: record.verification?.verdict ?? null,
    labelSource: record.verification?.label_source ?? null,
    failureClass: record.attribution?.failure_class ?? null,
    persisted: Boolean(result.persisted),
  };
}

/**
 * Record the assembly decision for a declared task. Reads FACET_ADM and, when
 * the assembly already evaluated the sidecar (`adm` from resolveAssembly /
 * resolveProfileAssembly), records that outcome (decisionMode, admProposal,
 * fallback). Without `adm`, a non-off mode honestly records
 * fallback={reason:"scorer_unavailable"} (never silently claims a score).
 */
export function recordRuleDecisionForTask({
  store,
  taskId,
  snapshot,
  registry,
  env = process.env,
  now = Date.now(),
  domain = "coding",
  adm = null,
} = {}) {
  const modeSpec = admModeFromEnv(env);
  const useAdm = adm && typeof adm === "object" && adm.mode === modeSpec.mode ? adm : null;
  const fallback = useAdm
    ? (useAdm.fallback ?? null)
    : (modeSpec.mode === "off" ? null : { reason: "scorer_unavailable" });
  const result = appendAdmDecision({
    store,
    taskId,
    snapshot,
    registry,
    mode: modeSpec,
    now,
    domain,
    admProposal: useAdm ? (useAdm.admProposal ?? null) : null,
    fallback,
    decisionMode: useAdm ? (useAdm.decisionMode ?? "rule") : "rule",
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
    decisionMode: record.decision?.mode ?? "rule",
    persisted: Boolean(result.persisted),
    deduped: Boolean(result.deduped),
    registryDigest: record.registry?.digest ?? null,
    registrySchema: record.registry?.schema ?? REGISTRY_VERSION_SCHEMA,
    snapshotDigest: record.snapshot?.digest ?? null,
    fallback: record.fallback ?? null,
  };
}

/** Compact summary of a resolve outcome (`adm` from resolveAssembly) for CLI output. */
export function summarizeAdmOutcome(adm) {
  if (!adm) return null;
  const proposal = adm.admProposal;
  return {
    mode: adm.mode,
    decisionMode: adm.decisionMode,
    applied: Boolean(adm.applied),
    admProposal: proposal
      ? {
          schema: proposal.schema ?? null,
          selectedIds: Array.isArray(proposal.selectedIds) ? proposal.selectedIds : [],
          ...(proposal.confidence !== undefined ? { confidence: proposal.confidence } : {}),
          ...(proposal.adapterId ? { adapterId: proposal.adapterId } : {}),
        }
      : null,
    fallback: adm.fallback ?? null,
  };
}