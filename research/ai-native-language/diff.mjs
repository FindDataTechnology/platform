#!/usr/bin/env node
// AI-native language construction-level diff + human adjudication (research prototype).
//
// Humans and AI read/write the SAME `.ainl` spec text: the diff is computed over
// parsed constructions (clauses + fields: text/modality/bound/threshold/range/dialect),
// and per-construction accept/reject decisions are merged back into the same text
// format — there is no second machine-only format the human has to learn.
//
// Pure API:
//   diffSpec(beforeText, afterText, { dialect }) -> construction diff
//   applyDiffDecisions(beforeText, afterText, decisions, { dialect, adjudicator, decidedAt })
//     -> { text (same .ainl syntax), applied, rejected, pending, decisions, record }
//   formatDiff(diff), formatSpec(ast), canonicalFieldValue(clause, field)
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { parse } from "./parser.mjs";

export const DIFF_SCHEMA = "ai-native-construction-diff/1";
export const APPLY_SCHEMA = "ai-native-construction-diff-apply/1";
export const ADJUDICATION_RECORD_SCHEMA = "ai-native-adjudication-record/1";
export const DIFF_FIELDS = Object.freeze(["text", "modality", "bound", "threshold", "range", "dialect"]);
export const DIFF_DECISIONS = Object.freeze(["accept", "reject"]);

function sha256(text) {
  return createHash("sha256").update(String(text ?? ""), "utf8").digest("hex");
}

function escapeString(value) {
  return String(value)
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t");
}

function modalityConstructs(modality) {
  if (!modality || modality.kind === "missing") return [];
  if (Array.isArray(modality.constructs) && modality.constructs.length) return [...modality.constructs];
  return modality.construct ? [modality.construct] : [];
}

/** Canonical, comparable value of one construction field on a parsed clause. */
export function canonicalFieldValue(clause, field) {
  if (!clause) return null;
  switch (field) {
    case "text":
      return clause.text ? clause.text.value : null;
    case "modality": {
      const constructs = modalityConstructs(clause.modality);
      return constructs.length ? constructs.join(" ") : "missing";
    }
    case "bound":
      return clause.bound?.mode ?? "unspecified";
    case "threshold":
      return clause.threshold ? String(clause.threshold.value) : null;
    case "range":
      return clause.range ? `${clause.range.low}..${clause.range.high}` : null;
    case "dialect":
      return clause.dialect?.constructId ?? null;
    default:
      throw new Error(`unknown construction field: ${field}`);
  }
}

function fieldSpan(clause, field) {
  if (!clause) return null;
  switch (field) {
    case "text": return clause.text?.span ?? null;
    case "modality": return clause.modality?.span ?? null;
    case "bound": return clause.bound?.span ?? null;
    case "threshold": return clause.threshold?.span ?? null;
    case "range": return clause.range?.span ?? null;
    case "dialect": return clause.dialect?.span ?? null;
    default: return null;
  }
}

function shortValue(field, value) {
  if (value === null || value === undefined) return "∅";
  if (field === "text") return JSON.stringify(value);
  return String(value);
}

function clauseView(clause) {
  return {
    id: clause.id,
    text: clause.text ? clause.text.value : null,
    modality: canonicalFieldValue(clause, "modality"),
    bound: clause.bound?.mode ?? "unspecified",
    threshold: clause.threshold ? clause.threshold.value : null,
    range: clause.range ? { low: clause.range.low, high: clause.range.high } : null,
    dialect: clause.dialect ? clause.dialect.constructId : null,
  };
}

function describeClauseView(view) {
  const parts = [];
  if (view.text !== null) parts.push(`text ${JSON.stringify(view.text)}`);
  if (view.modality !== "missing") parts.push(`modality ${view.modality}`);
  parts.push(`bound ${view.bound}`);
  if (view.threshold !== null) parts.push(`threshold ${view.threshold}`);
  if (view.range !== null) parts.push(`range ${view.range.low} ${view.range.high}`);
  if (view.dialect !== null) parts.push(`dialect ${view.dialect}`);
  return parts.join(", ");
}

