import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  LegalSpecError,
  classifySentencingTier,
  evaluateTax,
  formatLegalSpec,
  parseLegalSpec,
  toCents,
  validateLegalSpec,
  withTaxRateShift,
} from "./legal-dialect.mjs";
import {
  GOLDEN_REPORT_SCHEMA,
  evaluateGolden,
  evaluateSentencingGolden,
  evaluateTaxGolden,
  formatGoldenReport,
  loadGoldenSuite,
  validateGoldenSuite,
} from "./golden-eval.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, "golden-eval.mjs");
const read = (...parts) => fs.readFileSync(path.join(HERE, ...parts), "utf8");
const taxText = read("samples", "legal", "tax.brackets.ainl");
const sentencingText = read("samples", "legal", "sentencing.tiers.ainl");
const taxSpec = parseLegalSpec(taxText);
const sentencingSpec = parseLegalSpec(sentencingText);
const taxGolden = loadGoldenSuite(path.join(HERE, "samples", "golden", "tax.golden.json"));
const sentencingGolden = loadGoldenSuite(path.join(HERE, "samples", "golden", "sentencing.golden.json"));

function runCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", timeout: 30_000 });
}

/** Independent official method 2: 超额累进分段求和（不使用速算扣除数）。 */
function progressiveTaxCents(amount, spec) {
  let lower = 0;
  let total = 0;
  for (const clause of spec.clauses) {
    const hi = clause.upper ? clause.upper.value : Number.POSITIVE_INFINITY;
    if (amount > lower) {
      const part = Math.min(amount, hi) - lower;
      if (part > 0) total += (part * clause.ratePercent) / 100;
    }
    lower = hi;
    if (amount <= hi) break;
  }
  return Math.round(total * 100);
}

test("A1 baseline: 个税黄金样本逐例判定 20/20 绿，每例与官方速算(×税率−速算扣除数)及超额累进分段求和均一致", () => {
  const report = evaluateTaxGolden(taxSpec, taxGolden);
  assert.equal(report.schema, GOLDEN_REPORT_SCHEMA);
  assert.equal(report.ok, true);
  assert.equal(report.verdict, "green");
  assert.deepEqual(report.totals, { total: 20, passed: 20, failed: 0 });
  assert.equal(report.cases.length, 20);
  assert.match(taxGolden.source.url, /chinatax\.gov\.cn/);

  for (const c of report.cases) {
    assert.equal(c.ok, true, `${c.id}: ${c.mismatches.join("; ")}`);
    assert.deepEqual(c.mismatches, []);
    const exp = c.expected;
    assert.equal(c.actual.level, exp.level);
    assert.equal(c.actual.ratePercent, exp.ratePercent);
    assert.equal(c.actual.quickDeduction, exp.quickDeduction);
    assert.equal(toCents(c.actual.tax), toCents(exp.tax));
    // 官方速算式：应纳税额 = 应纳税所得额 × 适用税率 − 速算扣除数（到分）
    const formulaCents = Math.round((toCents(c.amount) * exp.ratePercent) / 100 - toCents(exp.quickDeduction));
    assert.equal(toCents(exp.tax), formulaCents, `${c.id}: golden tax != 速算式`);
    // 独立的超额累进分段求和（不用速算扣除数）必须等于速算结果
    assert.equal(toCents(exp.tax), progressiveTaxCents(c.amount, taxSpec), `${c.id}: golden tax != 分段累进`);
  }

  // 每档至少一个内部锚点；6 个边界值成对出现且跨界后税额到分连续、档位 +1
  assert.deepEqual(
    taxSpec.clauses.map((c) => report.cases.filter((x) => x.expected.level === taxSpec.clauses.indexOf(c) + 1 && x.kind === "interior").length),
    [2, 1, 1, 1, 1, 1, 1],
  );
  for (const boundary of [36000, 144000, 300000, 420000, 660000, 960000]) {
    const at = report.cases.find((c) => c.amount === boundary);
    const after = report.cases.find((c) => c.amount === Math.round((boundary + 0.01) * 100) / 100);
    assert.ok(at && after, `missing boundary pair at ${boundary}`);
    assert.equal(after.expected.level, at.expected.level + 1, `boundary ${boundary} level step`);
    assert.equal(toCents(after.expected.tax), toCents(at.expected.tax), `boundary ${boundary} tax continuity`);
  }
});

