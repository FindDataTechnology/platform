// openspec facet-metrics-ontology — ontology validation + collector coverage (can go red/green).
import test from "node:test";
import assert from "node:assert/strict";
import { ONTOLOGY_METRICS, ONTOLOGY_RELATIONS, validateOntology, ontologyCoverage, ontologyLayersSummary, listOntologyMetrics } from "./facet-metric-ontology.js";
import { builtinRegistry, collectSnapshot, flattenMetrics } from "./facet-metrics.js";
import { metricsMain } from "../facet/cli/metrics-commands.mjs";

const TIDE_IDS = ["done_cards","sessions","sessions_per_done_card","median_claim_to_settle_min","stale_reap","timeout_events","forced_redo","refusals","refusals_max_live","queued_cards","ready_cards","blocked_cards","live_sessions"];

test("ontology v1 validates: unique ids, known layers, directions, units, definitions, formulas, sources", () => {
  const v = validateOntology();
  assert.deepEqual(v.errors, []);
  assert.equal(v.ok, true);
  assert.equal(v.counts.metrics, 33); // 8 host + 13 tide + 12 retro
  assert.equal(v.counts.entities, 4);
  assert.equal(ONTOLOGY_METRICS.length, 33);
  assert.ok(ONTOLOGY_RELATIONS.length >= 8);
});

test("negative: duplicate id / bad layer / bad direction / unknown entity / relation to undeclared metric are caught", () => {
  const bad = {
    entities: [{ id: "e1", layer: "L0-resource" }],
    metrics: [
      { id: "a", layer: "L9-unknown", entity: "e1", unit: "n", direction: "sideways", definition: "d", formula: "f", source: "s" },
      { id: "a", layer: "L0-resource", entity: "ghost", unit: "", direction: "up", definition: "", formula: "", source: "" },
    ],
    relations: [{ type: "derived_from", from: "a", to: ["nope"] }],
  };
  const v = validateOntology(bad);
  assert.equal(v.ok, false);
  const joined = v.errors.join("\n");
  assert.match(joined, /重复指标 id: a/);
  assert.match(joined, /未知层/);
  assert.match(joined, /direction 非/);
  assert.match(joined, /未知实体 ghost/);
  assert.match(joined, /缺 unit/);
  assert.match(joined, /relation to 未声明: nope/);
});

test("collector coverage (green): everything host+tide emit is declared, every wired declaration is emitted", async () => {
  const tideMetrics = Object.fromEntries(TIDE_IDS.map((id) => [id, 1]));
  const reg = builtinRegistry({
    statfs: () => ({ bsize: 4096, blocks: 1000, bavail: 500 }),
    tide: { run: () => JSON.stringify({ ok: true, metrics: tideMetrics }) },
  });
  const snap = await collectSnapshot({ registry: reg });
  const flat = flattenMetrics(snap);
  const cov = ontologyCoverage(Object.keys(flat));
  assert.deepEqual(cov.missing, []);
  assert.deepEqual(cov.stale, []);
  assert.equal(cov.ok, true);
  assert.equal(cov.emitted, 21);
  // units agree between collector output and ontology declaration
  for (const m of ONTOLOGY_METRICS.filter((x) => x.wired)) assert.equal(flat[m.id].unit, m.unit, `${m.id} unit`);
});

test("collector coverage (red): undeclared emitted metric and missing wired metric are both reported", () => {
  const cov = ontologyCoverage(["host.load1", "mystery.metric"]);
  assert.equal(cov.ok, false);
  assert.deepEqual(cov.missing, ["mystery.metric"]);
  assert.ok(cov.stale.includes("tide.done_cards"));
  assert.ok(cov.stale.includes("host.uptime_sec"));
});

test("layers summary: L0 8/8 wired, L2 13/13 wired, L3 0/12 declared-not-wired, L1/L4 gaps documented", () => {
  const by = Object.fromEntries(ontologyLayersSummary().map((l) => [l.layer, l]));
  assert.equal(by["L0-resource"].wired, 8);
  assert.equal(by["L2-tide-execution"].wired, 13);
  assert.equal(by["L3-tide-flow-quality"].total, 12);
  assert.equal(by["L3-tide-flow-quality"].wired, 0);
  assert.match(by["L1-platform"].gap, /无 collector/);
  assert.match(by["L4-outcome"].gap, /无 collector/);
  assert.equal(listOntologyMetrics({ layer: "L2-tide-execution" }).length, 13);
});

test("facet metrics ontology CLI: JSON payload ok with counts, --layer filters", async () => {
  const logs = [];
  const orig = console.log; console.log = (s) => logs.push(String(s));
  try {
    assert.equal(await metricsMain(["ontology", "--json"]), 0);
    const payload = JSON.parse(logs.at(-1));
    assert.equal(payload.ok, true);
    assert.equal(payload.schema, "facet-metric-ontology/v1");
    assert.equal(payload.counts.metrics, 33);
    assert.equal(payload.coverage, null);
    logs.length = 0;
    assert.equal(await metricsMain(["ontology", "--json", "--layer", "L2-tide-execution"]), 0);
    assert.equal(JSON.parse(logs.at(-1)).metrics.length, 13);
    logs.length = 0;
    assert.equal(await metricsMain(["ontology"]), 0);
    assert.match(logs[0], /facet-metric-ontology\/v1/);
  } finally { console.log = orig; }
});
