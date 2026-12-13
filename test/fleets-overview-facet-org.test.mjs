// surface-facet-org-in-owner-overview 2.1/2.2: merge cell + facet rows for the
// owner overview. Pure helper — no network, no DB. Node test (CI only).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeOwnerOverview } from "../server/routes/fleets.js";

function cellRow(over = {}) {
  return {
    id: "cell-1",
    name: "Cell Fleet",
    state: "active",
    sourcePackId: "pack-A",
    counts: { onDuty: 1, paused: 0, missing: 0, vacant: 0, passive: 0, failing: 0, total: 1 },
    bindings: null,
    formation: { members: [], edges: [], truncated: false },
    openDecisions: 0,
    openDecisionTop: [],
    stream: [],
    ...over,
  };
}
function facetRow(over = {}) {
  return {
    id: "facet-1",
    name: "Facet Team",
    state: "draft",
    sourcePackId: "pack-A",
    ...over,
  };
}

test("mergeOwnerOverview: same packId merges into one row, facet-only added", () => {
  const cell = [
    cellRow({ id: "cell-1", sourcePackId: "pack-A" }),
    cellRow({ id: "cell-2", sourcePackId: "pack-B" }),
  ];
  const facet = [
    facetRow({ id: "facet-1", sourcePackId: "pack-A" }), // same pack → merge
    facetRow({ id: "facet-2", sourcePackId: "pack-C" }), // facet-only
    facetRow({ id: "facet-3", sourcePackId: "pack-D" }), // facet-only
  ];
  const out = mergeOwnerOverview({ cellFleets: cell, facetFleets: facet, facetStatus: "ok" });
  // 2 cell + 3 facet, 1 same pack → 4 rows total
  assert.equal(out.fleets.length, 4);
  // merged row
  const merged = out.fleets.find((f) => f.id === "cell-1");
  assert.ok(merged, "merged cell row present");
  assert.equal(merged.origin, "both");
  assert.equal(merged.deployment, "running");
  assert.equal(merged.facetFleetId, "facet-1");
  assert.equal(merged.cellFleetId, "cell-1");
  // cell-only row
  const cellOnly = out.fleets.find((f) => f.id === "cell-2");
  assert.equal(cellOnly.origin, "cell");
  assert.equal(cellOnly.deployment, "running");
  // facet-only rows
  const facetOnly = out.fleets.filter((f) => f.origin === "facet");
  assert.equal(facetOnly.length, 2);
  for (const f of facetOnly) {
    assert.equal(f.deployment, "not-deployed");
    assert.equal(f.facetFleetId, f.id);
    assert.equal(f.cellFleetId, null);
  }
  // sources
  assert.deepEqual(out.sources, { cell: "ok", facet: "ok" });
});

test("mergeOwnerOverview: facet unreachable returns cell rows with degraded source", () => {
  const cell = [cellRow({ id: "cell-1", sourcePackId: "pack-A" })];
  const out = mergeOwnerOverview({ cellFleets: cell, facetFleets: [], facetStatus: "unreachable" });
  assert.equal(out.fleets.length, 1);
  assert.equal(out.fleets[0].origin, "cell");
  assert.deepEqual(out.sources, { cell: "ok", facet: "unreachable" });
});

test("mergeOwnerOverview: facet unconfigured returns cell rows with unconfigured source", () => {
  const cell = [cellRow({ id: "cell-1", sourcePackId: "pack-A" })];
  const out = mergeOwnerOverview({ cellFleets: cell, facetFleets: [], facetStatus: "unconfigured" });
  assert.deepEqual(out.sources, { cell: "ok", facet: "unconfigured" });
});

test("mergeOwnerOverview: cell fleet not active → paused deployment", () => {
  const cell = [cellRow({ id: "cell-1", state: "archived", sourcePackId: "pack-A" })];
  const facet = [facetRow({ id: "facet-1", sourcePackId: "pack-A" })];
  const out = mergeOwnerOverview({ cellFleets: cell, facetFleets: facet, facetStatus: "ok" });
  const merged = out.fleets.find((f) => f.id === "cell-1");
  assert.equal(merged.deployment, "paused");
});

test("mergeOwnerOverview: empty inputs → empty with ok sources", () => {
  const out = mergeOwnerOverview({ cellFleets: [], facetFleets: [], facetStatus: "ok" });
  assert.equal(out.fleets.length, 0);
  assert.deepEqual(out.sources, { cell: "ok", facet: "ok" });
});