import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { diagnose } from "./diagnose.mjs";
import {
  LegalSpecError,
  SENTENCING_TIER_CONSTRUCT,
  TAX_BRACKET_CONSTRUCT,
  assertValidLegalSpec,
  classifySentencingTier,
  evaluateTax,
  formatLegalSpec,
  legalDialectExtension,
  parseLegalSpec,
  validateLegalSpec,
  withTaxRateShift,
} from "./legal-dialect.mjs";
import { ParseError } from "./parser.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (...parts) => fs.readFileSync(path.join(HERE, ...parts), "utf8");
const taxText = read("samples", "legal", "tax.brackets.ainl");
const sentencingText = read("samples", "legal", "sentencing.tiers.ainl");

const withoutSpans = (spec) =>
  JSON.stringify({
    source: spec.source,
    constructId: spec.constructId,
    clauses: spec.clauses.map(({ span: _span, ...rest }) => rest),
  });

test("parse: 真实个税税率表解析出 7 档，边界口径逐项显式（超过=exclusive，至=inclusive，无上界）", () => {
  const spec = parseLegalSpec(taxText);
  assert.equal(spec.schema, "ai-native-legal-dialect/1");
  assert.equal(spec.constructId, TAX_BRACKET_CONSTRUCT);
  assert.equal(spec.clauses.length, 7);
  assert.deepEqual(validateLegalSpec(spec), []);

  const first = spec.clauses[0];
  assert.equal(first.id, "tax.annual.1");
  assert.equal(first.lower, null);
  assert.deepEqual(first.upper, { value: 36000, mode: "inclusive" });
  assert.equal(first.ratePercent, 3);
  assert.equal(first.quickDeduction, 0);
  assert.equal(first.text, "不超过36000元的");

  const second = spec.clauses[1];
  assert.deepEqual(second.lower, { value: 36000, mode: "exclusive" });
  assert.deepEqual(second.upper, { value: 144000, mode: "inclusive" });
  assert.equal(second.ratePercent, 10);
  assert.equal(second.quickDeduction, 2520);

  const last = spec.clauses[6];
  assert.equal(last.id, "tax.annual.7");
  assert.deepEqual(last.lower, { value: 960000, mode: "exclusive" });
  assert.equal(last.upper, null);
  assert.equal(last.ratePercent, 45);
  assert.equal(last.quickDeduction, 181920);

  assert.deepEqual(
    spec.clauses.map((c) => c.ratePercent),
    [3, 10, 20, 25, 30, 35, 45],
  );
  assert.deepEqual(
    spec.clauses.map((c) => c.quickDeduction),
    [0, 2520, 16920, 31920, 52920, 85920, 181920],
  );
});

test("parse: 真实量刑档解析出 3 档（数额较大/巨大/特别巨大），带条号与量刑描述", () => {
  const spec = parseLegalSpec(sentencingText);
  assert.equal(spec.constructId, SENTENCING_TIER_CONSTRUCT);
  assert.equal(spec.clauses.length, 3);
  assert.deepEqual(validateLegalSpec(spec), []);
  assert.deepEqual(
    spec.clauses.map((c) => c.tier),
    ["数额较大", "数额巨大", "数额特别巨大"],
  );
  assert.deepEqual(
    spec.clauses.map((c) => c.article),
    ["第一条", "第二条", "第三条"],
  );
  assert.deepEqual(spec.clauses[0].lower, { value: 30000, mode: "inclusive" });
  assert.deepEqual(spec.clauses[0].upper, { value: 200000, mode: "exclusive" });
  assert.deepEqual(spec.clauses[1].lower, { value: 200000, mode: "inclusive" });
  assert.deepEqual(spec.clauses[1].upper, { value: 3000000, mode: "exclusive" });
  assert.deepEqual(spec.clauses[2].lower, { value: 3000000, mode: "inclusive" });
  assert.equal(spec.clauses[2].upper, null);
  assert.match(spec.clauses[0].sentence, /三年以下有期徒刑或者拘役/);
  assert.match(spec.clauses[1].sentence, /三年以上十年以下有期徒刑/);
  assert.match(spec.clauses[2].sentence, /十年以上有期徒刑、无期徒刑或者死刑/);
  assert.match(spec.clauses[0].text, /三万元以上不满二十万元/);
});

test("parse: 边界模式必须显式（缺 inclusive/exclusive 即 ParseError，不按字面猜）", () => {
  const noMode = `clause tax.x\n  dialect legal.tax_bracket\n  text "不超过36000元的"\n  upper 36000\n  rate 3%\n  quick_deduction 0\nend\n`;
  assert.throws(() => parseLegalSpec(noMode), (err) => err instanceof ParseError && err.code === "BOUND_MODE_REQUIRED" && err.line === 4);
  const badMode = noMode.replace("upper 36000", "upper 36000 含本数");
  assert.throws(() => parseLegalSpec(badMode), (err) => err instanceof ParseError && err.code === "UNKNOWN_BOUND_MODE");
});

