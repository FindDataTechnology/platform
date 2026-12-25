// Unit tests: lib/facet-capability-collector.js — capability-loop metrics
// collector + ontology agreement + error isolation (no fake zeros).

import test from "node:test";
import assert from "node:assert/strict";
import {
  CAPABILITY_LOOP_WINDOW_MS,
  CAPABILITY_METRIC_IDS,
  capabilityLoopCollector,
  mapCapabilityLoop,
} from "./facet-capability-collector.js";
import { createCollectorRegistry, flattenMetrics } from "./facet-metrics.js";
import { getOntologyMetric, ontologyCoverage } from "./facet-metric-ontology.js";

const loopOf = (over = {}) => ({
  attribution: {
    totals: { snapshots: 5, executions: 4, pass: 3, fail: 1, unknown: 0, ...(over.totals ?? {}) },
    costDeviation: { overestimated: 1, aligned: 2, underestimated: 1, unknown: 0, ...(over.costDeviation ?? {}) },
    excludedReasons: { permission: 2, other: 0, ...(over.excludedReasons ?? {}) },
  },
  proposals: { count: over.proposalsCount ?? 3 },
});

test("mapCapabilityLoop: six capability.* metrics with ontology units/directions; zero executions → null pass rate", () => {
  const m = mapCapabilityLoop(loopOf());
  assert.deepEqual(Object.keys(m).sort(), [...CAPABILITY_METRIC_IDS].sort());
  assert.equal(m["capability.snapshots"].value, 5);
  assert.equal(m["capability.executions"].value, 4);
  assert.equal(m["capability.acceptance_pass_rate"].value, 0.75);
  assert.equal(m["capability.cost_misaligned"].value, 2);
  assert.equal(m["capability.permission_excluded"].value, 2);
  assert.equal(m["capability.proposals_draft"].value, 3);
  for (const id of CAPABILITY_METRIC_IDS) {
    const ont = getOntologyMetric(id);
    assert.ok(ont && ont.wired, `${id} declared wired in ontology`);
    assert.equal(m[id].unit, ont.unit, `${id} unit`);
    assert.equal(m[id].direction, ont.direction, `${id} direction`);
  }
  // no execution yet → pass rate is honestly null (never 0)
  const empty = mapCapabilityLoop({ attribution: { totals: { snapshots: 0, executions: 0, pass: 0 }, costDeviation: {}, excludedReasons: {} }, proposals: { count: 0 } });
  assert.equal(empty["capability.acceptance_pass_rate"].value, null);
  assert.equal(empty["capability.executions"].value, 0);
  // malformed reading throws instead of producing zeros
  assert.throws(() => mapCapabilityLoop({}), /no attribution totals/);
});

test("collector reads a 7-day window through the injected reader and stays isolated on failure", async () => {
  let seen = null;
  const reg = createCollectorRegistry().register(
    capabilityLoopCollector({
      read: ({ since, until }) => {
        seen = { since, until };
        return loopOf();
      },
    }),
  );
  const now = Date.parse("2026-12-25T12:00:00.000Z");
  const snap = await reg.collect({ now });
  assert.equal(snap[0].status, "ok");
  assert.equal(seen.until, now);
  assert.equal(seen.until - seen.since, CAPABILITY_LOOP_WINDOW_MS);
  assert.equal(snap[0].metrics["capability.proposals_draft"].value, 3);

  const bad = createCollectorRegistry().register(capabilityLoopCollector({ read: () => { throw new Error("work book unreadable"); } }));
  const badSnap = await bad.collect({ now });
  assert.equal(badSnap[0].status, "error");
  assert.match(badSnap[0].error, /work book unreadable/);
  assert.deepEqual(badSnap[0].metrics, {}, "failed read emits no zeroed metrics");
  assert.deepEqual(Object.keys(flattenMetrics({ collectors: badSnap })), []);
});

test("ontology coverage: capability metrics emitted by collector satisfy declared ontology", async () => {
  const reg = createCollectorRegistry().register(capabilityLoopCollector({ read: () => loopOf() }));
  const snap = await reg.collect({ now: Date.now() });
  const cov = ontologyCoverage(Object.keys(flattenMetrics({ collectors: snap })));
  assert.deepEqual(cov.missing, [], "all six capability.* metrics are declared in the ontology");
  assert.equal(cov.emitted, CAPABILITY_METRIC_IDS.length);
});
test("mapCapabilityLoop: proposals_draft counts only effective draft statuses when the loop carries the ledger", () => {
  const loop = loopOf();
  loop.proposals = {
    count: 4,
    proposals: [{ status: "draft" }, { status: "approved" }, { status: "applied" }, { status: "rejected" }],
  };
  const m = mapCapabilityLoop(loop);
  assert.equal(m["capability.proposals_draft"].value, 1);
});
