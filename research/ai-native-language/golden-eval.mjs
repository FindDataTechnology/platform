#!/usr/bin/env node
// Golden-sample evaluator for the legal dialect (research prototype).
//
// 公开黄金样本集（samples/golden/*.golden.json）逐例判定方言规格：
//   tax        个税累进税率表：档位/税率/速算扣除数/应纳税额 与官方速算一致
//   sentencing 量刑档：数额跨档边界样本的档位归属 与最高法解释一致
// 每条样本单独给出 ok 与 mismatch；任一用例红则整套 verdict=red（非恒绿）。
// CLI 支持 --mutate-rate <clauseId>:<±pp> 做「改错一档税率 0.5pp」的判据区分度负例。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  LegalSpecError,
  SENTENCING_TIER_CONSTRUCT,
  TAX_BRACKET_CONSTRUCT,
  classifySentencingTier,
  evaluateTax,
  parseLegalSpec,
  toCents,
  withTaxRateShift,
} from "./legal-dialect.mjs";

export const GOLDEN_SUITE_SCHEMA = "ai-native-legal-golden/1";
export const GOLDEN_REPORT_SCHEMA = "ai-native-golden-report/1";
export const GOLDEN_SUITES = Object.freeze(["tax", "sentencing"]);

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_LEGAL_GOLDEN_PATHS = Object.freeze({
  tax: Object.freeze({
    spec: path.join(HERE, "samples", "legal", "tax.brackets.ainl"),
    golden: path.join(HERE, "samples", "golden", "tax.golden.json"),
  }),
  sentencing: Object.freeze({
    spec: path.join(HERE, "samples", "legal", "sentencing.tiers.ainl"),
    golden: path.join(HERE, "samples", "golden", "sentencing.golden.json"),
  }),
});

function fail(message) {
  throw new Error(`invalid golden suite: ${message}`);
}

/** Validate the structure of a golden sample suite document. */
export function validateGoldenSuite(golden) {
  if (!golden || typeof golden !== "object" || Array.isArray(golden)) fail("document must be an object");
  if (golden.schema !== GOLDEN_SUITE_SCHEMA) fail(`schema must be ${GOLDEN_SUITE_SCHEMA}, got ${golden.schema}`);
  if (!GOLDEN_SUITES.includes(golden.suite)) fail(`suite must be one of ${GOLDEN_SUITES.join("|")}, got ${golden.suite}`);
  if (!Array.isArray(golden.samples) || golden.samples.length === 0) fail("samples must be a non-empty array");
  const ids = new Set();
  golden.samples.forEach((s, i) => {
    const at = `samples[${i}]`;
    if (!s || typeof s !== "object") fail(`${at} must be an object`);
    if (typeof s.id !== "string" || !s.id.trim()) fail(`${at}.id is required`);
    if (ids.has(s.id)) fail(`duplicate sample id: ${s.id}`);
    ids.add(s.id);
    if (!Number.isFinite(s.amount) || s.amount < 0) fail(`${at}.amount must be a non-negative finite number`);
    if (!s.expected || typeof s.expected !== "object") fail(`${at}.expected is required`);
    if (golden.suite === "tax") {
      const e = s.expected;
      if (!Number.isInteger(e.level) || e.level < 1) fail(`${at}.expected.level must be a positive integer`);
      if (!Number.isFinite(e.ratePercent)) fail(`${at}.expected.ratePercent must be a number`);
      if (!Number.isFinite(e.quickDeduction)) fail(`${at}.expected.quickDeduction must be a number`);
      if (!Number.isFinite(e.tax)) fail(`${at}.expected.tax must be a number`);
    } else {
      const e = s.expected;
      if (e.tier !== null && (typeof e.tier !== "string" || !e.tier.trim())) fail(`${at}.expected.tier must be a tier name or null`);
      if (e.article !== null && e.article !== undefined && typeof e.article !== "string") fail(`${at}.expected.article must be a string or null`);
    }
  });
  return golden;
}

export function loadGoldenSuite(file) {
  const abs = path.resolve(file);
  const doc = JSON.parse(fs.readFileSync(abs, "utf8"));
  return validateGoldenSuite(doc);
}

function summarize(suite, golden, spec, cases, extra = {}) {
  const passed = cases.filter((c) => c.ok).length;
  const total = cases.length;
  const ok = passed === total;
  return {
    schema: GOLDEN_REPORT_SCHEMA,
    suite,
    title: golden.title ?? null,
    source: golden.source ?? null,
    spec: { constructId: spec.constructId, clauseCount: spec.clauses.length },
    ...extra,
    ok,
    verdict: ok ? "green" : "red",
    totals: { total, passed, failed: total - passed },
    cases,
  };
}