function diffAsts(beforeAst, afterAst) {
  const beforeById = new Map(beforeAst.clauses.map((c) => [c.id, c]));
  const afterById = new Map(afterAst.clauses.map((c) => [c.id, c]));
  const orderedIds = [...beforeAst.clauses.map((c) => c.id)];
  for (const clause of afterAst.clauses) if (!beforeById.has(clause.id)) orderedIds.push(clause.id);

  const changes = [];
  const byClause = {};
  for (const clauseId of orderedIds) {
    const before = beforeById.get(clauseId) ?? null;
    const after = afterById.get(clauseId) ?? null;
    const push = (item) => {
      changes.push(item);
      byClause[clauseId] = (byClause[clauseId] ?? 0) + 1;
    };
    if (!before && after) {
      const view = clauseView(after);
      push({
        id: `clause:${clauseId}`,
        clauseId,
        kind: "clause",
        field: null,
        action: "add",
        before: null,
        after: view,
        line: after.span.line,
        summary: `+ clause ${clauseId} (${describeClauseView(view)})`,
      });
      continue;
    }
    if (before && !after) {
      const view = clauseView(before);
      push({
        id: `clause:${clauseId}`,
        clauseId,
        kind: "clause",
        field: null,
        action: "remove",
        before: view,
        after: null,
        line: before.span.line,
        summary: `- clause ${clauseId} (${describeClauseView(view)})`,
      });
      continue;
    }
    for (const field of DIFF_FIELDS) {
      const beforeValue = canonicalFieldValue(before, field);
      const afterValue = canonicalFieldValue(after, field);
      if (beforeValue === afterValue) continue;
      const span = fieldSpan(after, field) ?? fieldSpan(before, field) ?? after.span;
      push({
        id: `clause:${clauseId}#${field}`,
        clauseId,
        kind: "field",
        field,
        action: "change",
        before: beforeValue,
        after: afterValue,
        line: span?.line ?? after.span.line,
        summary: `${clauseId} · ${field}: ${shortValue(field, beforeValue)} → ${shortValue(field, afterValue)}`,
      });
    }
  }

  const summary = {
    total: changes.length,
    clausesAdded: changes.filter((c) => c.kind === "clause" && c.action === "add").length,
    clausesRemoved: changes.filter((c) => c.kind === "clause" && c.action === "remove").length,
    fieldsChanged: changes.filter((c) => c.kind === "field").length,
    byClause,
  };
  return { schema: DIFF_SCHEMA, changes, summary };
}

/**
 * Construction-level diff of two revisions of the same `.ainl` spec text.
 * Clause identity is `clause <id>`; inside a shared clause each field construction
 * (text/modality/bound/threshold/range/dialect) is its own diff item.
 */
export function diffSpec(beforeText, afterText, { dialect = null } = {}) {
  const beforeAst = parse(beforeText, { dialect });
  const afterAst = parse(afterText, { dialect });
  return diffAsts(beforeAst, afterAst);
}

/** Human-readable rendering of the construction diff (same text a human reviews). */
export function formatDiff(diff) {
  const changes = diff?.changes ?? [];
  if (changes.length === 0) return "construction diff: no changes\n";
  const lines = [`construction diff: ${changes.length} construction change(s)`];
  for (const item of changes) {
    lines.push(`- [${item.id}] ${item.summary}${item.line ? ` (line ${item.line})` : ""}`);
  }
  return lines.join("\n") + "\n";
}

/** Serialize a parsed AST back into the same `.ainl` spec text (human & AI share it). */
export function formatSpec(ast) {
  const clauses = Array.isArray(ast?.clauses) ? ast.clauses : [];
  const lines = [];
  for (const clause of clauses) {
    lines.push(`clause ${clause.id}`);
    if (clause.text) lines.push(`  text "${escapeString(clause.text.value)}"`);
    const constructs = modalityConstructs(clause.modality);
    if (constructs.length) lines.push(`  modality ${constructs.join(" ")}`);
    const bound = clause.bound;
    if (bound && (bound.declared || (bound.mode && bound.mode !== "unspecified"))) {
      lines.push(`  bound ${bound.mode}`);
    }
    if (clause.threshold) lines.push(`  threshold ${clause.threshold.value}`);
    if (clause.range) lines.push(`  range ${clause.range.low} ${clause.range.high}`);
    if (clause.dialect) lines.push(`  dialect ${clause.dialect.constructId}`);
    lines.push("end");
  }
  return lines.length ? `${lines.join("\n")}\n` : "";
}

