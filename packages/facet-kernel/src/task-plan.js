// ── Task–plan decision record (task_plan_event/1) ──────────────────────────
//
// Decision-time snapshot of "task → candidate plans → selected plan" for the
// model flywheel. Pure functions: no IO/DB. Hosts append it to work-store
// kind="decision" alongside adm-decision/1; outcome segments are joined later
// by the Python exporter (`plan_exporter.py`) or future FACET settlement code.
//
// Contract reference: docs/model-training-task-plan-decision.md
// and the Python validator in zhiyantai-internal src/bench/model_flywheel/task_plan.py.

import { createHash } from "node:crypto";

export const TASK_PLAN_EVENT_SCHEMA = "task_plan_event/1";
export const TASK_PLAN_OUTCOME_SCHEMA = "task_plan_outcome/1";
export const TASK_PLAN_OUTCOME_FIELDS = Object.freeze(["execution", "verification", "measurements", "attribution"]);
export const TASK_PLAN_SOURCES = Object.freeze(["facet.work", "facet.chat", "tide.sprint", "api"]);
export const TASK_PLAN_RISKS = Object.freeze(["low", "medium", "high"]);
export const TASK_PLAN_GENERATION_SOURCES = Object.freeze(["rule", "embedding", "template", "graph_search", "llm"]);
export const TASK_PLAN_SELECTOR_SOURCES = Object.freeze(["rule", "embedding", "cpu_model", "qwen_lora", "orchestrator", "human"]);
export const TASK_PLAN_EXECUTION_STATUSES = Object.freeze(["passed", "failed", "done", "unavailable", "forced_closed"]);
export const TASK_PLAN_VERIFICATION_VERDICTS = Object.freeze(["pass", "fail", "unknown"]);
export const TASK_PLAN_LABEL_SOURCES = Object.freeze(["deterministic", "human", "ai_reviewer", "none"]);
export const TASK_PLAN_FAILURE_CLASSES = Object.freeze([
  "coverage_gap",
  "selection_error",
  "candidate_recall_error",
  "execution_error",
  "environment_error",
  "verification_unknown",
  "none",
]);

const SHA256_RE = /^sha256:[0-9a-f]{64}$/;
const ISO_TZ_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
}

function sha256(text) {
  return `sha256:${createHash("sha256").update(String(text)).digest("hex")}`;
}

function isNonEmptyString(v) {
  return typeof v === "string" && v.trim().length > 0;
}

function isFiniteNumber(v) {
  return typeof v === "number" && Number.isFinite(v);
}

/** Deterministic id for the selected plan (stable for identical task/abilities/edges). */
export function taskPlanHash({ taskId, abilities = [], edges = [] } = {}) {
  return sha256(canonicalJson({ v: 1, taskId: String(taskId ?? ""), abilities, edges }));
}

/** Deterministic event id: same task + plan + catalog snapshot ⇒ same id. */
export function taskPlanEventId({ taskId, planHash, catalogDigest } = {}) {
  return `tpe_${sha256(canonicalJson({ v: 1, taskId: String(taskId ?? ""), planHash, catalogDigest })).slice(7, 31)}`;
}

function formatOccurredAt(now) {
  if (typeof now === "string") {
    const parsed = Date.parse(now);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : now;
  }
  const ms = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  return new Date(ms).toISOString();
}

/** Build the single candidate that corresponds to the assembled capability set. */
export function candidateFromCapabilitySet(capabilitySet, { taskId = "", generationSource = "rule" } = {}) {
  const selected = Array.isArray(capabilitySet?.selected) ? capabilitySet.selected : [];
  const abilities = selected
    .map((s) => (typeof s === "string" ? s : s?.id))
    .filter((id) => isNonEmptyString(id));
  const planHash = taskPlanHash({ taskId, abilities, edges: [] });
  return {
    plan_id: `p_${planHash.slice(7, 19)}`,
    plan_hash: planHash,
    abilities,
    edges: [],
    generation_source: TASK_PLAN_GENERATION_SOURCES.includes(generationSource) ? generationSource : "rule",
    eligible: abilities.length > 0,
    ineligible_reason: abilities.length > 0 ? null : "empty_capability_set",
  };
}

/**
 * Build a task_plan_event/1 decision snapshot from a capability-set/1 snapshot.
 * Never includes outcome fields (decision-time only).
 */
