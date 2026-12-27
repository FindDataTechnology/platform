#!/usr/bin/env node
// AI-native language — legal dialect (research prototype).
//
// 法律方言层：不修改内核 parser.mjs / diagnose.mjs / kernel-spec.md。
// 语法仍是同一份行式 `.ainl` 文本（`clause <id>` … `end`、`#` 注释、双引号字符串），
// 方言子句独有的字段由本层解释：
//   legal.tax_bracket       lower/upper（显式 inclusive|exclusive）、rate、quick_deduction
//   legal.sentencing_tier   lower/upper（显式 inclusive|exclusive）、tier、article、sentence
// 方言构造经 diagnose.mjs 的扩展点 createDialectExtension 声明（内核规范文本零改动）。
//
// 边界口径必须在每个 lower / upper 后显式写 inclusive 或 exclusive——省略即 ParseError，
// 绝不按「以上/以下/超过/不满」字面默认解释。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createDialectExtension } from "./diagnose.mjs";
import { ParseError } from "./parser.mjs";

export const LEGAL_DIALECT_SCHEMA = "ai-native-legal-dialect/1";
export const TAX_BRACKET_CONSTRUCT = "legal.tax_bracket";
export const SENTENCING_TIER_CONSTRUCT = "legal.sentencing_tier";
export const LEGAL_CONSTRUCT_IDS = Object.freeze([TAX_BRACKET_CONSTRUCT, SENTENCING_TIER_CONSTRUCT]);
export const BOUNDARY_MODES = Object.freeze(["inclusive", "exclusive"]);

const CLAUSE_ID_RE = /^[A-Za-z0-9_.-]+$/;
const FIELD_KEY_RE = /^[A-Za-z][A-Za-z0-9_]*$/;
const NUMBER_RE = /^\d+(?:\.\d+)?$/;
const RATE_RE = /^(\d+(?:\.\d+)?)%$/;

const ALLOWED_FIELDS = Object.freeze({
  [TAX_BRACKET_CONSTRUCT]: new Set(["dialect", "text", "lower", "upper", "rate", "quick_deduction"]),
  [SENTENCING_TIER_CONSTRUCT]: new Set(["dialect", "text", "lower", "upper", "tier", "article", "sentence"]),
});

/** A semantically invalid legal spec (boundary topology / rate range / required field). */
export class LegalSpecError extends Error {
  constructor(message, diagnostics = []) {
    super(message);
    this.name = "LegalSpecError";
    this.diagnostics = diagnostics;
  }
}

/** Declare the legal dialect via the kernel extension seam (kernel spec text never changes). */
export function legalDialectExtension() {
  return createDialectExtension({
    name: "legal",
    constructs: [
      { id: TAX_BRACKET_CONSTRUCT, concepts: ["税率档", "速算扣除数"] },
      {
        id: SENTENCING_TIER_CONSTRUCT,
        concepts: ["量刑档位", "sentencing_tier", "数额较大", "数额巨大", "数额特别巨大"],
      },
    ],
  });
}

function stripComment(raw, lineNo) {
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "#") return raw.slice(0, i);
  }
  if (inString) {
    throw new ParseError("unterminated string literal", {
      line: lineNo,
      column: raw.indexOf('"') + 1,
      code: "UNTERMINATED_STRING",
    });
  }
  return raw;
}

function parseQuoted(rawValue, { line, column, field }) {
  const trimmed = rawValue.trim();
  if (!trimmed.startsWith('"')) throw new ParseError(`${field} expects a double-quoted string`, { line, column });
  let out = "";
  let escaped = false;
  let closed = false;
  let i = 1;
  for (; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (escaped) {
      if (ch === "n") out += "\n";
      else if (ch === "t") out += "\t";
      else out += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      closed = true;
      break;
    }
    out += ch;
  }
  if (!closed) {
    throw new ParseError(`${field} has an unterminated string`, { line, column, code: "UNTERMINATED_STRING" });
  }
  const rest = trimmed.slice(i + 1).trim();
  if (rest) throw new ParseError(`${field} has unexpected trailing content: ${rest}`, { line, column });
  return out;
}

