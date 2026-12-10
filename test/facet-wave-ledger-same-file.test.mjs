// An explicit configureWaveLedgerDb path is the wave ledger's ONLY source.
//
// History: pack-native-dashboard 5.2 (2026-12-06) pinned "wave tables live in
// the SAME file as the fleet tables" — the right fix then (the storeDir
// fallback pointed at a nonexistent file). 2026-12-11 inverted the philosophy:
// waves/tasks live in the shared TIDE db, fleet organization stays in fleets.db.
// What remains from 5.2 and still binds: whichever path is configured WINS, the
// storeDir fallback must never open, and an unconfigured ledger throws. Both
// tests below are philosophy-neutral; the convergence itself is pinned in
// test-facet-ledger-convergence.mjs.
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

test("clearing the override throws — no silent fallback to storeDir default (876d8a114)", () => {
  configureWaveLedgerDb(null);
  assert.throws(() => createWave({ fleetId: "fleet-decoy" }), /wave ledger used before configureWaveLedgerDb/);
  assert.throws(() => listWaves({ fleetId: "fleet-decoy" }), /wave ledger used before configureWaveLedgerDb/);
});