test("A1 判据有区分度：任一档税率故意改错 ±0.5pp → 仅该档用例红（11~12 个变体逐档验证），其余用例全绿", () => {
  assert.equal(evaluateTaxGolden(taxSpec, taxGolden).ok, true);
  let mutations = 0;
  for (let i = 0; i < taxSpec.clauses.length; i += 1) {
    const clause = taxSpec.clauses[i];
    const level = i + 1;
    const expectedRed = taxGolden.samples.filter((s) => s.expected.level === level).map((s) => s.id);
    assert.ok(expectedRed.length > 0, `level ${level} has golden cases`);
    for (const delta of [0.5, -0.5]) {
      // 走同一 .ainl 文本面：改税率 → 序列化 → 再解析 → 逐例判定
      const mutatedSpec = parseLegalSpec(formatLegalSpec(withTaxRateShift(taxSpec, clause.id, delta)));
      assert.equal(mutatedSpec.clauses[i].ratePercent, clause.ratePercent + delta);
      const report = evaluateTaxGolden(mutatedSpec, taxGolden);
      assert.equal(report.ok, false, `${clause.id} ${delta}pp must go red`);
      assert.equal(report.verdict, "red");
      const redIds = report.cases.filter((c) => !c.ok).map((c) => c.id);
      assert.deepEqual([...redIds].sort(), [...expectedRed].sort(), `${clause.id} ${delta}pp red set`);
      for (const c of report.cases.filter((x) => x.ok)) {
        assert.equal(toCents(c.actual.tax), toCents(c.expected.tax));
        assert.equal(c.actual.ratePercent, c.expected.ratePercent);
      }
      const firstRed = report.cases.find((c) => !c.ok);
      assert.ok(firstRed.mismatches.some((m) => m.startsWith("rate ") || m.startsWith("tax ")), firstRed.mismatches.join("; "));
      mutations += 1;
    }
  }
  assert.equal(mutations, 14);
});

test("A1 黄金集自身可红：篡改一条期望或给错期望税率 → 该例判红（逐例判定不是恒绿）", () => {
  const tampered = structuredClone(taxGolden);
  const idx = tampered.samples.findIndex((s) => s.id === "tax.boundary.144000");
  tampered.samples[idx].expected.tax = 11881;
  const report = evaluateTaxGolden(taxSpec, tampered);
  assert.equal(report.ok, false);
  assert.deepEqual(report.cases.filter((c) => !c.ok).map((c) => c.id), ["tax.boundary.144000"]);
  assert.match(report.cases[idx].mismatches.join("; "), /tax expected 11881 got 11880/);

  const badSuite = { schema: "ai-native-legal-golden/1", suite: "tax", samples: [] };
  assert.throws(() => validateGoldenSuite(badSuite), /non-empty/);
  const dup = structuredClone(taxGolden);
  dup.samples[1].id = dup.samples[0].id;
  assert.throws(() => validateGoldenSuite(dup), /duplicate sample id/);
});