function lineInfo(raw, lineNo) {
  const first = raw.search(/\S/);
  return { line: lineNo, column: first < 0 ? 1 : first + 1 };
}

function parseBound(valueRaw, { key, line, column }) {
  const parts = valueRaw.split(/\s+/).filter(Boolean);
  if (parts.length < 2) {
    throw new ParseError(`${key} requires "<amount> inclusive|exclusive" — boundary mode must be explicit`, {
      line,
      column,
      code: "BOUND_MODE_REQUIRED",
    });
  }
  if (parts.length > 2) {
    throw new ParseError(`${key} takes exactly "<amount> inclusive|exclusive"`, { line, column });
  }
  const [amount, mode] = parts;
  if (!NUMBER_RE.test(amount)) {
    throw new ParseError(`${key} amount must be a non-negative number: ${amount}`, { line, column, code: "INVALID_NUMBER" });
  }
  if (!BOUNDARY_MODES.includes(mode)) {
    throw new ParseError(`${key} mode must be inclusive or exclusive, got: ${mode}`, { line, column, code: "UNKNOWN_BOUND_MODE" });
  }
  return { value: Number(amount), mode };
}

/**
 * Parse legal dialect spec text into an AST. Syntax errors throw ParseError with
 * line/column; semantic validity (contiguous boundaries etc.) is validateLegalSpec.
 */
