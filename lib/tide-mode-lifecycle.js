// Mode lifecycle: evaluation profiles, contract checks, snapshot drift and
// explicit workstream migration. A workstream pins a mode snapshot at creation
// time; changing the manifest never silently mutates a live workstream.

import fs from "node:fs";
import path from "node:path";
import { loadDevModeSnapshot, resolveDevModesDir, summarizeDevMode } from "./development-modes.js";
import { readWorkstream, saveWorkstream, listWorkstreams } from "./tide-workstreams.js";
import { emitTideEvent } from "./tide-telemetry.js";

export const MODE_EVAL_PROFILE_SCHEMA = "tide-mode-eval-profile/1";

export const BUILTIN_MODE_EVALUATION_PROFILES = {
  "fast-sprint": {
    taskClasses: { "spec-contract": 0.45, implementation: 0.95, exploration: 0.3, documentation: 0.6, research: 0.25, "large-cross-cutting": 0.5, maintenance: 0.85, unknown: 0.5 },
    slo: { verifiedCompletionRate: 0.95, firstPassRate: 0.7, maxHumanInterventionRate: 0.1, maxConflictRate: 0.05 },
    strengths: ["批量并行", "共享统一集成/CI/发布"],
    knownFailureModes: ["共享蓝图/文档冲突", "需求不清时的批量返工"],
  },
  "spec-driven": {
    taskClasses: { "spec-contract": 0.95, implementation: 0.75, exploration: 0.45, documentation: 0.5, research: 0.4, "large-cross-cutting": 0.7, maintenance: 0.55, unknown: 0.5 },
    slo: { verifiedCompletionRate: 0.9, firstPassRate: 0.65, maxHumanInterventionRate: 0.15, maxConflictRate: 0.08 },
    strengths: ["显式规格/契约/验收证据", "阶段门禁与 spec review"],
    knownFailureModes: ["探索型任务过度规格化", "前置文档不完整时门禁阻断"],
  },
  hybrid: {
    taskClasses: { implementation: 0.8, "spec-contract": 0.7, exploration: 0.5, documentation: 0.55, "large-cross-cutting": 0.75, maintenance: 0.6, unknown: 0.5 },
    slo: { verifiedCompletionRate: 0.9, firstPassRate: 0.65, maxHumanInterventionRate: 0.15, maxConflictRate: 0.08 },
    strengths: ["规格与实现兼顾"],
    knownFailureModes: ["阶段选择依赖执行者判断"],
  },
  "solution-design": {
    taskClasses: { "spec-contract": 0.75, implementation: 0.5, exploration: 0.8, documentation: 0.7, research: 0.75, "large-cross-cutting": 0.75, maintenance: 0.3, unknown: 0.5 },
    slo: { verifiedCompletionRate: 0.85, firstPassRate: 0.6, maxHumanInterventionRate: 0.2, maxConflictRate: 0.1 },
    strengths: ["方案设计与架构权衡"],
    knownFailureModes: ["实现与验证不足"],
  },
  bdd: {
    taskClasses: { implementation: 0.7, "spec-contract": 0.75, documentation: 0.4, maintenance: 0.65, unknown: 0.4 },
    slo: { verifiedCompletionRate: 0.85, firstPassRate: 0.65, maxHumanInterventionRate: 0.15, maxConflictRate: 0.08 },
    strengths: ["行为场景驱动", "小步切片"],
    knownFailureModes: ["per-item 串行降低批量吞吐", "场景描述质量依赖输入"],
  },
  tdd: {
    taskClasses: { implementation: 0.85, maintenance: 0.85, "spec-contract": 0.55, "large-cross-cutting": 0.4, unknown: 0.45 },
    slo: { verifiedCompletionRate: 0.85, firstPassRate: 0.65, maxHumanInterventionRate: 0.15, maxConflictRate: 0.08 },
    strengths: ["测试先行", "回归保护"],
    knownFailureModes: ["per-item 串行吞吐低", "跨模块大改造成本高"],
  },
  ddd: {
    taskClasses: { implementation: 0.65, "spec-contract": 0.7, "large-cross-cutting": 0.85, exploration: 0.5, unknown: 0.45 },
    slo: { verifiedCompletionRate: 0.8, firstPassRate: 0.55, maxHumanInterventionRate: 0.2, maxConflictRate: 0.12 },
    strengths: ["领域边界建模", "持续领域工作流"],
    knownFailureModes: ["小任务过重", "领域边界不清晰时误判"],
  },
  discovery: {
    taskClasses: { exploration: 0.95, research: 0.95, "spec-contract": 0.35, implementation: 0.2, documentation: 0.5, unknown: 0.4 },
    slo: { verifiedCompletionRate: 0.75, firstPassRate: 0.5, maxHumanInterventionRate: 0.25, maxConflictRate: 0.15 },
    strengths: ["假设-实验-证据决策", "探索类任务收口"],
    knownFailureModes: ["交付物不是代码时的验收口径需单独定义"],
  },
};

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function plain(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function clamp01(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : fallback;
}

export function normalizeModeEvaluationProfile(input = {}, modeId = "unknown") {
  const src = plain(input);
  const taskClasses = {};
  for (const [key, value] of Object.entries(plain(src.taskClasses))) taskClasses[key] = clamp01(value, 0.5);
  return {
    schema: MODE_EVAL_PROFILE_SCHEMA,
    mode: text(src.mode) || modeId,
    ...(taskClasses && Object.keys(taskClasses).length ? { taskClasses } : {}),
    slo: { ...plain(src.slo) },
    strengths: Array.isArray(src.strengths) ? src.strengths.map((s) => text(s)).filter(Boolean).slice(0, 20) : [],
    knownFailureModes: Array.isArray(src.knownFailureModes) ? src.knownFailureModes.map((s) => text(s)).filter(Boolean).slice(0, 20) : [],
  };
}

export function resolveModeEvaluationProfile(modeId, { repoRoot = null, dir = null, env = process.env } = {}) {
  const id = text(modeId);
  let file = null;
  try {
    const modesDir = resolveDevModesDir({ repoRoot, dir, env });
    const candidate = path.join(modesDir, id, "evaluation.json");
    if (fs.existsSync(candidate)) file = candidate;
  } catch { /* fall through to builtin */ }
  if (file) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      const fallback = BUILTIN_MODE_EVALUATION_PROFILES[id] ?? {};
      return {
        ...normalizeModeEvaluationProfile({ ...fallback, ...parsed }, id),
        mode: id,
        source: "manifest",
        file,
      };
    } catch { /* fall through */ }
  }
  const fallback = BUILTIN_MODE_EVALUATION_PROFILES[id] ?? { taskClasses: {}, slo: {}, strengths: [], knownFailureModes: [] };
  return { ...normalizeModeEvaluationProfile(fallback, id), mode: id, source: "builtin", file: null };
}