function applyField(target, source, field) {
  switch (field) {
    case "text":
      target.text = source.text ? { ...source.text } : null;
      break;
    case "modality":
      target.modality = source.modality ? structuredClone(source.modality) : null;
      break;
    case "bound":
      target.bound = source.bound ? { ...source.bound } : { mode: "unspecified", declared: false };
      break;
    case "threshold":
      target.threshold = source.threshold ? { ...source.threshold } : null;
      break;
    case "range":
      target.range = source.range ? { ...source.range } : null;
      break;
    case "dialect":
      target.dialect = source.dialect ? { ...source.dialect } : null;
      break;
    default:
      throw new Error(`unknown construction field: ${field}`);
  }
}

function normalizeDiffDecisions(diff, decisions, { adjudicator = null, decidedAt = null } = {}) {
  const itemById = new Map(diff.changes.map((item) => [item.id, item]));
  const list = [];
  if (Array.isArray(decisions)) {
    for (const entry of decisions) {
      if (!entry || typeof entry !== "object") throw new Error("diff decision entry must be an object");
      list.push({
        id: entry.id ?? entry.itemId,
        decision: entry.decision,
        by: entry.by ?? entry.adjudicator ?? adjudicator,
        reason: entry.reason,
        decidedAt: entry.decidedAt ?? decidedAt,
      });
    }
  } else if (decisions && typeof decisions === "object") {
    for (const [id, value] of Object.entries(decisions)) {
      const v = typeof value === "string" ? { decision: value } : (value ?? {});
      list.push({
        id,
        decision: v.decision,
        by: v.by ?? v.adjudicator ?? adjudicator,
        reason: v.reason,
        decidedAt: v.decidedAt ?? decidedAt,
      });
    }
  } else {
    throw new Error("decisions must be an array or a map");
  }
  const seen = new Set();
  return list.map((d) => {
    const item = itemById.get(d.id);
    if (!item) throw new Error(`unknown diff item id: ${d.id}`);
    if (seen.has(d.id)) throw new Error(`duplicate decision for diff item: ${d.id}`);
    seen.add(d.id);
    if (!DIFF_DECISIONS.includes(d.decision)) {
      throw new Error(`invalid diff decision "${d.decision}" for ${d.id}; expected accept|reject`);
    }
    if (typeof d.by !== "string" || !d.by.trim()) throw new Error(`adjudicator is required for diff item ${d.id}`);
    if (typeof d.reason !== "string" || !d.reason.trim()) throw new Error(`reason is required for diff item ${d.id}`);
    return {
      itemId: d.id,
      clauseId: item.clauseId,
      kind: item.kind,
      field: item.field,
      action: item.action,
      before: item.before,
      after: item.after,
      decision: d.decision,
      adjudicator: d.by.trim(),
      reason: d.reason.trim(),
      decidedAt: d.decidedAt || new Date().toISOString(),
    };
  });
}

/**
 * Apply human per-construction decisions to the AI-proposed revision.
 * Undecided items stay pending and keep the base construction (never silently accepted).
 * The merged result is serialized back to the same `.ainl` text grammar.
 */
