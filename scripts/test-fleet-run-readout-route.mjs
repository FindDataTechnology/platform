// facet-fleet-run-readout — 0b.2: the run-readout route is a token-gated,
// STRICTLY read-only service channel. Covers 401 (missing/wrong token), 400
// (missing params), 404 (no fleet for this owner+pack), 200 (the fleet's
// console), and that a hit mutates nothing (fleet row + task jobs unchanged).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-run-readout-"));
process.env.CRON_STORAGE_PATH = tmpRoot;
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.PLATFORM_DATA_DIR = tmpRoot;
process.env.DSH_HOME = path.join(tmpRoot, "dsh");
process.env.FACET_INTERNAL_TOKEN = "facet-internal-token-abc";
fs.mkdirSync(process.env.DSH_HOME, { recursive: true });

const { initDb } = await import("../db.js");
const { createFleetDatabase, setFleetDatabase } = await import("../server/routes/fleets-db.js");
await initDb();

let fleetDb;
let fleet;
beforeEach(() => {
  fleetDb = createFleetDatabase({
    file: path.join(tmpRoot, `fleets-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.db`),
  });
  setFleetDatabase(fleetDb);
  fleet = fleetDb.createFleet({
    id: `fleet_${Math.random().toString(36).slice(2, 8)}`,
    name: "readout",
    ownerEmail: "owner@test",
    sourceTemplate: { packId: "pack-readout" },
  });
});

test("run-readout: auth gate, lookup, and zero writes", async () => {
  const { createFleetRoutes } = await import("../server/routes/fleets.js");
  const express = (await import("express")).default;
  const app = express();
  app.use(express.json());
  createFleetRoutes(app, { authEnabled: false, cellUserEmail: "owner@test" });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const url = (q) => `${base}/api/fleets/run-readout?${q}`;
  const before = fleetDb.getFleet(fleet.id);

  try {
    // no token / wrong token → 401
    let r = await fetch(url("packId=pack-readout&owner=owner%40test"));
    assert.equal(r.status, 401);
    r = await fetch(url("packId=pack-readout&owner=owner%40test"), { headers: { "x-facet-token": "wrong" } });
    assert.equal(r.status, 401);

    // missing params → 400
    r = await fetch(url("packId=pack-readout"), { headers: { "x-facet-token": "facet-internal-token-abc" } });
    assert.equal(r.status, 400);

    // no matching (owner, pack) → 404 no_fleet
    r = await fetch(url("packId=other-pack&owner=owner%40test"), { headers: { "x-facet-token": "facet-internal-token-abc" } });
    assert.equal(r.status, 404);
    assert.equal((await r.json()).code, "run_readout_no_fleet");

    // matching → 200 with the same console shape, fleet id matches
    r = await fetch(url("packId=pack-readout&owner=owner%40test"), { headers: { "x-facet-token": "facet-internal-token-abc" } });
    assert.equal(r.status, 200);
    const view = await r.json();
    assert.equal(view.v, 1);
    assert.equal(view.fleet.id, fleet.id);
    assert.equal(view.surface, "platform");
    assert.ok(Array.isArray(view.blocks), "console blocks are returned");
  } finally {
    server.close();
  }

  // read-only: the fleet row and its tasks are untouched
  const after = fleetDb.getFleet(fleet.id);
  assert.equal(after.updatedAt, before.updatedAt, "no fleet row write");
  assert.equal(after.state, before.state);
  assert.equal(fleetDb.listMembers(fleet.id).length, 0, "no member created");
});
