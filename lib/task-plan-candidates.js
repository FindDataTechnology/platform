// ── Rule candidate recall for task_plan_event/1 ──────────────────────────────
//
// Pure, stdlib-only host helper that turns a capability catalog (pack atoms)
// and a goal into ranked single-Ability candidate plans. It mirrors the
// Python Phase-1 baseline (`src/bench/model_flywheel/plan_candidates.py`):
// Chinese character bigrams + ASCII words, BM25 with field weights, and an
// exact id/ref/trigger boost. No embedding model is called or pretended.
//
// The assembled capability-set plan is always retained when it has selected
// abilities: candidate generation supplies alternatives for recall, while the
// decision still points at the plan actually chosen by the host.

import { candidateFromCapabilitySet, taskPlanHash } from "../packages/facet-kernel/src/task-plan.js";

export const TASK_PLAN_CANDIDATE_DEFAULT_TOP_K = 20;
export const TASK_PLAN_CANDIDATE_MAX_TOP_K = 50;

const ASCII_TOKEN_RE = /[a-z0-9_]+/g;
const CJK_RUN_RE = /[\u4e00-\u9fff]+/g;

export function tokenizeTaskText(text) {
  const normalized = String(text ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  const tokens = [];
  for (const word of normalized.match(ASCII_TOKEN_RE) || []) tokens.push(`w:${word}`);
  for (const run of normalized.match(CJK_RUN_RE) || []) {
    if (run.length === 1) tokens.push(`c:${run}`);
    else for (let i = 0; i < run.length - 1; i += 1) tokens.push(`c:${run.slice(i, i + 2)}`);
  }
  return tokens;
}

function textList(value) {
  if (Array.isArray(value)) return value.flatMap(textList);
  if (typeof value === "string") return [value];
  if (value && typeof value === "object") return Object.values(value).flatMap(textList);
  return [];
}


function addTokens(counts, text, weight) {
  for (const token of tokenizeTaskText(text)) counts.set(token, (counts.get(token) || 0) + weight);
}

function atomTokenCounts(atom) {
  const counts = new Map();
  addTokens(counts, atom?.id, 2.5);
  addTokens(counts, atom?.ref, 2.5);
  addTokens(counts, atom?.name, 2.0);
  addTokens(counts, atom?.summary, 1.5);
  addTokens(counts, atom?.description, 1.0);
  for (const value of [...textList(atom?.provides), ...textList(atom?.triggers)]) addTokens(counts, value, 1.5);
  return counts;
}

function exactBoost(atom, goalLower) {
  let boost = 0;
  const candidates = new Set();
  for (const value of [atom?.id, atom?.ref, atom?.name, ...textList(atom?.triggers), ...textList(atom?.provides)]) {
    if (typeof value !== "string") continue;
    const lowered = value.trim().toLowerCase();
    if (!lowered) continue;
    candidates.add(lowered);
    const colon = lowered.lastIndexOf(":");
    if (colon >= 0) candidates.add(lowered.slice(colon + 1));
    candidates.add(lowered.replace(/[-_/]+/g, " "));
  }
  for (const phrase of candidates) {
    if (phrase && goalLower.includes(phrase)) {
      boost += 4.0;
      break;
    }
  }
  return boost;
}

/** Rank catalog atoms for a goal; returns [{ atom, score, rank }]. */
export function rankRuleCandidates({ goal, atoms, topK = TASK_PLAN_CANDIDATE_DEFAULT_TOP_K } = {}) {
  const goalText = typeof goal === "string" ? goal.trim() : "";
  const queryTokens = tokenizeTaskText(goalText);
  if (!goalText || queryTokens.length === 0 || !Array.isArray(atoms) || atoms.length === 0) return [];
  const limit = Number.isInteger(topK) && topK > 0
    ? Math.min(topK, TASK_PLAN_CANDIDATE_MAX_TOP_K)
    : TASK_PLAN_CANDIDATE_DEFAULT_TOP_K;

  const docs = [];
  const seen = new Set();
  for (const atom of atoms) {
    if (!atom || typeof atom.id !== "string" || !atom.id.trim()) continue;
    const id = atom.id.trim();
    if (seen.has(id)) continue;
    seen.add(id);
    const counts = atomTokenCounts(atom);
    const length = [...counts.values()].reduce((a, b) => a + b, 0) || 1;
    docs.push({ atom, counts, length });
  }
  if (docs.length === 0) return [];

  const queryCounts = new Map();
  for (const token of queryTokens) queryCounts.set(token, (queryCounts.get(token) || 0) + 1);
  const df = new Map();
  for (const doc of docs) for (const token of doc.counts.keys()) df.set(token, (df.get(token) || 0) + 1);
  const avgLen = docs.reduce((sum, doc) => sum + doc.length, 0) / docs.length;
  const goalLower = goalText.toLowerCase();
  const n = docs.length;

  const scored = [];
  for (const doc of docs) {
    let score = 0;
    for (const [term, queryTf] of queryCounts.entries()) {
      const tf = doc.counts.get(term) || 0;
      if (!tf) continue;
      const termDf = df.get(term) || 0;
      const idf = Math.log((n - termDf + 0.5) / (termDf + 0.5) + 1);
      const denom = tf + 1.5 * (1 - 0.75 + 0.75 * (doc.length / Math.max(avgLen, 1e-9)));
      score += queryTf * idf * (tf * 2.5) / denom;
    }
    score += exactBoost(doc.atom, goalLower);
    if (score > 0) scored.push({ atom: doc.atom, score });
  }
  scored.sort((a, b) => b.score - a.score || String(a.atom.id).localeCompare(String(b.atom.id)));
  return scored.slice(0, limit).map((row, index) => ({ ...row, rank: index + 1 }));
}

/**
 * Build task_plan_event/1 candidate objects for a task.
 * Returns null when the capability-set has no selected abilities (preserve
 * the host's honest fallback behaviour); otherwise returns generated single-
 * Ability candidates plus the actual capability-set plan if not already in the
 * generated list.
 */
export function buildRuleCandidatesForTask({
  goal,
  atoms,
  taskId = "",
  capabilitySet = null,
  topK = TASK_PLAN_CANDIDATE_DEFAULT_TOP_K,
} = {}) {
  if (capabilitySet) {
    const selected = Array.isArray(capabilitySet.selected) ? capabilitySet.selected : [];
    const selectedIds = selected.map((s) => (typeof s === "string" ? s : s?.id)).filter((id) => typeof id === "string" && id.trim());
    if (selectedIds.length === 0) return null;
  }
  const ranked = rankRuleCandidates({ goal, atoms, topK });
  const candidates = [];
  const seenPlanIds = new Set();
  for (const row of ranked) {
    const abilities = [row.atom.id];
    const planHash = taskPlanHash({ taskId, abilities, edges: [] });
    const planId = `p_${planHash.slice(7, 19)}`;
    if (seenPlanIds.has(planId)) continue;
    seenPlanIds.add(planId);
    candidates.push({
      plan_id: planId,
      plan_hash: planHash,
      abilities,
      edges: [],
      generation_source: "rule",
      eligible: true,
      ineligible_reason: null,
    });
  }
  if (capabilitySet) {
    const actual = candidateFromCapabilitySet(capabilitySet, { taskId, generationSource: "rule" });
    if (actual.abilities.length > 0 && !seenPlanIds.has(actual.plan_id)) {
      seenPlanIds.add(actual.plan_id);
      candidates.push(actual);
    }
  }
  return candidates.length > 0 ? candidates : null;
}
