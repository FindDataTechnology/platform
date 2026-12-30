// kernel: capability-attribution.js — attribution metrics + human-approval
// revision drafts (pure functions over tasks/evidence/ledger/catalog arrays).

import test from "node:test";
import assert from "node:assert/strict";
import {
  CAPABILITY_ATTRIBUTION_SCHEMA,
  CAPABILITY_PROPOSALS_SCHEMA,
  DEFAULT_PROPOSAL_THRESHOLDS,
  capabilityAttribution,
  proposeCapabilityRevisions,
} from "./capability-attribution.js";

const CATALOG = [
  { id: "demo-pack:good", pack: "demo-pack", kind: "skill", cost: 100, permissions: [] },
  { id: "demo-pack:flaky", pack: "demo-pack", kind: "skill", cost: 100, permissions: [] },
  { id: "demo-pack:cheap", pack: "demo-pack", kind: "skill", cost: 400, permissions: [] },
  { id: "demo-pack:ghost", pack: "demo-pack", kind: "skill", cost: 50, permissions: [] },
  { id: "demo-pack:gated", pack: "demo-pack", kind: "skill", cost: 30, permissions: ["admin"] },
];

const T0 = Date.parse("2026-12-25T00:00:00.000Z");

function snap(selected, deferred = [], excluded = []) {
  return {
    schema: "capability-set/1",
    goal: "g",
    role: null,
    selected: selected.map((id) => ({ id, pack: "demo-pack", kind: "skill", ref: id.split(":")[1], summary: id, cost: 100, why: "required", score: 0 })),
    deferred,
    excluded,
    budget: { maxTokens: 8000, usedTokens: 100, remainingTokens: 7900 },
    digest: "sha256:test",
  };
}

const ghostDeferred = { id: "demo-pack:ghost", kind: "skill", summary: "ghost", cost: 50, reason: "no_match", origin: "declared" };
const gatedExcluded = { id: "demo-pack:gated", kind: "skill", summary: "gated", reason: "permission", missing: ["admin"] };

function datasetA() {
  const tasks = [
    { id: "t1", updatedAt: T0 + 1, card: { capabilitySet: snap(["demo-pack:good", "demo-pack:flaky"]) } },
    { id: "t2", updatedAt: T0 + 2, card: { capabilitySet: snap(["demo-pack:good", "demo-pack:flaky"], [ghostDeferred], [gatedExcluded]) } },
    {
      id: "t3",
      updatedAt: T0 + 3,
      card: { capabilitySet: snap(["demo-pack:good", "demo-pack:flaky", "demo-pack:cheap"], [ghostDeferred, ghostDeferred], [gatedExcluded]) },
    },
    { id: "t4", updatedAt: T0 + 4, card: { capabilitySet: snap(["demo-pack:good"], [ghostDeferred], [gatedExcluded]) } },
  ];
  const evidence = [
    { taskId: "t1", at: T0 + 10, verdict: { outcome: "fail" }, evidence: { usage: { tokensIn: 300, tokensOut: 100 } }, capabilitySet: { digest: "d1", selected: ["demo-pack:good", "demo-pack:flaky"] } },
    { taskId: "t2", at: T0 + 20, verdict: { outcome: "fail" }, evidence: { usage: { tokensIn: 300, tokensOut: 100 } }, capabilitySet: { digest: "d2", selected: ["demo-pack:good", "demo-pack:flaky"] } },
    { taskId: "t3", at: T0 + 30, verdict: { outcome: "fail" }, evidence: { usage: { tokensIn: 700, tokensOut: 200 } }, capabilitySet: { digest: "d3", selected: ["demo-pack:good", "demo-pack:flaky", "demo-pack:cheap"] } },
    { taskId: "t4", at: T0 + 40, verdict: { outcome: "pass" }, evidence: { usage: { tokensIn: 60, tokensOut: 40 } }, capabilitySet: { digest: "d4", selected: ["demo-pack:good"] } },
  ];
  return { tasks, evidence, ledger: [], catalog: CATALOG };
}

