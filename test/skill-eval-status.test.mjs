// Candidate evaluation status derivation (openspec: honest-skill-eval-status).
// The tuning page and the owner inbox must read the same row the same way.
import test from "node:test";
import assert from "node:assert/strict";
import { evalDisplayStatusOf, unevaluableReasonOf } from "../packages/core/src/lib/skill-eval-status.ts";

test("candidate with no report is 'unevaluated', never 'queued'", () => {
  assert.equal(evalDisplayStatusOf({ status: "candidate", evalReport: null }), "unevaluated");
});

test("candidate whose report errors on a missing scenario prompt is 'unevaluable'", () => {
  const report = { error: "scenario prompt is required (the evidence scene)" };
  assert.equal(evalDisplayStatusOf({ status: "candidate", evalReport: report }), "unevaluable");
  assert.equal(unevaluableReasonOf(report, true), report.error);
});

test("candidate that errored for another reason stays honestly 'unevaluated'", () => {
  const report = { error: "evaluation crashed" };
  assert.equal(evalDisplayStatusOf({ status: "candidate", evalReport: report }), "unevaluated");
  assert.equal(unevaluableReasonOf(report, true), null);
});

test("candidate that ran and did not pass is 'failed'", () => {
  assert.equal(evalDisplayStatusOf({ status: "candidate", evalReport: { passed: false, reason: "lost A/B" } }), "failed");
});

test("candidate whose report passed reads 'passed'", () => {
  assert.equal(evalDisplayStatusOf({ status: "candidate", evalReport: { passed: true } }), "passed");
});

test("decided rows keep their state", () => {
  assert.equal(evalDisplayStatusOf({ status: "evaluated", evalReport: { passed: true } }), "passed");
  assert.equal(evalDisplayStatusOf({ status: "promoted", evalReport: { passed: true } }), "promoted");
  assert.equal(evalDisplayStatusOf({ status: "rejected", evalReport: null }), "rejected");
});
