#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// ai-native-language 故事 us-ainl-human-ai-shared-surface 场景判据
// （change: ai-native-language-story-evidence）。
// 真跑 research/ai-native-language 的等价性评审 / 构造级 diff 原型：
//   A1 — 真实法条 + 对应方言规格 → 等价性评审产需裁定差异、逐条裁定留痕（API + CLI 落盘）、空报告判红；
//   A2 — AI 生成的一版 .ainl 规格改动 → 构造级 diff 呈现、逐构造 accept/reject、未裁定保基线、
//        合回同一 .ainl 语法、裁定记录（API + CLI 落盘）。
// 样本/实现缺失或行为漂移时具名报红（exit 1），不做 TODO 桩。

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ADJUDICATION_DECISIONS,
  EQUIVALENCE_CODES,
  adjudicateEquivalence,
  judgeEquivalenceReport,
  reviewEquivalence,
  writeAdjudicationRecord,
} from "../research/ai-native-language/equivalence.mjs";
import {
  applyDiffDecisions,
  canonicalFieldValue,
  diffSpec,
  formatDiff,
  formatSpec,
} from "../research/ai-native-language/diff.mjs";
import { createDialectExtension, diagnose } from "../research/ai-native-language/diagnose.mjs";
import { parse } from "../research/ai-native-language/parser.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SAMPLES = path.join(ROOT, "research", "ai-native-language", "samples", "equivalence");
const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) {
  console.error("usage: node scripts/test-ai-native-language-stories.mjs --story <id> --scenario <id>");
  process.exit(0);
}
const fail = (msg) => {
  console.error(`fail ${story}.${scenario}: ${msg}`);
  process.exit(1);
};
const assert = (cond, msg) => {
  if (!cond) fail(msg);
};
const readSample = (name) => {
  const file = path.join(SAMPLES, name);
  try {
    return fs.readFileSync(file, "utf8");
  } catch (err) {
    fail(`读不出真实样本 ${path.relative(ROOT, file)}：${err?.message ?? err}`);
  }
};

const legalDialect = createDialectExtension({
  name: "legal",
  constructs: [
    { id: "legal.tax_bracket", concepts: ["税率档", "速算扣除数"] },
    { id: "legal.sentencing_tier", concepts: ["量刑档位", "sentencing_tier"] },
  ],
});

function runCli(args) {
  const out = spawnSync(process.execPath, args, { encoding: "utf8", timeout: 30_000 });
  if (out.error) fail(`CLI 无法运行（${args.join(" ")}）：${out.error.message}`);
  return out;
}

function assertAdjudicationRecord(record, { kind, total, adjudicator, label }) {
  assert(record && typeof record === "object", `${label}: 裁定记录不是对象`);
  assert(record.schema === "ai-native-adjudication-record/1", `${label}: schema=${record.schema}（应 ai-native-adjudication-record/1）`);
  assert(record.kind === kind, `${label}: kind=${record.kind}（应 ${kind}）`);
  assert(record.summary?.total === total, `${label}: summary.total=${record.summary?.total}（应 ${total}）`);
  if (kind === "equivalence-review") {
    assert(record.summary?.adjudicated === total, `${label}: summary.adjudicated=${record.summary?.adjudicated}（应 ${total}）`);
  } else {
    const s = record.summary ?? {};
    assert(s.applied + s.rejected + s.pending === total,
      `${label}: summary applied+rejected+pending=${(s.applied ?? 0) + (s.rejected ?? 0) + (s.pending ?? 0)}（应 ${total}）`);
  }
  assert(Array.isArray(record.adjudications) && record.adjudications.length === total,
    `${label}: adjudications 条数=${record.adjudications?.length}（应 ${total}）`);
  if (kind === "equivalence-review") {
    assert(record.summary?.adjudicators?.includes(adjudicator), `${label}: summary.adjudicators 不含「${adjudicator}」`);
  }
  for (const a of record.adjudications) {
    assert(a.adjudicator === adjudicator, `${label}: 裁定记录 ${a.differenceId ?? a.itemId} 的裁定者=${a.adjudicator}`);
    assert(typeof a.reason === "string" && a.reason.trim().length > 0, `${label}: 裁定记录 ${a.differenceId ?? a.itemId} 缺理由`);
    assert(typeof a.decidedAt === "string" && a.decidedAt.length > 0, `${label}: 裁定记录 ${a.differenceId ?? a.itemId} 缺时间`);
  }
}

