// Heuristic development-mode recommendation.
//
// The choice of engineering philosophy stays with the user or the calling AI;
// this module only turns a plain-language goal (plus the live gap mix) into a
// ranked shortlist over the modes that actually exist in `modes/`. It never
// invents a mode and never hides the scores — the caller can override with
// `facet mode use <id>` or `facet sprint plan --mode <id>`.

const MODE_KEYWORDS = Object.freeze({
  discovery: [
    ["discovery", 4], ["explore", 3], ["research", 3], ["exploration", 3],
    ["调研", 4], ["探索", 4], ["发现", 4], ["蓝图", 3], ["机会", 3], ["方案", 2], ["论证", 3],
  ],
  ddd: [
    ["ddd", 4], ["domain-driven", 4], ["domain model", 3], ["bounded context", 3], ["aggregate", 3],
    ["ability", 2], ["领域", 4], ["领域模型", 4], ["限界上下文", 4], ["聚合", 3], ["建模", 3], ["能力建设", 3],
  ],
  "spec-driven": [
    ["spec-driven", 4], ["specification", 3], ["spec ", 3], ["contract", 3], ["requirement", 2],
    ["规范", 4], ["规格", 4], ["契约", 3], ["需求", 2], ["接口", 2], ["协议", 2],
  ],
  bdd: [
    ["bdd", 4], ["behavior", 3], ["scenario", 3], ["acceptance", 2], ["given", 2], ["用户故事", 3],
    ["行为", 4], ["场景", 3], ["验收", 3], ["故事", 2],
  ],
  tdd: [
    ["tdd", 4], ["test-driven", 4], ["unit test", 3], ["refactor", 2], ["测试驱动", 4],
    ["单元测试", 3], ["重构", 3], ["红绿", 3],
  ],
  scrum: [
    ["scrum", 4], ["sprint", 3], ["agile", 2], ["敏捷", 4], ["冲刺", 3], ["迭代", 2], ["批量", 2], ["交付", 2],
  ],
  hybrid: [
    ["hybrid", 5], ["混合方法", 5], ["混合开发", 4], ["混合模式", 4], ["全流程", 4], ["跨阶段", 4],
    ["组合方法", 4], ["阶段级方法", 4], ["端到端方法", 3], ["compose", 3], ["组合", 3],
  ],
});

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function keywordsFor(entry) {
  const keys = new Set([
    String(entry?.id ?? "").toLowerCase(),
    String(entry?.method?.id ?? "").toLowerCase(),
  ]);
  const out = [];
  for (const key of keys) {
    for (const [word, weight] of MODE_KEYWORDS[key] ?? []) out.push({ word, weight });
  }
  return out;
}

function stageViewOf(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const id = text(raw.id) || null;
  const resolved = Number(raw.resolved);
  const passRate = raw.passRate === null || raw.passRate === undefined ? null : Number(raw.passRate);
  const blockRate = raw.blockRate === null || raw.blockRate === undefined ? null : Number(raw.blockRate);
  const failRate = raw.failRate === null || raw.failRate === undefined ? null : Number(raw.failRate);
  if (!id) return null;
  return {
    id,
    title: text(raw.title) || id,
    ...(text(raw.method) ? { method: text(raw.method) } : {}),
    ...(text(raw.role) ? { role: text(raw.role) } : {}),
    attempts: Number(raw.attempts) || 0,
    passed: Number(raw.passed) || 0,
    blocked: Number(raw.blocked) || 0,
    failed: Number(raw.failed) || 0,
    resolved: Number.isFinite(resolved) ? resolved : 0,
    passRate: Number.isFinite(passRate) ? passRate : null,
    blockRate: Number.isFinite(blockRate) ? blockRate : null,
    failRate: Number.isFinite(failRate) ? failRate : null,
    avgDurationSec: Number.isFinite(Number(raw.avgDurationSec)) ? Number(raw.avgDurationSec) : null,
    topGateBlocking: Array.isArray(raw.topGateBlocking)
      ? raw.topGateBlocking.slice(0, 5).map((g) => ({ id: text(g?.id), count: Number(g?.count) || 0 })).filter((g) => g.id)
      : [],
  };
}