test("A2 baseline: 量刑档黄金样本 9/9 绿，跨档边界归属与法释〔2016〕9号 一致", () => {
  const report = evaluateSentencingGolden(sentencingSpec, sentencingGolden);
  assert.equal(report.schema, GOLDEN_REPORT_SCHEMA);
  assert.equal(report.ok, true);
  assert.equal(report.verdict, "green");
  assert.deepEqual(report.totals, { total: 9, passed: 9, failed: 0 });
  assert.match(sentencingGolden.source.url, /court\.gov\.cn/);
  assert.match(sentencingSpec.clauses[0].text, /三万元以上不满二十万元/);

  const byId = Object.fromEntries(report.cases.map((c) => [c.id, c]));
  assert.equal(byId["sentencing.below.29999.99"].actual.matched, false);
  assert.equal(byId["sentencing.below.29999.99"].actual.tier, null);
  assert.equal(byId["sentencing.boundary.30000"].actual.tier, "数额较大");
  assert.equal(byId["sentencing.boundary.30000"].actual.article, "第一条");
  assert.equal(byId["sentencing.boundary.200000-"].actual.tier, "数额较大");
  assert.equal(byId["sentencing.boundary.200000"].actual.tier, "数额巨大");
  assert.equal(byId["sentencing.boundary.200000"].actual.article, "第二条");
  assert.equal(byId["sentencing.boundary.3000000-"].actual.tier, "数额巨大");
  assert.equal(byId["sentencing.boundary.3000000"].actual.tier, "数额特别巨大");
  assert.equal(byId["sentencing.boundary.3000000"].actual.article, "第三条");
  assert.equal(byId["sentencing.interior.amount_especially_huge"].actual.tier, "数额特别巨大");
  for (const c of report.cases) assert.deepEqual(c.mismatches, []);
});

test("A2 解释变更①：数额巨大下界 20 万→30 万（两侧同步改）→ 只有 boundary.200000 红，其余 8 例仍绿", () => {
  const amendedText = sentencingText
    .replace("  upper 200000 exclusive\n", "  upper 300000 exclusive\n")
    .replace("  lower 200000 inclusive\n", "  lower 300000 inclusive\n");
  assert.notEqual(amendedText, sentencingText);
  const amended = parseLegalSpec(amendedText);
  assert.deepEqual(validateLegalSpec(amended), []);

  const report = evaluateSentencingGolden(amended, sentencingGolden);
  assert.equal(report.ok, false);
  assert.equal(report.verdict, "red");
  const red = report.cases.filter((c) => !c.ok);
  assert.deepEqual(red.map((c) => c.id), ["sentencing.boundary.200000"]);
  assert.equal(red[0].kind, "boundary");
  assert.equal(red[0].expected.tier, "数额巨大");
  assert.equal(red[0].actual.tier, "数额较大");
  assert.match(red[0].mismatches.join("; "), /tier expected 数额巨大 got 数额较大/);
  // 其余用例（含内部锚点与另一侧边界）全部不受影响
  assert.equal(report.totals.failed, 1);
  assert.equal(report.totals.passed, 8);
});

test("A2 解释变更②：数额特别巨大下界 300 万→500 万 → 只有 boundary.3000000 红，500 万锚点仍绿", () => {
  const amendedText = sentencingText
    .replace("  upper 3000000 exclusive\n", "  upper 5000000 exclusive\n")
    .replace("  lower 3000000 inclusive\n", "  lower 5000000 inclusive\n");
  assert.notEqual(amendedText, sentencingText);
  const amended = parseLegalSpec(amendedText);
  assert.deepEqual(validateLegalSpec(amended), []);

  const report = evaluateSentencingGolden(amended, sentencingGolden);
  assert.equal(report.ok, false);
  const red = report.cases.filter((c) => !c.ok);
  assert.deepEqual(red.map((c) => c.id), ["sentencing.boundary.3000000"]);
  assert.equal(red[0].kind, "boundary");
  assert.equal(red[0].actual.tier, "数额巨大");
  assert.equal(report.totals.passed, 8);
  // 500 万「以上」含本数：新旧解释下都是特别巨大，锚点不变
  const anchor = report.cases.find((c) => c.id === "sentencing.interior.amount_especially_huge");
  assert.equal(anchor.ok, true);
  assert.equal(anchor.actual.tier, "数额特别巨大");
});

test("A2 解释变更只改单侧（口径不一致）→ 边界校验报红，不许静默求值", () => {
  const halfEdited = sentencingText.replace("  upper 200000 exclusive\n", "  upper 300000 exclusive\n");
  assert.notEqual(halfEdited, sentencingText);
  const spec = parseLegalSpec(halfEdited);
  const diags = validateLegalSpec(spec);
  assert.ok(diags.some((d) => d.code === "BOUNDARY_OVERLAP"), JSON.stringify(diags));
  assert.throws(() => classifySentencingTier(spec, 250000), (err) => err instanceof LegalSpecError);

  const gapEdited = sentencingText.replace("  lower 200000 inclusive\n", "  lower 250000 inclusive\n");
  assert.ok(validateLegalSpec(parseLegalSpec(gapEdited)).some((d) => d.code === "BOUNDARY_GAP"));
});

