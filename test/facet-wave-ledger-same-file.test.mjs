// pack-native-dashboard 5.2 — the wave tables must live in the SAME file as
// the fleet tables.
//
// Red-before (live, 2026-12-06): facet runs with FACET_DATA_ROOT=/data/facet and
// no PLATFORM_DATA_DIR, so storeDir("data") in the wave ledger resolved to
// /app/data/fleets.db — a file that does not exist. Facet's fleets live in
// /data/facet/fleets.db, so every wave read was silently empty even with a live
// open wave. This test pins the decoy: a wave created through the host's own db
// file must be visible, and the storeDir default must stay untouched.
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// A decoy store: if the ledger falls back to storeDir("data"), it writes here.
const decoy = fs.mkdtempSync(path.join(os.tmpdir(), "wave-decoy-"));
process.env.PLATFORM_DATA_DIR = decoy;

const { createWave, listWaves, configureWaveLedgerDb } = await import("../lib/wave-ledger.js");
const { buildFleetConsoleView } = await import("../facet/fleets-routes.js");

const hostRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wave-host-"));
const hostFile = path.join(hostRoot, "fleets.db");

const emptyDb = { listMembers: () => [], listEdges: () => [], listDecisions: () => [] };
const fleet = {
  id: "fleet-path",
  name: "P",
  state: "active",
  origin: "cast",
  sourcePackId: "p1",
  sourcePackVersion: "1.0.0",
  consoleSlug: null,
};
const registry = { getVersion: () => ({ manifest: { console: { blocks: [{ block: "wave" }] } } }) };

test("a wave written to the host's db file is visible to that fleet's console", () => {
  configureWaveLedgerDb(hostFile);
  createWave({ fleetId: "fleet-path" });

  // The wave landed in the host file, not in the storeDir decoy.
  assert.ok(fs.existsSync(hostFile), "host fleets.db must hold the wave tables");
  assert.equal(fs.existsSync(path.join(decoy, "data", "fleets.db")), false, "ledger must not open the storeDir fallback");

  const view = buildFleetConsoleView({ db: emptyDb, fleet, surface: "platform", registry });
  const wave = view.blocks.find((b) => b.block === "wave");
  assert.equal(wave.state, "ready", "the fleet's own wave must render, not an empty lane");
  assert.deepEqual(listWaves({ fleetId: "fleet-path" }), [wave.data.waveId]);
});

test("clearing the override restores the storeDir default (platform unchanged)", () => {
  configureWaveLedgerDb(null);
  createWave({ fleetId: "fleet-decoy" });
  assert.ok(fs.existsSync(path.join(decoy, "data", "fleets.db")));
  // And the host file gained nothing from this second wave.
  assert.equal(listWaves({ fleetId: "fleet-decoy" }).length, 1);
});