export function parseLegalSpec(text) {
  if (typeof text !== "string") throw new ParseError("input must be a string", { line: 1, column: 1 });
  const rawLines = text.split(/\r?\n/);
  const clauses = [];
  const seenIds = new Set();
  let source = null;
  let cur = null;

  const closeClause = () => {
    const c = cur;
    cur = null;
    if (!c.dialect) {
      throw new ParseError(`clause ${c.id} is missing a dialect construct`, { line: c.span.line, column: c.span.column, code: "MISSING_DIALECT" });
    }
    if (!c.text) {
      throw new ParseError(`clause ${c.id} is missing text`, { line: c.span.line, column: c.span.column, code: "MISSING_TEXT" });
    }
    if (!c.lower && !c.upper) {
      throw new ParseError(`clause ${c.id} must declare lower and/or upper with an explicit boundary mode`, {
        line: c.span.line,
        column: c.span.column,
        code: "BOUND_REQUIRED",
      });
    }
    const allowed = ALLOWED_FIELDS[c.dialect];
    for (const field of c.seen) {
      if (!allowed.has(field)) {
        throw new ParseError(`field "${field}" is not allowed for ${c.dialect} in clause ${c.id}`, { line: c.fieldLines[field].line, column: c.fieldLines[field].column, code: "DISALLOWED_FIELD" });
      }
    }
    if (c.dialect === TAX_BRACKET_CONSTRUCT) {
      if (c.ratePercent === undefined) throw new ParseError(`clause ${c.id} is missing rate`, { line: c.span.line, column: c.span.column, code: "MISSING_FIELD" });
      if (c.quickDeduction === undefined) throw new ParseError(`clause ${c.id} is missing quick_deduction`, { line: c.span.line, column: c.span.column, code: "MISSING_FIELD" });
      clauses.push({
        id: c.id,
        span: c.span,
        constructId: c.dialect,
        text: c.text,
        lower: c.lower ?? null,
        upper: c.upper ?? null,
        ratePercent: c.ratePercent,
        quickDeduction: c.quickDeduction,
      });
      return;
    }
    if (c.tier === undefined) throw new ParseError(`clause ${c.id} is missing tier`, { line: c.span.line, column: c.span.column, code: "MISSING_FIELD" });
    clauses.push({
      id: c.id,
      span: c.span,
      constructId: c.dialect,
      text: c.text,
      lower: c.lower ?? null,
      upper: c.upper ?? null,
      tier: c.tier,
      article: c.article ?? null,
      sentence: c.sentence ?? null,
    });
  };

  for (let idx = 0; idx < rawLines.length; idx += 1) {
    const lineNo = idx + 1;
    const noComment = stripComment(rawLines[idx], lineNo);
    const trimmed = noComment.trim();
    if (!trimmed) continue;
    const { line, column } = lineInfo(noComment, lineNo);

    if (!cur) {
      const clauseMatch = /^clause\s+(\S+)$/.exec(trimmed);
      if (clauseMatch) {
        const id = clauseMatch[1];
        if (!CLAUSE_ID_RE.test(id)) throw new ParseError(`invalid clause id: ${id}`, { line, column });
        if (seenIds.has(id)) throw new ParseError(`duplicate clause id: ${id}`, { line, column, code: "DUPLICATE_CLAUSE" });
        seenIds.add(id);
        cur = { id, span: { line, column }, seen: [], fieldLines: {} };
        continue;
      }
      const sourceMatch = /^source\s+(.*)$/.exec(trimmed);
      if (sourceMatch) {
        if (source !== null) throw new ParseError("duplicate source", { line, column, code: "DUPLICATE_SOURCE" });
        source = parseQuoted(sourceMatch[1], { line, column, field: "source" });
        continue;
      }
      throw new ParseError(`unexpected line outside clause: ${trimmed}`, { line, column });
    }

    if (trimmed === "end") {
      closeClause();
      continue;
    }
    if (trimmed.startsWith("clause ") || trimmed.startsWith("clause\t")) {
      throw new ParseError(`clause ${cur.id} is not closed before next clause`, { line, column, code: "UNCLOSED_CLAUSE" });
    }

    const keyMatch = /^([A-Za-z][A-Za-z0-9_]*)(?:\s+(.*))?$/.exec(trimmed);
    if (!keyMatch || !FIELD_KEY_RE.test(keyMatch[1])) {
      throw new ParseError(`malformed line inside clause ${cur.id}: ${trimmed}`, { line, column });
    }
    const key = keyMatch[1];
    const valueRaw = (keyMatch[2] ?? "").trim();
    if (cur.seen.includes(key)) throw new ParseError(`duplicate field ${key} in clause ${cur.id}`, { line, column, code: "DUPLICATE_FIELD" });
    cur.seen.push(key);
    cur.fieldLines[key] = { line, column };

    const requireValue = () => {
      if (!valueRaw) throw new ParseError(`${key} requires a value`, { line, column });
      return valueRaw;
    };

    if (key === "dialect") {
      const constructId = requireValue();
      if (!LEGAL_CONSTRUCT_IDS.includes(constructId)) {
        throw new ParseError(`unknown legal dialect construct: ${constructId}`, { line, column, code: "UNKNOWN_LEGAL_CONSTRUCT" });
      }
      cur.dialect = constructId;
      continue;
    }
    if (key === "text") {
      cur.text = parseQuoted(requireValue(), { line, column, field: "text" });
      continue;
    }
    if (key === "lower" || key === "upper") {
      cur[key] = parseBound(requireValue(), { key, line, column });
      continue;
    }
    if (key === "rate") {
      const m = RATE_RE.exec(requireValue());
      if (!m) throw new ParseError(`rate must be a percentage like 10%: ${valueRaw}`, { line, column, code: "INVALID_RATE" });
      cur.ratePercent = Number(m[1]);
      continue;
    }
    if (key === "quick_deduction") {
      const raw = requireValue();
      if (!NUMBER_RE.test(raw)) throw new ParseError(`quick_deduction must be a non-negative number: ${raw}`, { line, column, code: "INVALID_NUMBER" });
      cur.quickDeduction = Number(raw);
      continue;
    }
    if (key === "tier") {
      cur.tier = requireValue();
      continue;
    }
    if (key === "article") {
      cur.article = requireValue();
      continue;
    }
    if (key === "sentence") {
      cur.sentence = parseQuoted(requireValue(), { line, column, field: "sentence" });
      continue;
    }
    throw new ParseError(`unknown field "${key}" in clause ${cur.id}`, { line, column, code: "UNKNOWN_FIELD" });
  }

  if (cur) {
    let eofLine = 1;
    for (let k = rawLines.length - 1; k >= 0; k -= 1) {
      if (rawLines[k].trim()) {
        eofLine = k + 1;
        break;
      }
    }
    throw new ParseError(`clause ${cur.id} is not closed (missing end)`, { line: eofLine, column: 1, code: "UNCLOSED_CLAUSE" });
  }

  return {
    schema: LEGAL_DIALECT_SCHEMA,
    source,
    constructId: clauses.length ? clauses[0].constructId : null,
    clauses,
  };
}

