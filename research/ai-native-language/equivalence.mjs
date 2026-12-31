#!/usr/bin/env node
// AI-native language equivalence review + adjudication trail (research prototype).
//
// Given a REAL statute excerpt and its corresponding dialect spec (same `.ainl`
// text humans and AI share), derive differences that require human adjudication.
// A report with zero differences is judged RED (empty report = no criterion =
// vacuous green is forbidden). Every difference can be adjudicated with
// equivalent / amend / escalate, and the adjudication trail is written to disk.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { diagnose, parse } from "./diagnose.mjs";

export const EQUIVALENCE_REPORT_SCHEMA = "ai-native-equivalence-report/1";
export const ADJUDICATION_RECORD_SCHEMA = "ai-native-adjudication-record/1";
export const ADJUDICATION_DECISIONS = Object.freeze(["equivalent", "amend", "escalate"]);
export const EQUIVALENCE_CODES = Object.freeze([
  "EQUIV_BOUND_MISMATCH",
  "EQUIV_RANGE_INCOMPLETE",
  "EQUIV_RANGE_MISMATCH",
  "EQUIV_THRESHOLD_MISMATCH",
  "EQUIV_THRESHOLD_MISSING",
  "EQUIV_THRESHOLD_UNGROUNDED",
  "EQUIV_VALUE_UNENCODED",
  "EQUIV_MODALITY_UNGROUNDED",
  "EQUIV_MODALITY_DISAMBIGUATED",
  "EQUIV_MODALITY_MISMATCH",
  "EQUIV_CLAUSE_UNMATCHED",
]);

const CN_DIGITS = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const CN_UNITS = { 十: 10, 百: 100, 千: 1000, 万: 10000 };
const NUM_PATTERN = "([0-9]+(?:\\.[0-9]+)?|[零〇一二两三四五六七八九十百千万]+)";

function normalizeProse(text) {
  return String(text ?? "")
    .replace(/\s+/g, "")
    .replace(/[，,。.；;：:、！!？?""''「」『』（）()]/g, "")
    .trim();
}

/** Parse an Arabic or Chinese numeral (up to 万 units) used in statute excerpts. */
export function parseChineseNumber(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  if (/^\d+(?:\.\d+)?$/.test(s)) return Number(s);
  let total = 0;
  let section = 0;
  let number = 0;
  let saw = false;
  for (const ch of s) {
    if (ch in CN_DIGITS) {
      number = CN_DIGITS[ch];
      saw = true;
      continue;
    }
    if (ch in CN_UNITS) {
      const unit = CN_UNITS[ch];
      saw = true;
      if (unit === 10000) {
        section = (section + number) * unit;
        total += section;
        section = 0;
        number = 0;
      } else {
        if (number === 0 && ch === "十") number = 1;
        section += number * unit;
        number = 0;
      }
      continue;
    }
    return null;
  }
  if (!saw) return null;
  return total + section + number;
}