function a2aViewOf(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const attempts = Number(raw.attempts) || 0;
  const delivered = Number(raw.delivered) || 0;
  const failed = Number(raw.failed) || 0;
  const skipped = Number(raw.skipped) || 0;
  const retried = Number(raw.retried) || 0;
  const deliveryRate = raw.deliveryRate === null || raw.deliveryRate === undefined ? null : Number(raw.deliveryRate);
  const topFailures = Array.isArray(raw.topFailures)
    ? raw.topFailures.slice(0, 5).map((f) => ({
      event: text(f?.event) || "unknown",
      reason: text(f?.reason) || "unknown",
      count: Number(f?.count) || 0,
    })).filter((f) => f.count > 0)
    : [];
  if (!attempts && !delivered && !failed && !skipped && !retried && !topFailures.length) return null;
  return {
    attempts,
    delivered,
    failed,
    skipped,
    retried,
    deliveryRate: Number.isFinite(deliveryRate) ? deliveryRate : null,
    ...(topFailures.length ? { topFailures } : {}),
  };
}

function judgeViewOf(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const runs = Number(raw.runs) || 0;
  const approved = Number(raw.approved) || 0;
  const rejected = Number(raw.rejected) || 0;
  const errors = Number(raw.errors) || 0;
  const approvalRate = raw.approvalRate === null || raw.approvalRate === undefined ? null : Number(raw.approvalRate);
  const topRejectedGates = Array.isArray(raw.topRejectedGates)
    ? raw.topRejectedGates.slice(0, 5).map((gate) => ({
      id: text(gate?.id),
      rejected: Number(gate?.rejected) || 0,
      errors: Number(gate?.errors) || 0,
    })).filter((gate) => gate.id && (gate.rejected > 0 || gate.errors > 0))
    : [];
  if (!runs && !approved && !rejected && !errors) return null;
  return {
    runs,
    approved,
    rejected,
    errors,
    approvalRate: Number.isFinite(approvalRate) ? approvalRate : null,
    ...(topRejectedGates.length ? { topRejectedGates } : {}),
  };
}

function judgeEvidenceNote(judge) {
  if (!judge || judge.runs <= 0) return null;
  const decisive = judge.approved + judge.rejected;
  const bits = [];
  if (decisive > 0) {
    bits.push(`自动评审通过 ${judge.approved}/${decisive}${judge.approvalRate !== null ? `（${Math.round(judge.approvalRate * 100)}%）` : ""}`);
  } else {
    bits.push(`自动评审 ${judge.runs} 次均未形成有效裁决`);
  }
  if (judge.rejected) bits.push(`驳回 ${judge.rejected}`);
  if (judge.errors) bits.push(`异常 ${judge.errors}`);
  if (judge.topRejectedGates?.length) {
    bits.push(`高频驳回 ${judge.topRejectedGates.map((gate) => `${gate.id}×${gate.rejected + gate.errors}`).join("、")}`);
  }
  return bits.join("，");
}

function a2aEvidenceNote(a2a) {
  if (!a2a || a2a.attempts <= 0) return null;
  const decisive = a2a.delivered + a2a.failed;
  if (!decisive) return null;
  const bits = [`A2A 投递 ${a2a.delivered}/${decisive}`];
  if (a2a.deliveryRate !== null) bits[0] += `（${Math.round(a2a.deliveryRate * 100)}%）`;
  if (a2a.failed) bits.push(`失败 ${a2a.failed}`);
  if (a2a.skipped) bits.push(`跳过 ${a2a.skipped}`);
  if (a2a.retried) bits.push(`重试 ${a2a.retried}`);
  if (a2a.topFailures?.length) bits.push(`高频失败 ${a2a.topFailures.map((f) => `${f.event}×${f.count}`).join("、")}`);
  return bits.join("，");
}

