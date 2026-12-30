import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_CALIBRATION_SAMPLES, calibrateMarketingSamples } from "./marketing-calibration.js";

test("营销信号基准样例校准通过（正常/空/部分失败/出口失败）", () => {
  const report = calibrateMarketingSamples();
  assert.equal(report.ok, true);
  assert.equal(report.checked, 4);
  assert.equal(report.passed, 4);
  assert.deepEqual(report.differences, []);
  const byId = Object.fromEntries(report.results.map((r) => [r.id, r.actual]));
  assert.equal(byId["ok-two-signals"].status, "ok");
  assert.equal(byId["empty-query"].status, "empty");
  assert.equal(byId["partial-egress"].status, "partial");
  assert.equal(byId["failed-egress"].status, "failed");
  assert.equal(byId["failed-egress"].failed_hop, "egress");
});

test("基准被篡改时校准失败并逐项列出差异", () => {
  const samples = DEFAULT_CALIBRATION_SAMPLES.map((s) => ({ ...s, expected: { ...s.expected } }));
  samples[0].expected.lead_count = 99;
  samples[1].expected.status = "failed";
  const report = calibrateMarketingSamples({ samples });
  assert.equal(report.ok, false);
  assert.equal(report.differences.length, 2);
  assert.ok(report.differences.some((d) => d.sample === "ok-two-signals" && d.field === "lead_count"));
  assert.ok(report.differences.some((d) => d.sample === "empty-query" && d.field === "status"));
});
