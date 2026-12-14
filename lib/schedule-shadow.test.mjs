// lib/schedule-shadow.test.mjs —— tide-coordinator-scheduling 1.1 纯函数红绿对照。
// 验收：shadow-compare-pure / plan-schema-guard（node --test lib/schedule-shadow.test.mjs）。
// 判据源：openspec/changes/tide-coordinator-scheduling/specs/tide-coordinator-scheduling/spec.md
//   Scenario: shadow compares against mechanical order
//   —— 一致率与分歧清单可回放；负例：计划为空时一致率 0 且分歧=全部机械项。
import test from "node:test";
import assert from "node:assert/strict";

import { compareSchedule, validatePlan } from "./schedule-shadow.mjs";

const plan = (...batches) => ({ batches: batches.map((changes) => ({ changes })) });

// ── compareSchedule ─────────────────────────────────────────────────────────

test("agree: 批边界不同不算分歧，launch 顺序一致即全一致", () => {
  const r = compareSchedule({
    mechanical: ["ch-a", "ch-b", "ch-c", "ch-d"],
    proposed: plan(["ch-a", "ch-b"], ["ch-c", "ch-d"]),
  });
  assert.equal(r.agreementRate, 1);
  assert.equal(r.agree, 4);
  assert.deepEqual(r.disagree, []);
});

test("missing: 机械有、计划缺的项归 missing", () => {
  const r = compareSchedule({
    mechanical: ["ch-a", "ch-b", "ch-c"],
    proposed: plan(["ch-a", "ch-b"]),
  });
  assert.deepEqual(r.disagree, [{ changeId: "ch-c", kind: "missing", mechanicalIndex: 2 }]);
  assert.equal(r.agree, 2);
  assert.equal(r.agreementRate, 2 / 3);
});

test("extra: 计划多出来的项归 extra（不算一致）", () => {
  const r = compareSchedule({
    mechanical: ["ch-a", "ch-b"],
    proposed: plan(["ch-a", "ch-b", "ch-x"]),
  });
  assert.deepEqual(r.disagree, [{ changeId: "ch-x", kind: "extra", planIndex: 2 }]);
  assert.equal(r.agreementRate, 2 / 3);
});

test("order: 同集合但 launch 顺序不同归 order，带双侧下标可回放", () => {
  const r = compareSchedule({
    mechanical: ["ch-a", "ch-b"],
    proposed: plan(["ch-b", "ch-a"]),
  });
  assert.equal(r.agree, 0);
  assert.equal(r.agreementRate, 0);
  assert.deepEqual(r.disagree, [
    { changeId: "ch-a", kind: "order", mechanicalIndex: 0, planIndex: 1 },
    { changeId: "ch-b", kind: "order", mechanicalIndex: 1, planIndex: 0 },
  ]);
});

test("三种分歧形态分别归类（同一拍内并存）", () => {
  const r = compareSchedule({
    mechanical: ["ch-a", "ch-b", "ch-c"],
    proposed: plan(["ch-b", "ch-x", "ch-a"]),
  });
  const kinds = Object.fromEntries(r.disagree.map((d) => [d.changeId, d.kind]));
  assert.deepEqual(kinds, { "ch-b": "order", "ch-a": "order", "ch-c": "missing", "ch-x": "extra" });
});

test("负例：proposed 为空时一致率 0 且 disagree=全部机械项（不静默通过）", () => {
  const mechanical = ["ch-a", "ch-b", "ch-c"];
  for (const proposed of [undefined, null, {}, { batches: [] }]) {
    const r = compareSchedule({ mechanical, proposed });
    assert.equal(r.agreementRate, 0);
    assert.equal(r.agree, 0);
    assert.deepEqual(
      r.disagree,
      mechanical.map((changeId, i) => ({ changeId, kind: "missing", mechanicalIndex: i })),
    );
  }
});

test("双侧皆空 = 无排期事项，判一致（不产生假分歧）", () => {
  const r = compareSchedule({ mechanical: [], proposed: plan() });
  assert.equal(r.agreementRate, 1);
  assert.deepEqual(r.disagree, []);
});

// ── validatePlan ────────────────────────────────────────────────────────────

const CANDIDATES = ["ch-a", "ch-b"];

test("validatePlan: 合法计划通过", () => {
  const r = validatePlan(plan(["ch-a"], ["ch-b"]), { candidateChangeIds: CANDIDATES });
  assert.deepEqual(r, { ok: true, errors: [] });
});

test("validatePlan: 批次引用非候选 changeId 即拒收", () => {
  const r = validatePlan(plan(["ch-a", "ch-ghost"]), { candidateChangeIds: CANDIDATES });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes("ch-ghost")), r.errors.join("; "));
});

test("proposer 边界：含立案/新 change 字段的计划拒收", () => {
  for (const bad of [
    { batches: [{ changes: ["ch-a"] }], newChanges: ["proposal-x"] },
    { batches: [{ changes: ["ch-a"], createChange: { name: "x" } }] },
  ]) {
    const r = validatePlan(bad, { candidateChangeIds: CANDIDATES });
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.ok(r.errors.some((e) => /newChanges|createChange/.test(e)), r.errors.join("; "));
  }
});

test("validatePlan: 结构不合（无 batches / 空 changes / 跨批重复）拒收", () => {
  assert.equal(validatePlan(null, { candidateChangeIds: CANDIDATES }).ok, false);
  assert.equal(validatePlan({}, { candidateChangeIds: CANDIDATES }).ok, false);
  assert.equal(validatePlan(plan([]), { candidateChangeIds: CANDIDATES }).ok, false);
  const dup = validatePlan(plan(["ch-a"], ["ch-a"]), { candidateChangeIds: CANDIDATES });
  assert.equal(dup.ok, false);
  assert.ok(dup.errors.some((e) => e.includes("ch-a")), dup.errors.join("; "));
});
