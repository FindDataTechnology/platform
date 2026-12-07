// pack-native-dashboard 1.3 — the facet console's wave lane must come from the
// wave ledger, scoped to THIS fleet.
//
// Red-before: the wave block was a static `{absent, "not_declared"}` stub, so
// even a fleet with a live open wave rendered an empty lane. The negative that
// matters most is the cross-talk one: a global "first open wave" would show
// fleet B's wave on fleet A's dashboard (bind-wave-ledger-to-fleet exists
// because exactly that shipped once).
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const __testDir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-wave-block-test-"));

const { configureWaveLedgerDb, createWave, setWaveClusters, claimCluster, recordReview } = await import("../lib/wave-ledger.js");
configureWaveLedgerDb(path.join(__testDir, "fleets.db"));
const { buildFleetConsoleView, overlayRunBlocks } = await import("../facet/fleets-routes.js");

const emptyDb = { listMembers: () => [], listEdges: () => [], listDecisions: () => [] };
const fleetOf = (id) => ({
  id,
  name: id,
  state: "active",
  origin: "cast",
  sourcePackId: "p1",
  sourcePackVersion: "1.0.0",
  consoleSlug: null,
});
const registry = { getVersion: () => ({ manifest: { console: { blocks: [{ block: "wave" }] } } }) };
const viewOf = (fleetId) =>
  buildFleetConsoleView({ db: emptyDb, fleet: fleetOf(fleetId), surface: "platform", registry });
const waveBlock = (fleetId) => viewOf(fleetId).blocks.find((b) => b.block === "wave");

test("no wave for this fleet ⇒ absent/not_declared", () => {
  const b = waveBlock("fleet-none");
  assert.equal(b.state, "absent");
  assert.equal(b.absentReason, "not_declared");
});

test("an open wave renders with its clusters, holder and escalations", () => {
  const waveId = createWave({ fleetId: "fleet-a" }).waveId;
  setWaveClusters(waveId, [{ clusterId: "c1", changeIds: ["chg-1"], sharedFiles: ["a.ts", "b.ts"], width: 2 }]);
  claimCluster(waveId, "c1", "agent-1", "implementer", "feat/x");

  const b = waveBlock("fleet-a");
  assert.equal(b.state, "ready");
  assert.equal(b.data.waveId, waveId);
  assert.equal(b.data.status, "open");
  assert.deepEqual(b.data.clusters.map((l) => l.clusterId), ["c1"]);
  assert.deepEqual(b.data.clusters[0].changeIds, ["chg-1"]);
  assert.deepEqual(b.data.clusters[0].sharedFiles, ["a.ts", "b.ts"]);
  assert.equal(b.data.clusters[0].holder, "agent-1");
  assert.equal(b.data.clusters[0].holderRole, "implementer");
  assert.equal(b.data.openEscalations, 0);
  assert.equal(b.data.blockingEscalations, 0);
  assert.ok(Array.isArray(b.data.escalations));
  assert.equal(b.data.escalations.length, 0);
});

test("blocked reviews surface their reasons", () => {
  const waveId = createWave({ fleetId: "fleet-blocked" }).waveId;
  setWaveClusters(waveId, [{ clusterId: "c1", changeIds: ["chg-9"] }]);
  recordReview(waveId, { changeId: "chg-9", clusterId: "c1", reviewer: "r", verdict: "block", reasons: ["spec ambiguous"] });

  const b = waveBlock("fleet-blocked");
  assert.equal(b.data.blocked.count, 1);
  assert.deepEqual(b.data.blocked.reasons, ["spec ambiguous"]);
});

test("cross-fleet isolation — a wave on fleet-b never appears on fleet-a", () => {
  // fleet-a already has its wave from the earlier test; fleet-b gets its own.
  createWave({ fleetId: "fleet-b" });
  const b = waveBlock("fleet-a");
  assert.notEqual(b.data.waveId, waveBlock("fleet-b").data.waveId);
  // A fleet with no wave of its own still reads absent while others have waves.
  assert.equal(waveBlock("fleet-c").state, "absent");
});

test("a run-domain outage must not hide a local wave", async () => {
  // wave lives in the local fleet db, not the run domain. An outage of the run
  // domain (ok:false ⇒ every RUN_OWNED block marked absent) must leave it ready.
  const waveId = createWave({ fleetId: "fleet-overlay" }).waveId;
  const view = viewOf("fleet-overlay");
  const fleet = { ...fleetOf("fleet-overlay"), ownerEmail: "owner@example.com" };
  const runClient = { read: async () => ({ ok: false, reason: "unreachable" }) };
  const overlaid = await overlayRunBlocks({ view, fleet, runClient });
  const b = overlaid.blocks.find((x) => x.block === "wave");
  assert.equal(b.state, "ready");
  assert.equal(b.data.waveId, waveId);
});