function historyViewOf(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
  const finished = Number(entry.finished);
  const completionRate = Number.isFinite(Number(entry.completionRate)) ? Number(entry.completionRate) : null;
  const out = {
    sprints: Number(entry.sprints) || 0,
    packets: Number(entry.packets) || 0,
    completed: Number(entry.completed) || 0,
    attention: Number(entry.attention) || 0,
    active: Number(entry.active) || 0,
    finished: Number.isFinite(finished) ? finished : 0,
    completionRate,
    attentionRate: Number.isFinite(Number(entry.attentionRate)) ? Number(entry.attentionRate) : null,
    retryRate: Number.isFinite(Number(entry.retryRate)) ? Number(entry.retryRate) : null,
    avgDurationSec: Number.isFinite(Number(entry.avgDurationSec)) ? Number(entry.avgDurationSec) : null,
    documentIssues: Number(entry.documentIssues) || 0,
    topGateFailures: Array.isArray(entry.topGateFailures) ? entry.topGateFailures.slice(0, 5) : [],
    lastUpdatedAt: Number.isFinite(Number(entry.lastUpdatedAt)) ? Number(entry.lastUpdatedAt) : null,
  };
  const a2a = a2aViewOf(entry.a2a);
  if (a2a) out.a2a = a2a;
  const judge = judgeViewOf(entry.judge);
  if (judge) out.judge = judge;
  if (entry.stages && typeof entry.stages === "object" && !Array.isArray(entry.stages)) {
    const stages = {};
    for (const [stageId, raw] of Object.entries(entry.stages)) {
      if (!String(stageId).trim()) continue;
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
      const stage = stageViewOf({ ...raw, id: raw.id || stageId });
      if (stage) stages[stageId] = stage;
    }
    if (Object.keys(stages).length) out.stages = stages;
  }
  return out;
}

function stageEvidenceNote(stages) {
  const list = Object.values(stages ?? {}).filter((stage) => stage && stage.resolved > 0 && stage.passRate !== null);
  if (!list.length) return null;
  const weakest = list.slice().sort((a, b) =>
    a.passRate - b.passRate ||
    b.attempts - a.attempts ||
    String(a.id).localeCompare(String(b.id))
  )[0];
  const bits = [`阶段证据 ${list.length} 阶段`, `最低 ${weakest.title || weakest.id} 通过 ${Math.round(weakest.passRate * 100)}%（${weakest.passed}/${weakest.resolved}）`];
  if (weakest.blockRate) bits.push(`阻断 ${Math.round(weakest.blockRate * 100)}%`);
  if (weakest.avgDurationSec !== null) bits.push(`均耗 ${Math.round(weakest.avgDurationSec)}s`);
  if (weakest.topGateBlocking?.length) bits.push(`高频阻断 ${weakest.topGateBlocking.map((g) => `${g.id}×${g.count}`).join("、")}`);
  return bits.join("，");
}

function historyBonusOf(historyView, goalText) {
  if (!goalText || !historyView || historyView.finished < 3 || historyView.completionRate === null) return 0;
  const raw = Math.round((historyView.completionRate - 0.5) * 4);
  return Math.max(-2, Math.min(2, raw));
}

const RECOMMEND_STRATEGIES = new Set(["balanced", "reliability", "speed"]);

