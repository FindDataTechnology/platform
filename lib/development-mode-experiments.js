// Cross-sprint development-mode experiments.
//
// One active experiment compares 2+ modes with deterministic, salted-hash
// assignment by sprintId. Metrics are isolated to sprints carrying the same
// `modeExperiment.experimentId` (never inferred from a mode's global history).
// Guardrails only activate after `minSamples` observed sprints for a variant,
// and an optional fallbackMode is chosen automatically when a variant breaches
// its guardrail. State lives in a small JSON file under TIDE_DISPATCH_DIR.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { aggregateModeStats } from "./development-mode-stats.js";

export const MODE_EXPERIMENT_SCHEMA = "tide-mode-experiment/1";
const EXPERIMENT_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const MODE_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const DEFAULT_MIN_SAMPLES = 3;
const DEFAULT_GUARDRAIL = Object.freeze({
  minCompletionRate: 0.5,
  maxRetryRate: 0.8,
  maxAttentionRate: 0.6,
  fallbackMode: null,
});
const MAX_ASSIGNMENTS = 500;

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function clampRate(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1, Math.round(n * 1000) / 1000));
}

export function defaultExperimentsFile(env = process.env) {
  if (text(env.FACET_MODE_EXPERIMENT_FILE)) return path.resolve(env.FACET_MODE_EXPERIMENT_FILE);
  const dispatchDir = text(env.TIDE_DISPATCH_DIR)
    ? path.resolve(env.TIDE_DISPATCH_DIR)
    : path.join(os.homedir(), ".facet", "dispatch");
  return path.join(dispatchDir, "mode-experiments.json");
}

export function emptyExperimentsState() {
  return { schema: MODE_EXPERIMENT_SCHEMA, activeExperimentId: null, experiments: {}, updatedAt: null };
}

export function loadExperiments(file = defaultExperimentsFile()) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!isPlainObject(parsed) || parsed.schema !== MODE_EXPERIMENT_SCHEMA || !isPlainObject(parsed.experiments)) {
      return emptyExperimentsState();
    }
    return {
      schema: MODE_EXPERIMENT_SCHEMA,
      activeExperimentId: typeof parsed.activeExperimentId === "string" ? parsed.activeExperimentId : null,
      experiments: parsed.experiments,
      updatedAt: parsed.updatedAt ?? null,
    };
  } catch {
    return emptyExperimentsState();
  }
}

export function saveExperiments(state, file = defaultExperimentsFile()) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ ...state, schema: MODE_EXPERIMENT_SCHEMA, updatedAt: new Date().toISOString() }, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, file);
}

function normalizeModeWeights(rawModes, errors) {
  let items = [];
  if (typeof rawModes === "string") items = rawModes.split(",");
  else if (Array.isArray(rawModes)) items = rawModes;
  else {
    errors.push("experiment modes must be an array or comma-separated string with at least two modes");
    return [];
  }
  const out = [];
  const seen = new Set();
  for (const item of items) {
    let mode = "";
    let weight = 1;
    if (typeof item === "string") {
      const [rawMode, rawWeight] = item.split(":");
      mode = text(rawMode);
      if (rawWeight !== undefined) weight = Number(rawWeight);
    } else if (isPlainObject(item)) {
      mode = text(item.mode);
      weight = item.weight === undefined ? 1 : Number(item.weight);
    }
    if (!MODE_ID_RE.test(mode)) {
      errors.push(`experiment mode id is invalid: ${JSON.stringify(mode)}`);
      continue;
    }
    if (!Number.isFinite(weight) || weight <= 0 || weight > 100) {
      errors.push(`experiment weight for ${mode} must be between 1 and 100`);
      continue;
    }
    if (seen.has(mode)) {
      errors.push(`experiment mode is duplicated: ${mode}`);
      continue;
    }
    seen.add(mode);
    out.push({ mode, weight: Math.round(weight) });
  }
  if (out.length < 2) errors.push("experiment must declare at least two distinct modes");
  return out;
}

