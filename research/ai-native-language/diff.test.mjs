import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { applyDiffDecisions, canonicalFieldValue, diffSpec, formatDiff, formatSpec } from "./diff.mjs";
import { diagnose, parse } from "./diagnose.mjs";

const BASE = `# AI 生成的待审规格（基线）
clause tax.quick_deduction
  text "全年应纳税所得额超过36000元至144000元的部分，预扣率为10%"
  modality permission possibility
  bound unspecified
  threshold 36000
end`;

const PROPOSED = `# AI 生成的新一版规格（人审）
clause tax.quick_deduction
  text "全年应纳税所得额超过36000元至144000元的部分，预扣率为10%"
  modality permission
  bound bound_inclusive
  threshold 36000
end
clause tax.upper_bracket
  text "超过144000元至300000元的部分，预扣率为20%"
  modality obligation
  bound bound_exclusive
  threshold 144000
end`;

test("construction-diff: AI 规格改动以构造级 diff 呈现，逐构造列出 before/after 与定位", () => {
  const diff = diffSpec(BASE, PROPOSED);
  assert.equal(diff.schema, "ai-native-construction-diff/1");
  assert.equal(diff.changes.length, 3, JSON.stringify(diff.changes, null, 2));
  const byId = new Map(diff.changes.map((c) => [c.id, c]));
  const modality = byId.get("clause:tax.quick_deduction#modality");
  assert.ok(modality);
  assert.equal(modality.kind, "field");
  assert.equal(modality.field, "modality");
  assert.equal(modality.action, "change");
  assert.equal(modality.before, "permission possibility");
  assert.equal(modality.after, "permission");
  const bound = byId.get("clause:tax.quick_deduction#bound");
  assert.ok(bound);
  assert.equal(bound.kind, "field");
  assert.equal(bound.field, "bound");
  assert.equal(bound.before, "unspecified");
  assert.equal(bound.after, "bound_inclusive");
  const added = byId.get("clause:tax.upper_bracket");
  assert.ok(added);
  assert.equal(added.kind, "clause");
  assert.equal(added.action, "add");
  assert.equal(added.before, null);
  assert.equal(added.after.threshold, 144000);
  // unchanged fields/constructions must not appear
  assert.ok(!byId.has("clause:tax.quick_deduction#text"));
  assert.ok(!byId.has("clause:tax.quick_deduction#threshold"));
  assert.deepEqual(
    { total: diff.summary.total, clausesAdded: diff.summary.clausesAdded, clausesRemoved: diff.summary.clausesRemoved, fieldsChanged: diff.summary.fieldsChanged },
    { total: 3, clausesAdded: 1, clausesRemoved: 0, fieldsChanged: 2 },
  );
  const human = formatDiff(diff);
  assert.match(human, /tax\.quick_deduction/);
  assert.match(human, /permission possibility → permission/);
  assert.match(human, /bound_inclusive/);
  assert.match(human, /\+ clause tax\.upper_bracket/);
  // same surface: every diff item locates a construction in the AI-proposed .ainl text
  for (const c of diff.changes) assert.ok(Number.isInteger(c.line) && c.line >= 1);
});

test("construction-diff-adjudicate: 人可逐构造接受/拒绝，合入结果仍是同一份 .ainl 规格文本", () => {
  const result = applyDiffDecisions(BASE, PROPOSED, [
    { id: "clause:tax.quick_deduction#modality", decision: "accept", reason: "「可以」在税则语境确定为许可" },
    { id: "clause:tax.quick_deduction#bound", decision: "reject", reason: "未确认「超过」是否排本数，保留待议" },
    { id: "clause:tax.upper_bracket", decision: "accept", reason: "增补下一档区间" },
  ], { adjudicator: "裁定者甲", decidedAt: "2026-12-27T10:00:00.000Z" });
  assert.equal(result.schema, "ai-native-construction-diff-apply/1");
  assert.deepEqual(result.applied.sort(), [
    "clause:tax.quick_deduction#modality",
    "clause:tax.upper_bracket",
  ].sort());
  assert.deepEqual(result.rejected, ["clause:tax.quick_deduction#bound"]);
  assert.deepEqual(result.pending, []);
  const ast = parse(result.text);
  assert.equal(ast.clauses.length, 2);
  const quick = ast.clauses.find((c) => c.id === "tax.quick_deduction");
  assert.equal(canonicalFieldValue(quick, "modality"), "permission"); // accepted
  assert.equal(canonicalFieldValue(quick, "bound"), "unspecified"); // rejected -> base kept
  const upper = ast.clauses.find((c) => c.id === "tax.upper_bracket");
  assert.ok(upper);
  assert.equal(canonicalFieldValue(upper, "bound"), "bound_exclusive");
  // rejected construction must not leak into merged spec; checker still flags the unresolved bound
  const codes = diagnose(result.text).map((d) => d.code);
  assert.deepEqual(codes, ["BOUND_UNSPECIFIED"]);
  // decisions are on record (裁定留痕), tied to the construction they adjudicate
  assert.equal(result.record.schema, "ai-native-adjudication-record/1");
  assert.equal(result.record.kind, "construction-diff");
  assert.equal(result.record.adjudications.length, 3);
  const boundDecision = result.record.adjudications.find((a) => a.itemId === "clause:tax.quick_deduction#bound");
  assert.equal(boundDecision.decision, "reject");
  assert.equal(boundDecision.adjudicator, "裁定者甲");
  assert.equal(boundDecision.decidedAt, "2026-12-27T10:00:00.000Z");
  assert.ok(boundDecision.reason.length > 0);
});

