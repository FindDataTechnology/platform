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
export const MODE_EXPERIMENT_RESULT_SCHEMA = "tide-mode-experiment-result/1";
export const MODE_EXPERIMENT_REPORT_SCHEMA = "tide-mode-experiment-report/1";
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
    result: null,
    assignments: {},
  };
  state.experiments = { ...(state.experiments ?? {}), [id]: experiment };
  state.activeExperimentId = id;
  return { experiment, previousStopped };
}

export function stopExperiment(state, id, { reason = "manual", now = Date.now(), records = null } = {}) {
  const targetId = text(id) || state.activeExperimentId;
  const exp = targetId ? state.experiments?.[targetId] : null;
  if (!exp) {
    const err = new Error(`mode experiment not found: ${targetId || "(none)"}`);
    err.code = "MODE_EXPERIMENT_NOT_FOUND";
    throw err;
  }
  const at = new Date(now).toISOString();
  if (exp.status === "running") {
    const evaluated = evaluateExperiment(exp, records ?? []);
    exp.result = {
      schema: MODE_EXPERIMENT_RESULT_SCHEMA,
      experimentId: exp.id,
      ...(records ? { recordsScanned: records.length } : {}),
      ...evaluated.verdict,
      decidedAt: at,
    };
    exp.status = "stopped";
    exp.stoppedAt = at;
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
    const minSamples = Number(experiment.minSamples ?? DEFAULT_MIN_SAMPLES);
    variants.push({
      mode: item.mode,
      weight: item.weight,
      assigned,
      observedSprints: scoped.length,
      minSamples: experiment.minSamples,
      samplesReached: scoped.length >= minSamples,
      samplesRemaining: Math.max(0, minSamples - scoped.length),
      evaluatedSamples: observed,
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
  const verdict = computeExperimentVerdict(experiment, variants);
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
    allSamplesReached: verdict.allSamplesReached,
    verdict,
  };
}

function variantMetricValue(value) {
  return value === null || value === undefined || !Number.isFinite(Number(value)) ? null : Number(value);
}

function compareExperimentVariants(a, b) {
  const ac = variantMetricValue(a.metrics?.completionRate);
  const bc = variantMetricValue(b.metrics?.completionRate);
  if (ac !== null && bc !== null && ac !== bc) return bc - ac;
  if (ac === null && bc !== null) return 1;
  if (ac !== null && bc === null) return -1;
  const aa = variantMetricValue(a.metrics?.attentionRate) ?? 1;
  const ba = variantMetricValue(b.metrics?.attentionRate) ?? 1;
  if (aa !== ba) return aa - ba;
  const ar = variantMetricValue(a.metrics?.retryRate) ?? 1;
  const br = variantMetricValue(b.metrics?.retryRate) ?? 1;
  if (ar !== br) return ar - br;
  const ad = variantMetricValue(a.metrics?.avgDurationSec);
  const bd = variantMetricValue(b.metrics?.avgDurationSec);
  if (ad !== null && bd !== null && ad !== bd) return ad - bd;
  if (ad === null && bd !== null) return 1;
  if (ad !== null && bd === null) return -1;
  if (Number(a.weight || 0) !== Number(b.weight || 0)) return Number(b.weight || 0) - Number(a.weight || 0);
  return String(a.mode).localeCompare(String(b.mode));
}

function computeExperimentVerdict(experiment, variants) {
  const minSamples = Number(experiment.minSamples ?? DEFAULT_MIN_SAMPLES);
  const samples = variants.map((v) => {
    const observed = Number(v.observedSprints ?? 0);
    return {
      mode: v.mode,
      observed,
      minSamples,
      remaining: Math.max(0, minSamples - observed),
      samplesReached: Boolean(v.samplesReached),
    };
  });
  const allSamplesReached = variants.length > 0 && variants.every((v) => v.samplesReached);
  const breached = variants.filter((v) => v.guardrail?.breached);
  const fallbackMode = experiment.guardrail?.fallbackMode ?? null;
  let verdict;
  if (variants.length > 0 && breached.length === variants.length && fallbackMode) {
    verdict = {
      kind: "fallback",
      decision: fallbackMode,
      nextAction: "apply",
      winner: null,
      message: `所有变体均触及护栏，建议回退到 ${fallbackMode}`,
      rationale: breached.map((v) => `${v.mode}: ${v.guardrail.reasons.join("; ")}`),
    };
  } else if (breached.length > 0) {
    verdict = {
      kind: "guardrail_breached",
      decision: null,
      nextAction: "review",
      winner: null,
      message: `变体 ${breached.map((v) => v.mode).join("、")} 触及护栏，需人工复核或停止实验`,
      rationale: breached.map((v) => `${v.mode}: ${v.guardrail.reasons.join("; ")}`),
    };
  } else if (!allSamplesReached) {
    const pending = samples.filter((s) => !s.samplesReached).map((s) => `${s.mode} 还差 ${s.remaining} 个 sprint`).join("；");
    verdict = {
      kind: "collecting",
      decision: null,
      nextAction: "collect",
      winner: null,
      message: `样本不足，继续收集：${pending}`,
      rationale: [],
    };
  } else {
    const eligible = variants.filter((v) => v.samplesReached && !v.guardrail?.breached && Number(v.metrics?.finished ?? 0) > 0 && v.metrics?.completionRate !== null && v.metrics?.completionRate !== undefined);
    const ranked = eligible.slice().sort(compareExperimentVariants);
    if (!ranked.length) {
      verdict = {
        kind: "inconclusive",
        decision: null,
        nextAction: "stop",
        winner: null,
        message: "样本已达标但没有可比较的已完成结果，建议停止实验或补充运行",
        rationale: [],
      };
    } else if (ranked.length >= 2) {
      const sameCompletion = variantMetricValue(ranked[0].metrics.completionRate) === variantMetricValue(ranked[1].metrics.completionRate);
      const sameAttention = (variantMetricValue(ranked[0].metrics.attentionRate) ?? 1) === (variantMetricValue(ranked[1].metrics.attentionRate) ?? 1);
      const sameRetry = (variantMetricValue(ranked[0].metrics.retryRate) ?? 1) === (variantMetricValue(ranked[1].metrics.retryRate) ?? 1);
      const sameDuration = variantMetricValue(ranked[0].metrics.avgDurationSec) === variantMetricValue(ranked[1].metrics.avgDurationSec);
      if (sameCompletion && sameAttention && sameRetry && sameDuration) {
        verdict = {
          kind: "inconclusive",
          decision: null,
          nextAction: "stop",
          winner: null,
          message: "主要指标持平，无法判定更优变体",
          rationale: [`${ranked[0].mode} 与 ${ranked[1].mode} 指标一致`],
        };
      } else {
        const best = ranked[0];
        verdict = {
          kind: "prefer",
          decision: best.mode,
          nextAction: "apply",
          winner: best.mode,
          message: `建议采用 ${best.mode}（完成率 ${Math.round((best.metrics.completionRate ?? 0) * 100)}%，关注率 ${best.metrics.attentionRate != null ? Math.round(best.metrics.attentionRate * 100) + "%" : "—"}）`,
          rationale: ranked.map((v) => `${v.mode}: completion=${v.metrics.completionRate ?? "—"}, attention=${v.metrics.attentionRate ?? "—"}, retry=${v.metrics.retryRate ?? "—"}`).slice(0, 4),
        };
      }
    } else {
      const best = ranked[0];
      verdict = {
        kind: "prefer",
        decision: best.mode,
        nextAction: "apply",
        winner: best.mode,
        message: `建议采用 ${best.mode}（唯一可用变体）`,
        rationale: [`${best.mode}: completion=${best.metrics.completionRate ?? "—"}`],
      };
    }
  }
  return {
    ...verdict,
    allSamplesReached,
    samples,
    evaluatedAtRecords: Array.isArray(variants) ? variants.reduce((sum, v) => sum + Number(v.observedSprints ?? 0), 0) : 0,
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

function recentAssignmentsOf(experiment, limit = 10) {
  const entries = Object.entries(experiment.assignments ?? {}).map(([sprintId, a]) => ({
    sprintId,
    mode: a?.mode ?? null,
    assignedVariant: a?.assignedVariant ?? a?.mode ?? null,
    ...(a?.fallbackFrom ? { fallbackFrom: a.fallbackFrom } : {}),
    ...(Array.isArray(a?.guardrailReasons) && a.guardrailReasons.length ? { guardrailReasons: a.guardrailReasons } : {}),
    at: a?.at ?? null,
  }));
  return entries.sort((a, b) => String(b.at ?? "").localeCompare(String(a.at ?? ""))).slice(0, limit);
}

export function experimentReport(state, { experimentId = null, records = [], now = Date.now() } = {}) {
  const targetId = text(experimentId) || text(state.activeExperimentId) || Object.keys(state.experiments ?? {}).sort().pop();
  const exp = targetId ? state.experiments?.[targetId] : null;
  if (!exp) {
    const err = new Error(`mode experiment not found: ${targetId || "(none)"}`);
    err.code = "MODE_EXPERIMENT_NOT_FOUND";
    throw err;
  }
  const evaluation = evaluateExperiment(exp, records);
  const scoped = (Array.isArray(records) ? records : []).filter((r) => r?.modeExperiment?.experimentId === exp.id).map((r) => ({
    sprintId: r.sprintId ?? null,
    status: r.status ?? null,
    mode: r.mode ?? null,
    variant: r.modeExperiment?.variant ?? null,
    assignedVariant: r.modeExperiment?.assignedVariant ?? null,
    ...(r.modeExperiment?.fallbackFrom ? { fallbackFrom: r.modeExperiment.fallbackFrom } : {}),
    ...(Array.isArray(r.modeExperiment?.guardrailReasons) ? { guardrailReasons: r.modeExperiment.guardrailReasons } : {}),
    packets: Array.isArray(r.packets) ? r.packets.map((p) => ({ id: p.id ?? null, status: p.status ?? null, attempts: p.attempts ?? null })) : [],
  }));
  const verdict = exp.status === "running" ? evaluation.verdict : (exp.result ?? evaluation.verdict);
  return {
    schema: MODE_EXPERIMENT_REPORT_SCHEMA,
    generatedAt: new Date(now).toISOString(),
    experimentId: exp.id,
    status: exp.status,
    goal: exp.goal,
    strategy: exp.strategy,
    createdBy: exp.createdBy ?? null,
    createdAt: exp.createdAt ?? null,
    stoppedAt: exp.stoppedAt ?? null,
    stoppedReason: exp.stoppedReason ?? null,
    minSamples: exp.minSamples,
    guardrail: { ...exp.guardrail },
    verdict,
    result: exp.result ?? null,
    variants: evaluation.variants,
    assignments: exp.assignments ?? {},
    recentAssignments: recentAssignmentsOf(exp, 50),
    scopedSprints: scoped,
  };
}

export function experimentStatus(state, { records = [] } = {}) {
  const experiments = Object.values(state.experiments ?? {}).map((exp) => {
    const evaluated = evaluateExperiment(exp, records);
    return {
      ...evaluated,
      verdict: exp.status === "running" ? evaluated.verdict : (exp.result ?? evaluated.verdict),
      result: exp.result ?? null,
      createdAt: exp.createdAt ?? null,
      createdBy: exp.createdBy ?? null,
      stoppedAt: exp.stoppedAt ?? null,
      stoppedReason: exp.stoppedReason ?? null,
      assignments: Object.keys(exp.assignments ?? {}).length,
      recentAssignments: recentAssignmentsOf(exp),
    };
  });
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
  experimentReport,
};
