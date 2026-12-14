// ── test-tide-ci-rerun: unit tests for ci-rerun decision logic ───────────────
//
// Run with: node --test scripts/test-tide-ci-rerun.mjs

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { decideRerun, NON_FAILURE_CONCLUSIONS, filterSnapshotRuns } from "./lib/ci-rerun.mjs";

function makeRun(overrides = {}) {
  return {
    name: "CI",
    status: "completed",
    conclusion: "failure",
    runId: "123456789",
    ...overrides,
  };
}

describe("decideRerun", () => {
  test("returns empty when no runs", () => {
    const result = decideRerun({ runs: [], seen: new Set() });
    assert.deepEqual(result, { rerun: [], reason: "no-first-attempt-failures" });
  });

  test("returns empty when all runs are success", () => {
    const runs = [makeRun({ conclusion: "success", runId: "1" })];
    const result = decideRerun({ runs, seen: new Set() });
    assert.deepEqual(result, { rerun: [], reason: "no-first-attempt-failures" });
  });

  test("returns empty when run is cancelled", () => {
    const runs = [makeRun({ conclusion: "cancelled", runId: "1" })];
    const result = decideRerun({ runs, seen: new Set() });
    assert.deepEqual(result, { rerun: [], reason: "no-first-attempt-failures" });
  });

  test("returns empty when run is skipped", () => {
    const runs = [makeRun({ conclusion: "skipped", runId: "1" })];
    const result = decideRerun({ runs, seen: new Set() });
    assert.deepEqual(result, { rerun: [], reason: "no-first-attempt-failures" });
  });

  test("returns empty when run is neutral", () => {
    const runs = [makeRun({ conclusion: "neutral", runId: "1" })];
    const result = decideRerun({ runs, seen: new Set() });
    assert.deepEqual(result, { rerun: [], reason: "no-first-attempt-failures" });
  });

  test("returns empty when run has no runId", () => {
    const runs = [makeRun({ conclusion: "failure", runId: null })];
    const result = decideRerun({ runs, seen: new Set() });
    assert.deepEqual(result, { rerun: [], reason: "no-first-attempt-failures" });
  });

  test("returns empty when run is still pending (not completed)", () => {
    const runs = [makeRun({ status: "in_progress", conclusion: null, runId: "1" })];
    const result = decideRerun({ runs, seen: new Set() });
    assert.deepEqual(result, { rerun: [], reason: "no-first-attempt-failures" });
  });

  test("reruns a first-attempt failure", () => {
    const runs = [makeRun({ conclusion: "failure", runId: "123" })];
    const result = decideRerun({ runs, seen: new Set() });
    assert.deepEqual(result, { rerun: ["123"], reason: "first-attempt-failure: 123" });
  });

  test("reruns timed_out conclusion", () => {
    const runs = [makeRun({ conclusion: "timed_out", runId: "456" })];
    const result = decideRerun({ runs, seen: new Set() });
    assert.deepEqual(result, { rerun: ["456"], reason: "first-attempt-failure: 456" });
  });

  test("reruns action_required conclusion", () => {
    const runs = [makeRun({ conclusion: "action_required", runId: "789" })];
    const result = decideRerun({ runs, seen: new Set() });
    assert.deepEqual(result, { rerun: ["789"], reason: "first-attempt-failure: 789" });
  });

  test("reruns stale conclusion", () => {
    const runs = [makeRun({ conclusion: "stale", runId: "999" })];
    const result = decideRerun({ runs, seen: new Set() });
    assert.deepEqual(result, { rerun: ["999"], reason: "first-attempt-failure: 999" });
  });

  test("does NOT rerun a run already in seen (rerun:<runId> marker)", () => {
    const runs = [makeRun({ conclusion: "failure", runId: "123" })];
    const seen = new Set(["rerun:123"]);
    const result = decideRerun({ runs, seen });
    assert.deepEqual(result, { rerun: [], reason: "no-first-attempt-failures" });
  });

  test("does NOT rerun a second time for same runId", () => {
    const runs = [makeRun({ conclusion: "failure", runId: "123" })];
    const seen = new Set(["rerun:123", "red:abc123"]);
    const result = decideRerun({ runs, seen });
    assert.deepEqual(result, { rerun: [], reason: "no-first-attempt-failures" });
  });

  test("job-level duplicates of one workflow run rerun once (17 check-runs → 5 job rows same runId)", () => {
    const runs = [
      makeRun({ name: "unit-1", conclusion: "failure", runId: "490" }),
      makeRun({ name: "unit-2", conclusion: "failure", runId: "490" }),
      makeRun({ name: "unit-3", conclusion: "failure", runId: "490" }),
    ];
    const result = decideRerun({ runs, seen: new Set() });
    assert.deepEqual(result.rerun, ["490"]);
  });

  test("reruns multiple failing runs at once", () => {
    const runs = [
      makeRun({ conclusion: "failure", runId: "111" }),
      makeRun({ conclusion: "timed_out", runId: "222" }),
      makeRun({ conclusion: "action_required", runId: "333" }),
    ];
    const result = decideRerun({ runs, seen: new Set() });
    assert.deepEqual(result.rerun.sort(), ["111", "222", "333"].sort());
    assert.match(result.reason, /first-attempt-failure/);
  });

  test("mixes: only reruns first-attempt failures, skips already-rerun and non-failures", () => {
    const runs = [
      makeRun({ conclusion: "failure", runId: "111" }),           // should rerun
      makeRun({ conclusion: "failure", runId: "222" }),           // already rerun
      makeRun({ conclusion: "success", runId: "333" }),           // success
      makeRun({ conclusion: "cancelled", runId: "444" }),         // cancelled
      makeRun({ conclusion: "failure", runId: "555" }),           // should rerun
      makeRun({ status: "in_progress", conclusion: null, runId: "666" }), // pending
    ];
    const seen = new Set(["rerun:222"]);
    const result = decideRerun({ runs, seen });
    assert.deepEqual(result.rerun.sort(), ["111", "555"].sort());
  });

  test("accepts seen as array (back-compat with state.processed)", () => {
    const runs = [makeRun({ conclusion: "failure", runId: "123" })];
    const result = decideRerun({ runs, seen: ["rerun:123"] });
    assert.deepEqual(result, { rerun: [], reason: "no-first-attempt-failures" });
  });

  test("NON_FAILURE_CONCLUSIONS 是排除清单：未知失败形态（startup_failure）也拿得到那次重跑", () => {
    assert.ok(NON_FAILURE_CONCLUSIONS.has("success"));
    assert.ok(NON_FAILURE_CONCLUSIONS.has("skipped"));
    assert.ok(NON_FAILURE_CONCLUSIONS.has("neutral"));
    assert.ok(NON_FAILURE_CONCLUSIONS.has("cancelled"));
    for (const c of ["failure", "timed_out", "action_required", "stale", "startup_failure"]) {
      assert.ok(!NON_FAILURE_CONCLUSIONS.has(c), c);
    }
    // 判据真跑一次：startup_failure 的 run 进入重跑名单（旧 allowlist 会漏）
    const runs = [{ name: "CI", status: "completed", conclusion: "startup_failure", runId: "999" }];
    assert.deepEqual(decideRerun({ runs, seen: [] }).rerun, ["999"]);
  });
});
describe("filterSnapshotRuns: 快照判据域 = push 触发面", () => {
  test("nightly(app-build) 红不进判据，push 面照常", () => {
    const runs = [
      { name: "CI", status: "completed", conclusion: "success", event: "push" },
      { name: "app-build", status: "completed", conclusion: "failure", event: "schedule" },
    ];
    const judged = filterSnapshotRuns(runs);
    assert.equal(judged.length, 1);
    assert.equal(judged[0].name, "CI");
  });
  test("unknown event 保守包含（判官不得静默收窄）", () => {
    const judged = filterSnapshotRuns([{ name: "x", status: "completed", conclusion: "failure", event: null }]);
    assert.equal(judged.length, 1);
  });
  test("workflow_dispatch 算快照面（手动重跑仍是判词）", () => {
    const judged = filterSnapshotRuns([{ name: "y", status: "completed", conclusion: "success", event: "workflow_dispatch" }]);
    assert.equal(judged.length, 1);
  });
});