test("parse: 未知方言构造 / 字段越界 / 缺必填字段 / 未闭合子句均带行号报错", () => {
  const unknownConstruct = `clause x\n  dialect legal.nope\n  text "t"\n  upper 1 inclusive\n  rate 3%\n  quick_deduction 0\nend\n`;
  assert.throws(() => parseLegalSpec(unknownConstruct), (err) => err instanceof ParseError && err.code === "UNKNOWN_LEGAL_CONSTRUCT");

  const disallowed = `clause tax.x\n  dialect legal.tax_bracket\n  text "t"\n  tier 数额较大\n  upper 1 inclusive\n  rate 3%\n  quick_deduction 0\nend\n`;
  assert.throws(() => parseLegalSpec(disallowed), (err) => err instanceof ParseError && err.code === "DISALLOWED_FIELD");

  const missingRate = `clause tax.x\n  dialect legal.tax_bracket\n  text "t"\n  upper 1 inclusive\n  quick_deduction 0\nend\n`;
  assert.throws(() => parseLegalSpec(missingRate), (err) => err instanceof ParseError && err.code === "MISSING_FIELD");

  const badRate = missingRate.replace("quick_deduction 0", "rate 10\n  quick_deduction 0");
  assert.throws(() => parseLegalSpec(badRate), (err) => err instanceof ParseError && err.code === "INVALID_RATE");

  const unclosed = `clause tax.x\n  dialect legal.tax_bracket\n  text "t"\n  upper 1 inclusive\n  rate 3%\n  quick_deduction 0\n`;
  assert.throws(() => parseLegalSpec(unclosed), (err) => err instanceof ParseError && err.code === "UNCLOSED_CLAUSE");

  const duplicate = `${taxText}\nclause tax.annual.1\n  dialect legal.tax_bracket\n  text "dup"\n  upper 1 inclusive\n  rate 3%\n  quick_deduction 0\nend\n`;
  assert.throws(() => parseLegalSpec(duplicate), (err) => err instanceof ParseError && err.code === "DUPLICATE_CLAUSE");

  const noBound = `clause tax.x\n  dialect legal.tax_bracket\n  text "t"\n  rate 3%\n  quick_deduction 0\nend\n`;
  assert.throws(() => parseLegalSpec(noBound), (err) => err instanceof ParseError && err.code === "BOUND_REQUIRED");
});

test("validate: 相邻档不连续（空隙/重叠/同侧闭合）与区间倒置报红", () => {
  const overlap = taxText.replace("lower 36000 exclusive", "lower 36000 inclusive");
  const overlapDiags = validateLegalSpec(parseLegalSpec(overlap));
  assert.ok(overlapDiags.some((d) => d.code === "BOUNDARY_OVERLAP" && d.clauseId === "tax.annual.1"), JSON.stringify(overlapDiags));

  const gap = taxText.replace("lower 36000 exclusive", "lower 36001 exclusive");
  assert.ok(validateLegalSpec(parseLegalSpec(gap)).some((d) => d.code === "BOUNDARY_GAP"));

  const bothExclusive = taxText.replace("upper 36000 inclusive", "upper 36000 exclusive");
  const bothExclusiveDiags = validateLegalSpec(parseLegalSpec(bothExclusive));
  assert.ok(bothExclusiveDiags.some((d) => d.code === "BOUNDARY_GAP"), JSON.stringify(bothExclusiveDiags));

  const inverted = taxText.replace("upper 144000 inclusive", "upper 35000 inclusive");
  assert.ok(validateLegalSpec(parseLegalSpec(inverted)).some((d) => d.code === "BOUND_RANGE_ORDER"));

  const badRate = taxText.replace("rate 10%", "rate 0%");
  assert.ok(validateLegalSpec(parseLegalSpec(badRate)).some((d) => d.code === "RATE_OUT_OF_RANGE"));
});

test("validate: 量刑档缺起始下界/顶档封闭/重复档名报红；evaluate 对非法规格抛 LegalSpecError", () => {
  const noLower = sentencingText.replace("  lower 30000 inclusive\n", "");
  const noLowerSpec = parseLegalSpec(noLower);
  assert.ok(validateLegalSpec(noLowerSpec).some((d) => d.code === "SENTENCING_MISSING_LOWER"));
  assert.throws(() => classifySentencingTier(noLowerSpec, 100000), (err) => err instanceof LegalSpecError && err.diagnostics.length > 0);

  const closedTop = `${sentencingText.replace("  lower 3000000 inclusive\n", "  lower 3000000 inclusive\n  upper 9000000 exclusive\n")}`;
  assert.ok(validateLegalSpec(parseLegalSpec(closedTop)).some((d) => d.code === "SENTENCING_CLOSED_TOP"));

  const dupTier = sentencingText.replace("tier 数额巨大", "tier 数额较大");
  assert.ok(validateLegalSpec(parseLegalSpec(dupTier)).some((d) => d.code === "DUPLICATE_TIER"));

  const gap = taxText.replace("lower 144000 exclusive", "lower 150000 exclusive");
  assert.throws(() => assertValidLegalSpec(parseLegalSpec(gap)), (err) => err instanceof LegalSpecError);
});