/** Extract deterministic statute facts (intervals, percentages, modality cues). */
export function extractStatuteFacts(text) {
  const source = String(text ?? "");
  const intervals = [];
  const intervalReA = /超过\s*([0-9]+(?:\.[0-9]+)?)\s*(?:元|万元|年|个月)?\s*至\s*([0-9]+(?:\.[0-9]+)?)\s*(?:元|万元|年|个月)?/g;
  for (const m of source.matchAll(intervalReA)) {
    intervals.push({
      raw: m[0],
      low: Number(m[1]),
      high: Number(m[2]),
      lowCue: "超过",
      highCue: "至",
      expectedBound: "bound_exclusive",
      index: m.index,
    });
  }
  const intervalReB = new RegExp(`${NUM_PATTERN}\\s*(?:元|万元|年|个月)?\\s*以上\\s*(?:至\\s*)?${NUM_PATTERN}\\s*(?:元|万元|年|个月)?\\s*以下`, "g");
  for (const m of source.matchAll(intervalReB)) {
    const overlaps = intervals.some((iv) => m.index >= iv.index && m.index < iv.index + iv.raw.length);
    if (overlaps) continue;
    const low = parseChineseNumber(m[1]);
    const high = parseChineseNumber(m[2]);
    if (low === null || high === null) continue;
    intervals.push({
      raw: m[0],
      low,
      high,
      lowCue: "以上",
      highCue: "以下",
      expectedBound: "bound_inclusive",
      index: m.index,
    });
  }
  const percentages = [];
  for (const m of source.matchAll(/([0-9]+(?:\.[0-9]+)?)\s*%/g)) {
    percentages.push({ raw: m[0], value: Number(m[1]), unit: "%", index: m.index });
  }
  const modalityCues = [];
  const cueRules = [
    { re: /可以/g, candidates: ["permission", "possibility"] },
    { re: /应当|必须|须/g, candidates: ["obligation"] },
    { re: /可能/g, candidates: ["possibility"] },
    { re: /有权/g, candidates: ["permission"] },
  ];
  for (const rule of cueRules) {
    for (const m of source.matchAll(rule.re)) {
      modalityCues.push({ label: m[0], candidates: [...rule.candidates], index: m.index });
    }
  }
  return { text: source, intervals, percentages, modalityCues };
}

function pairClauses(ast, statuteNorm) {
  const matched = ast.clauses.filter((clause) => {
    const clauseNorm = normalizeProse(clause.text?.value ?? "");
    if (!clauseNorm) return false;
    return statuteNorm.includes(clauseNorm) || clauseNorm.includes(statuteNorm);
  });
  if (matched.length) return { matched, unmatched: ast.clauses.filter((c) => !matched.includes(c)) };
  if (ast.clauses.length === 1) return { matched: ast.clauses, unmatched: [] };
  return { matched: [], unmatched: ast.clauses };
}

function factsForClause(facts, clause, matchedCount) {
  if (matchedCount <= 1) return facts;
  const clauseNorm = normalizeProse(clause.text?.value ?? "");
  return {
    text: facts.text,
    intervals: facts.intervals.filter((iv) => clauseNorm.includes(normalizeProse(iv.raw))),
    percentages: facts.percentages.filter((p) => clauseNorm.includes(normalizeProse(p.raw))),
    modalityCues: facts.modalityCues.filter((c) => clauseNorm.includes(c.label)),
  };
}