export function buildTaskPlanEvent({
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
  if (!isNonEmptyString(taskId)) throw Object.assign(new Error("taskId is required"), { code: "INVALID_TASK_PLAN_INPUT" });
  if (!isPlainObject(capabilitySet)) throw Object.assign(new Error("capabilitySet is required"), { code: "INVALID_TASK_PLAN_INPUT" });
  const goal = isNonEmptyString(capabilitySet.goal) ? capabilitySet.goal.trim() : "";
  if (!goal) throw Object.assign(new Error("capabilitySet.goal is required"), { code: "INVALID_TASK_PLAN_INPUT" });

  const builtCandidate = candidateFromCapabilitySet(capabilitySet, { taskId, generationSource });
  const defaultCandidates = builtCandidate.abilities.length > 0 ? [builtCandidate] : [];
  const candidateList = Array.isArray(candidates) && candidates.length > 0
    ? candidates.map((c, i) => ({
        plan_id: isNonEmptyString(c?.plan_id) ? c.plan_id : `p_${i}`,
        plan_hash: typeof c?.plan_hash === "string" && SHA256_RE.test(c.plan_hash)
          ? c.plan_hash
          : taskPlanHash({ taskId, abilities: Array.isArray(c?.abilities) ? c.abilities : [], edges: Array.isArray(c?.edges) ? c.edges : [] }),
        abilities: Array.isArray(c?.abilities) ? c.abilities : [],
        edges: Array.isArray(c?.edges) ? c.edges : [],
        generation_source: TASK_PLAN_GENERATION_SOURCES.includes(c?.generation_source) ? c.generation_source : generationSource,
        eligible: c?.eligible !== false,
        ineligible_reason: c?.ineligible_reason ?? (c?.eligible === false ? "ineligible" : null),
      }))
    : defaultCandidates;

  const selected = decision?.plan_id !== undefined
    ? candidateList.find((c) => c.plan_id === decision.plan_id) ?? null
    : candidateList.find((c) => c.plan_id === builtCandidate.plan_id) ?? candidateList[0] ?? null;
  const fallbackRequired = decision?.fallback_required !== undefined
    ? Boolean(decision.fallback_required)
    : !selected || selected.eligible !== true;
  const catalogDigest = registry?.digest
    ?? (typeof capabilitySet.catalogDigest === "string" && capabilitySet.catalogDigest)
    ?? sha256(canonicalJson({ schema: "capability-set/1", digest: capabilitySet.digest ?? null }));
  const abilityCount = Number.isInteger(registry?.atomCount) && registry.atomCount >= 0
    ? registry.atomCount
    : (Array.isArray(registry?.atoms) ? registry.atoms.length : 0);
  const planHashForId = selected?.plan_hash ?? sha256("no-plan");
  const captureMeta = isPlainObject(catalogMeta) ? {
    ...(isNonEmptyString(catalogMeta.candidate_source) ? { candidate_source: catalogMeta.candidate_source } : {}),
    ...(isNonEmptyString(catalogMeta.capture_reason) ? { capture_reason: catalogMeta.capture_reason } : {}),
  } : {};

  const event = {
    schema: TASK_PLAN_EVENT_SCHEMA,
    event_id: taskPlanEventId({ taskId, planHash: planHashForId, catalogDigest }),
    task_id: taskId,
    tenant_id: isNonEmptyString(tenantId) ? tenantId : "default",
    domain: isNonEmptyString(domain) ? domain : "coding",
    occurred_at: formatOccurredAt(now),
    source: TASK_PLAN_SOURCES.includes(source) ? source : "facet.work",
    catalog_snapshot: {
      ...captureMeta,
      digest: catalogDigest,
      ability_count: abilityCount,
      ...(registry?.schema ? { registry_schema: registry.schema } : {}),
      ...(registry ? { registry_digest: registry.digest } : {}),
    },
    task: {
      goal,
      acceptance_ids: Array.isArray(acceptanceIds) && acceptanceIds.length > 0
        ? acceptanceIds
        : [`capability-set:${capabilitySet.digest ?? "unavailable"}`],
      split_group: isNonEmptyString(splitGroup) ? splitGroup : `task:${taskId}`,
      constraints: isPlainObject(constraints) ? constraints : undefined,
    },
    candidates: candidateList,
    decision: {
      plan_id: fallbackRequired ? (selected?.eligible ? selected.plan_id : null) : (selected?.plan_id ?? null),
      selector_source: TASK_PLAN_SELECTOR_SOURCES.includes(decision?.selector_source) ? decision.selector_source : "rule",
      model_id: isNonEmptyString(decision?.model_id) ? decision.model_id : null,
      confidence: isFiniteNumber(decision?.confidence) ? Math.min(1, Math.max(0, decision.confidence)) : 1,
      fallback_required: fallbackRequired,
    },
  };
  if (!isPlainObject(event.task.constraints)) delete event.task.constraints;
  return event;
}

/** Validate a decision-time task_plan_event/1 snapshot. Returns string[] errors. */
export function validateTaskPlanDecision(event) {
  const errors = [];
  if (!isPlainObject(event)) return ["event: must be an object"];
  for (const field of TASK_PLAN_OUTCOME_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(event, field)) errors.push(`${field}: outcome field not allowed in decision snapshot`);
  }
  if (event.schema !== TASK_PLAN_EVENT_SCHEMA) errors.push(`schema: must be '${TASK_PLAN_EVENT_SCHEMA}'`);
  for (const field of ["event_id", "task_id", "tenant_id", "domain"]) {
    if (!isNonEmptyString(event[field])) errors.push(`${field}: required non-empty string`);
  }
  if (!isNonEmptyString(event.occurred_at) || !ISO_TZ_RE.test(event.occurred_at) || !Number.isFinite(Date.parse(event.occurred_at))) {
    errors.push("occurred_at: required ISO-8601 datetime with timezone");
  }
  if (!TASK_PLAN_SOURCES.includes(event.source)) errors.push(`source: must be one of ${TASK_PLAN_SOURCES.join(", ")}`);

  if (!isPlainObject(event.catalog_snapshot)) {
    errors.push("catalog_snapshot: required object");
  } else {
    if (!isNonEmptyString(event.catalog_snapshot.digest)) errors.push("catalog_snapshot.digest: required non-empty string");
    if (!Number.isInteger(event.catalog_snapshot.ability_count) || event.catalog_snapshot.ability_count < 0) {
      errors.push("catalog_snapshot.ability_count: required non-negative integer");
    }
  }

  if (!isPlainObject(event.task)) {
    errors.push("task: required object");
  } else {
    if (!isNonEmptyString(event.task.goal)) errors.push("task.goal: required non-empty string");
    if (!Array.isArray(event.task.acceptance_ids) || !event.task.acceptance_ids.every(isNonEmptyString)) {
      errors.push("task.acceptance_ids: required list of non-empty strings");
    }
    if (!isNonEmptyString(event.task.split_group)) errors.push("task.split_group: required non-empty string");
    if (event.task.constraints !== undefined) {
      if (!isPlainObject(event.task.constraints)) errors.push("task.constraints: must be an object");
      else {
        for (const f of ["deadline_ms", "cost_limit"]) {
          if (f in event.task.constraints && (!isFiniteNumber(event.task.constraints[f]) || event.task.constraints[f] < 0)) {
            errors.push(`task.constraints.${f}: must be a non-negative number`);
          }
        }
        if ("risk" in event.task.constraints && !TASK_PLAN_RISKS.includes(event.task.constraints.risk)) {
          errors.push(`task.constraints.risk: must be one of ${TASK_PLAN_RISKS.join(", ")}`);
        }
      }
    }
  }

  const candidates = Array.isArray(event.candidates) ? event.candidates : [];
  if (!Array.isArray(event.candidates)) errors.push("candidates: required list");
  const seen = new Set();
  candidates.forEach((c, i) => {
    const p = `candidates[${i}]`;
    if (!isPlainObject(c)) { errors.push(`${p}: must be an object`); return; }
    if (!isNonEmptyString(c.plan_id)) errors.push(`${p}.plan_id: required non-empty string`);
    else if (seen.has(c.plan_id)) errors.push(`${p}.plan_id: duplicate plan_id '${c.plan_id}'`);
    else seen.add(c.plan_id);
    if (!isNonEmptyString(c.plan_hash) || !SHA256_RE.test(c.plan_hash)) errors.push(`${p}.plan_hash: must be sha256:<64 hex>`);
    if (!Array.isArray(c.abilities) || c.abilities.length === 0) errors.push(`${p}.abilities: required non-empty list`);
    if (!Array.isArray(c.edges)) errors.push(`${p}.edges: required list`);
    if (!TASK_PLAN_GENERATION_SOURCES.includes(c.generation_source)) errors.push(`${p}.generation_source: invalid`);
    if (typeof c.eligible !== "boolean") errors.push(`${p}.eligible: must be boolean`);
    else if (c.eligible === false && !isNonEmptyString(c.ineligible_reason)) errors.push(`${p}.ineligible_reason: required when eligible=false`);
  });

  const d = event.decision;
  if (!isPlainObject(d)) {
    errors.push("decision: required object");
    return errors;
  }
  if (typeof d.fallback_required !== "boolean") errors.push("decision.fallback_required: required boolean");
  if (d.plan_id !== null && d.plan_id !== undefined && !isNonEmptyString(d.plan_id)) errors.push("decision.plan_id: must be non-empty string or null");
  if (!TASK_PLAN_SELECTOR_SOURCES.includes(d.selector_source)) errors.push("decision.selector_source: invalid");
  if (d.model_id !== undefined && d.model_id !== null && !isNonEmptyString(d.model_id)) errors.push("decision.model_id: must be non-empty string or null");
  if (!isFiniteNumber(d.confidence) || d.confidence < 0 || d.confidence > 1) errors.push("decision.confidence: must be a number in [0, 1]");
  const byId = new Map(candidates.filter(isPlainObject).map((c) => [c.plan_id, c]));
  if (d.fallback_required === true) {
    if (candidates.length === 0 && d.plan_id !== null && d.plan_id !== undefined) errors.push("decision.plan_id: must be null when there are no candidates");
    if (d.plan_id !== null && d.plan_id !== undefined && !byId.has(d.plan_id)) errors.push("decision.plan_id: selected plan is not present in candidates");
  } else if (d.fallback_required === false) {
    if (candidates.length === 0) errors.push("candidates: must not be empty when fallback_required=false");
    if (!isNonEmptyString(d.plan_id)) errors.push("decision.plan_id: required when fallback_required=false");
    else if (!byId.has(d.plan_id)) errors.push("decision.plan_id: selected plan is not present in candidates");
    else if (byId.get(d.plan_id).eligible !== true) errors.push("decision.plan_id: selected candidate must have eligible=true");
  }
  return errors;
}

