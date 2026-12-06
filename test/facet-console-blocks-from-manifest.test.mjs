// pack-native-dashboard 1.x — the facet console MUST render the blocks the
// installed pack declares (console.blocks), in declared order, cut by surface,
// instead of a hardcoded list. Red-before: facet always rendered
// team/orchestration/decisions/kpi/spend regardless of what the pack declared,
// so a pack shipping only [team, wave] still showed kpi/spend and never wave.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// The wave ledger fail-fasts when configureWaveLedgerDb() has not been called.
// Give the test its own throwaway store so the "not_declared" branch is the
// one under test, not the "declaration_unreadable" guard.
const __testDir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-blocks-test-"));

const { configureWaveLedgerDb } = await import("../lib/wave-ledger.js");
configureWaveLedgerDb(path.join(__testDir, "fleets.db"));

const { buildFleetConsoleView } = await import("../facet/fleets-routes.js");

const db = {
  listMembers: () => [],
  listEdges: () => [],
  listDecisions: () => [],
};
const fleet = {
  id: "f1",
  name: "T",
  state: "active",
  origin: "cast",
  sourcePackId: "p1",
  sourcePackVersion: "1.0.0",
  consoleSlug: null,
};
const registryWith = (consoleBlock) => ({
  getVersion: (id, v) => (id === "p1" && v === "1.0.0" ? { manifest: { console: consoleBlock } } : null),
});

test("renders exactly the declared blocks, in declared order", () => {
  const view = buildFleetConsoleView({
    db,
    fleet,
    surface: "platform",
    registry: registryWith({ blocks: [{ block: "team" }, { block: "wave" }] }),
  });
  assert.deepEqual(view.blocks.map((b) => b.block), ["team", "wave"]);
  // kpi/spend were never declared — they must not appear.
  assert.equal(view.blocks.some((b) => b.block === "kpi"), false);
  // wave has no local data here; honest absence, not a silent drop.
  const wave = view.blocks.find((b) => b.block === "wave");
  assert.equal(wave.state, "absent");
  assert.equal(wave.absentReason, "not_declared");
});

test("cut by surface — a share page never receives platform-only blocks", () => {
  const registry = registryWith({
    blocks: [{ block: "team", surfaces: ["platform", "share"] }, { block: "orchestration", surfaces: ["platform"] }],
  });
  const platform = buildFleetConsoleView({ db, fleet, surface: "platform", registry });
  const share = buildFleetConsoleView({ db, fleet, surface: "share", registry });
  assert.deepEqual(platform.blocks.map((b) => b.block), ["team", "orchestration"]);
  assert.deepEqual(share.blocks.map((b) => b.block), ["team"]);
});

test("no declaration falls back to the facet-owned default set (backward compat)", () => {
  const view = buildFleetConsoleView({ db, fleet, surface: "platform", registry: registryWith({}) });
  assert.deepEqual(view.blocks.map((b) => b.block), ["team", "orchestration", "decisions", "kpi", "spend"]);
});

test("registry read that throws degrades to the default set, never to an empty console", () => {
  const view = buildFleetConsoleView({
    db,
    fleet,
    surface: "platform",
    registry: { getVersion: () => { throw new Error("boom"); } },
  });
  assert.equal(view.blocks.length, 5);
});