export function validateModeContract(snapshot, { repoRoot = null, env = process.env } = {}) {
  const errors = [];
  const warnings = [];
  if (!snapshot || typeof snapshot !== "object") return { ok: false, errors: ["snapshot missing"], warnings };
  if (!snapshot.id) errors.push("mode id missing");
  if (!snapshot.version) errors.push("mode version missing");
  if (!snapshot.governance || typeof snapshot.governance !== "object") errors.push("governance is missing from mode snapshot");
  const autoLand = snapshot.execution?.autoLand;
  if (autoLand === true) warnings.push("execution.autoLand=true is not allowed at runtime; landing requires explicit release approval");
  const preflight = snapshot.governance?.preflight ?? {};
  if (preflight.enabled !== false) {
    if (preflight.requireBlueprintStory !== true) warnings.push("governance.preflight.requireBlueprintStory is not true");
    if (preflight.requireAcceptance !== true) warnings.push("governance.preflight.requireAcceptance is not true");
  }
  const strategy = snapshot.orchestration?.strategy;
  if (strategy === "per-item" && snapshot.orchestration?.maxItems !== 1) errors.push("per-item strategy must use maxItems=1");
  const profile = resolveModeEvaluationProfile(snapshot.id, { repoRoot, env });
  if (!Object.keys(profile.taskClasses ?? {}).length) warnings.push("mode evaluation profile has no taskClasses");
  return { ok: errors.length === 0, errors, warnings, profile };
}

function dig(obj, dotted) {
  return dotted.split(".").reduce((cur, key) => (cur && typeof cur === "object" ? cur[key] : undefined), obj);
}

const DRIFT_FIELDS = [
  "version",
  "governance.template",
  "governance.stateMachine.template",
  "governance.verification.template",
  "governance.release.template",
  "governance.release.mode",
  "governance.preflight.requireBlueprintStory",
  "governance.preflight.requireAcceptance",
  "execution.autoLand",
  "execution.autoIntegrate",
  "orchestration.strategy",
  "orchestration.maxItems",
];

// The workstream repo is the authority for its mode manifest, but old paused
// workstreams often live in clones that predate the current contract. When that
// checkout cannot provide a valid snapshot, fall back to the operator's current
// repo (the runtime release) so an explicit migration can still repair it.
function loadCurrentModeSnapshot(workstream, { env = process.env, repoRoot = null } = {}) {
  const mode = text(workstream?.mode) || text(workstream?.modeSnapshot?.id);
  const preferred = workstream?.repo || repoRoot || process.cwd();
  let firstError = null;
  try {
    return loadDevModeSnapshot(mode, { repoRoot: preferred, env });
  } catch (err) {
    firstError = err;
  }
  if (repoRoot && path.resolve(repoRoot) !== path.resolve(preferred)) {
    try {
      return loadDevModeSnapshot(mode, { repoRoot, env });
    } catch {
      // report the workstream repo's own failure below
    }
  }
  throw firstError;
}

