#!/usr/bin/env node
// ── test-flow-policy-rollback: 三处开关回落演练（task 4.1）────────────────────
//
// Verify that when the rollback switches are flipped, the card-flow policy
// falls back to EXACTLY the legacy (pre-change) behavior. This is the "rehearsal"
// from design.md §Migration step 4: flip the switches, prove parity.
//
// Three switches:
//   1. permits=maxLive single segment → global-only admission;
//   2. suppression off → no segment-switch deferral (all promotions admitted);
//   3. worker per-card → each card gets its own worker (no cross-card reuse).
//
// The parity proof uses the real 2026-12-13 02:28 ledger snapshot from the
// prototype kernel — same snapshot that made the criterion fire RED under the
// current policy. Under rollback it MUST produce the same admitted list as
// `globalOnlyAdmit` (criterion-must-fire-on-real-data, applied to the rollback).
//
// Run: node --test scripts/test-flow-policy-rollback.mjs

import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_SEGMENT_PERMITS, globalOnlyAdmit } from "../openspec/changes/tide-card-flow-pipeline/prototype/flow-policy.mjs";
import { DEFAULT_SEGMENT_PERMITS as PROD_DEFAULT, SEGMENTS, flowAdmit, flowRollbackConfig, legacyAdmit } from "./tide-drive.mjs";

// ── real snapshot (task_ledger 2026-12-13 02:28 CST, NOWMS=1797100077509) ────
const SNAPSHOT = {
  demand: { implement: 19, review: 10, verify: 4, merge: 3 },
  used: { implement: 3, review: 1, verify: 2, merge: 0 },
  globalFree: 4, // maxLive 10 - running 6
};

// ── switch 1: permits rollback → global-only admission ──────────────────────

test("flowRollbackConfig: all off by default, all on with TIDE_FLOW_ROLLBACK=1", () => {
  const normal = flowRollbackConfig({});
  assert.deepEqual(normal, { permitsOff: false, suppressionOff: false, workerPerCard: false });

  const rolled = flowRollbackConfig({ TIDE_FLOW_ROLLBACK: "1" });
  assert.deepEqual(rolled, { permitsOff: true, suppressionOff: true, workerPerCard: true });
});

test("flowRollbackConfig: individual switches work independently", () => {
  const permitsOnly = flowRollbackConfig({ TIDE_SEGMENT_PERMITS: "off" });
  assert.equal(permitsOnly.permitsOff, true);
  assert.equal(permitsOnly.suppressionOff, false);
  assert.equal(permitsOnly.workerPerCard, false);

  const workerOnly = flowRollbackConfig({ TIDE_SEGMENT_RESIDENT: "0" });
  assert.equal(workerOnly.workerPerCard, true);
  assert.equal(workerOnly.permitsOff, false);

  const suppressOnly = flowRollbackConfig({ TIDE_SEGMENT_SWITCH_SUPPRESS: "off" });
  assert.equal(suppressOnly.suppressionOff, true);
});

test("legacyAdmit matches reference globalOnlyAdmit on real snapshot", () => {
  const legacy = legacyAdmit(SNAPSHOT);
  const reference = globalOnlyAdmit(SNAPSHOT);
  assert.deepEqual(legacy.admitted, reference.admitted);
  assert.deepEqual(legacy.refused, reference.refused);
});

test("flowAdmit under full rollback == globalOnlyAdmit (逐卡相等)", () => {
  const result = flowAdmit({ ...SNAPSHOT, env: { TIDE_FLOW_ROLLBACK: "1" } });
  const expected = globalOnlyAdmit(SNAPSHOT);
  assert.deepEqual(result.admitted, expected.admitted,
    `admitted mismatch: got ${JSON.stringify(result.admitted)}, expected ${JSON.stringify(expected.admitted)}`);
  assert.deepEqual(result.refused, expected.refused,
    `refused mismatch: got ${JSON.stringify(result.refused)}, expected ${JSON.stringify(expected.refused)}`);
});

test("flowAdmit under permits-only rollback == globalOnlyAdmit", () => {
  const result = flowAdmit({ ...SNAPSHOT, env: { TIDE_SEGMENT_PERMITS: "off" } });
  const expected = globalOnlyAdmit(SNAPSHOT);
  assert.deepEqual(result, expected);
});

test("flowAdmit without rollback uses segment admission (differs from legacy on real snapshot)", () => {
  const result = flowAdmit({ ...SNAPSHOT, env: {} });
  const legacy = globalOnlyAdmit(SNAPSHOT);
  // Segment admission spreads across segments; legacy feeds implement first.
  assert.notDeepEqual(result.admitted, legacy.admitted,
    "with features on, admission must differ from legacy — otherwise the gate is dead code");
  // And it must actually admit exactly globalFree cards.
  assert.equal(result.admitted.length, SNAPSHOT.globalFree);
});

test("flowAdmit rollback with empty demand → no admits, no refuses", () => {
  const result = flowAdmit({ demand: {}, globalFree: 4, env: { TIDE_FLOW_ROLLBACK: "1" } });
  assert.deepEqual(result, { admitted: [], refused: [] });
});

test("flowAdmit rollback with globalFree=0 → all refused, none admitted", () => {
  const result = flowAdmit({ ...SNAPSHOT, globalFree: 0, env: { TIDE_FLOW_ROLLBACK: "1" } });
  assert.equal(result.admitted.length, 0);
  assert.equal(result.refused.length,
    SNAPSHOT.demand.implement + SNAPSHOT.demand.review + SNAPSHOT.demand.verify + SNAPSHOT.demand.merge);
});

// ── default permits consistency with reference kernel ───────────────────────

test("prod DEFAULT_SEGMENT_PERMITS matches reference kernel", () => {
  assert.deepEqual(PROD_DEFAULT, DEFAULT_SEGMENT_PERMITS);
  assert.equal(SEGMENTS.reduce((a, s) => a + PROD_DEFAULT[s], 0), 10);
});

// ── switch 2 & 3: config surface exists and is readable ─────────────────────

test("suppression rollback switch names the legacy behavior (no deferral)", () => {
  const c = flowRollbackConfig({ TIDE_SEGMENT_SWITCH_SUPPRESS: "off" });
  assert.equal(c.suppressionOff, true, "suppression off → planSegmentTurns with high cap → no events");
  // The actual deferral function lives in the prototype (not in whitelist);
  // this test pins that the PRODUCTION config surface exposes the switch.
});

test("worker rollback switch matches lib/segment-worker.js semantics", () => {
  const on = flowRollbackConfig({});
  const off = flowRollbackConfig({ TIDE_SEGMENT_RESIDENT: "0" });
  assert.equal(on.workerPerCard, false, "default = resident worker");
  assert.equal(off.workerPerCard, true, "TIDE_SEGMENT_RESIDENT=0 = per-card worker (legacy)");
});

test("full rollback on real snapshot: admitted segments in legacy order", () => {
  const result = flowAdmit({ ...SNAPSHOT, env: { TIDE_FLOW_ROLLBACK: "1" } });
  // Legacy walks segments in order: implement (19 demand) eats all 4 slots.
  assert.deepEqual(result.admitted.map((a) => a.segment), ["implement", "implement", "implement", "implement"]);
});
