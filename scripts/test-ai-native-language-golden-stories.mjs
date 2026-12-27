#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// ai-native-language 故事 us-ainl-legal-golden-samples 场景判据
// （change: ai-native-language-golden-samples-evidence）。
// 真跑 research/ai-native-language 的法律方言解析/求值与黄金样本评测原型：
//   A1 — 个税累进税率表方言规格 + 公开黄金样本集逐例求值：与官方速算（×税率−速算扣除数）
//        及独立超额累进分段求和一致；任一档税率故意改错 ±0.5pp → 仅该档对应用例红（判据有区分度）；
//   A2 — 量刑档（数额较大/数额巨大/数额特别巨大）跨档边界样本逐例归属（法释〔2016〕9号 第一至三条）；
//        解释变更（边界 20 万→30 万 / 300 万→500 万）时只有受影响的边界用例红，其余全绿。
// 样本/实现缺失或行为漂移时具名报红（exit 1），不做 TODO 桩。

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  LegalSpecError,
  TAX_BRACKET_CONSTRUCT,
  classifySentencingTier,
  formatLegalSpec,
  parseLegalSpec,
  toCents,
  validateLegalSpec,
  withTaxRateShift,
} from "../research/ai-native-language/legal-dialect.mjs";
import {
  evaluateSentencingGolden,
  evaluateTaxGolden,
  loadGoldenSuite,
} from "../research/ai-native-language/golden-eval.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const AINL = path.join(ROOT, "research", "ai-native-language");
const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) {
  console.error("usage: node scripts/test-ai-native-language-golden-stories.mjs --story <id> --scenario <id>");
  process.exit(0);
}
const fail = (msg) => {
  console.error(`fail ${story}.${scenario}: ${msg}`);
  process.exit(1);
};
const assert = (cond, msg) => {
  if (!cond) fail(msg);
};
const readText = (rel) => {
  const file = path.join(AINL, rel);
  try {
    return fs.readFileSync(file, "utf8");
  } catch (err) {
    return fail(`读不出样本/规格 ${path.relative(ROOT, file)}：${err?.message ?? err}`);
  }
};
const loadGolden = (rel) => {
  const file = path.join(AINL, rel);
  try {
    return loadGoldenSuite(file);
  } catch (err) {
    return fail(`读不出黄金样本 ${path.relative(ROOT, file)}：${err?.message ?? err}`);
  }
};
const runCli = (args) => {
  const out = spawnSync(process.execPath, args, { encoding: "utf8", timeout: 30_000 });
  if (out.error) fail(`CLI 无法运行（${args.join(" ")}）：${out.error.message}`);
  return out;
};
const taxSpecText = () => readText("samples/legal/tax.brackets.ainl");
const sentencingSpecText = () => readText("samples/legal/sentencing.tiers.ainl");
const taxGolden = () => loadGolden("samples/golden/tax.golden.json");
const sentencingGolden = () => loadGolden("samples/golden/sentencing.golden.json");

/** 独立于速算表的官方口径：超额累进分段求和（不用速算扣除数）。 */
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

