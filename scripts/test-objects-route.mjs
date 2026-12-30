// object-lens-foundation 3.1/3.2/3.3/5.1/5.2: the /api/objects read face.
// Proves owner scope, three-state runRef, single-edge degradation, registry↔
// reader parity, and — by dumping EVERY table before/after — that a GET writes
// nothing. Run: node --test scripts/test-objects-route.mjs
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import express from "express";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "objects-route-"));
process.env.CRON_STORAGE_PATH = tmpRoot;
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.PLATFORM_DATA_DIR = tmpRoot;
process.env.DSH_HOME = path.join(tmpRoot, "dsh");
fs.mkdirSync(process.env.DSH_HOME, { recursive: true });

const { initDb } = await import("../db.js");
const { createFleetDatabase, setFleetDatabase } = await import("../server/routes/fleets-db.js");
const { createObjectRoutes, OBJECT_READERS } = await import("../server/routes/objects.js");
const { OBJECT_KINDS, OBJECT_KIND_IDS, projectSummary } = await import("../lib/object-kinds.js");
const { createFleetRoutes } = await import("../server/routes/fleets.js");
await initDb();

let fleetDb;
let fleet;
let member;
let seq = 0;
beforeEach(() => {
  fleetDb = createFleetDatabase({ file: path.join(tmpRoot, `objects-${seq++}.db`) });
  setFleetDatabase(fleetDb);
  fleet = fleetDb.createFleet({
    id: `fleet_${Math.random().toString(36).slice(2, 8)}`,
    name: "对象读面测试队",
    ownerEmail: "owner@test",
  });
  member = fleetDb.createMember({
    id: `m_${Math.random().toString(36).slice(2, 8)}`,
    fleetId: fleet.id,
    title: "内容部",
    targetKind: "persona",
    targetId: "persona-content",
    kpiSlots: [],
  });
});

test.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

function seedExecution() {
  const runId = "run_obj_1";
  const turnId = "turn_obj_1";
  fleetDb.insertRun({ runId, fleetId: fleet.id, rootSource: "cron", rootMemberId: member.id, startedAt: Date.now() });
  fleetDb.appendTurnEvent({
    fleetId: fleet.id, memberId: member.id, source: "cron", status: "ok",
    startedAt: Date.now(), endedAt: Date.now(), turnId, runId,
    edgeKind: "root", detail: { escalatedDecisionId: "d_obj_1" },
  });
  fleetDb.appendTurnEvent({
    fleetId: fleet.id, memberId: member.id, source: "handoff", status: "ok",
    startedAt: Date.now(), endedAt: Date.now(), turnId: "turn_obj_2", runId,
    parentTurnId: turnId, edgeKind: "handoff", detail: {},
  });
  const decision = fleetDb.appendDecision({
    id: "d_obj_1", fleetId: fleet.id, memberId: member.id, question: "这条拍板能回溯到执行吗",
    options: [{ value: "a", label: "A" }], severity: "high", runId, turnId,
  });
  const report = fleetDb.appendReport({
    id: "r_obj_1", fleetId: fleet.id, memberId: member.id, summary: "本周报数", runId,
  });
  return { runId, turnId, decision, report };
}

async function start() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (req.headers["x-test-user"]) req.user = { email: req.headers["x-test-user"], groups: [] };
    next();
  });
  createFleetRoutes(app, { authEnabled: false, cellUserEmail: "owner@test" });
  createObjectRoutes(app, { authEnabled: false, cellUserEmail: "owner@test", turnClaims: null });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    server,
    get: async (p, headers = {}) => {
      const r = await fetch(`${base}${p}`, { headers });
      return { status: r.status, body: await r.json().catch(() => ({})) };
    },
  };
}

function dump(db) {
  const tables = db.db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map((r) => r.name);
  return tables.map((t) => [t, db.db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()]);
}

test("3.1 decision/run/turn happy paths: summary + adjacency edges", async () => {
  const { runId, turnId } = seedExecution();
  const { server, get } = await start();
  try {
    for (const [kind, id] of [["decision", "d_obj_1"], ["run", runId], ["turn", turnId]]) {
      const r = await get(`/api/objects/${kind}/${id}`);
      assert.equal(r.status, 200, `${kind}: ${JSON.stringify(r.body)}`);
      assert.equal(r.body.kind, kind);
      assert.equal(r.body.id, id);
      assert.deepEqual(Object.keys(r.body.summary), Object.keys(OBJECT_KINDS[kind].summary));
      assert.ok(Array.isArray(r.body.edges));
    }
    const d = await get("/api/objects/decision/d_obj_1");
    assert.equal(d.body.runRef.status, "present");
    assert.deepEqual(
      d.body.edges.filter((e) => e.status !== "unavailable").map((e) => `${e.kind}:${e.id}`).sort(),
      ["agent:" + member.id, "run:run_obj_1", "turn:turn_obj_1", "turn:turn_obj_2"].sort(),
    );
    const t = await get(`/api/objects/turn/${turnId}`);
    assert.ok(t.body.edges.some((e) => e.kind === "turn" && e.id === "turn_obj_2"), "downstream chain is projected");
  } finally {
    server.close();
  }
});