test("evaluateTax: 各档边界值归属与官方速算（×税率−速算扣除数，到分）", () => {
  const spec = parseLegalSpec(taxText);
  const cases = [
    [0, 1, 3, 0, 0],
    [20000, 1, 3, 0, 600],
    [36000, 1, 3, 0, 1080],
    [36000.01, 2, 10, 2520, 1080],
    [100000, 2, 10, 2520, 7480],
    [144000, 2, 10, 2520, 11880],
    [144000.01, 3, 20, 16920, 11880],
    [300000, 3, 20, 16920, 43080],
    [300000.01, 4, 25, 31920, 43080],
    [420000, 4, 25, 31920, 73080],
    [420000.01, 5, 30, 52920, 73080],
    [660000, 5, 30, 52920, 145080],
    [660000.01, 6, 35, 85920, 145080],
    [960000, 6, 35, 85920, 250080],
    [960000.01, 7, 45, 181920, 250080],
    [1200000, 7, 45, 181920, 358080],
  ];
  for (const [amount, level, ratePercent, quickDeduction, tax] of cases) {
    const got = evaluateTax(spec, amount);
    assert.equal(got.matched, true, `amount ${amount}`);
    assert.equal(got.level, level, `amount ${amount} level`);
    assert.equal(got.ratePercent, ratePercent, `amount ${amount} rate`);
    assert.equal(got.quickDeduction, quickDeduction, `amount ${amount} qd`);
    assert.equal(got.tax, tax, `amount ${amount} tax`);
    assert.equal(got.taxCents, Math.round(tax * 100));
  }
  assert.throws(() => evaluateTax(spec, -1), RangeError);
});

test("classifySentencingTier: 跨档边界归属（以上含本数、不满不含本数）；不足三万无档位", () => {
  const spec = parseLegalSpec(sentencingText);
  const below = classifySentencingTier(spec, 29999.99);
  assert.equal(below.matched, false);
  assert.equal(below.tier, null);
  assert.equal(below.reason, "BELOW_MINIMUM");

  const cases = [
    [30000, "数额较大", "第一条"],
    [30000.01, "数额较大", "第一条"],
    [199999.99, "数额较大", "第一条"],
    [200000, "数额巨大", "第二条"],
    [2999999.99, "数额巨大", "第二条"],
    [3000000, "数额特别巨大", "第三条"],
    [5000000, "数额特别巨大", "第三条"],
  ];
  for (const [amount, tier, article] of cases) {
    const got = classifySentencingTier(spec, amount);
    assert.equal(got.matched, true, `amount ${amount}`);
    assert.equal(got.tier, tier, `amount ${amount} tier`);
    assert.equal(got.article, article, `amount ${amount} article`);
    assert.equal(typeof got.sentence, "string");
  }
  assert.throws(() => classifySentencingTier(spec, -1), RangeError);
});

test("formatLegalSpec: 同一 .ainl 文本面 round-trip（解析→格式化→再解析语义一致）", () => {
  for (const text of [taxText, sentencingText]) {
    const original = parseLegalSpec(text);
    const reparsed = parseLegalSpec(formatLegalSpec(original));
    assert.equal(withoutSpans(reparsed), withoutSpans(original));
    assert.deepEqual(validateLegalSpec(reparsed), []);
  }
});

test("withTaxRateShift: 只改目标档税率，返回新对象（不改原 spec）", () => {
  const spec = parseLegalSpec(taxText);
  const mutated = withTaxRateShift(spec, "tax.annual.2", 0.5);
  assert.equal(spec.clauses[1].ratePercent, 10);
  assert.equal(mutated.clauses[1].ratePercent, 10.5);
  assert.deepEqual(
    mutated.clauses.filter((c) => c.id !== "tax.annual.2").map((c) => c.ratePercent),
    [3, 20, 25, 30, 35, 45],
  );
  assert.throws(() => withTaxRateShift(spec, "tax.nope", 0.5), /unknown tax bracket clause/);
});

test("kernel/dialect 扩展点：法律方言经 createDialectExtension 声明，内核文本零改动且方言概念泄漏仍报 DIALECT_LEAK", () => {
  const ext = legalDialectExtension();
  assert.equal(ext.name, "legal");
  assert.deepEqual(
    ext.constructs.map((c) => c.id),
    [TAX_BRACKET_CONSTRUCT, SENTENCING_TIER_CONSTRUCT],
  );
  assert.ok(ext.constructs.find((c) => c.id === SENTENCING_TIER_CONSTRUCT).concepts.includes("数额较大"));

  const cleanKernel = `clause tax.quick_deduction\n  text "全年应纳税所得额超过36000元至144000元的部分，税率为10%"\n  modality permission\n  bound bound_inclusive\n  threshold 36000\nend\n`;
  assert.deepEqual(diagnose(cleanKernel, { dialect: ext }), []);

  const leaked = `clause sentencing.range\n  text "量刑档位：数额较大"\n  modality obligation\n  bound bound_inclusive\n  threshold 3\nend\n`;
  const diags = diagnose(leaked, { dialect: ext });
  assert.ok(diags.some((d) => d.code === "DIALECT_LEAK" && d.concept === "数额较大"), JSON.stringify(diags));
});