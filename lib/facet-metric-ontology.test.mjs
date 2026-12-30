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
  assert.equal(v.counts.metrics, 62); // 8 host + 12 L1 + 13 tide + 12 retro + 5 commitment + 6 blueprint + 6 capability
  assert.equal(v.counts.entities, 7);
  assert.equal(ONTOLOGY_METRICS.length, 62);
  assert.equal(ONTOLOGY_RELATIONS.length, 15);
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
  const retroKeys = ["settled_total","settled_ok","settle_ok_rate","rework_cards","rework_rate","first_pass_cards","first_pass_rate","gate_total","gate_pass","gate_pass_code","closings_total","timeout_events"];
  const retroMetrics = Object.fromEntries(retroKeys.map((k) => [k, k === "gate_pass_code" ? null : 1]));
  const reg = builtinRegistry({
    statfs: () => ({ bsize: 4096, blocks: 1000, bavail: 500 }),
    tide: { run: () => JSON.stringify({ ok: true, metrics: tideMetrics }) },
    retro: { run: () => JSON.stringify({ report: { metrics: retroMetrics } }) },
    commitment: { run: () => JSON.stringify({ metrics: { declared_coverage: { value: 0 }, chain_completeness: { value: null }, evidence_reproducibility: { value: null }, decision_coverage: { value: null }, hard_gate_blocks: { value: 0 } } }) },
    blueprint: { buildBoard: async () => ({ gateSource: "ledger", boards: [{ kpis: { total: 10, verified: 2, blocked: 1, ready: 5, draft: 2 } }] }) },
    capability: {
      read: () => ({
        attribution: {
          totals: { snapshots: 2, executions: 2, evidenceExecutions: 2, ledgerExecutions: 0, pass: 1, fail: 1, unknown: 0 },
          costDeviation: { overestimated: 0, aligned: 1, underestimated: 0, unknown: 0 },
          excludedReasons: { permission: 0, other: 0 },
        },
        proposals: { count: 1 },
      }),
    },
    platform: {
      probe: async (url) => (url.endsWith("/api/health")
        ? { status: 200, json: { ok: true }, latencyMs: 3 }
        : { status: 200, json: { ok: true, requests1m: 2, qps1m: 0.03, errorRate5m: 0, latencyP50Ms: 5, latencyP95Ms: 9, rssBytes: 1000, uptimeSec: 100 }, latencyMs: 2 }),
      lookupPid: () => 123,
      readProc: () => ({ rssBytes: 1000, uptimeSec: 100 }),
      readLog: () => "[facet] listening\nError: boom\n",
    },
  });
  const snap = await collectSnapshot({ registry: reg });
  const flat = flattenMetrics(snap);
  const cov = ontologyCoverage(Object.keys(flat));
  assert.deepEqual(cov.missing, []);
  assert.deepEqual(cov.stale, []);
  assert.equal(cov.ok, true);
  assert.equal(cov.emitted, 62); // 8 host + 12 L1 + 13 tide + 12 retro + 5 commitment + 6 blueprint + 6 capability
  assert.equal(flat["retro.gate_pass_code"].value, null);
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

test("layers summary: all five layers wired (L3 17/17, L4 6/6); no remaining gaps", () => {
  const by = Object.fromEntries(ontologyLayersSummary().map((l) => [l.layer, l]));
  assert.equal(by["L0-resource"].wired, 8);
  assert.equal(by["L1-platform"].wired, 12);
  assert.equal(by["L1-platform"].total, 12);
  assert.equal(by["L1-platform"].gap, null);
  assert.equal(by["L2-tide-execution"].wired, 13);
  assert.equal(by["L3-tide-flow-quality"].total, 17);
  assert.equal(by["L3-tide-flow-quality"].wired, 17);
  assert.equal(by["L3-tide-flow-quality"].gap, null);
  assert.equal(by["L4-outcome"].total, 12);
  assert.equal(by["L4-outcome"].wired, 12);
  assert.equal(by["L4-outcome"].gap, null);
  assert.equal(listOntologyMetrics({ layer: "L2-tide-execution" }).length, 13);
  assert.equal(listOntologyMetrics({ layer: "L4-outcome" }).length, 12);
  assert.equal(listOntologyMetrics({ layer: "L1-platform" }).length, 12);
});

test("facet metrics ontology CLI: JSON payload ok with counts, --layer filters", async () => {
  const logs = [];
  const orig = console.log; console.log = (s) => logs.push(String(s));
  try {
    assert.equal(await metricsMain(["ontology", "--json"]), 0);
    const payload = JSON.parse(logs.at(-1));
    assert.equal(payload.ok, true);
    assert.equal(payload.schema, "facet-metric-ontology/v1");
    assert.equal(payload.counts.metrics, 62);
    assert.equal(payload.coverage, null);
    logs.length = 0;
    assert.equal(await metricsMain(["ontology", "--json", "--layer", "L2-tide-execution"]), 0);
    assert.equal(JSON.parse(logs.at(-1)).metrics.length, 13);
    logs.length = 0;
    assert.equal(await metricsMain(["ontology"]), 0);
    assert.match(logs[0], /facet-metric-ontology\/v1/);
  } finally { console.log = orig; }
});