test("A2 黄金集自身可红：把一条边界期望档位改错 → 仅该例判红", () => {
  const tampered = structuredClone(sentencingGolden);
  const idx = tampered.samples.findIndex((s) => s.id === "sentencing.boundary.3000000");
  tampered.samples[idx].expected = { tier: "数额巨大", article: "第二条" };
  const report = evaluateSentencingGolden(sentencingSpec, tampered);
  assert.equal(report.ok, false);
  assert.deepEqual(report.cases.filter((c) => !c.ok).map((c) => c.id), ["sentencing.boundary.3000000"]);
});

test("CLI: 黄金样本 --all 两套件 29/29 绿（exit 0）；--mutate-rate 0.5pp 负例 exit 1 且逐例报告列出红项；--out 落盘", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ainl-golden-"));
  try {
    const ok = runCli(["--all", "--json"]);
    assert.equal(ok.status, 0, ok.stderr);
    const reports = JSON.parse(ok.stdout);
    assert.equal(reports.length, 2);
    assert.equal(reports[0].suite, "tax");
    assert.deepEqual(reports[0].totals, { total: 20, passed: 20, failed: 0 });
    assert.equal(reports[1].suite, "sentencing");
    assert.deepEqual(reports[1].totals, { total: 9, passed: 9, failed: 0 });

    const outFile = path.join(dir, "report.json");
    const mutated = runCli(["--suite", "tax", "--mutate-rate", "tax.annual.2:+0.5", "--json", "--out", outFile]);
    assert.equal(mutated.status, 1, mutated.stderr);
    const report = JSON.parse(mutated.stdout);
    assert.equal(report.ok, false);
    assert.equal(report.verdict, "red");
    assert.deepEqual(report.mutation, { clauseId: "tax.annual.2", deltaPercentagePoints: 0.5, baseSpecFile: path.join(HERE, "samples", "legal", "tax.brackets.ainl") });
    assert.equal(report.totals.failed, 3);
    assert.deepEqual(report.cases.filter((c) => !c.ok).map((c) => c.id).sort(), [
      "tax.L2.interior",
      "tax.boundary.144000",
      "tax.boundary.36000+0.01",
    ]);
    const persisted = JSON.parse(fs.readFileSync(outFile, "utf8"));
    assert.equal(persisted.ok, false);
    assert.equal(persisted.totals.failed, 3);

    const text = runCli(["--suite", "sentencing"]);
    assert.equal(text.status, 0, text.stderr);
    assert.match(text.stdout, /golden sentencing: 9\/9 PASS — verdict green/);

    const badSuite = runCli(["--suite", "tax", "--golden", path.join(HERE, "samples", "golden", "sentencing.golden.json")]);
    assert.equal(badSuite.status, 2);
    assert.match(badSuite.stderr, /golden suite mismatch/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("evaluateGolden: 按 suite 分派；formatGoldenReport 每例一行含 GREEN/RED 与差异", () => {
  const taxReport = evaluateGolden(taxSpec, taxGolden);
  assert.equal(taxReport.suite, "tax");
  assert.match(formatGoldenReport(taxReport), /golden tax: 20\/20 PASS — verdict green/);
  const mutated = evaluateTaxGolden(withTaxRateShift(taxSpec, "tax.annual.1", 0.5), taxGolden);
  const text = formatGoldenReport(mutated);
  assert.match(text, /golden tax: 17\/20 PASS, 3 FAIL — verdict red/);
  assert.match(text, /RED   tax\.boundary\.36000 /);
  assert.match(text, /rate expected 3% got 3\.5%/);
  const sentReport = evaluateGolden(sentencingSpec, sentencingGolden);
  assert.equal(sentReport.suite, "sentencing");
});