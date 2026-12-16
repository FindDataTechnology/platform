// ── test-ci-rerun-aggregator: aggregate-gate shape → full rerun ──────────────
//
// Run with: node --test scripts/test-ci-rerun-aggregator.mjs
//
// Real-data anchor (2026-12-16, snapshot 2b3c52498): a 33-job run where every
// e2e shard and unit shard succeeded and ONLY the aggregator red
// ("11 reds exceed the measured flake band (10)"). `gh run rerun --failed`
// re-runs just that aggregator over the same shard artifacts — same input,
// same verdict, rerun budget wasted. Job name taken verbatim from
// .github/workflows/ci.yml (`e2e (all shards — flake budget + lane coverage)`).

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { decideRerun, rerunArgsFor } from "./lib/ci-rerun.mjs";

const AGGREGATOR = "e2e (all shards — flake budget + lane coverage)";

function job(name, conclusion, runId) {
  return { name, status: "completed", conclusion, runId };
}

describe("decideRerun: aggregate-gate shape selects FULL rerun", () => {
  test("real shape: 32 green jobs + 1 aggregate red → full, named rerun_full_aggregator", () => {
    const runs = [];
    for (let i = 0; i < 32; i++) runs.push(job(`unit-${i}`, "success", "777"));
    runs.push(job(AGGREGATOR, "failure", "777"));
    const r = decideRerun({ runs, seen: new Set() });
    assert.deepEqual(r.rerun, ["777"]);
    assert.deepEqual(r.full, ["777"]);
    assert.match(r.reason, /rerun_full_aggregator/);
  });

  test("aggregator named plainly 'aggregator' also detected", () => {
    const runs = [job("lint", "success", "1"), job("test aggregator", "failure", "1")];
    const r = decideRerun({ runs, seen: new Set() });
    assert.deepEqual(r.full, ["1"]);
  });

  test("Chinese 汇总 job name detected", () => {
    const runs = [job("构建", "success", "1"), job("汇总闸", "failure", "1")];
    const r = decideRerun({ runs, seen: new Set() });
    assert.deepEqual(r.full, ["1"]);
  });

  test("aggregator red but a real shard also red → NOT full (--failed economy kept)", () => {
    const runs = [
      job(AGGREGATOR, "failure", "1"),
      job("e2e (shard 2/4)", "failure", "1"),
      job("e2e (shard 1/4)", "success", "1"),
    ];
    const r = decideRerun({ runs, seen: new Set() });
    assert.deepEqual(r.rerun, ["1"]);
    assert.equal(r.full, undefined);
    assert.doesNotMatch(r.reason, /rerun_full_aggregator/);
  });
});

describe("decideRerun: negative — single plain job failure keeps --failed", () => {
  test("one unit shard red among greens → no full, legacy reason shape", () => {
    const runs = [
      job("unit (shard 3/8)", "failure", "42"),
      job("unit (shard 1/8)", "success", "42"),
      job(AGGREGATOR, "success", "42"),
    ];
    const r = decideRerun({ runs, seen: new Set() });
    assert.deepEqual(r, { rerun: ["42"], reason: "first-attempt-failure: 42" });
  });

  test("aggregate hint never fires on a lone failing job with no green dominators", () => {
    const runs = [job("aggregator", "failure", "9")];
    const r = decideRerun({ runs, seen: new Set() });
    assert.equal(r.full, undefined);
  });

  test("already-rerun aggregate run is not reselected (one-shot budget)", () => {
    const runs = [job("x", "success", "5"), job(AGGREGATOR, "failure", "5")];
    const r = decideRerun({ runs, seen: new Set(["rerun:5"]) });
    assert.deepEqual(r, { rerun: [], reason: "no-first-attempt-failures" });
  });
});

describe("rerunArgsFor: the two decisions produce the two gh argv shapes", () => {
  test("aggregate shape → FULL rerun argv (no --failed)", () => {
    const runs = [job("unit (shard 1/8)", "success", "42"), job(AGGREGATOR, "failure", "42")];
    const d = decideRerun({ runs, seen: new Set() });
    assert.deepEqual(rerunArgsFor(d, "42", "FindDataTechnology/platform"),
      ["run", "rerun", "42", "-R", "FindDataTechnology/platform"]);
  });

  test("single failing shard → --failed rerun argv (negative case)", () => {
    const runs = [job("unit (shard 3/8)", "failure", "43"), job(AGGREGATOR, "success", "43")];
    const d = decideRerun({ runs, seen: new Set() });
    assert.equal(d.full, undefined);
    assert.deepEqual(rerunArgsFor(d, "43", "FindDataTechnology/platform"),
      ["run", "rerun", "43", "--failed", "-R", "FindDataTechnology/platform"]);
  });
});