test("capabilityAttribution: joins snapshots, executions, reasons and cost deviation", () => {
  const att = capabilityAttribution(datasetA());
  assert.equal(att.schema, CAPABILITY_ATTRIBUTION_SCHEMA);
  assert.deepEqual(
    { snapshots: att.totals.snapshots, executions: att.totals.executions, pass: att.totals.pass, fail: att.totals.fail, unknown: att.totals.unknown },
    { snapshots: 4, executions: 4, pass: 1, fail: 3, unknown: 0 },
  );
  assert.deepEqual(att.deferredReasons, { no_match: 4, budget: 0, max_optional: 0, other: 0 });
  assert.deepEqual(att.excludedReasons, { permission: 3, other: 0 });
  const byId = Object.fromEntries(att.capabilities.map((c) => [c.id, c]));
  const good = byId["demo-pack:good"];
  assert.equal(good.selectedCount, 4);
  assert.equal(good.executedTaskCount, 4);
  assert.equal(good.enteredExecutionRate, 1);
  assert.equal(good.executionCount, 4);
  assert.equal(good.passCount, 1);
  assert.equal(good.failCount, 3);
  assert.equal(good.acceptancePassRate, 0.25);
  assert.equal(good.avgRealTokens, 200, "(200+200+300+100)/4 = 200");
  assert.equal(good.costDeviationRatio, 1);
  const cheap = byId["demo-pack:cheap"];
  assert.equal(cheap.executionCount, 1);
  assert.equal(cheap.avgRealTokens, 300);
  assert.equal(cheap.costDeviationRatio, -0.25);
  const ghost = byId["demo-pack:ghost"];
  assert.equal(ghost.selectedCount, 0);
  assert.equal(ghost.deferredNoMatchCount, 4);
  assert.equal(ghost.enteredExecutionRate, null);
  const gated = byId["demo-pack:gated"];
  assert.equal(gated.excludedPermissionCount, 3);
  assert.deepEqual(gated.missingPermissions, ["admin"]);
  assert.deepEqual(att.costDeviation, { overestimated: 0, aligned: 1, underestimated: 2, unknown: 2 });
});

test("capabilityAttribution: ledger fills missing usage tokens and stands in for missing evidence (no double count)", () => {
  const tasks = [{ id: "t1", updatedAt: T0 + 1, card: { capabilitySet: snap(["demo-pack:good"]) } }];
  const evidence = [{ taskId: "t1", at: T0 + 5, verdict: { outcome: "pass" }, evidence: { output: "ok" }, capabilitySet: { digest: "d1", selected: ["demo-pack:good"] } }];
  const ledger = [
    { taskId: "t1", ts: new Date(T0 + 5).toISOString(), outcome: "pass", tokens: { in: 100, out: 20 }, capabilitySet: { digest: "d1", selected: ["demo-pack:good"] } },
    // duplicate ledger row for the same task+digest must not create a second execution
    { taskId: "t1", ts: new Date(T0 + 6).toISOString(), outcome: "pass", tokens: { in: 999, out: 999 }, capabilitySet: { digest: "d1", selected: ["demo-pack:good"] } },
    // ledger-only execution (no evidence row for t2)
    { taskId: "t2", ts: new Date(T0 + 7).toISOString(), outcome: "unknown", tokens: { in: 50, out: 50 }, capabilitySet: { digest: "d2", selected: ["demo-pack:good"] } },
  ];
  const att = capabilityAttribution({ tasks, evidence, ledger, catalog: CATALOG });
  assert.equal(att.totals.executions, 2, "one evidence execution + one ledger-only execution");
  assert.equal(att.totals.evidenceExecutions, 1);
  assert.equal(att.totals.ledgerExecutions, 1);
  assert.equal(att.totals.unknown, 1);
  const good = att.capabilities.find((c) => c.id === "demo-pack:good");
  assert.equal(good.executionCount, 2);
  assert.equal(good.realTokensSamples, 2);
  assert.equal(good.avgRealTokens, 110, "(120 + 100) / 2 — first execution tokens came from the ledger row");
});