/**
 * Semantic boundary checks: every clause has an explicit-mode bound; adjacent clauses
 * are contiguous (same value, opposite modes) with no gap and no overlap; rate ranges
 * are in (0, 100]; top of a progressive table is open-ended.
 */
export function validateLegalSpec(spec) {
  const diags = [];
  const push = (code, clauseId, message) => diags.push({ code, clauseId, message });
  const clauses = Array.isArray(spec?.clauses) ? spec.clauses : [];
  if (clauses.length === 0) {
    push("EMPTY_SPEC", null, "legal spec has no clauses");
    return diags;
  }
  const constructId = spec.constructId ?? clauses[0].constructId;
  if (clauses.some((c) => c.constructId !== constructId)) {
    push("MIXED_DIALECT_CONSTRUCTS", null, "all clauses of one legal spec must declare the same dialect construct");
  }
  if (!LEGAL_CONSTRUCT_IDS.includes(constructId)) {
    push("UNKNOWN_LEGAL_CONSTRUCT", null, `unknown legal dialect construct: ${constructId}`);
    return diags;
  }

  const tiers = new Set();
  for (const c of clauses) {
    if (c.lower && c.upper && !(c.lower.value < c.upper.value)) {
      push("BOUND_RANGE_ORDER", c.id, `clause ${c.id}: lower ${c.lower.value} must be < upper ${c.upper.value}`);
    }
    if (constructId === TAX_BRACKET_CONSTRUCT) {
      if (!(Number.isFinite(c.ratePercent) && c.ratePercent > 0 && c.ratePercent <= 100)) {
        push("RATE_OUT_OF_RANGE", c.id, `clause ${c.id}: rate ${c.ratePercent}% must be in (0, 100]`);
      }
      if (!(Number.isFinite(c.quickDeduction) && c.quickDeduction >= 0)) {
        push("QUICK_DEDUCTION_NEGATIVE", c.id, `clause ${c.id}: quick_deduction must be >= 0`);
      }
    } else {
      if (!c.tier || !String(c.tier).trim()) {
        push("TIER_MISSING", c.id, `clause ${c.id}: tier name is required`);
      } else if (tiers.has(c.tier)) {
        push("DUPLICATE_TIER", c.id, `clause ${c.id}: duplicate tier ${c.tier}`);
      } else {
        tiers.add(c.tier);
      }
    }
  }

  const first = clauses[0];
  const last = clauses[clauses.length - 1];
  if (constructId === TAX_BRACKET_CONSTRUCT) {
    if (last.upper) push("TAX_TABLE_CLOSED_TOP", last.id, `clause ${last.id}: top tax bracket must be open-ended (no upper)`);
  } else {
    if (!first.lower) push("SENTENCING_MISSING_LOWER", first.id, `clause ${first.id}: first sentencing tier must declare a lower threshold`);
    if (last.upper) push("SENTENCING_CLOSED_TOP", last.id, `clause ${last.id}: top sentencing tier must be open-ended (no upper)`);
  }

  for (let i = 0; i < clauses.length - 1; i += 1) {
    const a = clauses[i];
    const b = clauses[i + 1];
    if (!a.upper || !b.lower) {
      push("BOUNDARY_GAP", a.id, `clause ${a.id} → ${b.id}: adjacent clauses must share an explicit boundary (upper on the former, lower on the latter)`);
      continue;
    }
    if (b.lower.value < a.upper.value) {
      push("BOUNDARY_OVERLAP", a.id, `clause ${a.id} → ${b.id}: next lower ${b.lower.value} < previous upper ${a.upper.value}`);
    } else if (b.lower.value > a.upper.value) {
      push("BOUNDARY_GAP", a.id, `clause ${a.id} → ${b.id}: next lower ${b.lower.value} > previous upper ${a.upper.value}`);
    } else if (a.upper.mode === b.lower.mode) {
      if (a.upper.mode === "inclusive") {
        push("BOUNDARY_OVERLAP", a.id, `clause ${a.id} → ${b.id}: ${a.upper.value} is inclusive on both sides`);
      } else {
        push("BOUNDARY_GAP", a.id, `clause ${a.id} → ${b.id}: ${a.upper.value} is exclusive on both sides`);
      }
    }
  }
  return diags;
}

