// server/routes/environments —— 读面路由（fail-closed + 真 store）红绿
// (openspec: virtualized-agent-environments, tasks 1.2 / 2.5)
//
// Run: node --test server/routes/environments.test.js

import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";

const { registerEnvironmentRoutes } = await import("./environments.js");
const { setPoolCap, allocateEnvironment } = await import("../../lib/environment-pool-store.js");

function harness(ctx) {
  const routes = {};
  const app = { get: (p, h) => { routes[p] = h; } };
  registerEnvironmentRoutes({ app, ...ctx });
  const call = (path) => {
    let statusCode = 200;
    let body;
    const res = { status(c) { statusCode = c; return this; }, json(b) { body = b; return this; } };
    routes[path]({ query: {} }, res);
    return { statusCode, body };
  };
  return { routes, call };
}

test("未接线 → 503 fail-closed（不假装空池=全好）", () => {
  const { call } = harness({ environmentPool: null });
  const r = call("/api/environments/pool");
  assert.equal(r.statusCode, 503);
  assert.match(r.body.error, /not wired/);
});

test("authorize 拒绝 → 403（池数据不公开）", () => {
  const db = new Database(":memory:");
  setPoolCap(db, "u1", { memMB: 1000 });
  const { call } = harness({ environmentPool: { storeDb: db }, authorize: () => false });
  const r = call("/api/environments/pool");
  assert.equal(r.statusCode, 403);
  assert.match(r.body.error, /admin required/);
});

test("接线 → 200 返回池读面（每用户影子 + 告警）", () => {
  const db = new Database(":memory:");
  setPoolCap(db, "u1", { memMB: 1000 });
  allocateEnvironment(db, { envId: "e1", userId: "u1", agentId: "a", dims: { memMB: 950 } });
  const { call } = harness({
    environmentPool: {
      storeDb: db,
      isHot: () => true,
      poolOf: (u) => (u === "u1" ? { memMB: 1000 } : {}),
    },
  });
  const r = call("/api/environments/pool");
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.environments.length, 1);
  assert.equal(r.body.byUser.u1.hotFloor.memMB, 950);
  assert.ok(r.body.alerts.length >= 1, "950/1000 逼近上限告警");
});