export function applyDiffDecisions(beforeText, afterText, decisions, { dialect = null, adjudicator = null, decidedAt = null } = {}) {
  const beforeAst = parse(beforeText, { dialect });
  const afterAst = parse(afterText, { dialect });
  const diff = diffAsts(beforeAst, afterAst);
  const records = normalizeDiffDecisions(diff, decisions, { adjudicator, decidedAt });
  const decisionById = new Map(records.map((r) => [r.itemId, r.decision]));
  const changeById = new Map(diff.changes.map((item) => [item.id, item]));
  const beforeById = new Map(beforeAst.clauses.map((c) => [c.id, c]));
  const afterById = new Map(afterAst.clauses.map((c) => [c.id, c]));

  const mergedClauses = [];
  for (const clause of beforeAst.clauses) {
    const removeItem = changeById.get(`clause:${clause.id}`);
    if (removeItem && removeItem.action === "remove" && decisionById.get(removeItem.id) === "accept") {
      continue; // human accepted clause removal
    }
    const proposed = afterById.get(clause.id);
    if (!proposed) {
      mergedClauses.push(structuredClone(clause));
      continue;
    }
    const merged = structuredClone(clause);
    for (const field of DIFF_FIELDS) {
      const itemId = `clause:${clause.id}#${field}`;
      if (!changeById.has(itemId)) continue;
      if (decisionById.get(itemId) === "accept") applyField(merged, proposed, field);
    }
    mergedClauses.push(merged);
  }
  for (const clause of afterAst.clauses) {
    if (beforeById.has(clause.id)) continue;
    const addItem = changeById.get(`clause:${clause.id}`);
    if (addItem && addItem.action === "add" && decisionById.get(addItem.id) === "accept") {
      mergedClauses.push(structuredClone(clause));
    }
  }

  const text = formatSpec({ clauses: mergedClauses });
  const decidedIds = new Set(records.map((r) => r.itemId));
  const applied = diff.changes.filter((c) => decisionById.get(c.id) === "accept").map((c) => c.id);
  const rejected = diff.changes.filter((c) => decisionById.get(c.id) === "reject").map((c) => c.id);
  const pending = diff.changes.filter((c) => !decidedIds.has(c.id)).map((c) => c.id);
  const record = {
    schema: ADJUDICATION_RECORD_SCHEMA,
    kind: "construction-diff",
    generatedAt: decidedAt || new Date().toISOString(),
    baseFingerprint: sha256(beforeText),
    proposedFingerprint: sha256(afterText),
    changes: diff.changes.map((c) => ({ ...c })),
    adjudications: records.map((r) => ({ ...r })),
    applied,
    rejected,
    pending,
    summary: {
      total: diff.changes.length,
      applied: applied.length,
      rejected: rejected.length,
      pending: pending.length,
    },
  };
  return {
    schema: APPLY_SCHEMA,
    text,
    applied,
    rejected,
    pending,
    decisions: records,
    record,
  };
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
  if (!flags.base || !flags.proposed) {
    console.error("usage: diff.mjs --base <file.ainl> --proposed <file.ainl> [--dialect <id>]... [--json]\n       diff.mjs --base <file> --proposed <file> --decisions <file.json> --adjudicator <name> [--out <merged.ainl>] [--record <record.json>]");
    return 2;
  }
  const dialect = dialectFromFlags(flags.dialect);
  const beforeText = fs.readFileSync(flags.base, "utf8");
  const afterText = fs.readFileSync(flags.proposed, "utf8");
  if (!flags.decisions) {
    const diff = diffSpec(beforeText, afterText, { dialect });
    if (flags.json) console.log(JSON.stringify(diff, null, 2));
    else process.stdout.write(formatDiff(diff));
    return 0;
  }
  const decisions = JSON.parse(fs.readFileSync(flags.decisions, "utf8"));
  const result = applyDiffDecisions(beforeText, afterText, decisions, {
    dialect,
    adjudicator: flags.adjudicator ?? null,
    decidedAt: flags["decided-at"] ?? null,
  });
  if (flags.out) fs.writeFileSync(flags.out, result.text, "utf8");
  if (flags.record) fs.writeFileSync(flags.record, JSON.stringify(result.record, null, 2) + "\n", "utf8");
  if (flags.json) console.log(JSON.stringify(result, null, 2));
  else {
    console.log(`applied: ${result.applied.length}, rejected: ${result.rejected.length}, pending: ${result.pending.length}`);
    if (result.pending.length) console.log(`pending: ${result.pending.join(", ")}`);
  }
  return result.pending.length === 0 ? 0 : 1;
}

const self = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(self)) {
  process.exitCode = main();
}