export function assertValidLegalSpec(spec) {
  const diagnostics = validateLegalSpec(spec);
  if (diagnostics.length) {
    const summary = diagnostics.map((d) => `${d.code}${d.clauseId ? `(${d.clauseId})` : ""}`).join(", ");
    throw new LegalSpecError(`invalid legal spec: ${summary}`, diagnostics);
  }
  return spec;
}

/** Convert yuan to integer cents (avoids float noise on boundary comparisons). */
export function toCents(value) {
  return Math.round(value * 100);
}

function withinBound(value, bound, { isUpper }) {
  if (!bound) return true;
  const a = toCents(value);
  const b = toCents(bound.value);
  if (isUpper) return bound.mode === "inclusive" ? a <= b : a < b;
  return bound.mode === "inclusive" ? a >= b : a > b;
}

/**
 * Evaluate the individual-income-tax bracket table for a taxable income amount.
 * tax = 应纳税所得额 × 适用税率 − 速算扣除数, rounded to cents (half up).
 */
export function evaluateTax(spec, amount) {
  assertValidLegalSpec(spec);
  if (spec.constructId !== TAX_BRACKET_CONSTRUCT) {
    throw new Error(`evaluateTax expects a ${TAX_BRACKET_CONSTRUCT} spec, got ${spec.constructId}`);
  }
  if (!Number.isFinite(amount) || amount < 0) throw new RangeError(`taxable income must be a non-negative finite number, got ${amount}`);
  const cents = toCents(amount);
  const idx = spec.clauses.findIndex((c) => withinBound(amount, c.lower, { isUpper: false }) && withinBound(amount, c.upper, { isUpper: true }));
  if (idx < 0) return { matched: false, amount, reason: "NO_BRACKET" };
  const clause = spec.clauses[idx];
  const taxCents = Math.round((cents * clause.ratePercent) / 100 - toCents(clause.quickDeduction));
  return {
    matched: true,
    amount,
    bracketId: clause.id,
    level: idx + 1,
    ratePercent: clause.ratePercent,
    quickDeduction: clause.quickDeduction,
    tax: taxCents / 100,
    taxCents,
  };
}

/**
 * Classify an amount into a sentencing tier (数额较大 / 数额巨大 / 数额特别巨大 …).
 * Amounts below the first tier's lower threshold match no tier (matched=false).
 */
export function classifySentencingTier(spec, amount) {
  assertValidLegalSpec(spec);
  if (spec.constructId !== SENTENCING_TIER_CONSTRUCT) {
    throw new Error(`classifySentencingTier expects a ${SENTENCING_TIER_CONSTRUCT} spec, got ${spec.constructId}`);
  }
  if (!Number.isFinite(amount) || amount < 0) throw new RangeError(`amount must be a non-negative finite number, got ${amount}`);
  const idx = spec.clauses.findIndex((c) => withinBound(amount, c.lower, { isUpper: false }) && withinBound(amount, c.upper, { isUpper: true }));
  if (idx < 0) {
    return { matched: false, amount, reason: "BELOW_MINIMUM", tierId: null, tier: null, article: null, sentence: null };
  }
  const clause = spec.clauses[idx];
  return {
    matched: true,
    amount,
    tierId: clause.id,
    tier: clause.tier,
    article: clause.article ?? null,
    sentence: clause.sentence ?? null,
  };
}

