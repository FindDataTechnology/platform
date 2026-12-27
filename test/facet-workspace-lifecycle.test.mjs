// us-yz-workspace-lifecycle on the facet (supply-domain) surface:
// A1 default list hides archived, archived detail answers an explicit notice
// (not 404), A2 restore works for manual and linked fleets and keeps members.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { createFleetDatabase } from "../facet/fleets-db.js";
import { registerFleetRoutes, overlayRunBlocks } from "../facet/fleets-routes.js";
import { createRunBridgeClient } from "../facet/run-bridge-client.js";

async function setup(runClient) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-workspace-lifecycle-"));
  const db = createFleetDatabase({ file: path.join(dir, "fleets.db") });
  db.createFleet({ id: "fl_manual", name: "手工队", ownerEmail: "owner@x", state: "active" });
  db.createMember({ id: "m_1", fleetId: "fl_manual", title: "主理人" });
  db.createFleet({ id: "fl_linked", name: "链接队", ownerEmail: "owner@x", state: "active", sourcePackId: "pack_1" });
  db.createMember({ id: "m_2", fleetId: "fl_linked", title: "运营" });
  const app = express();
  app.use(express.json());
  registerFleetRoutes(app, { resolveUser: () => ({ email: "owner@x", groups: [] }), dataRoot: dir, fleetDb: db, runClient });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (method, p, body) =>
    fetch(`${base}${p}`, {
      method,
      headers: { "content-type": "application/json" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
  return { db, call, close: () => new Promise((r) => server.close(r)) };
}

test("A1/A2 manual fleet: archive hides from list, detail shows notice, restore brings it back", async () => {
  const h = await setup(null);
  try {
    const archived = await h.call("PATCH", "/api/fleets/fl_manual", { state: "archived" });
    assert.equal(archived.status, 200);
    assert.equal(archived.body.fleet.state, "archived");

    const list = await h.call("GET", "/api/fleets");
    assert.deepEqual(list.body.fleets.map((f) => f.id), ["fl_linked"], "archived hidden by default");
    const all = await h.call("GET", "/api/fleets?includeArchived=1");
    assert.ok(all.body.fleets.some((f) => f.id === "fl_manual" && f.state === "archived"));

    const detail = await h.call("GET", "/api/fleets/fl_manual");
    assert.equal(detail.status, 200);
    assert.equal(detail.body.archived, true);
    assert.equal(detail.body.code, "workspace_archived");
    assert.match(detail.body.notice, /已归档/);

    const restored = await h.call("POST", "/api/fleets/fl_manual/restore", {});
    assert.equal(restored.status, 200);
    assert.equal(restored.body.restored, true);
    assert.equal(restored.body.fleet.state, "paused");
    assert.equal(restored.body.memberCount, 1);
    assert.equal(restored.body.members.length, 1, "roster complete after restore");

    const listAfter = await h.call("GET", "/api/fleets");
    assert.ok(listAfter.body.fleets.some((f) => f.id === "fl_manual" && f.state === "paused"));
    const detailAfter = await h.call("GET", "/api/fleets/fl_manual");
    assert.equal(detailAfter.body.archived, undefined);
    assert.equal(detailAfter.body.members.length, 1);
  } finally {
    await h.close();
  }
});

test("A2 linked fleet: restore forwards to the run domain; failure stays fail-closed", async () => {
  const calls = [];
  const runClient = {
    setState: async (a) => ({ status: "ok", state: a.state }),
    restore: async (a) => {
      calls.push(a);
      return { status: "ok", state: a.state };
    },
  };
  const h = await setup(runClient);
  try {
    await h.call("PATCH", "/api/fleets/fl_linked", { state: "archived" });
    const detail = await h.call("GET", "/api/fleets/fl_linked");
    assert.equal(detail.body.archived, true);
    assert.match(detail.body.notice, /已归档/);

    const restored = await h.call("POST", "/api/fleets/fl_linked/restore", {});
    assert.equal(restored.status, 200);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].packId, "pack_1");
    assert.equal(calls[0].state, "paused");
    assert.equal(h.db.getFleet("fl_linked").state, "paused");

    // Fail-closed: run domain refuses → 502 and the local row stays archived.
    await h.call("PATCH", "/api/fleets/fl_linked", { state: "archived" });
    runClient.restore = async () => ({ status: "error", error: "boom" });
    const refused = await h.call("POST", "/api/fleets/fl_linked/restore", {});
    assert.equal(refused.status, 502);
    assert.equal(h.db.getFleet("fl_linked").state, "archived");
  } finally {
    await h.close();
  }
});

test("overlay: archived run-domain view carries explicit notice, not absence", async () => {
  const view = {
    v: 1,
    fleet: { id: "fl_linked", name: "链接队", state: "archived" },
    surface: "platform",
    blocks: [
      { block: "team", state: "ready", authority: "local", data: { members: [{ id: "m_2", title: "运营" }], statusCounts: {} } },
    ],
  };
  const runClient = {
    read: async () => ({
      ok: true,
      view: {
        fleet: { id: "run_1", name: "链接队", state: "archived" },
        notice: "该 workspace 已归档（archived）：链接队",
        code: "workspace_archived",
        blocks: [
          {
            block: "team",
            state: "ready",
            data: { fleet: { state: "archived" }, members: [{ id: "rm_1", title: "运营", status: "paused" }] },
          },
        ],
      },
    }),
  };
  const out = await overlayRunBlocks({
    view,
    fleet: { id: "fl_linked", name: "链接队", ownerEmail: "owner@x", sourcePackId: "pack_1", state: "archived" },
    runClient,
  });
  assert.equal(out.archived, true);
  assert.equal(out.code, "workspace_archived");
  assert.match(out.notice, /已归档/);
  assert.equal(out.runDomain.state, "archived");
  assert.equal(out.runDomain.archived, true);
});

test("run-bridge client restore resolves the archived row and calls the restore door", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (url.includes("/api/fleet-bridge/run")) {
      return new Response(JSON.stringify({ linked: true, fleetId: "run_1", state: "archived", archived: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ ok: true, fleet: { id: "run_1", state: "paused" } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const client = createRunBridgeClient({ baseUrl: "http://run.test", token: "tok", fetchImpl });
  const out = await client.restore({ ownerEmail: "owner@x", packId: "pack_1", state: "paused" });
  assert.equal(out.status, "ok");
  assert.equal(out.state, "paused");
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /includeArchived=1/);
  assert.match(calls[1].url, /\/api\/fleets\/run_1\/restore$/);
  assert.equal(calls[1].init.method, "POST");
  assert.equal(calls[1].init.headers["x-facet-owner"], "owner@x");
  assert.deepEqual(JSON.parse(calls[1].init.body), { state: "paused" });
});