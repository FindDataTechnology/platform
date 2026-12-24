// facet-blueprint-collector — L4 blueprint_progress aggregation and honesty guards.
import test from "node:test";
import assert from "node:assert/strict";
import { BLUEPRINT_METRIC_IDS, mapBlueprintProgress, blueprintProgressCollector } from "./facet-blueprint-collector.js";
import { getOntologyMetric } from "./facet-metric-ontology.js";

const boardFixture = {
  gateSource: "ledger",
  boards: [
    { product: { id: "p1" }, kpis: { total: 10, verified: 2, blocked: 1, ready: 5, draft: 2 } },
    { product: { id: "p2" }, kpis: { total: 7, verified: 1, blocked: 2, ready: 3, draft: 1 } },
  ],
};

test("mapBlueprintProgress sums board kpis into six blueprint.* ontology metrics", () => {
  const metrics = mapBlueprintProgress(boardFixture);
  assert.deepEqual(Object.keys(metrics).sort(), [...BLUEPRINT_METRIC_IDS].sort());
  assert.equal(metrics["blueprint.stories_total"].value, 17);
  assert.equal(metrics["blueprint.stories_verified"].value, 3);
  assert.equal(metrics["blueprint.stories_verified_rate"].value, 0.176);
  assert.equal(metrics["blueprint.stories_blocked"].value, 3);
  assert.equal(metrics["blueprint.stories_ready"].value, 8);
  assert.equal(metrics["blueprint.stories_draft"].value, 3);
  for (const id of BLUEPRINT_METRIC_IDS) {
    const ont = getOntologyMetric(id);
    assert.equal(metrics[id].unit, ont.unit, `${id} unit`);
    assert.equal(metrics[id].direction, ont.direction, `${id} direction`);
  }
});

test("mapBlueprintProgress: zero stories gives null rate, unavailable ledger / parse errors throw", () => {
  const empty = mapBlueprintProgress({ gateSource: "ledger", boards: [{ kpis: { total: 0, verified: 0, blocked: 0, ready: 0, draft: 0 } }] });
  assert.equal(empty["blueprint.stories_verified_rate"].value, null);
  assert.throws(() => mapBlueprintProgress({ gateSource: "unavailable: no pg", boards: boardFixture.boards }), /台账不可用/);
  assert.throws(() => mapBlueprintProgress({ gateSource: "ledger", boards: [] }), /无蓝图/);
  assert.throws(() => mapBlueprintProgress({ gateSource: "ledger", boards: [{ sourceFile: "product-blueprints/x.yaml", parseError: "bad yaml" }] }), /YAML 解析失败/);
});

test("blueprintProgressCollector uses injected buildBoard and passes root/env through", async () => {
  let seen = null;
  const c = blueprintProgressCollector({
    root: "/srv/fake-root",
    env: { FACET_WORKSPACE_ROOT: "/ignored-when-root-given" },
    buildBoard: async (opts) => { seen = opts; return boardFixture; },
  });
  const out = await c.collect();
  assert.equal(c.id, "blueprint-progress");
  assert.equal(c.layer, "L4-outcome");
  assert.equal(seen.root, "/srv/fake-root");
  assert.equal(out.metrics["blueprint.stories_verified"].value, 3);
});