function requiredNonEmptyString(value, field) {
  if (!isNonEmptyString(value)) throw Object.assign(new Error(`${field}: required non-empty string`), { code: "INVALID_TASK_PLAN_OUTCOME" });
  return value.trim();
}

function nonNegativeNumber(value, field, fallback = 0) {
  if (value === undefined || value === null) return fallback;
  if (!isFiniteNumber(value) || value < 0) {
    throw Object.assign(new Error(`${field}: must be a non-negative number`), { code: "INVALID_TASK_PLAN_OUTCOME" });
  }
  return value;
}

function nonNegativeInteger(value, field, fallback = 0) {
  if (value === undefined || value === null) return fallback;
  if (!Number.isInteger(value) || value < 0) {
    throw Object.assign(new Error(`${field}: must be a non-negative integer`), { code: "INVALID_TASK_PLAN_OUTCOME" });
  }
  return value;
}

function stringList(value, field) {
  if (!Array.isArray(value)) {
    throw Object.assign(new Error(`${field}: required list of non-empty strings`), { code: "INVALID_TASK_PLAN_OUTCOME" });
  }
  return value.map((item) => requiredNonEmptyString(item, field));
}

function normalizeExecution(execution) {
  if (!isPlainObject(execution)) throw Object.assign(new Error("execution: must be an object"), { code: "INVALID_TASK_PLAN_OUTCOME" });
  const status = execution.status;
  if (!TASK_PLAN_EXECUTION_STATUSES.includes(status)) {
    throw Object.assign(new Error(`execution.status: must be one of ${TASK_PLAN_EXECUTION_STATUSES.join(", ")}`), { code: "INVALID_TASK_PLAN_OUTCOME" });
  }
  const harness = requiredNonEmptyString(execution.harness, "execution.harness");
  const retries = nonNegativeInteger(execution.retries, "execution.retries");
  if (!Array.isArray(execution.steps)) {
    throw Object.assign(new Error("execution.steps: required list"), { code: "INVALID_TASK_PLAN_OUTCOME" });
  }
  const steps = execution.steps.map((step, index) => {
    if (!isPlainObject(step)) {
      throw Object.assign(new Error(`execution.steps[${index}]: must be an object`), { code: "INVALID_TASK_PLAN_OUTCOME" });
    }
    const abilityId = requiredNonEmptyString(step.ability_id, `execution.steps[${index}].ability_id`);
    const stepStatus = requiredNonEmptyString(step.status, `execution.steps[${index}].status`);
    const normalized = { ...step, ability_id: abilityId, status: stepStatus };
    if (step.latency_ms !== undefined) normalized.latency_ms = nonNegativeNumber(step.latency_ms, `execution.steps[${index}].latency_ms`);
    if (step.cost !== undefined) normalized.cost = nonNegativeNumber(step.cost, `execution.steps[${index}].cost`);
    return normalized;
  });
  return { status, harness, retries, steps };
}

