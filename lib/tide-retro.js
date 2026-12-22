// lib/tide-retro.js —— 会话收尾观测 + 业务迭代指标（纯函数，零 IO）。
// scripts/tide-retro.mjs 负责 IO（台账 task_events / wave_reviews / task_ledger）；
// 这里只做分类、聚合、渲染，单测见 scripts/test-tide-retro.mjs。
//
// 解决的问题（用户 2026-12-22）：每一轮会话都会产出「最后总结发言」（tide 已把
// 它存进 task.settled.evidenceRef.text），但从没人持续看它；也没有按日累积的
// 业务完成率/返工率。本模块 + tide-retro 脚本 + launchd 定时器给出：
//   ① 收尾总结 → 结构化标签 + 一行摘要（tide_session_closings）
//   ② 业务指标日桶（tide_retro_snapshots）：settle_ok_rate / first_pass_rate /
//      rework_rate / gate_pass_rate / top_block_reasons / closing tag top
//   ③ report：本期 vs 上期、近期会话收尾摘录、按数据给出的迭代建议。

export const RETRO_SCHEMA = "tide-retro/v1";

const MAX_SUMMARY = 4000;
const MAX_DIGEST = 200;

/** 把 markdown/控制字符收成一行人读摘要。 */
export function digestOf(text) {
  if (typeof text !== "string") return "";
  const lines = text
    .replace(/\r/g, "\n")
    .split("\n")
    .map((line) => line.replace(/^[\s>#*\-\d.、)）]+/, "").replace(/[*`_~]/g, "").replace(/\s+/g, " ").trim())
    .filter((line) => line.length > 0);
  const joined = lines.slice(0, 2).join(" / ");
  return joined.length > MAX_DIGEST ? `${joined.slice(0, MAX_DIGEST)}…` : joined;
}

/** 会话最后总结的标签分类（只做粗粒度、可回放的计数，不做语义裁判）。 */
export function classifyClosing({ reason, text } = {}) {
  const body = typeof text === "string" ? text : "";
  const tags = [];
  const r = String(reason || "").trim();
  if (r) tags.push(`reason:${r}`);
  const hit = (tag, re) => { if (re.test(body)) tags.push(tag); };
  hit("gate_fail", /\bFAIL\b|判红|不通过|退出码为?\s*1|exit[=: ]+1/i);
  hit("blocked", /BLOCKED|blocked|阻塞|卡点|卡住/i);
  hit("env_gated", /env[-_ ]?gated|需要环境|真机|集群|cluster|image tag|pod/i);
  hit("timeout", /timeout|超时|干烧/i);
  hit("rework", /返工|rework|重来|返修/i);
  hit("delivered", /已提交|已推送|已合入|通过|完成[：:]/);
  return { tags: [...new Set(tags)], digest: digestOf(body) };
}

export function truncateSummary(text, max = MAX_SUMMARY) {
  if (typeof text !== "string") return "";
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

const round2 = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

/** 比率（0..1，四舍五入两位）；分母 0 记 null（没样本就是没样本，不冒充 0）。 */
export function rateOf(numerator, denominator) {
  const n = Number(numerator);
  const d = Number(denominator);
  if (!Number.isFinite(n) || !Number.isFinite(d) || d <= 0) return null;
  return round2(n / d);
}

/**
 * 业务指标聚合（入参都是窗口内已查好的原语；纯函数）。
 * settled: [{taskId, ok, attempts, reworked}]；reviews: [{verdict, reasons: []}]
 */
export function aggregateBusiness({ settled = [], reviews = [], closings = [], timeoutEvents = 0 } = {}) {
  const total = settled.length;
  const ok = settled.filter((s) => s.ok).length;
  const reworked = settled.filter((s) => s.reworked).length;
  const firstPass = settled.filter((s) => s.ok && !s.reworked && Number(s.attempts ?? 1) <= 1).length;
  const gatePass = reviews.filter((r) => r.verdict === "pass").length;
  const gateTotal = reviews.length;
  const blockCounts = new Map();
  for (const review of reviews) {
    if (review.verdict === "pass") continue;
    const reasons = Array.isArray(review.reasons) ? review.reasons : [];
    for (const raw of reasons) {
      const key = blockReasonKey(raw);
      if (!key) continue;
      blockCounts.set(key, (blockCounts.get(key) || 0) + 1);
    }
    if (reasons.length === 0) blockCounts.set("(no reason)", (blockCounts.get("(no reason)") || 0) + 1);
  }
  const tagCounts = new Map();
  for (const closing of closings) {
    const tags = Array.isArray(closing.tags) ? closing.tags : [];
    for (const tag of tags) tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1);
  }
  return {
    settled_total: total,
    settled_ok: ok,
    settle_ok_rate: rateOf(ok, total),
    rework_cards: reworked,
    rework_rate: rateOf(reworked, total),
    first_pass_cards: firstPass,
    first_pass_rate: rateOf(firstPass, ok),
    gate_total: gateTotal,
    gate_pass: gatePass,
    gate_pass_rate: rateOf(gatePass, gateTotal),
    timeout_events: Number(timeoutEvents) || 0,
    closings_total: closings.length,
    top_block_reasons: topCounts(blockCounts, 5),
    closing_tags_top: topCounts(tagCounts, 8),
  };
}

/** 把 wave_reviews.reasons 的一项规整成稳定的聚合键（missing: acceptance → missing:acceptance）。 */
export function blockReasonKey(raw) {
  const s = typeof raw === "string" ? raw : (raw && typeof raw === "object" ? String(raw.code ?? raw.message ?? JSON.stringify(raw)) : "");
  const trimmed = s.trim();
  if (!trimmed) return "";
  const m = trimmed.match(/^(missing|unknown|fail|failed|env[-_]?gated)\s*[:：]\s*([a-z0-9_\-]+)/i);
  if (m) return `${m[1].toLowerCase().replace("_", "-")}:${m[2].toLowerCase()}`;
  // 「acceptance: unknown — ...」「file-whitelist: unknown — ...」→ unknown:acceptance
  const m2 = trimmed.match(/^([a-z][a-z0-9_\-]*)\s*[:：]\s*(unknown|missing|fail|failed|blocked|env[-_]?gated)\b/i);
  if (m2) return `${m2[2].toLowerCase().replace("_", "-")}:${m2[1].toLowerCase()}`;
  return trimmed.slice(0, 48);
}

export function topCounts(mapOrPairs, n = 5) {
  const pairs = mapOrPairs instanceof Map ? [...mapOrPairs.entries()] : Array.isArray(mapOrPairs) ? mapOrPairs : [];
  return pairs
    .map(([key, count]) => ({ key, count: Number(count) || 0 }))
    .sort((a, b) => b.count - a.count || String(a.key).localeCompare(String(b.key)))
    .slice(0, n);
}

/** 本期指标 vs 上一份快照（同指标）：返回 [{id, now, prev, deltaPct, direction}]。 */
export function compareWithPrevious(current, previous) {
  const watchers = [
    ["settle_ok_rate", "up"],
    ["first_pass_rate", "up"],
    ["rework_rate", "down"],
    ["gate_pass_rate", "up"],
    ["timeout_events", "down"],
  ];
  const out = [];
  for (const [id, direction] of watchers) {
    const now = current?.[id];
    const prev = previous?.[id];
    if (now == null) continue;
    let deltaPct = null;
    let verdict = "no-baseline";
    if (prev != null && Number.isFinite(Number(now)) && Number.isFinite(Number(prev))) {
      if (Number(prev) === 0) deltaPct = Number(now) === 0 ? 0 : null;
      else deltaPct = round2(((Number(now) - Number(prev)) / Number(prev)) * 100);
      if (deltaPct != null) {
        if (Math.abs(deltaPct) < 3) verdict = "flat";
        else verdict = (direction === "up") === (deltaPct > 0) ? "better" : "worse";
      }
    }
    out.push({ id, now, prev: prev ?? null, deltaPct, direction, verdict });
  }
  return out;
}

/** 从数据里派生迭代建议（有数据才说，不编）。 */
export function suggestionsFrom(metrics) {
  const out = [];
  const topBlock = metrics?.top_block_reasons?.[0];
  if (topBlock && topBlock.count > 0) out.push(`最高频审核阻塞：${topBlock.key}（${topBlock.count} 次）——对应前置校验应挪到派发前，而不是在审/验轮里反复 block。`);
  if (metrics?.rework_rate != null && metrics.rework_rate > 0.15) out.push(`返工率 ${(metrics.rework_rate * 100).toFixed(0)}% 偏高：优先查 forced_redo / 重试尝试最多的卡型与 harness。`);
  if (metrics?.settle_ok_rate != null && metrics.settle_ok_rate < 0.6) out.push(`会话收尾 ok 率 ${(metrics.settle_ok_rate * 100).toFixed(0)}% 偏低：结合收尾标签（timeout/env_gated/gate_fail）定位主因。`);
  const tagTop = metrics?.closing_tags_top?.[0];
  if (tagTop && /timeout|env_gated|gate_fail/.test(tagTop.key)) out.push(`收尾标签最高频：${tagTop.key}（${tagTop.count} 条）——下一期重点观察其占比是否下降。`);
  if (metrics?.first_pass_rate != null && metrics.first_pass_rate < 0.8) out.push(`一次通过率 ${(metrics.first_pass_rate * 100).toFixed(0)}%：gate 判红后的返修轮是主要成本，优先补任务卡验收声明的准确性。`);
  if (out.length === 0) out.push("本期无触发阈值的异常项；继续保持按日采样，跟踪趋势。");
  return out;
}

/** Markdown 报告（≤60 行的人读面）。 */
export function renderRetroReport({ bucket, takenAt, metrics, previous, closings = [], days = 1 }) {
  const rate = (v) => (v == null ? "—" : `${(Number(v) * 100).toFixed(0)}%`);
  const lines = [];
  lines.push(`# tide-retro ${bucket}（回看 ${days} 天，取样 ${new Date(Number(takenAt)).toISOString()}）`);
  lines.push("");
  lines.push("## 业务指标（本期 vs 上一份快照）");
  for (const row of compareWithPrevious(metrics, previous)) {
    const isRate = /rate$/.test(row.id);
    const fmt = (v) => (v == null ? "—" : isRate ? rate(v) : String(v));
    const delta = row.deltaPct == null ? "—" : `${row.deltaPct > 0 ? "+" : ""}${row.deltaPct}%`;
    lines.push(`- ${row.id}: ${fmt(row.now)}（上期 ${fmt(row.prev)}，${delta}，${row.verdict}）`);
  }
  lines.push(`- settled_total=${metrics.settled_total ?? 0} · settled_ok=${metrics.settled_ok ?? 0} · first_pass=${metrics.first_pass_cards ?? 0} · rework_cards=${metrics.rework_cards ?? 0} · gate_pass=${metrics.gate_pass ?? 0}/${metrics.gate_total ?? 0}`);
  const blocks = metrics.top_block_reasons || [];
  if (blocks.length) lines.push(`- top block：${blocks.map((b) => `${b.key}×${b.count}`).join("、")}`);
  const tags = metrics.closing_tags_top || [];
  if (tags.length) lines.push(`- 收尾标签：${tags.map((t) => `${t.key}×${t.count}`).join("、")}`);
  lines.push("");
  lines.push("## 近期会话收尾摘录");
  if (!closings.length) lines.push("- （窗口内没有已采集的收尾总结）");
  for (const c of closings.slice(0, 12)) {
    const excerpt = String(c.digest || "").slice(0, 110);
    lines.push(`- [${c.reason || "?"}] ${c.task_id}${c.change_id ? ` (${c.change_id})` : ""}: ${excerpt}`);
  }
  lines.push("");
  lines.push("## 迭代建议（按数据派生）");
  for (const s of suggestionsFrom(metrics)) lines.push(`- ${s}`);
  return `${lines.join("\n")}\n`;
}