test("construction-diff-adjudicate: 未裁定构造保持基线不静默合入；非法/未知决定报错", () => {
  const partial = applyDiffDecisions(BASE, PROPOSED, {
    "clause:tax.quick_deduction#modality": { decision: "accept", reason: "确认许可情态" },
  }, { adjudicator: "裁定者乙", decidedAt: "2026-12-27T10:05:00.000Z" });
  assert.deepEqual(partial.applied, ["clause:tax.quick_deduction#modality"]);
  assert.deepEqual(partial.rejected, []);
  assert.deepEqual(partial.pending.sort(), ["clause:tax.quick_deduction#bound", "clause:tax.upper_bracket"].sort());
  const merged = parse(partial.text).clauses;
  assert.equal(merged.length, 1, "pending added clause must not be silently merged");
  assert.equal(canonicalFieldValue(merged[0], "modality"), "permission");
  assert.equal(canonicalFieldValue(merged[0], "bound"), "unspecified");
  assert.throws(
    () => applyDiffDecisions(BASE, PROPOSED, [{ id: "clause:nope", decision: "accept", reason: "x" }], { adjudicator: "a" }),
    /unknown diff item/,
  );
  assert.throws(
    () => applyDiffDecisions(BASE, PROPOSED, [{ id: "clause:tax.quick_deduction#modality", decision: "maybe", reason: "x" }], { adjudicator: "a" }),
    /invalid diff decision/,
  );
  assert.throws(
    () => applyDiffDecisions(BASE, PROPOSED, [{ id: "clause:tax.quick_deduction#modality", decision: "accept", reason: "x" }], {}),
    /adjudicator/,
  );
  assert.throws(
    () => applyDiffDecisions(BASE, PROPOSED, [{ id: "clause:tax.quick_deduction#modality", decision: "accept" }], { adjudicator: "a" }),
    /reason/,
  );
});

test("formatSpec round-trip: 合入后的规格文本仍由同一解析器解析（人机同面）", () => {
  const text = formatSpec(parse(PROPOSED));
  const ast = parse(text);
  assert.equal(ast.clauses.length, 2);
  assert.deepEqual(ast.clauses.map((c) => c.id), ["tax.quick_deduction", "tax.upper_bracket"]);
  for (const c of ast.clauses) assert.equal(typeof c.text.value, "string");
  // identical spec text yields empty construction-level diff
  const empty = diffSpec(PROPOSED, text);
  assert.equal(empty.changes.length, 0);
  assert.equal(formatDiff(empty), "construction diff: no changes\n");
});

test("cli-json: 末尾 --json 布尔标志输出构造级 diff JSON（不被当空值吞掉）", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ainl-diff-cli-"));
  try {
    const base = path.join(dir, "base.ainl");
    const proposed = path.join(dir, "proposed.ainl");
    fs.writeFileSync(base, BASE, "utf8");
    fs.writeFileSync(proposed, PROPOSED, "utf8");
    const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), "diff.mjs");
    const out = spawnSync(process.execPath, [cli, "--base", base, "--proposed", proposed, "--json"], { encoding: "utf8", timeout: 30_000 });
    assert.equal(out.status, 0, out.stderr || out.stdout);
    const diff = JSON.parse(out.stdout);
    assert.equal(diff.schema, "ai-native-construction-diff/1");
    assert.equal(diff.changes.length, 3);
    assert.ok(diff.changes.some((c) => c.id === "clause:tax.quick_deduction#bound"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});