const CHECKS = {
  // ── A1：个税累进税率表方言表达 + 各档边界值样本 → 与官方速算一致；改错 0.5pp 对应用例红 ──
  "us-ainl-legal-golden-samples.A1": () => {
    const spec = parseLegalSpec(taxSpecText());
    assert(spec.constructId === TAX_BRACKET_CONSTRUCT, `tax 规格 constructId=${spec.constructId}`);
    assert(spec.clauses.length === 7, `个税税率表应有 7 档，实为 ${spec.clauses.length}`);
    const diags = validateLegalSpec(spec);
    assert(diags.length === 0, `个税方言规格边界校验应零诊断，实为 ${JSON.stringify(diags.map((d) => d.code))}`);
    // 边界口径显式：超过=exclusive，至=inclusive
    assert(spec.clauses[1].lower?.mode === "exclusive" && spec.clauses[1].lower?.value === 36000, "第 2 档下界应为 lower 36000 exclusive（超过36000元）");
    assert(spec.clauses[1].upper?.mode === "inclusive" && spec.clauses[1].upper?.value === 144000, "第 2 档上界应为 upper 144000 inclusive（至144000元）");
    assert(spec.clauses[6].upper === null && spec.clauses[6].lower?.mode === "exclusive", "第 7 档应无上界且 lower exclusive（超过960000元）");

    const golden = taxGolden();
    assert(golden.suite === "tax", `golden.suite=${golden.suite}`);
    assert(golden.samples.length === 20, `个税黄金样本应为 20 条，实为 ${golden.samples.length}`);
    assert(/chinatax\.gov\.cn/.test(golden.source?.url ?? ""), "个税黄金样本 source.url 应指向国家税务总局政策法规库");

    // 基线：逐例判定全绿，且官方速算式与独立分段累进两种口径都一致（不是只信速算表自己）
    const baseline = evaluateTaxGolden(spec, golden);
    assert(baseline.ok === true && baseline.verdict === "green", `基线应 20/20 绿，实为 ${baseline.totals.passed}/${baseline.totals.total} ${baseline.verdict}`);
    assert(baseline.totals.passed === 20 && baseline.totals.failed === 0, `基线条数=${JSON.stringify(baseline.totals)}`);
    for (const c of baseline.cases) {
      assert(c.ok === true, `基线用例 ${c.id} 应绿：${c.mismatches.join("; ")}`);
      const exp = c.expected;
      const formulaCents = Math.round((toCents(c.amount) * exp.ratePercent) / 100 - toCents(exp.quickDeduction));
      assert(toCents(exp.tax) === formulaCents, `用例 ${c.id}: 期望税额 ${exp.tax} ≠ 速算式 ${formulaCents / 100}`);
      assert(toCents(exp.tax) === progressiveTaxCents(c.amount, spec), `用例 ${c.id}: 期望税额 ${exp.tax} ≠ 超额累进分段求和 ${progressiveTaxCents(c.amount, spec) / 100}`);
    }
    for (const boundary of [36000, 144000, 300000, 420000, 660000, 960000]) {
      const at = baseline.cases.find((c) => c.amount === boundary);
      const after = baseline.cases.find((c) => c.amount === Math.round((boundary + 0.01) * 100) / 100);
      assert(at && after, `缺少边界值成对样本：${boundary} 与 ${boundary}+0.01`);
      assert(after.expected.level === at.expected.level + 1, `边界 ${boundary}: 跨档后档位应 +1（${at.expected.level}→${after.expected.level}）`);
      assert(toCents(after.expected.tax) === toCents(at.expected.tax), `边界 ${boundary}: 官方速算到分应连续`);
    }

    // 判据有区分度：任一档税率故意改错 0.5pp → 仅该档对应用例红，其余全绿（7 档 × ±0.5pp = 14 个变体）
    let mutations = 0;
    for (let i = 0; i < spec.clauses.length; i += 1) {
      const clause = spec.clauses[i];
      const level = i + 1;
      const expectedRed = golden.samples.filter((s) => s.expected.level === level).map((s) => s.id);
      assert(expectedRed.length > 0, `第 ${level} 档没有黄金样本`);
      for (const delta of [0.5, -0.5]) {
        const mutated = parseLegalSpec(formatLegalSpec(withTaxRateShift(spec, clause.id, delta)));
        assert(mutated.clauses[i].ratePercent === clause.ratePercent + delta, `${clause.id} 税率改错未生效`);
        const report = evaluateTaxGolden(mutated, golden);
        assert(report.ok === false && report.verdict === "red", `${clause.id} 税率改错 ${delta}pp 后整套必须判红`);
        const redIds = report.cases.filter((c) => !c.ok).map((c) => c.id).sort();
        assert(
          JSON.stringify(redIds) === JSON.stringify([...expectedRed].sort()),
          `${clause.id} 改错 ${delta}pp：红项应恰为第 ${level} 档用例 [${expectedRed.join(",")}]，实为 [${redIds.join(",")}]`,
        );
        mutations += 1;
      }
    }
    assert(mutations === 14, `改错变体数=${mutations}（应 7 档 × 2 方向 = 14）`);

    // CLI 真实路径：--all 绿；--mutate-rate 0.5pp 负例 exit 1 且报告列出红项
    const cli = path.join(AINL, "golden-eval.mjs");
    const okRun = runCli([cli, "--all", "--json"]);
    assert(okRun.status === 0, `CLI --all 退出 ${okRun.status}: ${(okRun.stderr || okRun.stdout).trim().slice(0, 300)}`);
    const cliReports = JSON.parse(okRun.stdout);
    assert(Array.isArray(cliReports) && cliReports.length === 2, "CLI --all 应输出两套件报告");
    assert(cliReports[0].totals?.passed === 20 && cliReports[0].totals?.failed === 0, `CLI tax 报告=${JSON.stringify(cliReports[0].totals)}`);
    const badRun = runCli([cli, "--suite", "tax", "--mutate-rate", "tax.annual.2:+0.5", "--json"]);
    assert(badRun.status === 1, `CLI --mutate-rate 0.5pp 应 exit 1，实为 ${badRun.status}`);
    const badReport = JSON.parse(badRun.stdout);
    assert(badReport.ok === false && badReport.verdict === "red", "CLI 改错 0.5pp 报告应红");
    assert(badReport.totals?.failed === 3, `CLI 改错 10%→10.5% 应恰 3 例红，实为 ${badReport.totals?.failed}`);
    assert(
      JSON.stringify(badReport.cases.filter((c) => !c.ok).map((c) => c.id).sort()) ===
        JSON.stringify(["tax.L2.interior", "tax.boundary.144000", "tax.boundary.36000+0.01"]),
      `CLI 改错 0.5pp 红项=${badReport.cases.filter((c) => !c.ok).map((c) => c.id).join(",")}`,
    );

    return `个税 7 档方言规格 + 20 条黄金样本基线 20/20 绿（官方速算=超额累进分段求和）；7 档 ±0.5pp 共 14 个改错变体各自只红本档用例；CLI --all 绿 / --mutate-rate 0.5pp exit 1 且红项逐例可读`;
  },

  // ── A2：量刑档（数额较大/巨大/特别巨大）跨档边界样本 → 与最高法解释一致；解释变更只红受影响边界用例 ──
  "us-ainl-legal-golden-samples.A2": () => {
    const text = sentencingSpecText();
    const spec = parseLegalSpec(text);
    assert(spec.constructId === "legal.sentencing_tier", `sentencing 规格 constructId=${spec.constructId}`);
    assert(spec.clauses.length === 3, `量刑档应为 3 档，实为 ${spec.clauses.length}`);
    assert(JSON.stringify(validateLegalSpec(spec)) === "[]", `量刑档方言规格边界校验应零诊断，实为 ${JSON.stringify(validateLegalSpec(spec).map((d) => d.code))}`);
    assert(JSON.stringify(spec.clauses.map((c) => c.tier)) === JSON.stringify(["数额较大", "数额巨大", "数额特别巨大"]), "档名应为 数额较大/数额巨大/数额特别巨大");
    assert(
      JSON.stringify(spec.clauses.map((c) => c.article)) === JSON.stringify(["第一条", "第二条", "第三条"]),
      "条号应依次为 第一条/第二条/第三条（法释〔2016〕9号）",
    );

    const golden = sentencingGolden();
    assert(golden.suite === "sentencing", `golden.suite=${golden.suite}`);
    assert(golden.samples.length === 9, `量刑档黄金样本应为 9 条，实为 ${golden.samples.length}`);
    assert(/court\.gov\.cn/.test(golden.source?.url ?? ""), "量刑档黄金样本 source.url 应指向最高人民法院");

    // 基线：跨档边界归属 9/9 绿
    const baseline = evaluateSentencingGolden(spec, golden);
    assert(baseline.ok === true && baseline.verdict === "green", `基线应 9/9 绿，实为 ${baseline.totals.passed}/${baseline.totals.total}`);
    const direct = [
      [29999.99, null],
      [30000, "数额较大"],
      [199999.99, "数额较大"],
      [200000, "数额巨大"],
      [2999999.99, "数额巨大"],
      [3000000, "数额特别巨大"],
      [5000000, "数额特别巨大"],
    ];
    for (const [amount, tier] of direct) {
      const got = classifySentencingTier(spec, amount);
      assert(got.tier === tier, `金额 ${amount} 档位应=${tier}，实为 ${got.tier}`);
      if (tier === null) assert(got.matched === false, `金额 ${amount} 应无档位`);
    }

    // 解释变更①：数额巨大下界 20 万→30 万（两侧同步改）→ 只有 boundary.200000 红
    const amended1Text = text
      .replace("  upper 200000 exclusive\n", "  upper 300000 exclusive\n")
      .replace("  lower 200000 inclusive\n", "  lower 300000 inclusive\n");
    assert(amended1Text !== text, "解释变更①文本替换未命中");
    const amended1 = parseLegalSpec(amended1Text);
    assert(validateLegalSpec(amended1).length === 0, `解释变更①规格应仍连续合法：${JSON.stringify(validateLegalSpec(amended1).map((d) => d.code))}`);
    const report1 = evaluateSentencingGolden(amended1, golden);
    const red1 = report1.cases.filter((c) => !c.ok).map((c) => c.id);
    assert(report1.ok === false && report1.verdict === "red", "解释变更①后整套应判红");
    assert(JSON.stringify(red1) === JSON.stringify(["sentencing.boundary.200000"]), `解释变更①红项应仅 boundary.200000，实为 [${red1.join(",")}]`);
    assert(report1.totals.passed === 8, `解释变更①其余应 8 例绿，实为 ${report1.totals.passed}`);
    const red1Case = report1.cases.find((c) => c.id === "sentencing.boundary.200000");
    assert(red1Case.kind === "boundary" && red1Case.actual.tier === "数额较大" && red1Case.expected.tier === "数额巨大", "解释变更①受影响用例应为 boundary.200000（巨大→较大）");

    // 解释变更②：数额特别巨大下界 300 万→500 万 → 只有 boundary.3000000 红
    const amended2Text = text
      .replace("  upper 3000000 exclusive\n", "  upper 5000000 exclusive\n")
      .replace("  lower 3000000 inclusive\n", "  lower 5000000 inclusive\n");
    assert(amended2Text !== text, "解释变更②文本替换未命中");
    const amended2 = parseLegalSpec(amended2Text);
    assert(validateLegalSpec(amended2).length === 0, `解释变更②规格应仍连续合法：${JSON.stringify(validateLegalSpec(amended2).map((d) => d.code))}`);
    const report2 = evaluateSentencingGolden(amended2, golden);
    const red2 = report2.cases.filter((c) => !c.ok).map((c) => c.id);
    assert(report2.ok === false && report2.verdict === "red", "解释变更②后整套应判红");
    assert(JSON.stringify(red2) === JSON.stringify(["sentencing.boundary.3000000"]), `解释变更②红项应仅 boundary.3000000，实为 [${red2.join(",")}]`);
    assert(report2.totals.passed === 8, `解释变更②其余应 8 例绿，实为 ${report2.totals.passed}`);

    // 单侧改动（解释变更口径不一致）→ 边界校验报红，不许静默求值
    const half = parseLegalSpec(text.replace("  upper 200000 exclusive\n", "  upper 300000 exclusive\n"));
    const halfDiags = validateLegalSpec(half);
    assert(halfDiags.some((d) => d.code === "BOUNDARY_OVERLAP"), `单侧改动应报 BOUNDARY_OVERLAP，实为 ${JSON.stringify(halfDiags.map((d) => d.code))}`);
    let threw = null;
    try {
      classifySentencingTier(half, 250000);
    } catch (err) {
      threw = err;
    }
    assert(threw instanceof LegalSpecError, "单侧改动求值应抛 LegalSpecError");

    // CLI 真实路径：sentencing 套件绿
    const cli = path.join(AINL, "golden-eval.mjs");
    const run = runCli([cli, "--suite", "sentencing", "--json"]);
    assert(run.status === 0, `CLI sentencing 退出 ${run.status}: ${(run.stderr || run.stdout).trim().slice(0, 300)}`);
    const cliReport = JSON.parse(run.stdout);
    assert(cliReport.ok === true && cliReport.totals?.passed === 9 && cliReport.totals?.failed === 0, `CLI sentencing 报告=${JSON.stringify(cliReport.totals)}`);

    return `量刑档 3 档方言规格 + 9 条跨档边界样本基线 9/9 绿（法释〔2016〕9号 第一至三条）；解释变更 20 万→30 万仅 boundary.200000 红、300 万→500 万仅 boundary.3000000 红（各 8 例保持绿）；单侧改动被边界校验拦红`;
  },
};

const check = CHECKS[`${story}.${scenario}`];
if (!check) {
  console.error(`fail: unknown scenario ${story}.${scenario}（判据未定义，不是 pass）`);
  process.exit(2);
}
console.log(`pass ${story}.${scenario}: ${check()}`);