function clampScore(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function strategyBonusOf(historyView, strategy) {
  if (!historyView || strategy === "balanced") return 0;
  let bonus = 0;
  if (strategy === "reliability") {
    if (historyView.finished >= 3 && historyView.completionRate !== null) {
      bonus += clampScore(Math.round((historyView.completionRate - 0.5) * 6), -3, 3);
    }
    const a2a = historyView.a2a;
    if (a2a && a2a.deliveryRate !== null && a2a.delivered + a2a.failed > 0) {
      bonus += clampScore(Math.round((a2a.deliveryRate - 0.5) * 4), -2, 2);
    }
    if (historyView.attentionRate !== null) {
      bonus += clampScore(-Math.round(historyView.attentionRate * 4), -2, 0);
    }
    return clampScore(bonus, -5, 5);
  }
  if (strategy === "speed") {
    if (historyView.finished >= 3 && historyView.completionRate !== null) {
      bonus += clampScore(Math.round((historyView.completionRate - 0.5) * 2), -2, 2);
    }
    const avg = historyView.avgDurationSec;
    if (avg !== null) {
      bonus += avg <= 300 ? 2 : avg <= 900 ? 1 : avg >= 3600 ? -2 : -1;
    }
    return clampScore(bonus, -5, 5);
  }
  return 0;
}

/**
 * Rank existing modes for a goal. Returns every valid mode with its score so
 * the UI/CLI can show why the recommendation was made. Historical completion
 * evidence (from sprint records) only adjusts ranking when a goal is given and
 * the mode has at least 3 finished packets; keyword scoring stays visible via
 * `keywordScore` and `historyScore`.
 */
export function recommendDevModes({ goal = "", candidates = [], modes = [], history = null, strategy = "balanced" } = {}) {
  const strategyName = RECOMMEND_STRATEGIES.has(String(strategy ?? "")) ? String(strategy) : "balanced";
  const goalText = text(goal).toLowerCase();
  const sources = (Array.isArray(candidates) ? candidates : [])
    .map((c) => String(c?.metadata?.source ?? c?.source ?? "").toLowerCase())
    .filter(Boolean);
  const storyCount = sources.filter((s) => s.includes("blueprint") || s.includes("story")).length;
  const changeCount = sources.filter((s) => s.includes("change")).length;
  const historyRoot = history && typeof history === "object" ? history : null;
  const historyModes = historyRoot
    ? (historyRoot.modes && typeof historyRoot.modes === "object" ? historyRoot.modes : historyRoot)
    : {};

  const ranked = [];
  for (const entry of Array.isArray(modes) ? modes : []) {
    if (!entry || entry.ok === false) continue;
    let keywordScore = 0;
    const hits = [];
    for (const { word, weight } of keywordsFor(entry)) {
      if (goalText && goalText.includes(word)) {
        keywordScore += weight;
        hits.push(word.trim());
      }
    }
    if (goalText) {
      const hay = `${entry.id} ${entry.name ?? ""} ${entry.description ?? ""} ${entry.method?.id ?? ""} ${entry.method?.name ?? ""}`.toLowerCase();
      for (const token of goalText.split(/[\s,，。；;、/]+/).filter((t) => t.length >= 2)) {
        if (hay.includes(token) && !hits.includes(token)) {
          keywordScore += 1;
          hits.push(token);
        }
      }
    }
    if (changeCount > storyCount && ["spec-driven", "tdd"].includes(entry.id)) keywordScore += 1;
    if (storyCount > changeCount && ["bdd", "spec-driven"].includes(entry.id)) keywordScore += 1;
    if (!goalText && entry.id === "fast-sprint") keywordScore += 1;

    const historyView = historyViewOf(historyModes[entry.id]);
    const historyScore = historyBonusOf(historyView, goalText);
    const strategyScore = strategyBonusOf(historyView, strategyName);
    const baseReason = hits.length
      ? `命中：${[...new Set(hits)].slice(0, 5).join("、")}`
      : (goalText ? "未命中关键词" : "默认通用增量交付");
    const historyNote = historyView && historyView.finished >= 3 && historyView.completionRate !== null
      ? `历史完成率 ${Math.round(historyView.completionRate * 100)}%（${historyView.completed}/${historyView.finished} 包）`
      : null;
    const stageNote = historyView?.stages ? stageEvidenceNote(historyView.stages) : null;
    const judgeNote = historyView?.judge ? judgeEvidenceNote(historyView.judge) : null;
    const a2aNote = historyView?.a2a ? a2aEvidenceNote(historyView.a2a) : null;
    const strategyNote = strategyName !== "balanced" && strategyScore !== 0 ? `策略 ${strategyName} 加分 ${strategyScore > 0 ? "+" : ""}${strategyScore}` : null;
    const reasonParts = [baseReason, historyNote, stageNote, judgeNote, a2aNote, strategyNote].filter(Boolean);
    ranked.push({
      id: entry.id,
      name: entry.name ?? null,
      methodId: entry.method?.id ?? null,
      methodName: entry.method?.name ?? null,
      description: entry.description ?? "",
      keywordScore,
      ...(historyRoot ? { historyScore } : {}),
      strategyScore,
      score: keywordScore + historyScore + strategyScore,
      reason: reasonParts.join("；"),
      ...(historyView ? { history: historyView } : {}),
    });
  }
  ranked.sort((a, b) => b.score - a.score || String(a.id).localeCompare(String(b.id)));
  return {
    goal: text(goal),
    strategy: strategyName,
    recommended: ranked[0] ?? null,
    candidates: ranked,
    ...(historyRoot
      ? {
        historySummary: {
          totalSprints: Number(historyRoot.totalSprints) || 0,
          modeCount: Object.keys(historyModes).length,
        },
      }
      : {}),
  };
}

export default { recommendDevModes, RECOMMEND_STRATEGIES };