export function startExperiment(input = {}, state = emptyExperimentsState(), { now = Date.now() } = {}) {
  const errors = [];
  const id = text(input.id);
  if (!EXPERIMENT_ID_RE.test(id)) errors.push("experiment id must match /^[a-z0-9][a-z0-9._-]{0,63}$/");
  const modes = normalizeModeWeights(input.modes, errors);
  const goal = text(input.goal);
  if (goal.length > 500) errors.push("experiment goal is too long (max 500 chars)");
  const minSamples = input.minSamples === undefined ? DEFAULT_MIN_SAMPLES : Math.trunc(Number(input.minSamples));
  if (!Number.isFinite(minSamples) || minSamples < 1 || minSamples > 100) errors.push("experiment minSamples must be 1..100");
  const fallbackMode = text(input.fallbackMode);
  if (fallbackMode && !MODE_ID_RE.test(fallbackMode)) errors.push("experiment fallbackMode must be a valid mode id");
  const fallbackInModes = fallbackMode && modes.some((m) => m.mode === fallbackMode);
  const guardrail = {
    minCompletionRate: clampRate(input.guardrail?.minCompletionRate, DEFAULT_GUARDRAIL.minCompletionRate),
    maxRetryRate: clampRate(input.guardrail?.maxRetryRate, DEFAULT_GUARDRAIL.maxRetryRate),
    maxAttentionRate: clampRate(input.guardrail?.maxAttentionRate, DEFAULT_GUARDRAIL.maxAttentionRate),
    fallbackMode: fallbackMode || null,
  };
  if (fallbackMode && !fallbackInModes) {
    // A fallback that is not a scored variant is allowed, but it must still be
    // a syntactically valid mode id; plan will fail loudly if it cannot load.
  }
  if (errors.length) {
    const err = new Error(errors.join("; "));
    err.code = "MODE_EXPERIMENT_INVALID";
    err.details = { errors };
    throw err;
  }
  if (state.experiments?.[id] && state.experiments[id].status === "running") {
    const err = new Error(`mode experiment already running: ${id}`);
    err.code = "MODE_EXPERIMENT_EXISTS";
    throw err;
  }
  const at = new Date(now).toISOString();
  let previousStopped = null;
  if (state.activeExperimentId && state.activeExperimentId !== id && state.experiments?.[state.activeExperimentId]?.status === "running") {
    const prev = state.experiments[state.activeExperimentId];
    prev.status = "stopped";
    prev.stoppedAt = at;
    prev.stoppedReason = `replaced by ${id}`;
    previousStopped = prev.id;
  }
  const experiment = {
    id,
    status: "running",
    goal,
    modes,
    minSamples,
    guardrail,
    strategy: text(input.strategy) || "balanced",
    createdBy: text(input.createdBy) || "operator",
    createdAt: at,
    stoppedAt: null,
    stoppedReason: null,
    assignments: {},
  };
  state.experiments = { ...(state.experiments ?? {}), [id]: experiment };
  state.activeExperimentId = id;
  return { experiment, previousStopped };
}

export function stopExperiment(state, id, { reason = "manual", now = Date.now() } = {}) {
  const targetId = text(id) || state.activeExperimentId;
  const exp = targetId ? state.experiments?.[targetId] : null;
  if (!exp) {
    const err = new Error(`mode experiment not found: ${targetId || "(none)"}`);
    err.code = "MODE_EXPERIMENT_NOT_FOUND";
    throw err;
  }
  if (exp.status === "running") {
    exp.status = "stopped";
    exp.stoppedAt = new Date(now).toISOString();
    exp.stoppedReason = reason;
  }
  if (state.activeExperimentId === targetId) state.activeExperimentId = null;
  return exp;
}

export function activeExperiment(state) {
  const id = state?.activeExperimentId;
  if (!id) return null;
  const exp = state.experiments?.[id];
  return exp && exp.status === "running" ? exp : null;
}

export function variantWeight(experiment, modeId) {
  return (experiment.modes ?? []).find((m) => m.mode === modeId)?.weight ?? 0;
}

function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function variantRecordsFor(experiment, records, modeId) {
  return (Array.isArray(records) ? records : []).filter((r) => {
    const meta = r?.modeExperiment;
    if (!meta || meta.experimentId !== experiment.id) return false;
    if (meta.variant !== modeId) return false;
    return true;
  });
}

function emptyVariantMetrics() {
  return {
    sprints: 0,
    packets: 0,
    completed: 0,
    attention: 0,
    active: 0,
    finished: 0,
    completionRate: null,
    attentionRate: null,
    retryRate: null,
    avgDurationSec: null,
    documentIssues: 0,
    a2a: null,
  };
}

