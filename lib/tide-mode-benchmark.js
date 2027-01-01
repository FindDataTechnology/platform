// Cross-mode benchmark planning and paired reporting.
//
// A benchmark is a matrix of {task, arm, sample}. Arms can be single-agent
// baselines or Tide modes. Reports only claim an advantage when every cell has
// enough finalized samples and the comparison is task-matched.

import { normalizeTaskProfile, inferTaskProfile } from "./tide-task-profile.js";
import { evaluateRun, wilsonInterval } from "./tide-evaluation.js";

export const BENCHMARK_PLAN_SCHEMA = "tide-mode-benchmark/1";
export const BENCHMARK_REPORT_SCHEMA = "tide-mode-benchmark-report/1";

export const DEFAULT_BENCHMARK_ARMS = Object.freeze([
  { id: "single-agent-direct", kind: "baseline", description: "单智能体直接实现" },
  { id: "single-agent-plan-first", kind: "baseline", description: "单智能体先规划后实现" },
  { id: "fast-sprint", kind: "tide", mode: "fast-sprint", description: "Tide 默认并行批次" },
  { id: "spec-driven", kind: "tide", mode: "spec-driven", description: "Tide 规格驱动" },
]);

const ID_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/;

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function list(value) {
  return Array.isArray(value) ? value : [];
}

function normalizeTask(task = {}, index = 0) {
  const id = text(task.id) || `task-${String(index + 1).padStart(2, "0")}`;
  if (!ID_RE.test(id)) throw new Error(`invalid benchmark task id: ${id}`);
  const goal = text(task.goal) || text(task.title) || id;
  const profile = task.profile && typeof task.profile === "object"
    ? normalizeTaskProfile({ ...task.profile, source: task.profile.source ?? "specified" })
    : inferTaskProfile({ goal, record: task.record ?? {} });
  return {
    id,
    title: text(task.title) || goal.slice(0, 120),
    goal,
    taskClass: profile.taskClass,
    artifactType: profile.artifactType,
    profile,
    acceptance: task.acceptance ?? null,
    ...(text(task.repo) ? { repo: text(task.repo) } : {}),
    ...(text(task.baseRevision) ? { baseRevision: text(task.baseRevision) } : {}),
    ...(text(task.verifyCommand) ? { verifyCommand: text(task.verifyCommand) } : {}),
  };
}

function normalizeArm(arm = {}, index = 0) {
  if (typeof arm === "string") {
    const preset = DEFAULT_BENCHMARK_ARMS.find((a) => a.id === arm);
    return normalizeArm(preset ?? { id: arm, kind: "tide", mode: arm }, index);
  }
  const id = text(arm.id) || `arm-${index + 1}`;
  if (!ID_RE.test(id)) throw new Error(`invalid benchmark arm id: ${id}`);
  const kind = arm.kind === "baseline" ? "baseline" : "tide";
  const mode = arm.mode !== undefined ? text(arm.mode) : (kind === "tide" ? id : null);
  return {
    id,
    kind,
    ...(mode ? { mode } : {}),
    ...(text(arm.description) ? { description: text(arm.description) } : {}),
    ...(arm.harness ? { harness: text(arm.harness) } : {}),
    ...(arm.model ? { model: text(arm.model) } : {}),
  };
}