test("capabilityAttribution: window filters snapshots and executions (invalid window fails closed)", () => {
  const data = datasetA();
  // snapshots at +1..+4, evidence at +10..+40 → [+2, +3] keeps snapshots t2,t3 only
  const att = capabilityAttribution({ ...data, window: { since: T0 + 2, until: T0 + 3 } });
  assert.equal(att.totals.snapshots, 2, "t2 and t3 only");
  assert.equal(att.totals.executions, 0, "all evidence rows are after +3");
  const byId = Object.fromEntries(att.capabilities.map((c) => [c.id, c]));
  assert.equal(byId["demo-pack:good"].selectedCount, 2);
  assert.equal(byId["demo-pack:good"].executionCount, 0);
  assert.equal(byId["demo-pack:good"].enteredExecutionRate, 0, "selected in-window but never executed in-window");
  assert.equal(att.window.since, T0 + 2);
  // [+20, +30] keeps evidence e2,e3 only (executions 2, both fail)
  const execOnly = capabilityAttribution({ ...data, window: { since: T0 + 20, until: T0 + 30 } });
  assert.equal(execOnly.totals.snapshots, 0);
  assert.equal(execOnly.totals.executions, 2);
  assert.equal(execOnly.totals.fail, 2);
  assert.throws(() => capabilityAttribution({ ...data, window: { since: "not-a-date" } }), /window\.since/);
  assert.throws(() => capabilityAttribution({ ...data, window: { since: T0 + 10, until: T0 } }), /must not be after/);
});

test("capabilityAttribution: empty inputs yield a valid empty attribution", () => {
  const att = capabilityAttribution({});
  assert.equal(att.schema, CAPABILITY_ATTRIBUTION_SCHEMA);
  assert.equal(att.totals.executions, 0);
  assert.deepEqual(att.capabilities, []);
  assert.deepEqual(proposeCapabilityRevisions(att).proposals, []);
});

test("proposeCapabilityRevisions: drafts for all four target kinds with evidence and no auto-apply", () => {
  const att = capabilityAttribution(datasetA());
  const doc = proposeCapabilityRevisions(att);
  assert.equal(doc.schema, CAPABILITY_PROPOSALS_SCHEMA);
  const byId = Object.fromEntries(doc.proposals.map((p) => [p.id, p]));
  const targets = new Set(doc.proposals.map((p) => p.target));
  assert.deepEqual([...targets].sort(), ["capability-manifest", "resource", "team-profile"]);

  const reviseGood = byId["prop:capability-manifest:demo-pack:good:revise-capability"];
  assert.ok(reviseGood, "good fails acceptance too often");
  assert.equal(reviseGood.evidence.executionCount, 4);
  assert.equal(reviseGood.evidence.acceptancePassRate, 0.25);
  assert.equal(reviseGood.status, "draft");
  assert.equal(reviseGood.requiresHumanApproval, true);
  assert.equal(reviseGood.requiresIndependentReview, false);

  const costFlaky = byId["prop:capability-manifest:demo-pack:flaky:recalibrate-cost"];
  assert.ok(costFlaky, "flaky declared cost is far from real usage");
  assert.equal(costFlaky.evidence.declaredCost, 100);
  assert.equal(costFlaky.evidence.avgRealTokens, 233);
  assert.ok(costFlaky.evidence.costDeviationRatio > 0.5);

  const ghost = byId["prop:resource:demo-pack:ghost:rewrite-triggers"];
  assert.ok(ghost, "ghost never matched but was deferred as no_match 4 times");
  assert.equal(ghost.evidence.deferredNoMatchCount, 4);
  assert.equal(ghost.evidence.selectedCount, 0);

  const gated = byId["prop:team-profile:demo-pack:gated:request-permission"];
  assert.ok(gated, "gated was excluded for permission 3 times");
  assert.deepEqual(gated.evidence.missingPermissions, ["admin"]);

  // cheap only ran once → neither revise nor cost recalibration
  assert.equal(doc.proposals.some((p) => p.capabilityId === "demo-pack:cheap"), false);
  assert.equal(doc.count, doc.proposals.length);
  assert.equal(doc.count, 6, "good/flaky revise + good/flaky cost + ghost resource + gated team-profile");
  assert.deepEqual(
    doc.proposals.map((p) => p.id),
    [
      "prop:capability-manifest:demo-pack:flaky:recalibrate-cost",
      "prop:capability-manifest:demo-pack:flaky:revise-capability",
      "prop:capability-manifest:demo-pack:good:recalibrate-cost",
      "prop:capability-manifest:demo-pack:good:revise-capability",
      "prop:resource:demo-pack:ghost:rewrite-triggers",
      "prop:team-profile:demo-pack:gated:request-permission",
    ],
  );

  // deterministic ordering + ids
  const again = proposeCapabilityRevisions(att);
  assert.deepEqual(again.proposals.map((p) => p.id), doc.proposals.map((p) => p.id));
});

