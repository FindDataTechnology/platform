import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createDialectExtension, diagnose } from "./diagnose.mjs";
import {
  ADJUDICATION_DECISIONS,
  EQUIVALENCE_CODES,
  adjudicateEquivalence,
  extractStatuteFacts,
  judgeEquivalenceReport,
  parseChineseNumber,
  reviewEquivalence,
  writeAdjudicationRecord,
} from "./equivalence.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SAMPLES = path.join(HERE, "samples", "equivalence");
const read = (name) => fs.readFileSync(path.join(SAMPLES, name), "utf8");
const legalDialect = createDialectExtension({
  name: "legal",
  constructs: [
    { id: "legal.tax_bracket", concepts: ["税率档", "速算扣除数"] },
    { id: "legal.sentencing_tier", concepts: ["量刑档位", "sentencing_tier"] },
  ],
});

test("equivalence-review: 无差异空报告判红", () => {
  const report = reviewEquivalence({
    statuteText: "本表适用。",
    specText: `clause tax.table_scope\n  text "本表适用"\nend\n`,
  });
  assert.equal(report.schema, "ai-native-equivalence-report/1");
  assert.deepEqual(report.differences, []);
  assert.equal(report.ok, false);
  assert.equal(report.verdict, "red");
  assert.equal(report.code, "EQUIVALENCE_REPORT_EMPTY");
  // an empty report object is red too — never vacuous green
  const judged = judgeEquivalenceReport({ schema: "ai-native-equivalence-report/1", differences: [], adjudications: [] });
  assert.equal(judged.ok, false);
  assert.equal(judged.verdict, "red");
  assert.equal(judged.code, "EQUIVALENCE_REPORT_EMPTY");
  // even a pair whose constructs fully line up yields an EMPTY difference list → still red
  const aligned = reviewEquivalence({
    statuteText: "应当对超过100元至200元的部分征税",
    specText: `clause demo.band\n  text "应当对超过100元至200元的部分征税"\n  modality obligation\n  bound bound_exclusive\n  range 100 200\nend\n`,
  });
  assert.deepEqual(aligned.differences, []);
  assert.equal(aligned.ok, false);
  assert.equal(aligned.verdict, "red");
  assert.equal(aligned.code, "EQUIVALENCE_REPORT_EMPTY");
});

test("equivalence-review: 真实个税法条 + 方言规格至少产生一条需裁定差异，裁定留痕", () => {
  const statuteText = read("tax.statute.txt");
  const specText = read("tax.dialect.ainl");
  // dialect spec is kernel-clean under the legal extension
  assert.deepEqual(diagnose(specText, { dialect: legalDialect }), []);
  const report = reviewEquivalence({ statuteText, specText, dialect: legalDialect });
  assert.equal(report.schema, "ai-native-equivalence-report/1");
  assert.ok(report.differences.length >= 1, "equivalence review must produce at least one adjudicable difference");
  const codes = new Set(report.differences.map((d) => d.code));
  assert.ok(codes.has("EQUIV_BOUND_MISMATCH"), [...codes].join(","));
  assert.ok(codes.has("EQUIV_RANGE_INCOMPLETE"), [...codes].join(","));
  assert.ok(codes.has("EQUIV_MODALITY_UNGROUNDED"), [...codes].join(","));
  assert.ok(codes.has("EQUIV_VALUE_UNENCODED"), [...codes].join(","));
  for (const d of report.differences) {
    assert.equal(d.clauseId, "tax.quick_deduction");
    assert.equal(d.requiresAdjudication, true);
    assert.equal(d.adjudicated, false);
    assert.ok(d.id && d.question);
    assert.ok(d.statute && d.spec);
    assert.ok(EQUIVALENCE_CODES.includes(d.code));
  }
  // before adjudication: not green, explicitly waiting for human adjudication
  assert.equal(report.ok, false);
  assert.equal(report.verdict, "needs_adjudication");
  assert.equal(report.code, "ADJUDICATION_PENDING");

  // adjudicate each difference one by one (等价 / 修正 / 上报)
  const decisions = report.differences.map((d, i) => ({
    differenceId: d.id,
    decision: ADJUDICATION_DECISIONS[i % ADJUDICATION_DECISIONS.length],
    reason: `逐条裁定：${d.code}`,
  }));
  const decided = adjudicateEquivalence(report, decisions, { adjudicator: "裁定者甲", decidedAt: "2026-12-27T11:00:00.000Z" });
  assert.equal(decided.ok, true);
  assert.equal(decided.verdict, "adjudicated");
  assert.equal(decided.adjudications.length, report.differences.length);
  for (const d of decided.differences) assert.equal(d.adjudicated, true);
  for (const a of decided.adjudications) {
    assert.equal(a.adjudicator, "裁定者甲");
    assert.equal(a.decidedAt, "2026-12-27T11:00:00.000Z");
    assert.ok(a.reason.includes("逐条裁定"));
    assert.ok(ADJUDICATION_DECISIONS.includes(a.decision));
  }
  // 裁定留痕 persisted on disk
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ainl-eq-"));
  const recordFile = path.join(dir, "tax.adjudication.json");
  writeAdjudicationRecord(recordFile, decided);
  const saved = JSON.parse(fs.readFileSync(recordFile, "utf8"));
  assert.equal(saved.schema, "ai-native-adjudication-record/1");
  assert.equal(saved.kind, "equivalence-review");
  assert.equal(saved.summary.total, report.differences.length);
  assert.equal(saved.summary.adjudicated, report.differences.length);
  assert.equal(saved.summary.adjudicators[0], "裁定者甲");
  assert.equal(saved.adjudications.length, report.differences.length);
  assert.ok(saved.statute.text.includes("36000"));
  assert.ok(saved.spec.text.includes("tax.quick_deduction"));
  fs.rmSync(dir, { recursive: true, force: true });

  // adjudication validation: unknown/duplicate/invalid/vacuous decisions are rejected
  assert.throws(
    () => adjudicateEquivalence(report, [{ differenceId: "nope", decision: "equivalent", reason: "x" }], { adjudicator: "a" }),
    /unknown difference/,
  );
  assert.throws(
    () => adjudicateEquivalence(report, [{ differenceId: report.differences[0].id, decision: "whatever", reason: "x" }], { adjudicator: "a" }),
    /invalid adjudication decision/,
  );
  assert.throws(
    () => adjudicateEquivalence(report, [{ differenceId: report.differences[0].id, decision: "equivalent", reason: "x" }], {}),
    /adjudicator/,
  );
  assert.throws(
    () => adjudicateEquivalence(report, [{ differenceId: report.differences[0].id, decision: "equivalent" }], { adjudicator: "a" }),
    /reason/,
  );
  const once = adjudicateEquivalence(report, [{ differenceId: report.differences[0].id, decision: "equivalent", reason: "x" }], { adjudicator: "a" });
  assert.throws(
    () => adjudicateEquivalence(once, [{ differenceId: report.differences[0].id, decision: "amend", reason: "y" }], { adjudicator: "b" }),
    /already adjudicated/,
  );
  assert.throws(
    () => adjudicateEquivalence({ schema: "ai-native-equivalence-report/1", differences: [], adjudications: [] }, [{ differenceId: "x", decision: "equivalent", reason: "x" }], { adjudicator: "a" }),
    /empty equivalence report/,
  );
});

