// Deterministic task-profile -> mode router.
//
// The router never mutates defaults. It returns a ranked explanation that
// combines the mode's declared suitability (evaluation.json) with historical
// scorecards, and explicitly flags low-confidence recommendations.

import { listDevModes } from "./development-modes.js";
import { normalizeTaskProfile, inferTaskProfile } from "./tide-task-profile.js";
import { buildModeScorecards } from "./tide-evaluation.js";
import { resolveModeEvaluationProfile } from "./tide-mode-lifecycle.js";

export const MODE_ROUTER_SCHEMA = "tide-mode-recommendation/1";

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function percent(rate) {
  return Number.isFinite(Number(rate)) ? `${Math.round(Number(rate) * 1000) / 10}%` : "n/a";
}

function historyFor(scorecard, taskClass) {
  if (!scorecard) return null;
  return scorecard.byTaskClass?.find((c) => c.taskClass === taskClass) ?? scorecard.overall ?? null;
}

export function recommendModesForTask({
  profile = {},
  goal = "",
  modes = null,
  repoRoot = null,
  dir = null,
  env = process.env,
  records = [],
  events = [],
  strategy = "balanced",
  limit = 3,
} = {}) {
  const normProfile = profile && Object.keys(profile).length ? normalizeTaskProfile(profile) : inferTaskProfile({ goal });
  const taskClass = normProfile.taskClass;
  const listed = Array.isArray(modes) && modes.length ? { modes } : listDevModes({ repoRoot, dir });
  const candidatesIn = (listed.modes ?? []).filter((m) => m && m.ok !== false);
  const scorecards = buildModeScorecards(records, { events });
  const scorecardByMode = new Map((scorecards.modes ?? []).map((m) => [m.mode, m]));
  const weights = strategy === "reliability"
    ? { fit: 0.55, history: 0.45 }
    : strategy === "speed"
      ? { fit: 0.75, history: 0.25 }
      : { fit: 0.65, history: 0.35 };

  const candidates = candidatesIn.map((mode) => {
    const id = text(mode.id);
    const evalProfile = resolveModeEvaluationProfile(id, { repoRoot, dir, env });
    const fitRaw = Number(evalProfile.taskClasses?.[taskClass] ?? evalProfile.taskClasses?.unknown ?? 0.5);
    const fit = Math.max(0, Math.min(1, Number.isFinite(fitRaw) ? fitRaw : 0.5));
    const scorecard = scorecardByMode.get(id) ?? null;
    const hist = historyFor(scorecard, taskClass);
    const samples = Number(hist?.packets) || 0;
    const verifiedRate = hist?.verifiedSuccessRate?.rate;
    const firstPassRate = hist?.firstPassRate?.rate;
    const interventionRate = hist?.humanInterventionRate;
    const conflictRate = hist?.conflictRate;
    let historyScore = 0.5;
    if (samples > 0 && Number.isFinite(Number(verifiedRate))) {
      const observed = Number(verifiedRate) * 0.65
        + (Number.isFinite(Number(firstPassRate)) ? Number(firstPassRate) : 0.5) * 0.2
        + (Number.isFinite(Number(interventionRate)) ? 1 - Number(interventionRate) : 0.5) * 0.1
        + (Number.isFinite(Number(conflictRate)) ? 1 - Number(conflictRate) : 0.5) * 0.05;
      // Shrink small samples toward neutral 0.5.
      const confidenceWeight = Math.min(1, samples / 10);
      historyScore = 0.5 + (observed - 0.5) * confidenceWeight;
    }
    let score = fit * weights.fit + historyScore * weights.history;
    const risks = [];
    if (samples < 3) risks.push("样本不足（packets<3），历史分数只作中性参考，不能作为切换默认模式的依据");
    const strategyName = mode.orchestration?.strategy ?? mode.orchestration_?.strategy ?? null;
    if ((strategyName === "per-item" || mode.strategy === "per-item") && normProfile.parallelismPotential >= 4) {
      risks.push("per-item 串行编排与高并行潜力任务不匹配");
      score -= 0.04;
    }
    if (normProfile.conflictRisk >= 4 && /doc|blueprint|共享|跨模块/.test((evalProfile.knownFailureModes ?? []).join(" "))) {
      risks.push("高冲突风险任务需关注该模式已知共享文件冲突");
    }
    const confidenceLevel = samples >= 10 ? "high" : samples >= 3 ? "medium" : "low";
    const reasons = [
      `任务类别 ${taskClass} 适配度 ${Math.round(fit * 100)}%`,
      samples > 0
        ? `同类/总体历史严格有效完成率 ${percent(verifiedRate)}（packets=${samples}，样本${confidenceLevel}）`
        : "暂无历史评测样本，仅按任务适配度排序",
      ...(evalProfile.strengths ?? []).slice(0, 2),
    ];
    return {
      mode: id,
      name: mode.name ?? id,
      version: mode.version ?? null,
      ready: mode.ok !== false,
      score: Number(score.toFixed(4)),
      fit: Number(fit.toFixed(4)),
      historyScore: Number(historyScore.toFixed(4)),
      confidence: { level: confidenceLevel, samples, limited: samples < 3 },
      strategy: strategyName,
      reasons,
      risks: risks.length ? risks : (evalProfile.knownFailureModes ?? []).slice(0, 2),
      knownFailureModes: evalProfile.knownFailureModes ?? [],
      slo: evalProfile.slo ?? {},
      estimated: {
        avgDurationMs: hist?.avgDurationMs ?? null,
        avgTotalTokens: hist?.avgTotalTokens ?? null,
        basis: samples > 0 ? "historical" : "unknown",
      },
      evidence: {
        scorecard: hist ? {
          runs: hist.runs ?? 0,
          packets: samples,
          verifiedSuccessRate: hist.verifiedSuccessRate ?? null,
          firstPassRate: hist.firstPassRate ?? null,
          humanInterventionRate: hist.humanInterventionRate ?? null,
          conflictRate: hist.conflictRate ?? null,
          avgDurationMs: hist.avgDurationMs ?? null,
        } : null,
      },
    };
  }).sort((a, b) => b.score - a.score || a.mode.localeCompare(b.mode));

  const top = candidates.slice(0, Math.max(1, Math.min(10, Number(limit) || 3)));
  return {
    schema: MODE_ROUTER_SCHEMA,
    generatedAt: Date.now(),
    strategy,
    taskProfile: normProfile,
    recommended: top[0]?.mode ?? null,
    confidence: top[0]?.confidence ?? { level: "low", samples: 0, limited: true },
    cannotAutoPromoteDefault: true,
    candidates: top,
    totalCandidates: candidates.length,
    explanation: "排序由任务画像适配度 + 历史严格评测统计确定性计算；样本不足不自动改默认 mode，用户覆盖会记录为评测标签。",
  };
}