test("proposeCapabilityRevisions: unknown verdicts produce a verification-system draft needing independent review", () => {
  const ledger = [
    { taskId: "a", ts: new Date(T0 + 1).toISOString(), outcome: "pass", tokens: { in: 100, out: 50 }, capabilitySet: { digest: "d1", selected: ["demo-pack:good"] } },
    { taskId: "b", ts: new Date(T0 + 2).toISOString(), outcome: "unknown", tokens: null, capabilitySet: { digest: "d2", selected: ["demo-pack:good"] } },
  ];
  const att = capabilityAttribution({ ledger, catalog: CATALOG });
  assert.equal(att.totals.executions, 2);
  assert.equal(att.totals.unknown, 1);
  const doc = proposeCapabilityRevisions(att);
  const vs = doc.proposals.find((p) => p.target === "verification-system");
  assert.ok(vs, "unknown rate 0.5 >= 0.34 triggers the verification-system draft");
  assert.equal(vs.capabilityId, null);
  assert.equal(vs.requiresHumanApproval, true);
  assert.equal(vs.requiresIndependentReview, true, "verification criteria changes need layered independent review");
  assert.equal(vs.evidence.unknownExecutions, 1);
  assert.equal(vs.evidence.totalExecutions, 2);
  assert.equal(vs.evidence.unknownRate, 0.5);
  // good: 1 pass 1 unknown → pass rate 0.5, not below threshold
  assert.equal(doc.proposals.some((p) => p.target === "capability-manifest"), false);
});

test("proposeCapabilityRevisions: thresholds are tunable and stricter thresholds produce fewer drafts", () => {
  const att = capabilityAttribution(datasetA());
  const strict = proposeCapabilityRevisions(att, {
    thresholds: { minExecutions: 10, minCostSamples: 10, minDeferredNoMatch: 10, minPermissionExclusions: 10 },
  });
  assert.deepEqual(strict.proposals, []);
  assert.equal(strict.thresholds.minExecutions, 10);
  assert.equal(strict.thresholds.minPassRate, DEFAULT_PROPOSAL_THRESHOLDS.minPassRate);
  assert.throws(() => proposeCapabilityRevisions({}), (err) => err.code === "INVALID_ATTRIBUTION");
  const stamped = proposeCapabilityRevisions(att, { generatedAt: "2026-12-25T00:00:00.000Z" });
  assert.ok(stamped.proposals.every((p) => p.generatedAt === "2026-12-25T00:00:00.000Z"));
});