export function createBenchmarkPlan({
  id,
  tasks = [],
  arms = DEFAULT_BENCHMARK_ARMS,
  models = ["same-model"],
  harness = "same-harness",
  budget = null,
  requiredSamples = 3,
  acceptance = null,
  createdBy = "operator",
  now = Date.now(),
} = {}) {
  const planId = text(id);
  if (!ID_RE.test(planId)) throw new Error("benchmark plan id must match /^[a-z0-9][a-z0-9._-]{0,79}$/");
  const normalizedTasks = list(tasks).map((task, index) => normalizeTask(task, index));
  if (!normalizedTasks.length) throw new Error("benchmark plan requires at least one task");
  const normalizedArms = list(arms).map((arm, index) => normalizeArm(arm, index));
  if (!normalizedArms.length) throw new Error("benchmark plan requires at least one arm");
  const perCell = Math.max(1, Math.min(50, Math.trunc(Number(requiredSamples) || 3)));
  const rows = [];
  for (const task of normalizedTasks) {
    for (const arm of normalizedArms) {
      for (let sample = 1; sample <= perCell; sample += 1) {
        rows.push({
          rowId: `${planId}/${task.id}/${arm.id}/s${sample}`,
          taskId: task.id,
          taskClass: task.taskClass,
          armId: arm.id,
          kind: arm.kind,
          ...(arm.mode ? { mode: arm.mode } : {}),
          sample,
          model: list(models)[0] ?? "same-model",
          harness,
          status: "pending",
        });
      }
    }
  }
  return {
    schema: BENCHMARK_PLAN_SCHEMA,
    id: planId,
    createdAt: now,
    createdBy: text(createdBy) || "operator",
    tasks: normalizedTasks,
    arms: normalizedArms,
    controls: { models: list(models), harness, budget, acceptance, requiredSamples: perCell },
    rows,
    instructions: "每个 row 必须在相同模型/harness/预算/验收口径下执行；Tide run 记录带上 benchmark:{benchmarkId,taskId,arm} 后由 mode benchmark report 配对统计。",
  };
}

export function validateBenchmarkPlan(plan = null) {
  if (!plan || typeof plan !== "object" || plan.schema !== BENCHMARK_PLAN_SCHEMA) {
    throw Object.assign(new Error(`invalid benchmark plan: schema must be ${BENCHMARK_PLAN_SCHEMA}`), { code: "BENCHMARK_PLAN_INVALID" });
  }
  if (!ID_RE.test(text(plan.id))) {
    throw Object.assign(new Error("invalid benchmark plan: id must match /^[a-z0-9][a-z0-9._-]{0,79}$/"), { code: "BENCHMARK_PLAN_INVALID" });
  }
  const tasks = list(plan.tasks);
  const arms = list(plan.arms);
  const rows = list(plan.rows);
  if (!tasks.length) throw Object.assign(new Error("invalid benchmark plan: at least one task is required"), { code: "BENCHMARK_PLAN_INVALID" });
  if (!arms.length) throw Object.assign(new Error("invalid benchmark plan: at least one arm is required"), { code: "BENCHMARK_PLAN_INVALID" });
  if (!rows.length) throw Object.assign(new Error("invalid benchmark plan: rows must be a non-empty array (regenerate with `facet mode benchmark plan`)"), { code: "BENCHMARK_PLAN_INVALID" });
  const taskIds = new Set(tasks.map((t) => text(t?.id)).filter(Boolean));
  const armIds = new Set(arms.map((a) => text(a?.id)).filter(Boolean));
  for (const row of rows) {
    if (!row || !taskIds.has(text(row.taskId)) || !armIds.has(text(row.armId))) {
      throw Object.assign(new Error(`invalid benchmark plan row: ${row?.rowId ?? JSON.stringify(row)} references an unknown task or arm`), { code: "BENCHMARK_PLAN_INVALID" });
    }
    if (!Number.isInteger(Number(row.sample)) || Number(row.sample) < 1) {
      throw Object.assign(new Error(`invalid benchmark plan row sample: ${row?.rowId ?? JSON.stringify(row)}`), { code: "BENCHMARK_PLAN_INVALID" });
    }
  }
  return plan;
}

export function benchmarkTagsOf(record = {}) {
  const tags = list(record?.benchmarks).filter((b) => b && typeof b === "object");
  if (tags.length) return tags;
  return record?.benchmark && typeof record.benchmark === "object" ? [record.benchmark] : [];
}

export function tagRunForBenchmark(record = {}, { benchmarkId, taskId, arm, sample = 1, packetId = null } = {}) {
  const tag = {
    benchmarkId: text(benchmarkId),
    taskId: text(taskId),
    arm: text(arm),
    sample: Number(sample) || 1,
    ...(text(packetId) ? { packetId: text(packetId) } : {}),
  };
  const sameKey = (b) => text(b?.benchmarkId) === tag.benchmarkId
    && text(b?.taskId) === tag.taskId
    && text(b?.arm) === tag.arm
    && (Number(b?.sample) || 1) === tag.sample;
  const kept = benchmarkTagsOf(record).filter((b) => !sameKey(b));
  const benchmarks = [...kept, tag];
  return {
    ...record,
    benchmark: tag,
    benchmarks,
  };
}

