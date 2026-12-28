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

/**
 * Rank existing modes for a goal. Returns every valid mode with its score so
 * the UI/CLI can show why the recommendation was made.
 */
export function recommendDevModes({ goal = "", candidates = [], modes = [] } = {}) {
  const goalText = text(goal).toLowerCase();
  const sources = (Array.isArray(candidates) ? candidates : [])
    .map((c) => String(c?.metadata?.source ?? c?.source ?? "").toLowerCase())
    .filter(Boolean);
  const storyCount = sources.filter((s) => s.includes("blueprint") || s.includes("story")).length;
  const changeCount = sources.filter((s) => s.includes("change")).length;

  const ranked = [];
  for (const entry of Array.isArray(modes) ? modes : []) {
    if (!entry || entry.ok === false) continue;
    let score = 0;
    const hits = [];
    for (const { word, weight } of keywordsFor(entry)) {
      if (goalText && goalText.includes(word)) {
        score += weight;
        hits.push(word.trim());
      }
    }
    if (goalText) {
      const hay = `${entry.id} ${entry.name ?? ""} ${entry.description ?? ""} ${entry.method?.id ?? ""} ${entry.method?.name ?? ""}`.toLowerCase();
      for (const token of goalText.split(/[\s,，。；;、/]+/).filter((t) => t.length >= 2)) {
        if (hay.includes(token) && !hits.includes(token)) {
          score += 1;
          hits.push(token);
        }
      }
    }
    if (changeCount > storyCount && ["spec-driven", "tdd"].includes(entry.id)) score += 1;
    if (storyCount > changeCount && ["bdd", "spec-driven"].includes(entry.id)) score += 1;
    if (!goalText && entry.id === "fast-sprint") score += 1;
    ranked.push({
      id: entry.id,
      name: entry.name ?? null,
      methodId: entry.method?.id ?? null,
      methodName: entry.method?.name ?? null,
      description: entry.description ?? "",
      score,
      reason: hits.length ? `命中：${[...new Set(hits)].slice(0, 5).join("、")}` : (goalText ? "未命中关键词" : "默认通用增量交付"),
    });
  }
  ranked.sort((a, b) => b.score - a.score || String(a.id).localeCompare(String(b.id)));
  return {
    goal: text(goal),
    recommended: ranked[0] ?? null,
    candidates: ranked,
  };
}

export default { recommendDevModes };