const CHECKS = {
  // ── A1：真实法条 + 对应的方言规格 → 等价性评审产需裁定差异 + 裁定记录；空报告判红 ──
  "us-ainl-human-ai-shared-surface.A1": () => {
    const statuteText = readSample("tax.statute.txt");
    const specText = readSample("tax.dialect.ainl");
    assert(statuteText.includes("36000") && statuteText.includes("144000"), "个税法条样本缺 36000/144000 真实法条锚");
    assert(specText.includes("clause tax.quick_deduction"), "方言规格样本缺 clause tax.quick_deduction");

    // 方言扩展点下规格本身零内核诊断（先排除规格自身错误干扰等价性结论）
    const diags = diagnose(specText, { dialect: legalDialect });
    assert(diags.length === 0, `方言规格在 legal 扩展下不应有内核诊断，实为 ${JSON.stringify(diags.map((d) => d.code))}`);

    const report = reviewEquivalence({ statuteText, specText, dialect: legalDialect });
    assert(report.schema === "ai-native-equivalence-report/1", `report.schema=${report.schema}`);
    assert(Array.isArray(report.differences) && report.differences.length >= 1,
      "等价性评审必须至少产生一条需裁定的差异");
    const codes = new Set(report.differences.map((d) => d.code));
    for (const code of ["EQUIV_BOUND_MISMATCH", "EQUIV_RANGE_INCOMPLETE", "EQUIV_MODALITY_UNGROUNDED", "EQUIV_VALUE_UNENCODED"]) {
      assert(codes.has(code), `真实个税样本应产生 ${code}，实有 ${[...codes].join(",")}`);
    }
    for (const d of report.differences) {
      assert(d.id && d.clauseId && d.question, `差异缺 id/clauseId/question：${JSON.stringify(d)}`);
      assert(d.requiresAdjudication === true, `差异 ${d.id} 应 requiresAdjudication=true`);
      assert(d.adjudicated === false, `未裁定前差异 ${d.id} 应 adjudicated=false`);
      assert(EQUIVALENCE_CODES.includes(d.code), `差异 ${d.id} 的 code=${d.code} 不在 EQUIVALENCE_CODES`);
      assert(d.statute && d.spec, `差异 ${d.id} 缺 statute/spec 对照`);
    }
    assert(report.ok === false && report.verdict === "needs_adjudication" && report.code === "ADJUDICATION_PENDING",
      `未裁定前应 needs_adjudication/ADJUDICATION_PENDING，实为 ok=${report.ok} verdict=${report.verdict} code=${report.code}`);

    // 空报告判红：完全对齐（0 差异）的评审必须判红，不得空转恒绿
    const aligned = reviewEquivalence({
      statuteText: "应当对超过100元至200元的部分征税",
      specText: `clause demo.aligned\n  text "应当对超过100元至200元的部分征税"\n  modality obligation\n  bound bound_exclusive\n  range 100 200\nend\n`,
    });
    assert(aligned.differences.length === 0, `对齐样本应产生 0 差异，实为 ${aligned.differences.length}`);
    assert(aligned.ok === false && aligned.verdict === "red" && aligned.code === "EQUIVALENCE_REPORT_EMPTY",
      `空报告应判红 EQUIVALENCE_REPORT_EMPTY，实为 ok=${aligned.ok} verdict=${aligned.verdict} code=${aligned.code}`);
    const judgedEmpty = judgeEquivalenceReport({ schema: "ai-native-equivalence-report/1", differences: [], adjudications: [] });
    assert(judgedEmpty.ok === false && judgedEmpty.verdict === "red" && judgedEmpty.code === "EQUIVALENCE_REPORT_EMPTY",
      `手写空报告应判红，实为 ${judgedEmpty.verdict}/${judgedEmpty.code}`);

    // 逐条裁定（等价/修正/上报）→ 全裁定后转绿并留痕
    const decisions = report.differences.map((d, i) => ({
      differenceId: d.id,
      decision: ADJUDICATION_DECISIONS[i % ADJUDICATION_DECISIONS.length],
      reason: `A1 探针逐条裁定：${d.code}`,
    }));
    const decided = adjudicateEquivalence(report, decisions, {
      adjudicator: "裁定者甲",
      decidedAt: "2026-12-27T11:00:00.000Z",
    });
    assert(decided.ok === true && decided.verdict === "adjudicated", `全裁定后应 adjudicated，实为 ok=${decided.ok} verdict=${decided.verdict}`);
    assert(decided.adjudications.length === report.differences.length, "裁定条数与差异条数不一致");
    for (const d of decided.differences) assert(d.adjudicated === true, `差异 ${d.id} 应 adjudicated=true`);

    // 裁定记录真实落盘 + 回读
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ainl-a1-"));
    try {
      const recordFile = path.join(dir, "tax.adjudication.json");
      writeAdjudicationRecord(recordFile, decided);
      const saved = JSON.parse(fs.readFileSync(recordFile, "utf8"));
      assertAdjudicationRecord(saved, {
        kind: "equivalence-review",
        total: report.differences.length,
        adjudicator: "裁定者甲",
        label: "A1 裁定记录",
      });
      assert(String(saved.statute?.text ?? "").includes("36000"), "裁定记录缺真实法条文本");
      assert(String(saved.spec?.text ?? "").includes("tax.quick_deduction"), "裁定记录缺方言规格文本");

      // 真实 CLI 路径：评审 → 报告落盘 → 逐条裁定 → 记录落盘回读
      const cli = path.join(ROOT, "research", "ai-native-language", "equivalence.mjs");
      const reportFile = path.join(dir, "report.json");
      const reviewRun = runCli([
        cli,
        "--statute", path.join(SAMPLES, "tax.statute.txt"),
        "--spec", path.join(SAMPLES, "tax.dialect.ainl"),
        "--dialect", "legal.tax_bracket",
        "--out", reportFile,
      ]);
      assert(reviewRun.status === 0, `CLI 等价性评审退出 ${reviewRun.status}: ${(reviewRun.stderr || reviewRun.stdout).trim()}`);
      const cliReport = JSON.parse(fs.readFileSync(reportFile, "utf8"));
      assert(cliReport.differences.length >= 1, "CLI 等价性评审报告无差异（空报告不允许）");
      assert(cliReport.verdict === "needs_adjudication", `CLI 报告 verdict=${cliReport.verdict}`);
      const cliDecisionsFile = path.join(dir, "decisions.json");
      fs.writeFileSync(cliDecisionsFile, JSON.stringify(cliReport.differences.map((d, i) => ({
        differenceId: d.id,
        decision: ADJUDICATION_DECISIONS[i % ADJUDICATION_DECISIONS.length],
        reason: `CLI 逐条裁定：${d.code}`,
      })), null, 2));
      const cliRecordFile = path.join(dir, "record.json");
      const adjudicateRun = runCli([
        cli,
        "--report", reportFile,
        "--decisions", cliDecisionsFile,
        "--adjudicator", "裁定者甲",
        "--out", cliRecordFile,
      ]);
      assert(adjudicateRun.status === 0, `CLI 裁定退出 ${adjudicateRun.status}: ${(adjudicateRun.stderr || adjudicateRun.stdout).trim()}`);
      const cliRecord = JSON.parse(fs.readFileSync(cliRecordFile, "utf8"));
      assertAdjudicationRecord(cliRecord, {
        kind: "equivalence-review",
        total: cliReport.differences.length,
        adjudicator: "裁定者甲",
        label: "A1 CLI 裁定记录",
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }

    // 量刑档真实法条（中文数字）同样产生需裁定差异，且「以上/以下」与 bound_inclusive 一致不误报
    const sentencing = reviewEquivalence({
      statuteText: readSample("sentencing.statute.txt"),
      specText: readSample("sentencing.dialect.ainl"),
      dialect: legalDialect,
    });
    const sentencingCodes = new Set(sentencing.differences.map((d) => d.code));
    assert(sentencing.differences.length >= 1, "量刑档真实法条应至少产生一条需裁定差异");
    assert(sentencingCodes.has("EQUIV_RANGE_INCOMPLETE") && sentencingCodes.has("EQUIV_MODALITY_UNGROUNDED"),
      `量刑档样本应产生 EQUIV_RANGE_INCOMPLETE/EQUIV_MODALITY_UNGROUNDED，实有 ${[...sentencingCodes].join(",")}`);
    assert(!sentencingCodes.has("EQUIV_BOUND_MISMATCH"), "「以上/以下」口径与 bound_inclusive 一致，不应误报 EQUIV_BOUND_MISMATCH");

    return `真实法条 ${report.differences.length} 条需裁定差异（${[...codes].join("/")}）→ 逐条裁定 ${decided.adjudications.length} 条留痕；空报告判红 EQUIVALENCE_REPORT_EMPTY；CLI 落盘回读一致；量刑档样本 ${sentencing.differences.length} 条差异不误报 bound`;
  },

  // ── A2：AI 生成一版规格改动 → 构造级 diff 呈现 + 人逐构造接受/拒绝 + 同面回写 ──
  "us-ainl-human-ai-shared-surface.A2": () => {
    const baseText = readSample("tax.dialect.ainl");
    assert(baseText.includes("bound bound_inclusive"), "方言规格样本基线缺 bound bound_inclusive");
    // AI 生成的同语法修订：改边界口径 + 增补下一档子句
    const proposedText = `${baseText.replace("bound bound_inclusive", "bound bound_exclusive")}\nclause tax.upper_bracket\n  dialect legal.tax_bracket\n  text "超过144000元至300000元的部分，预扣率为20%"\n  modality obligation\n  bound bound_exclusive\n  threshold 144000\nend\n`;

    const diff = diffSpec(baseText, proposedText, { dialect: legalDialect });
    assert(diff.schema === "ai-native-construction-diff/1", `diff.schema=${diff.schema}`);
    assert(diff.changes.length === 2, `构造级 diff 应有 2 条改动（字段改 + 子句增），实为 ${diff.changes.length}: ${JSON.stringify(diff.changes)}`);
    const byId = new Map(diff.changes.map((c) => [c.id, c]));
    const bound = byId.get("clause:tax.quick_deduction#bound");
    assert(bound, "构造级 diff 缺 clause:tax.quick_deduction#bound（字段级 before/after 未呈现）");
    assert(bound.kind === "field" && bound.field === "bound" && bound.action === "change",
      `bound 改动项形状不对：${JSON.stringify(bound)}`);
    assert(bound.before === "bound_inclusive" && bound.after === "bound_exclusive",
      `bound before/after=${bound.before}→${bound.after}`);
    const added = byId.get("clause:tax.upper_bracket");
    assert(added, "构造级 diff 缺 clause:tax.upper_bracket（新增子句未呈现）");
    assert(added.kind === "clause" && added.action === "add" && added.before === null,
      `新增子句改动项形状不对：${JSON.stringify(added)}`);
    assert(added.after?.threshold === 144000, `新增子句 after.threshold=${added.after?.threshold}`);
    for (const c of diff.changes) assert(Number.isInteger(c.line) && c.line >= 1, `改动 ${c.id} 缺行号定位`);
    for (const unchanged of ["text", "modality", "threshold", "range", "dialect"]) {
      assert(!byId.has(`clause:tax.quick_deduction#${unchanged}`), `未变化字段 ${unchanged} 不应出现在构造级 diff`);
    }
    const human = formatDiff(diff);
    assert(/tax\.quick_deduction/.test(human) && /bound_inclusive → bound_exclusive/.test(human),
      `人读 diff 未列出 bound before → after：\n${human}`);
    assert(/\+ clause tax\.upper_bracket/.test(human), `人读 diff 未列出新增子句：\n${human}`);

    // 逐构造接受/拒绝（同一份 .ainl 回写，未裁定保持基线）
    const partial = applyDiffDecisions(baseText, proposedText, [
      { id: "clause:tax.quick_deduction#bound", decision: "accept", reason: "「超过」口径统一为 bound_exclusive" },
    ], { dialect: legalDialect, adjudicator: "裁定者乙", decidedAt: "2026-12-27T10:05:00.000Z" });
    assert(partial.schema === "ai-native-construction-diff-apply/1", `apply schema=${partial.schema}`);
    assert(JSON.stringify(partial.applied) === JSON.stringify(["clause:tax.quick_deduction#bound"]),
      `applied=${JSON.stringify(partial.applied)}`);
    assert(partial.rejected.length === 0, `rejected 应为空，实为 ${JSON.stringify(partial.rejected)}`);
    assert(JSON.stringify(partial.pending) === JSON.stringify(["clause:tax.upper_bracket"]),
      `未裁定构造应进 pending，实为 ${JSON.stringify(partial.pending)}`);
    const partialAst = parse(partial.text, { dialect: legalDialect });
    assert(partialAst.clauses.length === 1, `pending 新增子句不得静默合入（子句数=${partialAst.clauses.length}）`);
    const partialQuick = partialAst.clauses[0];
    assert(canonicalFieldValue(partialQuick, "bound") === "bound_exclusive", "已接受构造应合入 bound_exclusive");
    assert(canonicalFieldValue(partialQuick, "threshold") === "36000", "未接受构造应保持基线 threshold 36000");
    assert(partialQuick.text?.value === parse(baseText).clauses[0].text.value, "未改动 text 应保持基线");

    const full = applyDiffDecisions(baseText, proposedText, [
      { id: "clause:tax.quick_deduction#bound", decision: "accept", reason: "确认改用排本数口径" },
      { id: "clause:tax.upper_bracket", decision: "reject", reason: "下一档改动本轮不合入" },
    ], { dialect: legalDialect, adjudicator: "裁定者甲", decidedAt: "2026-12-27T10:00:00.000Z" });
    assert(JSON.stringify(full.applied) === JSON.stringify(["clause:tax.quick_deduction#bound"]), `full.applied=${JSON.stringify(full.applied)}`);
    assert(JSON.stringify(full.rejected) === JSON.stringify(["clause:tax.upper_bracket"]), `full.rejected=${JSON.stringify(full.rejected)}`);
    assert(full.pending.length === 0, `full.pending=${JSON.stringify(full.pending)}`);
    const fullAst = parse(full.text, { dialect: legalDialect });
    assert(fullAst.clauses.length === 1 && fullAst.clauses[0].id === "tax.quick_deduction",
      "reject 的新增子句不得合入");
    assert(canonicalFieldValue(fullAst.clauses[0], "bound") === "bound_exclusive", "accept 的 bound 改动应合入");
    assertAdjudicationRecord(full.record, {
      kind: "construction-diff",
      total: diff.changes.length,
      adjudicator: "裁定者甲",
      label: "A2 构造级 diff 裁定记录",
    });
    const boundDecision = full.record.adjudications.find((a) => a.itemId === "clause:tax.quick_deduction#bound");
    assert(boundDecision?.decision === "accept" && boundDecision.decidedAt === "2026-12-27T10:00:00.000Z",
      "构造级裁定记录缺 bound 的 accept 决定/时间");

    // reject 全量 → 合入结果回到基线（绝不静默合入 AI 改动）
    const allRejected = applyDiffDecisions(baseText, proposedText, [
      { id: "clause:tax.quick_deduction#bound", decision: "reject", reason: "保留基线口径" },
      { id: "clause:tax.upper_bracket", decision: "reject", reason: "暂不合入" },
    ], { adjudicator: "裁定者甲", decidedAt: "2026-12-27T10:01:00.000Z" });
    const rejectedAst = parse(allRejected.text, { dialect: legalDialect });
    assert(rejectedAst.clauses.length === 1 && canonicalFieldValue(rejectedAst.clauses[0], "bound") === "bound_inclusive",
      "全部 reject 后合入结果应保持基线 bound_inclusive 且无新增子句");

    // 非法/未知决定报错；同面 round-trip：合入文本仍是同一解析器可读的 .ainl 语法
    const throws = (fn, pattern, label) => {
      let threw = null;
      try { fn(); } catch (err) { threw = err; }
      assert(threw && pattern.test(String(threw?.message ?? threw)), `${label} 应抛错匹配 ${pattern}，实为 ${threw?.message ?? "未抛错"}`);
    };
    throws(
      () => applyDiffDecisions(baseText, proposedText, [{ id: "clause:nope", decision: "accept", reason: "x" }], { adjudicator: "a" }),
      /unknown diff item/,
      "未知 diff 项",
    );
    throws(
      () => applyDiffDecisions(baseText, proposedText, [{ id: "clause:tax.quick_deduction#bound", decision: "maybe", reason: "x" }], { adjudicator: "a" }),
      /invalid diff decision/,
      "非法决定",
    );
    throws(
      () => applyDiffDecisions(baseText, proposedText, [{ id: "clause:tax.quick_deduction#bound", decision: "accept", reason: "x" }], {}),
      /adjudicator/,
      "缺裁定者",
    );
    throws(
      () => applyDiffDecisions(baseText, proposedText, [{ id: "clause:tax.quick_deduction#bound", decision: "accept" }], { adjudicator: "a" }),
      /reason/,
      "缺理由",
    );
    const reserialized = formatSpec(parse(partial.text));
    assert(diffSpec(partial.text, reserialized, { dialect: legalDialect }).changes.length === 0,
      "合入文本经 formatSpec 再序列化后与原文本语义不一致（同面 round-trip 失败）");

    // 真实 CLI 路径：diff 呈现 → 逐构造决定落盘 → 合入文本 / 裁定记录回读
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ainl-a2-"));
    try {
      const cli = path.join(ROOT, "research", "ai-native-language", "diff.mjs");
      const baseFile = path.join(dir, "base.ainl");
      const proposedFile = path.join(dir, "proposed.ainl");
      fs.writeFileSync(baseFile, baseText);
      fs.writeFileSync(proposedFile, proposedText);
      const diffRun = runCli([cli, "--base", baseFile, "--proposed", proposedFile, "--json"]);
      assert(diffRun.status === 0, `CLI diff 退出 ${diffRun.status}: ${(diffRun.stderr || diffRun.stdout).trim()}`);
      const cliDiff = JSON.parse(diffRun.stdout);
      assert(cliDiff.changes?.length === 2, `CLI diff 改动数=${cliDiff.changes?.length}`);
      const decisionsFile = path.join(dir, "decisions.json");
      fs.writeFileSync(decisionsFile, JSON.stringify([
        { id: "clause:tax.quick_deduction#bound", decision: "accept", reason: "确认改用排本数口径" },
        { id: "clause:tax.upper_bracket", decision: "reject", reason: "下一档改动本轮不合入" },
      ], null, 2));
      const mergedFile = path.join(dir, "merged.ainl");
      const recordFile = path.join(dir, "record.json");
      const applyRun = runCli([
        cli, "--base", baseFile, "--proposed", proposedFile,
        "--decisions", decisionsFile, "--adjudicator", "裁定者甲",
        "--out", mergedFile, "--record", recordFile,
      ]);
      assert(applyRun.status === 0, `CLI 逐构造裁定退出 ${applyRun.status}: ${(applyRun.stderr || applyRun.stdout).trim()}`);
      const cliMerged = fs.readFileSync(mergedFile, "utf8");
      const cliMergedAst = parse(cliMerged, { dialect: legalDialect });
      assert(cliMergedAst.clauses.length === 1 && canonicalFieldValue(cliMergedAst.clauses[0], "bound") === "bound_exclusive",
        "CLI 合入文本应只保留 tax.quick_deduction 且 bound=bound_exclusive");
      const cliRecord = JSON.parse(fs.readFileSync(recordFile, "utf8"));
      assertAdjudicationRecord(cliRecord, {
        kind: "construction-diff",
        total: 2,
        adjudicator: "裁定者甲",
        label: "A2 CLI 构造级 diff 裁定记录",
      });
      assert(cliRecord.summary.rejected === 1 && cliRecord.summary.applied === 1,
        `CLI 记录 summary applied/rejected=${cliRecord.summary.applied}/${cliRecord.summary.rejected}`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }

    return `构造级 diff ${diff.changes.length} 条改动（bound 字段 before→after + 新增子句）；逐构造 accept/reject 与 pending 保基线生效；合入文本同 .ainl 语法可回读；裁定记录 construction-diff 落盘；CLI 落盘回读一致`;
  },
};

const check = CHECKS[`${story}.${scenario}`];
if (!check) {
  console.error(`fail: unknown scenario ${story}.${scenario}（判据未定义，不是 pass）`);
  process.exit(2);
}
console.log(`pass ${story}.${scenario}: ${check()}`);