function normalizeVerification(verification = {}) {
  if (verification == null) verification = {};
  if (!isPlainObject(verification)) throw Object.assign(new Error("verification: must be an object"), { code: "INVALID_TASK_PLAN_OUTCOME" });
  const verdict = verification.verdict ?? "unknown";
  if (!TASK_PLAN_VERIFICATION_VERDICTS.includes(verdict)) {
    throw Object.assign(new Error(`verification.verdict: must be one of ${TASK_PLAN_VERIFICATION_VERDICTS.join(", ")}`), { code: "INVALID_TASK_PLAN_OUTCOME" });
  }
  const labelSource = verification.label_source ?? "none";
  if (!TASK_PLAN_LABEL_SOURCES.includes(labelSource)) {
    throw Object.assign(new Error(`verification.label_source: must be one of ${TASK_PLAN_LABEL_SOURCES.join(", ")}`), { code: "INVALID_TASK_PLAN_OUTCOME" });
  }
  return {
    verdict,
    verifier_refs: stringList(verification.verifier_refs ?? [], "verification.verifier_refs"),
    failure_reasons: stringList(verification.failure_reasons ?? [], "verification.failure_reasons"),
    label_source: labelSource,
  };
}

function normalizeMeasurements(measurements = {}) {
  if (measurements == null) measurements = {};
  if (!isPlainObject(measurements)) throw Object.assign(new Error("measurements: must be an object"), { code: "INVALID_TASK_PLAN_OUTCOME" });
  return {
    latency_ms: nonNegativeNumber(measurements.latency_ms, "measurements.latency_ms"),
    cost: nonNegativeNumber(measurements.cost, "measurements.cost"),
    tokens: nonNegativeNumber(measurements.tokens, "measurements.tokens"),
    tool_calls: nonNegativeNumber(measurements.tool_calls, "measurements.tool_calls"),
  };
}

