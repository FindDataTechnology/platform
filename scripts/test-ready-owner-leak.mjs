#!/usr/bin/env node
// ── /api/ready must not leak per-fleet identifiers (o438 ready-owner-leak) ────
//
// /api/ready is anonymous in logto mode (auth.js isLogtoPublicRequest). On a
// shared fleets.db, queue.roles used to carry {fleetId, memberId, title, ...}
// for every role in every fleet — an anonymous read of all fleet structure.
// The probe only needs aggregate counts; this test pins that no identifier
// escapes in the response body while keeping status/shape semantics intact.
//
//   node --test scripts/test-ready-owner-leak.mjs

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const tmpRoot = mkdtempSync(path.join(tmpdir(), "ready-owner-leak-"));
process.env.DSH_HOME = path.join(tmpRoot, "dsh");
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.PLATFORM_DATA_DIR = tmpRoot;
process.env.TASK_WORKER_MAX = "4"; // ceiling 4 → member declared 2 is genuinely parallel

const express = (await import("express")).default;

test.after(() => rmSync(tmpRoot, { recursive: true, force: true }));

const SECRET_FLEET = "fleet-SECRET-DO-NOT-LEAK";
const SECRET_MEMBER = "member-SECRET-DO-NOT-LEAK";
const SECRET_TITLE = "首席机密官";

const fakeDb = {
  listFleets: () => [{ id: SECRET_FLEET, orchestration: { constraints: { concurrency: 3 } } }],
  listMembers: () => [
    { id: SECRET_MEMBER, fleetId: SECRET_FLEET, title: SECRET_TITLE, concurrency: 2 },
    { id: "member-2", fleetId: SECRET_FLEET, title: "普通岗", concurrency: 1 },
  ],
};

const { registerMiscRoutes } = await import("../server/routes/misc.js");
const { setFleetDatabase } = await import("../server/routes/fleets-db.js");
setFleetDatabase(fakeDb);

const app = express();
app.use(express.json());
registerMiscRoutes({
  app,
  ready: { dsh: true },
  dshInitError: null,
  broadcast: () => {},
  getFleetDatabase: () => fakeDb,
});

test("anonymous GET /api/ready carries no fleetId / memberId / title", async () => {
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const res = await fetch(`${base}/api/ready`);
    assert.equal(res.status, 200, "probe status semantics unchanged");
    const body = await res.json();
    assert.equal(body.ready, true, "probe verdict unchanged");

    const roles = body.queue?.roles;
    assert.ok(roles, "queue.roles must still exist (observability kept)");
    assert.equal(roles.ok, true, "projection must have succeeded");

    const serialized = JSON.stringify(body);
    for (const secret of [SECRET_FLEET, SECRET_MEMBER, SECRET_TITLE]) {
      assert.equal(serialized.includes(secret), false, `leaked ${secret} in /api/ready`);
    }
    assert.equal(Object.hasOwn(roles, "roles"), false, "no per-role detail array in probe");
    assert.equal(typeof roles.total, "number");
    assert.equal(roles.total, 2);
    assert.equal(roles.parallel, 1);
    assert.equal(roles.capped, 2);
  } finally {
    server.close();
  }
});
