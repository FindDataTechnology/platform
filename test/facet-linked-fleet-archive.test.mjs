// archive-linked-fleet-on-run-domain — archiving a linked fleet must reach the
// run domain as `archived` (not be skipped, not downgraded to `paused`), and a
// manual fleet (no sourcePackId) stays local-only. Covers tasks 4.1–4.4.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { createFleetDatabase } from "../facet/fleets-db.js";
import { registerFleetRoutes } from "../facet/fleets-routes.js";

function makeServer(runClient) {
  const rtmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-archive-"));
  const db = createFleetDatabase({ file: path.join(rtmp, "fleets.db") });
  db.createFleet({ id: "fl_linked", name: "L", ownerEmail: "owner@x", state: "paused", sourcePackId: "pack_1" });
  db.createFleet({ id: "fl_manual", name: "M", ownerEmail: "owner@x", state: "paused" });
  const app = express();
  app.use(express.json());
  registerFleetRoutes(app, { resolveUser: () => ({ email: "owner@x", groups: [] }), dataRoot: rtmp, fleetDb: db, runClient });
  return { app, db };
}

async function patchState(app, id, state) {
  const server = await new Promise((res) => { const s = app.listen(0, () => res(s)); });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    return await fetch(`${base}/api/fleets/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state }),
    });
  } finally {
    server.close();
  }
}

test("4.1/4.2 archived is forwarded verbatim, never downgraded to paused", async () => {
  const calls = [];
  const runClient = { setState: async (a) => { calls.push(a); return { status: "ok", state: a.state }; } };
  const { app, db } = makeServer(runClient);
  const r = await patchState(app, "fl_linked", "archived");
  assert.equal(r.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].state, "archived");
  assert.equal(calls[0].packId, "pack_1");
  assert.equal(db.getFleet("fl_linked").state, "archived");
});

test("4.5-baseline: paused still forwarded (no regression)", async () => {
  const calls = [];
  const runClient = { setState: async (a) => { calls.push(a); return { status: "ok", state: a.state }; } };
  const { app } = makeServer(runClient);
  await patchState(app, "fl_linked", "paused");
  assert.equal(calls[0].state, "paused");
});

test("4.3 run-domain error → 502 and local state not archived", async () => {
  const runClient = { setState: async () => ({ status: "error", error: "boom" }) };
  const { app, db } = makeServer(runClient);
  const r = await patchState(app, "fl_linked", "archived");
  assert.equal(r.status, 502);
  assert.notEqual(db.getFleet("fl_linked").state, "archived");
});

test("4.4 manual fleet (no sourcePackId) never reaches the run domain", async () => {
  const calls = [];
  const runClient = { setState: async (a) => { calls.push(a); return { status: "ok" }; } };
  const { app, db } = makeServer(runClient);
  const r = await patchState(app, "fl_manual", "archived");
  assert.equal(r.status, 200);
  assert.equal(calls.length, 0);
  assert.equal(db.getFleet("fl_manual").state, "archived");
});