function normalizeAttribution(attribution = {}, executionStatus = "unavailable") {
  if (attribution == null) attribution = {};
  if (!isPlainObject(attribution)) throw Object.assign(new Error("attribution: must be an object"), { code: "INVALID_TASK_PLAN_OUTCOME" });
  const fallback = executionStatus === "failed" ? "execution_error" : "none";
  const failureClass = attribution.failure_class ?? fallback;
  if (!TASK_PLAN_FAILURE_CLASSES.includes(failureClass)) {
    throw Object.assign(new Error(`attribution.failure_class: must be one of ${TASK_PLAN_FAILURE_CLASSES.join(", ")}`), { code: "INVALID_TASK_PLAN_OUTCOME" });
  }
  return { failure_class: failureClass };
}

/** Build an append-only task_plan_outcome/1 envelope linked to a decision event. */
export function buildTaskPlanOutcomeEvent({
  eventId,
  taskId,
  runId = null,
  source = "facet.chat",
  occurredAt = Date.now(),
  domain = null,
  tenantId = "default",
  execution,
  verification = null,
  measurements = null,
  attribution = null,
} = {}) {
  const linkedEventId = requiredNonEmptyString(eventId, "event_id");
  const linkedTaskId = requiredNonEmptyString(taskId, "task_id");
  const normalizedExecution = normalizeExecution(execution);
  const event = {
    schema: TASK_PLAN_OUTCOME_SCHEMA,
    event_id: linkedEventId,
    task_id: linkedTaskId,
    tenant_id: isNonEmptyString(tenantId) ? tenantId : "default",
    occurred_at: formatOccurredAt(occurredAt),
    source: TASK_PLAN_SOURCES.includes(source) ? source : "facet.chat",
    execution: normalizedExecution,
    verification: normalizeVerification(verification),
    measurements: normalizeMeasurements(measurements),
    attribution: normalizeAttribution(attribution, normalizedExecution.status),
  };
  if (isNonEmptyString(domain)) event.domain = domain;
  if (runId !== null && runId !== undefined) {
    event.run_id = requiredNonEmptyString(runId, "run_id");
  }
  return event;
}