function summarizeCell(evals = []) {
  const finalized = evals.filter((e) => e.final);
  const packets = finalized.reduce((sum, e) => sum + (e.packets?.total ?? 0), 0);
  const verified = finalized.reduce((sum, e) => sum + (e.metrics?.verifiedSuccess ?? 0), 0);
  const landed = finalized.reduce((sum, e) => sum + (e.metrics?.landedSuccess ?? 0), 0);
  const firstPass = finalized.reduce((sum, e) => sum + (e.metrics?.firstPass ?? 0), 0);
  const interventions = finalized.reduce((sum, e) => sum + (e.metrics?.humanInterventionCount ?? 0), 0);
  const interventionPackets = finalized.reduce((sum, e) => sum + (e.metrics?.humanInterventionPackets ?? 0), 0);
  const conflicts = finalized.filter((e) => e.metrics?.integrationConflict).length;
  const durations = finalized.map((e) => e.metrics?.durationMs).filter((n) => Number.isFinite(n) && n > 0);
  const tokens = finalized.map((e) => e.metrics?.totalTokens).filter((n) => Number.isFinite(n) && n > 0);
  const avg = (values) => (values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : null);
  return {
    samples: evals.length,
    finalizedSamples: finalized.length,
    packets,
    verifiedSuccess: verified,
    verifiedSuccessRate: wilsonInterval(verified, packets),
    landedSuccess: landed,
    landedSuccessRate: wilsonInterval(landed, packets),
    firstPass,
    firstPassRate: wilsonInterval(firstPass, packets),
    humanInterventions: interventions,
    humanInterventionRate: packets ? Number((interventionPackets / packets).toFixed(4)) : null,
    conflictRate: finalized.length ? Number((conflicts / finalized.length).toFixed(4)) : null,
    avgDurationMs: avg(durations),
    avgTotalTokens: avg(tokens),
  };
}