/** Return a cloned tax spec with one bracket's rate shifted by deltaPercentagePoints. */
export function withTaxRateShift(spec, clauseId, deltaPercentagePoints) {
  if (spec?.constructId !== TAX_BRACKET_CONSTRUCT) {
    throw new Error(`withTaxRateShift expects a ${TAX_BRACKET_CONSTRUCT} spec`);
  }
  if (!spec.clauses.some((c) => c.id === clauseId)) throw new Error(`unknown tax bracket clause: ${clauseId}`);
  if (!Number.isFinite(deltaPercentagePoints)) throw new TypeError("deltaPercentagePoints must be a finite number");
  const next = structuredClone(spec);
  const clause = next.clauses.find((c) => c.id === clauseId);
  clause.ratePercent = Math.round((clause.ratePercent + deltaPercentagePoints) * 1000) / 1000;
  return next;
}

function quote(value) {
  return `"${String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\t/g, "\\t")}"`;
}

function formatNumber(value) {
  return String(Number(value.toFixed(4)));
}

/** Serialize a legal spec back to the same `.ainl` text surface (round-trips through parseLegalSpec). */
export function formatLegalSpec(spec) {
  const lines = [];
  if (spec.source) lines.push(`source ${quote(spec.source)}`);
  for (const c of spec.clauses) {
    if (lines.length) lines.push("");
    lines.push(`clause ${c.id}`);
    lines.push(`  dialect ${c.constructId}`);
    lines.push(`  text ${quote(c.text)}`);
    if (c.constructId === SENTENCING_TIER_CONSTRUCT) {
      lines.push(`  tier ${c.tier}`);
      if (c.article) lines.push(`  article ${c.article}`);
      if (c.sentence) lines.push(`  sentence ${quote(c.sentence)}`);
    }
    if (c.lower) lines.push(`  lower ${formatNumber(c.lower.value)} ${c.lower.mode}`);
    if (c.upper) lines.push(`  upper ${formatNumber(c.upper.value)} ${c.upper.mode}`);
    if (c.constructId === TAX_BRACKET_CONSTRUCT) {
      lines.push(`  rate ${formatNumber(c.ratePercent)}%`);
      lines.push(`  quick_deduction ${formatNumber(c.quickDeduction)}`);
    }
    lines.push("end");
  }
  return `${lines.join("\n")}\n`;
}

export function loadLegalSpec(file) {
  const abs = path.resolve(file);
  return parseLegalSpec(fs.readFileSync(abs, "utf8"));
}

function main(argv = process.argv.slice(2)) {
  const idx = argv.indexOf("--spec");
  if (idx < 0 || !argv[idx + 1]) {
    console.error("usage: legal-dialect.mjs --spec <file.ainl> [--json]");
    return 2;
  }
  const file = argv[idx + 1];
  let spec;
  try {
    spec = loadLegalSpec(file);
  } catch (err) {
    if (err instanceof ParseError) {
      console.error(`${file}: line ${err.line}, column ${err.column}: ${err.message}`);
      return 2;
    }
    throw err;
  }
  const diagnostics = validateLegalSpec(spec);
  if (argv.includes("--json")) {
    console.log(JSON.stringify({ file, schema: spec.schema, constructId: spec.constructId, clauseCount: spec.clauses.length, ok: diagnostics.length === 0, diagnostics }, null, 2));
  } else if (diagnostics.length === 0) {
    console.log(`${file}: OK (${spec.constructId}, ${spec.clauses.length} clause(s))`);
  } else {
    for (const d of diagnostics) console.log(`${file}: ${d.code}${d.clauseId ? ` [${d.clauseId}]` : ""} ${d.message}`);
  }
  return diagnostics.length === 0 ? 0 : 1;
}

const self = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(self)) {
  process.exitCode = main();
}