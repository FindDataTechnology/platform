// facet-retro-collector — L3 retro.* mapping, empty-snapshot honesty, CLI failure isolation.
import test from "node:test";
import assert from "node:assert/strict";
import { RETRO_METRIC_IDS, mapRetroMetrics, retroCollector } from "./facet-retro-collector.js";
import { getOntologyMetric } from "./facet-metric-ontology.js";

const source = {
  settled_total: 39,
  settled_ok: 15,
  settle_ok_rate: 0.38,
  rework_cards: 3,
  rework_rate: 0.08,
  first_pass_cards: 14,
  first_pass_rate: 0.93,
  gate_total: 8,
  gate_pass: 0,
  gate_pass_code: null,
  closings_total: 83,
  timeout_events: 0,
};

test("mapRetroMetrics maps all 12 retro.* ontology ids and keeps null denominator as null", () => {
  const metrics = mapRetroMetrics({ report: { metrics: source } });
  assert.deepEqual(Object.keys(metrics).sort(), [...RETRO_METRIC_IDS].sort());
  assert.equal(Object.keys(metrics).length, 12);
  assert.equal(metrics["retro.settled_total"].value, 39);
  assert.equal(metrics["retro.settle_ok_rate"].value, 0.38);
  assert.equal(metrics["retro.gate_pass_code"].value, null);
  for (const id of RETRO_METRIC_IDS) {
    const ont = getOntologyMetric(id);
    assert.equal(metrics[id].unit, ont.unit, `${id} unit`);
    assert.equal(metrics[id].direction, ont.direction, `${id} direction`);
  }
});

test("mapRetroMetrics rejects an empty report instead of pretending zeros", () => {
  assert.throws(() => mapRetroMetrics({ report: { metrics: {} } }), /无快照指标/);
  assert.throws(() => mapRetroMetrics({ report: null }), /无快照指标/);
});

test("retroCollector invokes tide retro report --json and parses output with preamble", async () => {
  let seen = null;
  const c = retroCollector({
    run: (cmd, args) => {
      seen = { cmd, args };
      return `[paths] warning\n${JSON.stringify({ report: { metrics: source } })}\n`;
    },
  });
  const out = await c.collect();
  assert.equal(c.id, "tide-retro");
  assert.equal(c.layer, "L3-tide-flow-quality");
  assert.deepEqual(seen, { cmd: "tide", args: ["retro", "report", "--json"] });
  assert.equal(out.metrics["retro.closings_total"].value, 83);
});

test("retroCollector wraps command failures with command context", async () => {
  const c = retroCollector({ run: () => { throw new Error("boom"); } });
  await assert.rejects(async () => c.collect(), /tide retro report 不可用（tide retro report --json）：boom/);
});