function compareClause(clause, statuteText, facts, pushDiff) {
  const mod = clause.modality;
  const specMod = mod?.kind === "missing" ? null : (mod?.constructs?.length ? mod.constructs.join(" ") : mod?.construct ?? null);

  // 1) Modality equivalence (statute cue vs spec construction)
  if (facts.modalityCues.length === 0) {
    if (mod?.kind === "explicit") {
      pushDiff(clause.id, "EQUIV_MODALITY_UNGROUNDED", {
        question: `法条文本未出现情态词，规格却声明 modality ${mod.construct}；请裁定该情态解释是否与法条等价（或修正/上报）。`,
        statute: { quote: statuteText, cue: null, candidates: [] },
        spec: { field: "modality", value: mod.construct, span: mod.span },
      });
    } else if (mod?.kind === "ambiguous") {
      pushDiff(clause.id, "EQUIV_MODALITY_MISMATCH", {
        question: `法条文本未出现情态词，规格的 modality 仍是歧义候选（${specMod}）；请裁定并收敛到单一构造。`,
        statute: { quote: statuteText, cue: null, candidates: [] },
        spec: { field: "modality", value: specMod, span: mod.span },
      });
    }
  } else {
    const allCandidates = [...new Set(facts.modalityCues.flatMap((c) => c.candidates))];
    const cueLabels = facts.modalityCues.map((c) => c.label).join("、");
    const hasAmbiguousCue = facts.modalityCues.some((c) => c.candidates.length > 1);
    if (hasAmbiguousCue) {
      const chosen = mod?.kind === "explicit" ? mod.construct : null;
      if (chosen && allCandidates.includes(chosen)) {
        pushDiff(clause.id, "EQUIV_MODALITY_DISAMBIGUATED", {
          question: `法条用「${cueLabels}」可读作 ${allCandidates.join(" / ")}，规格选定 ${chosen}；请裁定该消歧是否等价。`,
          statute: { quote: cueLabels, cue: cueLabels, candidates: allCandidates },
          spec: { field: "modality", value: chosen, span: mod.span },
        });
      } else {
        pushDiff(clause.id, "EQUIV_MODALITY_MISMATCH", {
          question: `法条情态词「${cueLabels}」可读作 ${allCandidates.join(" / ")}，规格声明 ${specMod ?? "missing"}；请裁定并修正。`,
          statute: { quote: cueLabels, cue: cueLabels, candidates: allCandidates },
          spec: { field: "modality", value: specMod, span: mod?.span ?? clause.span },
        });
      }
    } else if (mod?.kind !== "explicit" || !allCandidates.includes(mod.construct)) {
      pushDiff(clause.id, "EQUIV_MODALITY_MISMATCH", {
        question: `法条情态词「${cueLabels}」要求 ${allCandidates.join("/")}，规格声明 ${specMod ?? "missing"}；请裁定并修正。`,
        statute: { quote: cueLabels, cue: cueLabels, candidates: allCandidates },
        spec: { field: "modality", value: specMod, span: mod?.span ?? clause.span },
      });
    }
  }

  // 2) Boundary / threshold / range equivalence
  const boundMode = clause.bound?.mode ?? "unspecified";
  if (facts.intervals.length === 0) {
    if (clause.threshold || clause.range) {
      const value = clause.range
        ? { low: clause.range.low, high: clause.range.high }
        : clause.threshold.value;
      pushDiff(clause.id, "EQUIV_THRESHOLD_UNGROUNDED", {
        question: `规格包含 ${clause.range ? `range ${clause.range.low} ${clause.range.high}` : `threshold ${clause.threshold.value}`} 构造，但法条文本没有可对应的数值区间；请裁定该构造是否忠实。`,
        statute: { quote: statuteText, interval: null },
        spec: {
          field: clause.range ? "range" : "threshold",
          value,
          span: clause.range?.span ?? clause.threshold?.span ?? clause.span,
        },
      });
    }
  } else {
    for (const iv of facts.intervals) {
      if (clause.range) {
        if (clause.range.low !== iv.low || clause.range.high !== iv.high) {
          pushDiff(clause.id, "EQUIV_RANGE_MISMATCH", {
            question: `法条区间 ${iv.raw} 是 [${iv.low}, ${iv.high}]，规格声明 range ${clause.range.low} ${clause.range.high}；请裁定是否等价或修正。`,
            statute: { quote: iv.raw, interval: { low: iv.low, high: iv.high } },
            spec: { field: "range", value: { low: clause.range.low, high: clause.range.high }, span: clause.range.span },
          });
        } else if (boundMode !== iv.expectedBound) {
          pushDiff(clause.id, "EQUIV_BOUND_MISMATCH", {
            question: `法条用「${iv.lowCue}」描述下界 ${iv.low}（对应 ${iv.expectedBound}），规格声明 bound ${boundMode}；请裁定是否等价，或修正规格。`,
            statute: { quote: iv.raw, cue: iv.lowCue, expected: iv.expectedBound, interval: { low: iv.low, high: iv.high } },
            spec: { field: "bound", value: boundMode, span: clause.bound?.span ?? clause.span },
          });
        }
        continue;
      }
      if (clause.threshold) {
        if (clause.threshold.value !== iv.low) {
          pushDiff(clause.id, "EQUIV_THRESHOLD_MISMATCH", {
            question: `法条下界是 ${iv.low}，规格 threshold 是 ${clause.threshold.value}；请裁定并修正。`,
            statute: { quote: iv.raw, interval: { low: iv.low, high: iv.high } },
            spec: { field: "threshold", value: clause.threshold.value, span: clause.threshold.span },
          });
        }
        if (boundMode !== iv.expectedBound) {
          pushDiff(clause.id, "EQUIV_BOUND_MISMATCH", {
            question: `法条用「${iv.lowCue}」描述下界 ${iv.low}（对应 ${iv.expectedBound}），规格声明 bound ${boundMode}；请裁定是否等价，或修正规格。`,
            statute: { quote: iv.raw, cue: iv.lowCue, expected: iv.expectedBound, interval: { low: iv.low, high: iv.high } },
            spec: { field: "bound", value: boundMode, span: clause.bound?.span ?? clause.span },
          });
        }
        if (iv.high !== iv.low) {
          pushDiff(clause.id, "EQUIV_RANGE_INCOMPLETE", {
            question: `法条区间 ${iv.raw} 有上界 ${iv.high}，规格只用 threshold ${clause.threshold.value} 表达下界，缺上界构造；请裁定是否等价或补全。`,
            statute: { quote: iv.raw, interval: { low: iv.low, high: iv.high } },
            spec: { field: "threshold", value: clause.threshold.value, span: clause.threshold.span },
          });
        }
        continue;
      }
      pushDiff(clause.id, "EQUIV_THRESHOLD_MISSING", {
        question: `法条区间 ${iv.raw} 在规格中没有 threshold/range 构造承载；请裁定并补全。`,
        statute: { quote: iv.raw, interval: { low: iv.low, high: iv.high } },
        spec: { field: null, value: null, span: clause.span },
      });
    }
  }

  // 3) Percentages / explicit rates have no structured spec construct yet
  for (const pct of facts.percentages) {
    pushDiff(clause.id, "EQUIV_VALUE_UNENCODED", {
      question: `法条写明「${pct.raw}」，规格没有对应的结构化构造（仅有文本/阈值字段，无法机器求值该比例）；请裁定是否等价或修正。`,
      statute: { quote: pct.raw, value: pct.value, unit: pct.unit },
      spec: { field: null, value: null, span: clause.span },
    });
  }
}

