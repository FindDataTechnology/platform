import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { registerTideOverviewRoutes } from "./tide-overview-routes.js";
import { RUNTIME_SCHEMA } from "./tide-runtime.js";

function fakeSnapshot() {
  const slots = {
    ok: true,
    target: 18,
    workers: 18,
    working: 2,
    preparing: 16,
    occupied: 18,
    stale: 0,
    dead: 0,
    idle: 0,
    claims: 18,
    queue: 42,
    claimable: 24,
    slots: [],
    blueprints: [],
  };
  return {
    ok: true,
    schema: RUNTIME_SCHEMA,
    observedAt: 1_800_000_000_000,
    degraded: false,
    sections: [{ name: "slots", ok: true }],
    summary: { working: 2, preparing: 16, liveSessions: 2, issues: [] },
    dispatch: { working: 2, preparing: 16 },
    slots,
  };
}

async function setup() {
  const app = express();
  const envelope = { snapshot: fakeSnapshot(), ageMs: 1200, stale: false, refreshing: false };
  const runtimeCache = { get: async () => envelope };
  registerTideOverviewRoutes(app, {
    resolveUser: () => ({ email: "owner@local", groups: [] }),
    dbFile: "/tmp/tide-runtime-route-test-unused.db",
    runtimeCache,
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = (route) => fetch(`${base}${route}`).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
  return { get, teardown: () => new Promise((resolve) => server.close(resolve)) };
}

test("GET /api/tide/runtime: 全量 + ?view=summary 精简 + slots 兼容接口来自同一快照", async () => {
  const t = await setup();
  try {
    const full = await t.get("/api/tide/runtime");
    assert.equal(full.status, 200);
    assert.equal(full.body.ok, true);
    assert.equal(full.body.schema, RUNTIME_SCHEMA);
    assert.equal(full.body.ageMs, 1200);
    assert.equal(full.body.stale, false);
    assert.equal(full.body.slots.working, 2);
    assert.equal(full.body.slots.preparing, 16);
    assert.equal(full.body.summary.working, 2);

    const compact = await t.get("/api/tide/runtime?view=summary");
    assert.equal(compact.status, 200);
    assert.equal(compact.body.ok, true);
    assert.equal(compact.body.summary.working, 2);
    assert.equal(compact.body.slots, undefined);
    assert.equal(compact.body.dispatch, undefined);

    const slots = await t.get("/api/tide/slots");
    assert.equal(slots.status, 200);
    assert.equal(slots.body.ok, true);
    assert.equal(slots.body.working, 2);
    assert.equal(slots.body.preparing, 16);
    assert.equal(slots.body.observedAt, 1_800_000_000_000);
    assert.equal(slots.body.ageMs, 1200);
  } finally {
    await t.teardown();
  }
});

test("GET /api/tide/runtime: 快照不可用返回 503 且不伪装 healthy", async () => {
  const app = express();
  registerTideOverviewRoutes(app, {
    resolveUser: () => ({ email: "owner@local", groups: [] }),
    dbFile: "/tmp/tide-runtime-route-test-unused.db",
    runtimeCache: { get: async () => { throw new Error("runtime_snapshot_not_ready"); } },
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/tide/runtime`);
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.equal(body.error, "runtime_unreadable");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});