/** Per-case judgment of the tax golden suite against a parsed legal tax spec. */
export function evaluateTaxGolden(spec, golden, { mutation = null } = {}) {
  validateGoldenSuite(golden);
  if (golden.suite !== "tax") throw new Error(`evaluateTaxGolden expects suite "tax", got ${golden.suite}`);
  if (spec.constructId !== TAX_BRACKET_CONSTRUCT) {
    throw new Error(`evaluateTaxGolden expects a ${TAX_BRACKET_CONSTRUCT} spec, got ${spec.constructId}`);
  }
  const cases = golden.samples.map((sample) => {
    const exp = sample.expected;
    const raw = evaluateTax(spec, sample.amount);
    const actual = raw.matched
      ? {
          matched: true,
          bracketId: raw.bracketId,
          level: raw.level,
          ratePercent: raw.ratePercent,
          quickDeduction: raw.quickDeduction,
          tax: raw.tax,
        }
      : { matched: false, reason: raw.reason };
    const mismatches = [];
    if (!actual.matched) {
      mismatches.push(`no bracket matched amount ${sample.amount}`);
    } else {
      if (actual.level !== exp.level) mismatches.push(`level expected ${exp.level} got ${actual.level}`);
      if (actual.ratePercent !== exp.ratePercent) mismatches.push(`rate expected ${exp.ratePercent}% got ${actual.ratePercent}%`);
      if (actual.quickDeduction !== exp.quickDeduction) mismatches.push(`quick_deduction expected ${exp.quickDeduction} got ${actual.quickDeduction}`);
      if (toCents(actual.tax) !== toCents(exp.tax)) mismatches.push(`tax expected ${exp.tax} got ${actual.tax}`);
    }
    return {
      id: sample.id,
      kind: sample.kind ?? null,
      amount: sample.amount,
      note: sample.note ?? null,
      ok: mismatches.length === 0,
      expected: exp,
      actual,
      mismatches,
    };
  });
  return summarize("tax", golden, spec, cases, mutation ? { mutation } : {});
}

/** Per-case judgment of the sentencing golden suite against a parsed legal tier spec. */
export function evaluateSentencingGolden(spec, golden, { mutation = null } = {}) {
  validateGoldenSuite(golden);
  if (golden.suite !== "sentencing") throw new Error(`evaluateSentencingGolden expects suite "sentencing", got ${golden.suite}`);
  if (spec.constructId !== SENTENCING_TIER_CONSTRUCT) {
    throw new Error(`evaluateSentencingGolden expects a ${SENTENCING_TIER_CONSTRUCT} spec, got ${spec.constructId}`);
  }
  const cases = golden.samples.map((sample) => {
    const exp = sample.expected;
    const raw = classifySentencingTier(spec, sample.amount);
    const actual = raw.matched
      ? { matched: true, tierId: raw.tierId, tier: raw.tier, article: raw.article, sentence: raw.sentence }
      : { matched: false, reason: raw.reason, tierId: null, tier: null, article: null, sentence: null };
    const mismatches = [];
    if (exp.tier === null) {
      if (actual.tier !== null) mismatches.push(`tier expected null got ${actual.tier}`);
    } else if (!actual.matched) {
      mismatches.push(`no tier matched amount ${sample.amount} (expected ${exp.tier})`);
    } else {
      if (actual.tier !== exp.tier) mismatches.push(`tier expected ${exp.tier} got ${actual.tier}`);
      if (exp.article !== null && exp.article !== undefined && actual.article !== exp.article) {
        mismatches.push(`article expected ${exp.article} got ${actual.article}`);
      }
    }
    return {
      id: sample.id,
      kind: sample.kind ?? null,
      amount: sample.amount,
      note: sample.note ?? null,
      ok: mismatches.length === 0,
      expected: exp,
      actual,
      mismatches,
    };
  });
  return summarize("sentencing", golden, spec, cases, mutation ? { mutation } : {});
}

/** Dispatch on golden.suite. */
export function evaluateGolden(spec, golden, options = {}) {
  if (golden?.suite === "tax") return evaluateTaxGolden(spec, golden, options);
  if (golden?.suite === "sentencing") return evaluateSentencingGolden(spec, golden, options);
  validateGoldenSuite(golden);
  throw new Error(`unsupported golden suite: ${golden?.suite}`);
}