/**
 * Judge an equivalence report.
 * - EMPTY report (0 differences) is RED: an equivalence review with nothing to
 *   adjudicate has no criterion and must never pass vacuously.
 * - Pending differences keep it not-green until every difference is decided.
 */
export function judgeEquivalenceReport(report) {
  if (!report || typeof report !== "object" || !Array.isArray(report.differences)) {
    return { ok: false, verdict: "red", code: "EQUIVALENCE_REPORT_INVALID", message: "等价性评审报告格式非法" };
  }
  if (report.differences.length === 0) {
    return {
      ok: false,
      verdict: "red",
      code: "EQUIVALENCE_REPORT_EMPTY",
      message: "空报告判红：等价性评审没有产生任何需裁定的差异（没有会红的判据）",
      total: 0,
      decided: 0,
      pending: [],
    };
  }
  if (Array.isArray(report.specDiagnostics) && report.specDiagnostics.length > 0) {
    return {
      ok: false,
      verdict: "red",
      code: "SPEC_HAS_DIAGNOSTICS",
      message: `规格本身有 ${report.specDiagnostics.length} 条内核诊断，先修规格再谈等价性`,
      total: report.differences.length,
      decided: 0,
      pending: report.differences.map((d) => d.id),
    };
  }
  const adjudications = Array.isArray(report.adjudications) ? report.adjudications : [];
  const diffIds = new Set(report.differences.map((d) => d.id));
  const byId = new Map();
  for (const adj of adjudications) {
    if (!adj || !diffIds.has(adj.differenceId)) {
      return { ok: false, verdict: "red", code: "ADJUDICATION_UNKNOWN_DIFFERENCE", message: `裁定记录指向不存在的差异：${adj?.differenceId ?? "(missing)"}` };
    }
    if (!ADJUDICATION_DECISIONS.includes(adj.decision)) {
      return { ok: false, verdict: "red", code: "ADJUDICATION_INVALID", message: `差异 ${adj.differenceId} 的裁定决定非法：${adj.decision}` };
    }
    if (typeof adj.adjudicator !== "string" || !adj.adjudicator.trim()) {
      return { ok: false, verdict: "red", code: "ADJUDICATION_INVALID", message: `差异 ${adj.differenceId} 缺少裁定者` };
    }
    byId.set(adj.differenceId, adj);
  }
  const pending = report.differences.filter((d) => !byId.has(d.id)).map((d) => d.id);
  if (pending.length > 0) {
    return {
      ok: false,
      verdict: "needs_adjudication",
      code: "ADJUDICATION_PENDING",
      message: `尚有 ${pending.length} 条差异未裁定`,
      total: report.differences.length,
      decided: report.differences.length - pending.length,
      pending,
    };
  }
  const counts = { equivalent: 0, amend: 0, escalate: 0 };
  for (const adj of adjudications) counts[adj.decision] += 1;
  return {
    ok: true,
    verdict: "adjudicated",
    code: null,
    message: "全部差异已有裁定记录",
    total: report.differences.length,
    decided: report.differences.length,
    pending: [],
    counts,
  };
}