test("equivalence-review: 量刑档真实法条（中文数字）产生需裁定差异且 bound 口径一致不误报", () => {
  assert.equal(parseChineseNumber("三"), 3);
  assert.equal(parseChineseNumber("十"), 10);
  assert.equal(parseChineseNumber("十二"), 12);
  assert.equal(parseChineseNumber("三百六十"), 360);
  const facts = extractStatuteFacts("判处三年以上十年以下有期徒刑");
  assert.equal(facts.intervals.length, 1);
  assert.equal(facts.intervals[0].low, 3);
  assert.equal(facts.intervals[0].high, 10);
  assert.equal(facts.intervals[0].expectedBound, "bound_inclusive");
  const report = reviewEquivalence({
    statuteText: read("sentencing.statute.txt"),
    specText: read("sentencing.dialect.ainl"),
    dialect: legalDialect,
  });
  assert.ok(report.differences.length >= 1);
  const codes = report.differences.map((d) => d.code);
  assert.ok(codes.includes("EQUIV_RANGE_INCOMPLETE"), codes.join(","));
  assert.ok(codes.includes("EQUIV_MODALITY_UNGROUNDED"), codes.join(","));
  assert.ok(!codes.includes("EQUIV_BOUND_MISMATCH"), "以上/以下 口径与 bound_inclusive 一致，不应误报");
  assert.equal(report.verdict, "needs_adjudication");
});

test("equivalence-cli: 末尾 --json 布尔标志输出评审报告 JSON；空报告退出码非零", () => {
  const cli = path.join(HERE, "equivalence.mjs");
  const out = spawnSync(process.execPath, [
    cli,
    "--statute", path.join(SAMPLES, "tax.statute.txt"),
    "--spec", path.join(SAMPLES, "tax.dialect.ainl"),
    "--dialect", "legal.tax_bracket",
    "--json",
  ], { encoding: "utf8", timeout: 30_000 });
  assert.equal(out.status, 0, out.stderr || out.stdout);
  const report = JSON.parse(out.stdout);
  assert.equal(report.schema, "ai-native-equivalence-report/1");
  assert.ok(report.differences.length >= 1);
  assert.equal(report.verdict, "needs_adjudication");

  // 0 差异空报告判红：CLI 退出码非零
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ainl-eq-empty-"));
  try {
    const statute = path.join(dir, "empty.statute.txt");
    const spec = path.join(dir, "aligned.ainl");
    fs.writeFileSync(statute, "应当对超过100元至200元的部分征税", "utf8");
    fs.writeFileSync(spec, `clause demo.aligned\n  text "应当对超过100元至200元的部分征税"\n  modality obligation\n  bound bound_exclusive\n  range 100 200\nend\n`, "utf8");
    const red = spawnSync(process.execPath, [cli, "--statute", statute, "--spec", spec, "--json"], { encoding: "utf8", timeout: 30_000 });
    assert.notEqual(red.status, 0, "空报告应判红（退出码非零）");
    const redReport = JSON.parse(red.stdout);
    assert.equal(redReport.verdict, "red");
    assert.equal(redReport.code, "EQUIVALENCE_REPORT_EMPTY");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});