export function formatGoldenReport(report) {
  const lines = [];
  const { passed, total, failed } = report.totals;
  lines.push(`golden ${report.suite}: ${passed}/${total} PASS${failed ? `, ${failed} FAIL` : ""} — verdict ${report.verdict} (${report.spec.clauseCount} clause(s))${report.mutation ? ` [mutation ${report.mutation.clauseId} rate ${report.mutation.deltaPercentagePoints >= 0 ? "+" : ""}${report.mutation.deltaPercentagePoints}pp]` : ""}`);
  for (const c of report.cases) {
    const mark = c.ok ? "GREEN" : "RED  ";
    let detail;
    if (report.suite === "tax") {
      detail = c.actual.matched
        ? `level=${c.actual.level} rate=${c.actual.ratePercent}% qd=${c.actual.quickDeduction} tax=${c.actual.tax.toFixed(2)}`
        : `no bracket (${c.actual.reason})`;
    } else {
      detail = c.actual.matched
        ? `tier=${c.actual.tier} article=${c.actual.article}`
        : `tier=null (${c.actual.reason})`;
    }
    lines.push(`  ${mark} ${c.id} amount=${c.amount} → ${detail}${c.mismatches.length ? `  !! ${c.mismatches.join("; ")}` : ""}`);
  }
  return lines.join("\n");
}

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;
    const eq = token.indexOf("=");
    const name = eq >= 0 ? token.slice(2, eq) : token.slice(2);
    if (name === "json" || name === "all" || name === "help") {
      flags[name] = true;
      continue;
    }
    if (eq >= 0) {
      flags[name] = token.slice(eq + 1);
    } else if (i + 1 < argv.length) {
      i += 1;
      flags[name] = argv[i];
    } else {
      flags[name] = "";
    }
  }
  return flags;
}

function runSuite(suite, flags) {
  const defaults = DEFAULT_LEGAL_GOLDEN_PATHS[suite];
  const specFile = flags.spec ?? defaults.spec;
  const goldenFile = flags.golden ?? defaults.golden;
  let spec = parseLegalSpec(fs.readFileSync(path.resolve(specFile), "utf8"));
  let mutation = null;
  if (flags["mutate-rate"]) {
    if (suite !== "tax") throw new Error("--mutate-rate only applies to --suite tax");
    const raw = String(flags["mutate-rate"]);
    const cut = raw.lastIndexOf(":");
    if (cut <= 0) throw new Error("--mutate-rate expects <clauseId>:<deltaPercentagePoints>");
    const clauseId = raw.slice(0, cut);
    const delta = Number(raw.slice(cut + 1));
    if (!Number.isFinite(delta)) throw new Error(`--mutate-rate delta is not a number: ${raw.slice(cut + 1)}`);
    spec = withTaxRateShift(spec, clauseId, delta);
    mutation = { clauseId, deltaPercentagePoints: delta, baseSpecFile: specFile };
  }
  const golden = loadGoldenSuite(goldenFile);
  if (golden.suite !== suite) throw new Error(`golden suite mismatch: --suite ${suite} but ${goldenFile} is ${golden.suite}`);
  return evaluateGolden(spec, golden, mutation ? { mutation } : {});
}

function main(argv = process.argv.slice(2)) {
  const flags = parseArgs(argv);
  if (flags.help || (!flags.all && !flags.suite)) {
    console.error(
      "usage: golden-eval.mjs --suite tax|sentencing [--spec file.ainl] [--golden file.json] [--mutate-rate <clauseId>:<±pp>] [--json] [--out report.json]\n       golden-eval.mjs --all [--json]",
    );
    return 2;
  }
  try {
    const reports = flags.all ? GOLDEN_SUITES.map((suite) => runSuite(suite, flags)) : [runSuite(String(flags.suite), flags)];
    if (flags.out) {
      fs.mkdirSync(path.dirname(path.resolve(flags.out)), { recursive: true });
      fs.writeFileSync(path.resolve(flags.out), JSON.stringify(reports.length === 1 ? reports[0] : reports, null, 2) + "\n", "utf8");
    }
    if (flags.json) {
      console.log(JSON.stringify(reports.length === 1 ? reports[0] : reports, null, 2));
    } else {
      for (const report of reports) console.log(formatGoldenReport(report));
    }
    return reports.every((r) => r.ok) ? 0 : 1;
  } catch (err) {
    if (err instanceof LegalSpecError) {
      console.error(`golden-eval: ${err.message}`);
      for (const d of err.diagnostics) console.error(`  ${d.code}${d.clauseId ? ` [${d.clauseId}]` : ""} ${d.message}`);
      return 2;
    }
    console.error(`golden-eval: ${err?.message ?? err}`);
    return 2;
  }
}

const self = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(self)) {
  process.exitCode = main();
}