function judged(report) {
  const judgment = judgeEquivalenceReport(report);
  return { ...report, ok: judgment.ok, verdict: judgment.verdict, code: judgment.code ?? null, judgment };
}

/**
 * Equivalence review: real statute excerpt + corresponding dialect spec.
 * Returns a report whose differences[] each require human adjudication.
 */
export function reviewEquivalence({ statuteText, specText, dialect = null } = {}) {
  if (typeof statuteText !== "string") throw new Error("statuteText must be a string");
  if (typeof specText !== "string") throw new Error("specText must be a string");
  const ast = parse(specText, { dialect });
  const specDiagnostics = diagnose(specText, { dialect });
  const facts = extractStatuteFacts(statuteText);
  const statuteNorm = normalizeProse(statuteText);
  const { matched } = pairClauses(ast, statuteNorm);
  const rawDifferences = [];
  const pushDiff = (clauseId, code, fields) => {
    rawDifferences.push({ clauseId, code, ...fields });
  };
  if (matched.length === 0) {
    for (const clause of ast.clauses) {
      pushDiff(clause.id, "EQUIV_CLAUSE_UNMATCHED", {
        question: `法条文本与规格子句 ${clause.id} 无法配对（规格 text 与法条原文不一致）；请裁定该子句是否忠实。`,
        statute: { quote: statuteText, clauseText: clause.text?.value ?? null },
        spec: { field: "text", value: clause.text?.value ?? null, span: clause.text?.span ?? clause.span },
      });
    }
  } else {
    for (const clause of matched) {
      compareClause(clause, statuteText, factsForClause(facts, clause, matched.length), pushDiff);
    }
  }
  const seen = new Map();
  const differences = rawDifferences.map((d) => {
    const baseId = `${d.clauseId}:${d.code}`;
    const n = (seen.get(baseId) ?? 0) + 1;
    seen.set(baseId, n);
    return {
      id: n === 1 ? baseId : `${baseId}:${n}`,
      clauseId: d.clauseId,
      code: d.code,
      requiresAdjudication: true,
      adjudicated: false,
      adjudication: null,
      question: d.question,
      statute: d.statute,
      spec: d.spec,
    };
  });
  const report = {
    schema: EQUIVALENCE_REPORT_SCHEMA,
    statute: { text: statuteText },
    spec: { text: specText, clauseIds: ast.clauses.map((c) => c.id) },
    specDiagnostics,
    differences,
    adjudications: [],
  };
  return judged(report);
}