test("3.1 unknown kind 404 lists kinds; non-owner 403 leaks no summary", async () => {
  seedExecution();
  const { server, get } = await start();
  try {
    const unknown = await get("/api/objects/decison/d_obj_1");
    assert.equal(unknown.status, 404);
    assert.deepEqual(unknown.body.kinds, OBJECT_KIND_IDS);

    // Auth-on: an explicit other user is denied before any summary is built.
    const app = express();
    app.use((req, _res, next) => { req.user = { email: "stranger@test", groups: [] }; next(); });
    createObjectRoutes(app, { authEnabled: true });
    const s2 = app.listen(0, "127.0.0.1");
    await new Promise((r) => s2.once("listening", r));
    try {
      const r = await fetch(`http://127.0.0.1:${s2.address().port}/api/objects/decision/d_obj_1`);
      assert.equal(r.status, 403);
      const body = await r.json();
      assert.equal(Object.hasOwn(body, "summary"), false);
      assert.equal(Object.hasOwn(body, "edges"), false);
    } finally {
      s2.close();
    }
  } finally {
    server.close();
  }
});

test("3.2 deleted run → runRef unavailable; other edges and summary still render", async () => {
  const { decision } = seedExecution();
  assert.equal(decision.runId, "run_obj_1");
  const fkOn = fleetDb.db.pragma("foreign_keys", { simple: true });
  fleetDb.db.pragma("foreign_keys = OFF");
  fleetDb.db.prepare("DELETE FROM fleet_runs WHERE run_id = ?").run("run_obj_1");
  fleetDb.db.pragma(`foreign_keys = ${fkOn ? "ON" : "OFF"}`);
  const { server, get } = await start();
  try {
    const r = await get("/api/objects/decision/d_obj_1");
    assert.equal(r.status, 200);
    assert.equal(r.body.runRef.status, "unavailable");
    assert.match(r.body.runRef.label, /执行记录已不可用/);
    assert.equal(r.body.summary.question, decision.question);
    assert.ok(r.body.edges.some((e) => e.kind === "turn" && e.id === "turn_obj_1"), "other edges survive");
  } finally {
    server.close();
  }
});

test("3.2 historical row with NULL run → none, distinct from unavailable", async () => {
  fleetDb.appendDecision({
    id: "d_legacy", fleetId: fleet.id, memberId: member.id, question: "迁移前的老问题单",
    options: [{ value: "a", label: "A" }],
  });
  const { server, get } = await start();
  try {
    const r = await get("/api/objects/decision/d_legacy");
    assert.equal(r.status, 200);
    assert.equal(r.body.runRef.status, "none");
    assert.match(r.body.runRef.label, /无执行关联/);
    assert.notEqual(r.body.runRef.label, "关联的执行记录已不可用");
  } finally {
    server.close();
  }
});

test("3.3 + no-mutation: GET face writes nothing anywhere in the fleet DB", async () => {
  seedExecution();
  const { server, get } = await start();
  const before = JSON.stringify(dump(fleetDb));
  try {
    // The fleet lane keeps answering its own route; no double registration.
    const fleetRoute = await get(`/api/fleets/${fleet.id}`);
    assert.equal(fleetRoute.status, 200);
    assert.equal(fleetRoute.body.fleet.id, fleet.id);
    for (const p of [
      "/api/objects/decision/d_obj_1", "/api/objects/run/run_obj_1",
      "/api/objects/turn/turn_obj_1", "/api/objects/report/r_obj_1",
      `/api/objects/agent/${member.id}`, `/api/objects/fleet/${fleet.id}`,
      "/api/objects/input-request/does-not-exist", "/api/objects/ghost/x",
    ]) {
      await get(p);
    }
  } finally {
    server.close();
  }
  assert.equal(JSON.stringify(dump(fleetDb)), before, "no INSERT/UPDATE/DELETE from any GET");
});

test("5.1 registry ↔ dispatcher parity: same kinds, same projected fields", () => {
  assert.deepEqual([...OBJECT_KIND_IDS].sort(), Object.keys(OBJECT_READERS).sort());
  for (const kind of OBJECT_KIND_IDS) {
    assert.equal(typeof OBJECT_READERS[kind], "function", `${kind} has a reader`);
    const projected = projectSummary(kind, {});
    assert.deepEqual(Object.keys(projected), Object.keys(OBJECT_KINDS[kind].summary));
    for (const value of Object.values(projected)) assert.equal(value, null, `${kind}: absent fields stay null`);
  }
  // A reader that invents a second kind list would fail the parity assertion.
  assert.equal(Object.hasOwn(OBJECT_READERS, "decison"), false);
});