export function evaluateExperiment(experiment, records = []) {
  const variants = [];
  for (const item of experiment.modes ?? []) {
    const scoped = variantRecordsFor(experiment, records, item.mode);
    const agg = aggregateModeStats(scoped);
    const stats = agg.modes[item.mode] ?? emptyVariantMetrics();
    const reasons = [];
    const observed = Number(stats.finished ?? 0) > 0 || Number(stats.packets ?? 0) > 0 ? Math.max(1, Number(stats.sprints ?? scoped.length)) : 0;
    const enforced = observed >= Number(experiment.minSamples ?? DEFAULT_MIN_SAMPLES) && Number(stats.finished ?? 0) > 0;
    if (enforced) {
      if (stats.completionRate !== null && experiment.guardrail?.minCompletionRate !== undefined && stats.completionRate < experiment.guardrail.minCompletionRate) {
        reasons.push(`completionRate ${stats.completionRate} < ${experiment.guardrail.minCompletionRate}`);
      }
      if (stats.retryRate !== null && experiment.guardrail?.maxRetryRate !== undefined && stats.retryRate > experiment.guardrail.maxRetryRate) {
        reasons.push(`retryRate ${stats.retryRate} > ${experiment.guardrail.maxRetryRate}`);
      }
      if (stats.attentionRate !== null && experiment.guardrail?.maxAttentionRate !== undefined && stats.attentionRate > experiment.guardrail.maxAttentionRate) {
        reasons.push(`attentionRate ${stats.attentionRate} > ${experiment.guardrail.maxAttentionRate}`);
      }
    }
    const assigned = Object.values(experiment.assignments ?? {}).filter((a) => a?.mode === item.mode).length;
    variants.push({
      mode: item.mode,
      weight: item.weight,
      assigned,
      observedSprints: scoped.length,
      minSamples: experiment.minSamples,
      samplesReached: observed >= Number(experiment.minSamples ?? DEFAULT_MIN_SAMPLES),
      metrics: {
        sprints: stats.sprints ?? 0,
        packets: stats.packets ?? 0,
        completed: stats.completed ?? 0,
        attention: stats.attention ?? 0,
        active: stats.active ?? 0,
        finished: stats.finished ?? 0,
        completionRate: stats.completionRate ?? null,
        attentionRate: stats.attentionRate ?? null,
        retryRate: stats.retryRate ?? null,
        avgDurationSec: stats.avgDurationSec ?? null,
        documentIssues: stats.documentIssues ?? 0,
      },
      guardrail: {
        enforced,
        breached: reasons.length > 0,
        reasons,
        fallbackMode: experiment.guardrail?.fallbackMode ?? null,
      },
    });
  }
  return {
    experimentId: experiment.id,
    status: experiment.status,
    goal: experiment.goal,
    active: experiment.status === "running",
    minSamples: experiment.minSamples,
    guardrail: { ...experiment.guardrail },
    variants,
    anyGuardrailBreached: variants.some((v) => v.guardrail.breached),
    fallbackMode: experiment.guardrail?.fallbackMode ?? null,
  };
}

export function assignExperimentVariant(experiment, sprintId, { records = [], now = Date.now() } = {}) {
  if (!experiment || experiment.status !== "running") return null;
  const sid = text(sprintId);
  const existing = experiment.assignments?.[sid];
  if (existing?.mode) {
    return {
      experimentId: experiment.id,
      sprintId: sid,
      mode: existing.mode,
      assignedVariant: existing.assignedVariant ?? existing.mode,
      ...(existing.fallbackFrom ? { fallbackFrom: existing.fallbackFrom } : {}),
      ...(existing.guardrailReasons?.length ? { guardrailReasons: existing.guardrailReasons } : {}),
      reused: true,
    };
  }
  const modes = Array.isArray(experiment.modes) ? experiment.modes : [];
  if (!modes.length) return null;
  const total = modes.reduce((sum, m) => sum + Number(m.weight || 1), 0);
  const pick = fnv1a(`${experiment.id}:${sid}`) % total;
  let cursor = 0;
  let chosen = modes[modes.length - 1].mode;
  for (const item of modes) {
    cursor += Number(item.weight || 1);
    if (pick < cursor) { chosen = item.mode; break; }
  }
  const evaluation = evaluateExperiment(experiment, records);
  const chosenEval = evaluation.variants.find((v) => v.mode === chosen);
  const fallbackMode = experiment.guardrail?.fallbackMode ?? null;
  const breached = Boolean(chosenEval?.guardrail?.breached);
  const useFallback = Boolean(breached && fallbackMode);
  const assignment = {
    experimentId: experiment.id,
    sprintId: sid,
    mode: useFallback ? fallbackMode : chosen,
    assignedVariant: chosen,
    ...(useFallback ? { fallbackFrom: chosen, guardrailReasons: chosenEval.guardrail.reasons } : {}),
    at: new Date(now).toISOString(),
  };
  if (experiment.assignments && typeof experiment.assignments === "object") {
    experiment.assignments[sid] = { mode: assignment.mode, assignedVariant: chosen, ...(assignment.fallbackFrom ? { fallbackFrom: assignment.fallbackFrom } : {}), ...(assignment.guardrailReasons ? { guardrailReasons: assignment.guardrailReasons } : {}), at: assignment.at };
    const keys = Object.keys(experiment.assignments);
    if (keys.length > MAX_ASSIGNMENTS) {
      for (const old of keys.slice(0, keys.length - MAX_ASSIGNMENTS)) delete experiment.assignments[old];
    }
  }
  return assignment;
}

export function experimentStatus(state, { records = [] } = {}) {
  const experiments = Object.values(state.experiments ?? {}).map((exp) => ({
    ...evaluateExperiment(exp, records),
    createdAt: exp.createdAt ?? null,
    createdBy: exp.createdBy ?? null,
    stoppedAt: exp.stoppedAt ?? null,
    stoppedReason: exp.stoppedReason ?? null,
    assignments: Object.keys(exp.assignments ?? {}).length,
  }));
  const activeId = state.activeExperimentId && state.experiments?.[state.activeExperimentId]?.status === "running" ? state.activeExperimentId : null;
  return { schema: MODE_EXPERIMENT_SCHEMA, activeExperimentId: activeId, experiments };
}

export default {
  MODE_EXPERIMENT_SCHEMA,
  defaultExperimentsFile,
  emptyExperimentsState,
  loadExperiments,
  saveExperiments,
  startExperiment,
  stopExperiment,
  activeExperiment,
  evaluateExperiment,
  assignExperimentVariant,
  experimentStatus,
};
