#!/usr/bin/env node
// ── test-tide-eval-delta: tide-* merge 卡的 eval-delta 闸门 ───────────────────
// ACCEPTANCE: node --test scripts/test-tide-eval-delta.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { runTideGate, parseEvalDelta, EVAL_DELTA_CHECK_ID } from "../server/tide-gate.js";

const PASS_PROBES = {
  ci: async () => ({ status: "pass" }),
  acceptance: async () => [{ id: "a1", status: "pass", evidence: "node --test" }],
  openspecValidate: async () => ({ status: "pass" }),
};

const mergeTask = (change) => ({
  taskId: `bl-${change}--merge`,
  fileWhitelist: ["lib/a.js"],
});

const DELTA_TEXT = `Merge landed.

eval delta:
done_cards_aligned: 18 → 21 (+16.7%)
gate_pass_code: 95.5% → 95.5% (±0)
slot_hours_per_card: 5.85 → 5.2 (-11%)
`;

test("parseEvalDelta: 段内 >=2 个指标才算数", () => {
  assert.deepEqual(parseEvalDelta(DELTA_TEXT), {
    done_cards_aligned: "18 → 21 (+16.7%)",
    gate_pass_code: "95.5% → 95.5% (±0)",
    slot_hours_per_card: "5.85 → 5.2 (-11%)",
  });
  assert.equal(parseEvalDelta("eval delta: 一句空话"), null);
  assert.equal(parseEvalDelta("merged ok, no section"), null);
});

test("tide-* merge 缺 eval delta → eval-delta unknown（挡住 merge）", async () => {
  const gate = await runTideGate({ task: mergeTask("tide-some-opt"), evidence: { changedFiles: ["lib/a.js"], output: "merged." }, probes: PASS_PROBES });
  const c = gate.checks.find((x) => x.id === EVAL_DELTA_CHECK_ID);
  assert.ok(c, "eval-delta check present on tide-* merge card");
  assert.equal(c.status, "unknown");
  assert.equal(gate.verdict, "unknown");
  assert.equal(gate.missing.includes(EVAL_DELTA_CHECK_ID), true);
});

test("tide-* merge 带 eval delta 段 → pass", async () => {
  const gate = await runTideGate({ task: mergeTask("tide-some-opt"), evidence: { changedFiles: ["lib/a.js"], output: DELTA_TEXT }, probes: PASS_PROBES });
  const c = gate.checks.find((x) => x.id === EVAL_DELTA_CHECK_ID);
  assert.equal(c.status, "pass");
  assert.equal(gate.verdict, "pass");
  assert.equal(c.evidence.delta.done_cards_aligned, "18 → 21 (+16.7%)");
});

test("非 tide-* merge 卡不加 eval-delta 检查", async () => {
  const gate = await runTideGate({ task: mergeTask("bench-as-facet-pack"), evidence: { changedFiles: ["lib/a.js"], output: "merged." }, probes: PASS_PROBES });
  assert.equal(gate.checks.some((x) => x.id === EVAL_DELTA_CHECK_ID), false);
  assert.equal(gate.verdict, "pass");
});

test("显式豁免：TIDE_WAIVE_EVAL=1 → pass 且带 waived 标记", async () => {
  const prev = process.env.TIDE_WAIVE_EVAL;
  process.env.TIDE_WAIVE_EVAL = "1";
  try {
    const gate = await runTideGate({ task: mergeTask("tide-some-opt"), evidence: { changedFiles: ["lib/a.js"], output: "merged." }, probes: PASS_PROBES });
    const c = gate.checks.find((x) => x.id === EVAL_DELTA_CHECK_ID);
    assert.equal(c.status, "pass");
    assert.equal(c.evidence.waived, true);
    assert.equal(c.evidence.source, "env:TIDE_WAIVE_EVAL");
    assert.equal(gate.verdict, "pass");
  } finally {
    if (prev == null) delete process.env.TIDE_WAIVE_EVAL;
    else process.env.TIDE_WAIVE_EVAL = prev;
  }
});