/** Validate a standalone task_plan_outcome/1 envelope. Returns string[]. */
export function validateTaskPlanOutcome(event) {
  const errors = [];
  if (!isPlainObject(event)) return ["event: must be an object"];
  if (event.schema !== TASK_PLAN_OUTCOME_SCHEMA) errors.push(`schema: must be '${TASK_PLAN_OUTCOME_SCHEMA}'`);
  for (const field of ["event_id", "task_id"]) {
    if (!isNonEmptyString(event[field])) errors.push(`${field}: required non-empty string`);
  }
  if (event.occurred_at !== undefined && (!isNonEmptyString(event.occurred_at) || !ISO_TZ_RE.test(event.occurred_at) || !Number.isFinite(Date.parse(event.occurred_at)))) {
    errors.push("occurred_at: required ISO-8601 datetime with timezone when present");
  }
  if (event.run_id !== undefined && event.run_id !== null && !isNonEmptyString(event.run_id)) errors.push("run_id: must be a non-empty string");
  if (event.source !== undefined && !TASK_PLAN_SOURCES.includes(event.source)) errors.push(`source: must be one of ${TASK_PLAN_SOURCES.join(", ")}`);

  for (const field of TASK_PLAN_OUTCOME_FIELDS) {
    if (!isPlainObject(event[field])) errors.push(`${field}: required object`);
  }
  if (!isPlainObject(event.execution)) return errors;

  if (!TASK_PLAN_EXECUTION_STATUSES.includes(event.execution.status)) {
    errors.push(`execution.status: must be one of ${TASK_PLAN_EXECUTION_STATUSES.join(", ")}`);
  }
  if (!isNonEmptyString(event.execution.harness)) errors.push("execution.harness: required non-empty string");
  if (!Number.isInteger(event.execution.retries) || event.execution.retries < 0) errors.push("execution.retries: required non-negative integer");
  if (!Array.isArray(event.execution.steps)) errors.push("execution.steps: required list");
  else {
    event.execution.steps.forEach((step, i) => {
      const prefix = `execution.steps[${i}]`;
      if (!isPlainObject(step)) { errors.push(`${prefix}: must be an object`); return; }
      if (!isNonEmptyString(step.ability_id)) errors.push(`${prefix}.ability_id: required non-empty string`);
      if (!isNonEmptyString(step.status)) errors.push(`${prefix}.status: required non-empty string`);
      for (const numericField of ["latency_ms", "cost"]) {
        if (step[numericField] !== undefined && (!isFiniteNumber(step[numericField]) || step[numericField] < 0)) {
          errors.push(`${prefix}.${numericField}: must be a non-negative number`);
        }
      }
    });
  }

  if (!isPlainObject(event.verification)) return errors;
  if (!TASK_PLAN_VERIFICATION_VERDICTS.includes(event.verification.verdict)) {
    errors.push(`verification.verdict: must be one of ${TASK_PLAN_VERIFICATION_VERDICTS.join(", ")}`);
  }
  for (const field of ["verifier_refs", "failure_reasons"]) {
    if (!Array.isArray(event.verification[field]) || !event.verification[field].every(isNonEmptyString)) {
      errors.push(`verification.${field}: required list of non-empty strings`);
    }
  }
  if (!TASK_PLAN_LABEL_SOURCES.includes(event.verification.label_source)) {
    errors.push(`verification.label_source: must be one of ${TASK_PLAN_LABEL_SOURCES.join(", ")} (machine_self_eval is not accepted)`);
  }

  if (!isPlainObject(event.measurements)) return errors;
  for (const field of ["latency_ms", "cost", "tokens", "tool_calls"]) {
    if (!isFiniteNumber(event.measurements[field]) || event.measurements[field] < 0) {
      errors.push(`measurements.${field}: required non-negative number`);
    }
  }

  if (!isPlainObject(event.attribution)) return errors;
  if (!TASK_PLAN_FAILURE_CLASSES.includes(event.attribution.failure_class)) {
    errors.push(`attribution.failure_class: must be one of ${TASK_PLAN_FAILURE_CLASSES.join(", ")}`);
  }
  return errors;
}