export function checkWorkstreamModeDrift(workstream, { env = process.env, repoRoot = null } = {}) {
  if (!workstream || typeof workstream !== "object") return { ok: false, error: "workstream required" };
  const id = text(workstream.id);
  const mode = text(workstream.mode) || text(workstream.modeSnapshot?.id);
  const snapshot = workstream.modeSnapshot ?? null;
  let current = null;
  let error = null;
  try {
    current = loadCurrentModeSnapshot(workstream, { env, repoRoot });
  } catch (err) {
    error = String(err?.message ?? err);
  }
  if (!snapshot) {
    return {
      workstreamId: id,
      mode,
      ok: false,
      repairable: Boolean(current),
      error: error ?? "workstream has no modeSnapshot",
      snapshotDigest: null,
      currentDigest: current?.digest ?? null,
      differences: ["modeSnapshot"],
      legacyGovernance: true,
    };
  }
  const differences = [];
  if (current) {
    if (text(snapshot.digest) !== text(current.digest)) differences.push("digest");
    for (const field of DRIFT_FIELDS) {
      const before = dig(snapshot, field);
      const after = dig(current, field);
      if (JSON.stringify(before) !== JSON.stringify(after)) differences.push(field);
    }
  }
  const legacyGovernance = !snapshot.governance || typeof snapshot.governance !== "object";
  if (legacyGovernance && !differences.includes("governance")) differences.push("governance");
  const autoLandRequested = snapshot.execution?.autoLand === true;
  if (autoLandRequested && !differences.includes("execution.autoLand")) differences.push("execution.autoLand");
  return {
    workstreamId: id,
    mode,
    ok: !error && differences.length === 0,
    repairable: Boolean(current),
    ...(error ? { error } : {}),
    snapshotDigest: text(snapshot.digest) || null,
    currentDigest: current?.digest ?? null,
    snapshotVersion: snapshot.version ?? null,
    currentVersion: current?.version ?? null,
    legacyGovernance,
    autoLandRequested,
    differences,
  };
}

export function listWorkstreamModeDrifts({ env = process.env, dispatchDir = null, repoRoot = null, includeArchived = false } = {}) {
  const list = listWorkstreams({ dispatchDir: dispatchDir ?? undefined });
  return list
    .filter((ws) => includeArchived || ws.status !== "archived")
    .map((ws) => checkWorkstreamModeDrift(ws, { env, repoRoot }))
    .filter((item) => item && item.differences?.length);
}

export function migrateWorkstreamMode(id, {
  apply = false,
  by = "operator",
  note = "",
  env = process.env,
  dispatchDir = null,
  repoRoot = null,
} = {}) {
  const wsId = text(id);
  if (!wsId) throw new Error("workstream id required");
  const current = readWorkstream(wsId, { dispatchDir: dispatchDir ?? undefined });
  if (!current) throw new Error(`workstream not found: ${wsId}`);
  const drift = checkWorkstreamModeDrift(current, { env, repoRoot });
  if (!apply || drift.ok) return { ok: drift.ok, applied: false, workstreamId: wsId, drift };
  if (!drift.repairable) return { ok: false, applied: false, workstreamId: wsId, drift, error: drift.error ?? "current mode snapshot unavailable" };
  const snapshot = loadCurrentModeSnapshot(current, { env, repoRoot });
  const at = Date.now();
  const entry = {
    at,
    by: text(by) || "operator",
    note: text(note) || null,
    fromDigest: drift.snapshotDigest,
    toDigest: snapshot.digest,
    fromVersion: drift.snapshotVersion,
    toVersion: snapshot.version,
    differences: drift.differences,
  };
  const next = saveWorkstream({
    ...current,
    modeSnapshot: snapshot,
    modeSummary: summarizeDevMode(snapshot),
    modeMigrationLog: [...(Array.isArray(current.modeMigrationLog) ? current.modeMigrationLog : []), entry].slice(-50),
  }, { dispatchDir: dispatchDir ?? undefined });
  emitTideEvent({
    type: "tide.workstream.mode_migrated",
    source: "tide-mode-lifecycle",
    payload: {
      workstreamId: next.id,
      mode: next.mode,
      modeVersion: snapshot.version,
      snapshotDigest: snapshot.digest,
      fromDigest: entry.fromDigest,
      differences: drift.differences,
      by: entry.by,
    },
  }, { env, dispatchDir: dispatchDir ?? undefined });
  return { ok: true, applied: true, workstreamId: wsId, drift, migration: entry, workstream: { id: next.id, mode: next.mode, modeVersion: snapshot.version, snapshotDigest: snapshot.digest } };
}