function normalizeAdjudicationDecisions(report, decisions, { adjudicator = null, decidedAt = null } = {}) {
  const diffById = new Map(report.differences.map((d) => [d.id, d]));
  const existing = new Set((report.adjudications ?? []).map((a) => a.differenceId));
  const list = [];
  if (Array.isArray(decisions)) {
    for (const entry of decisions) {
      if (!entry || typeof entry !== "object") throw new Error("adjudication decision entry must be an object");
      list.push({
        differenceId: entry.differenceId ?? entry.id,
        decision: entry.decision,
        reason: entry.reason,
        adjudicator: entry.adjudicator ?? entry.by ?? adjudicator,
        decidedAt: entry.decidedAt ?? decidedAt,
      });
    }
  } else if (decisions && typeof decisions === "object") {
    for (const [differenceId, value] of Object.entries(decisions)) {
      const v = typeof value === "string" ? { decision: value } : (value ?? {});
      list.push({
        differenceId,
        decision: v.decision,
        reason: v.reason,
        adjudicator: v.adjudicator ?? v.by ?? adjudicator,
        decidedAt: v.decidedAt ?? decidedAt,
      });
    }
  } else {
    throw new Error("decisions must be an array or a map");
  }
  const seen = new Set();
  return list.map((d) => {
    const diff = diffById.get(d.differenceId);
    if (!diff) throw new Error(`unknown difference id: ${d.differenceId}`);
    if (existing.has(d.differenceId)) throw new Error(`difference ${d.differenceId} is already adjudicated`);
    if (seen.has(d.differenceId)) throw new Error(`duplicate adjudication for difference ${d.differenceId}`);
    seen.add(d.differenceId);
    if (!ADJUDICATION_DECISIONS.includes(d.decision)) {
      throw new Error(`invalid adjudication decision "${d.decision}" for ${d.differenceId}; expected ${ADJUDICATION_DECISIONS.join("|")}`);
    }
    if (typeof d.adjudicator !== "string" || !d.adjudicator.trim()) throw new Error(`adjudicator is required for ${d.differenceId}`);
    if (typeof d.reason !== "string" || !d.reason.trim()) throw new Error(`reason is required for ${d.differenceId}`);
    return {
      differenceId: d.differenceId,
      clauseId: diff.clauseId,
      code: diff.code,
      decision: d.decision,
      adjudicator: d.adjudicator.trim(),
      reason: d.reason.trim(),
      decidedAt: d.decidedAt || new Date().toISOString(),
    };
  });
}

/**
 * Record human adjudications for differences in an equivalence report.
 * Decisions: equivalent | amend | escalate; every decision carries adjudicator + reason.
 */
export function adjudicateEquivalence(report, decisions, { adjudicator = null, decidedAt = null } = {}) {
  if (!report || typeof report !== "object" || !Array.isArray(report.differences)) {
    throw new Error("a valid equivalence report is required");
  }
  if (report.differences.length === 0) {
    throw new Error("cannot adjudicate an empty equivalence report (empty report is red)");
  }
  const records = normalizeAdjudicationDecisions(report, decisions, { adjudicator, decidedAt });
  const existing = Array.isArray(report.adjudications) ? report.adjudications : [];
  const all = [...existing, ...records];
  const byDiff = new Map(all.map((r) => [r.differenceId, r]));
  const differences = report.differences.map((d) => (byDiff.has(d.id)
    ? { ...d, adjudicated: true, adjudication: byDiff.get(d.id) }
    : { ...d, adjudicated: false, adjudication: null }));
  const next = {
    ...report,
    differences,
    adjudications: all,
  };
  return judged(next);
}

/** Build the persisted adjudication record (裁定留痕) for an equivalence report. */
export function buildAdjudicationRecord(report) {
  const judgment = judgeEquivalenceReport(report);
  const adjudications = Array.isArray(report?.adjudications) ? report.adjudications : [];
  const counts = { equivalent: 0, amend: 0, escalate: 0 };
  for (const a of adjudications) if (a.decision in counts) counts[a.decision] += 1;
  return {
    schema: ADJUDICATION_RECORD_SCHEMA,
    kind: "equivalence-review",
    reportSchema: report?.schema ?? null,
    ok: judgment.ok,
    verdict: judgment.verdict,
    statute: report?.statute ?? null,
    spec: report?.spec ?? null,
    differences: (report?.differences ?? []).map((d) => ({
      id: d.id,
      clauseId: d.clauseId,
      code: d.code,
      question: d.question,
      statute: d.statute,
      spec: d.spec,
    })),
    adjudications: adjudications.map((a) => ({ ...a })),
    summary: {
      total: (report?.differences ?? []).length,
      adjudicated: adjudications.length,
      byDecision: counts,
      adjudicators: [...new Set(adjudications.map((a) => a.adjudicator).filter(Boolean))],
    },
  };
}