export function evaluateBenchmarkReport({ plan, records = [], minSamples = null } = {}) {
  validateBenchmarkPlan(plan);
  const required = Math.max(1, Math.trunc(Number(minSamples ?? plan.controls?.requiredSamples ?? 3)));
  const byCell = new Map();
  const ignoredTags = [];
  const seenSamples = new Set();
  let tagged = 0;
  const failureCases = [];
  for (const record of list(records)) {
    for (const b of benchmarkTagsOf(record)) {
      if (!b || b.benchmarkId !== plan.id) continue;
      const sampleKey = `${b.taskId}/${b.arm}/s${Number(b.sample) || 1}`;
      if (seenSamples.has(sampleKey)) {
        ignoredTags.push({ runId: record.sprintId ?? null, taskId: b.taskId, arm: b.arm, sample: Number(b.sample) || 1, reason: "duplicate_sample" });
        continue;
      }
      let scoped = record;
      if (text(b.packetId)) {
        const packets = list(record.packets).filter((p) => text(p?.id ?? p?.packetId) === text(b.packetId));
        if (!packets.length) {
          ignoredTags.push({ runId: record.sprintId ?? null, taskId: b.taskId, arm: b.arm, sample: Number(b.sample) || 1, packetId: b.packetId, reason: "packet_not_found" });
          continue;
        }
        scoped = { ...record, packets };
      }
      seenSamples.add(sampleKey);
      tagged += 1;
      const key = `${b.taskId}/${b.arm}`;
      const evaluation = evaluateRun(scoped);
      if (!byCell.has(key)) byCell.set(key, []);
      byCell.get(key).push({ record: scoped, evaluation });
      if (evaluation.final && (evaluation.status === "failed" || evaluation.status === "canceled" || evaluation.metrics.integrationConflict || (evaluation.packets?.total > 0 && evaluation.metrics?.verifiedSuccess === 0))) {
        failureCases.push({
          runId: evaluation.runId,
          taskId: b.taskId,
          arm: b.arm,
          ...(text(b.packetId) ? { packetId: text(b.packetId) } : {}),
          status: evaluation.status,
          verifiedSuccess: evaluation.metrics.verifiedSuccess,
          packets: evaluation.packets?.total ?? 0,
          conflict: evaluation.metrics.integrationConflict,
          reasons: (evaluation.evidence?.packetOutcomes ?? []).filter((p) => p.error).slice(0, 3).map((p) => ({ packetId: p.packetId, outcome: p.outcome, error: p.error })),
        });
      }
    }
  }

  const cells = [];
  for (const task of plan.tasks) {
    for (const arm of plan.arms) {
      const items = byCell.get(`${task.id}/${arm.id}`) ?? [];
      const evals = items.map((i) => i.evaluation);
      const cell = summarizeCell(evals);
      const finalized = cell.finalizedSamples;
      cells.push({
        taskId: task.id,
        taskClass: task.taskClass,
        armId: arm.id,
        kind: arm.kind,
        ...(arm.mode ? { mode: arm.mode } : {}),
        requiredSamples: required,
        sufficient: finalized >= required,
        ...cell,
      });
    }
  }

  const arms = plan.arms.map((arm) => {
    const armCells = cells.filter((c) => c.armId === arm.id);
    const evals = armCells.flatMap((c) => (byCell.get(`${c.taskId}/${arm.id}`) ?? []).map((i) => i.evaluation));
    const agg = summarizeCell(evals);
    return {
      armId: arm.id,
      kind: arm.kind,
      ...(arm.mode ? { mode: arm.mode } : {}),
      completeCells: armCells.filter((c) => c.sufficient).length,
      totalCells: armCells.length,
      sufficient: armCells.length > 0 && armCells.every((c) => c.sufficient),
      ...agg,
    };
  });

  const baseline = arms.find((a) => a.kind === "baseline") ?? null;
  const comparisons = baseline ? arms.filter((a) => a.armId !== baseline.armId).map((arm) => {
    const armCells = cells.filter((c) => c.armId === arm.armId);
    const baseCells = cells.filter((c) => c.armId === baseline.armId);
    let matched = 0;
    let wins = 0;
    let ties = 0;
    let losses = 0;
    for (const cell of armCells) {
      if (!cell.sufficient) continue;
      const base = baseCells.find((c) => c.taskId === cell.taskId);
      if (!base || !base.sufficient) continue;
      matched += 1;
      const delta = (cell.verifiedSuccessRate.rate ?? 0) - (base.verifiedSuccessRate.rate ?? 0);
      if (delta > 0.001) wins += 1;
      else if (delta < -0.001) losses += 1;
      else ties += 1;
    }
    return {
      armId: arm.armId,
      baselineArmId: baseline.armId,
      matchedTasks: matched,
      wins,
      ties,
      losses,
      verifiedRateDelta: arm.verifiedSuccessRate.rate !== null && baseline.verifiedSuccessRate.rate !== null
        ? Number((arm.verifiedSuccessRate.rate - baseline.verifiedSuccessRate.rate).toFixed(4))
        : null,
      sufficient: matched > 0 && matched === plan.tasks.length,
      claim: matched > 0 && matched === plan.tasks.length
        ? (wins > losses ? "better_on_verified_completion" : wins < losses ? "worse_on_verified_completion" : "no_clear_difference")
        : "insufficient_matched_samples",
    };
  }) : [];

  const hasBaseline = Boolean(baseline);
  const comparisonsSufficient = hasBaseline && comparisons.length > 0 && comparisons.every((c) => c.sufficient);
  const allSufficient = cells.length > 0 && cells.every((c) => c.sufficient) && comparisonsSufficient;
  const anyReports = tagged > 0;
  const status = !anyReports
    ? "not_started"
    : !hasBaseline
      ? "missing_baseline"
      : allSufficient
        ? "complete"
        : "insufficient_samples";
  return {
    schema: BENCHMARK_REPORT_SCHEMA,
    generatedAt: Date.now(),
    planId: plan.id,
    status,
    controls: plan.controls,
    sampleRequirements: { requiredSamplesPerCell: required, cells: cells.length, sufficientCells: cells.filter((c) => c.sufficient).length },
    taggedRuns: tagged,
    ignoredTags,
    cells,
    arms,
    comparisons,
    failureCases,
    conclusionAllowed: status === "complete",
    conclusion: status === "complete"
      ? "所有任务/arm 达到预注册样本量，可按 comparisons 与失败案例解读；不得只看均分忽略任务分层。"
      : status === "missing_baseline"
        ? "计划缺少 baseline arm，不能形成相对基线的优势结论。"
        : "样本未达到预注册要求或缺少配对 baseline 任务，不能宣称某个 mode 优于基线。",
  };
}