export function writeAdjudicationRecord(file, report) {
  const record = buildAdjudicationRecord(report);
  const abs = path.resolve(file);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, JSON.stringify(record, null, 2) + "\n", "utf8");
  return record;
}

function parseCliArgs(argv) {
  const flags = {};
  const repeated = new Set(["dialect"]);
  const booleanFlags = new Set(["json"]);
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (typeof token !== "string") continue;
    if (!token.startsWith("--")) continue;
    const eq = token.indexOf("=");
    const name = eq >= 0 ? token.slice(2, eq) : token.slice(2);
    if (booleanFlags.has(name)) {
      flags[name] = eq >= 0 ? !["", "0", "false"].includes(token.slice(eq + 1)) : true;
      continue;
    }
    let value = "";
    if (eq >= 0) {
      value = token.slice(eq + 1);
    } else if (i + 1 < argv.length) {
      i += 1;
      value = argv[i];
    }
    if (repeated.has(name)) flags[name] = [...(Array.isArray(flags[name]) ? flags[name] : []), value];
    else flags[name] = value;
  }
  return flags;
}

function dialectFromFlags(ids) {
  const list = Array.isArray(ids) ? ids.filter(Boolean) : [];
  if (list.length === 0) return null;
  return { name: "cli", constructs: list.map((id) => ({ id, concepts: [id] })) };
}

function main(argv = process.argv.slice(2)) {
  const flags = parseCliArgs(argv);
  if (flags.statute && flags.spec) {
    const statuteText = fs.readFileSync(flags.statute, "utf8");
    const specText = fs.readFileSync(flags.spec, "utf8");
    const dialect = dialectFromFlags(flags.dialect);
    const report = reviewEquivalence({ statuteText, specText, dialect });
    if (flags.out) {
      fs.mkdirSync(path.dirname(path.resolve(flags.out)), { recursive: true });
      fs.writeFileSync(flags.out, JSON.stringify(report, null, 2) + "\n", "utf8");
    }
    if (flags.json) console.log(JSON.stringify(report, null, 2));
    else {
      console.log(`equivalence review: ${report.differences.length} difference(s) — ${report.verdict}${report.code ? ` (${report.code})` : ""}`);
      for (const d of report.differences) console.log(`- [${d.id}] ${d.code}: ${d.question}`);
    }
    return report.verdict === "red" ? 1 : 0;
  }
  if (flags.report && flags.decisions) {
    const report = JSON.parse(fs.readFileSync(flags.report, "utf8"));
    const decisions = JSON.parse(fs.readFileSync(flags.decisions, "utf8"));
    const decided = adjudicateEquivalence(report, decisions, {
      adjudicator: flags.adjudicator ?? null,
      decidedAt: flags["decided-at"] ?? null,
    });
    if (flags.out) writeAdjudicationRecord(flags.out, decided);
    if (flags.json) console.log(JSON.stringify(decided, null, 2));
    else {
      console.log(`equivalence adjudication: ${decided.verdict} (${decided.adjudications.length}/${decided.differences.length} differences decided)`);
      if (flags.out) console.log(`record written: ${flags.out}`);
    }
    return decided.ok ? 0 : 1;
  }
  console.error("usage: equivalence.mjs --statute <file> --spec <file.ainl> [--dialect <id>]... [--json] [--out report.json]\n       equivalence.mjs --report <report.json> --decisions <decisions.json> --adjudicator <name> [--out record.json] [--json]");
  return 2;
}

const self = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(self)) {
  process.exitCode = main();
}