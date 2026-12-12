// serve-fleet-bridge-run-snapshot — the run snapshot endpoint exists, shares
// /stream's gate and lookup, and the production facet client can resolve a
// real fleet id through it. Red before: /run was never registered, so
// resolveFleetId returned null (fetchRun mapped the 404 to no_run_domain_fleet).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { createFleetDatabase, setFleetDatabase } from "../server/routes/fleets-db.js";
import { createFleetBridgeRoutes } from "../server/routes/fleet-bridge.js";
import { createRunBridgeClient } from "../facet/run-bridge-client.js";
import { FLEET_SERVICE_PATH_RE } from "../gateway/fleet-service-door.js";
import { AUTH_EXEMPT_SERVICE } from "../server/auth.js";

const TOKEN = "facet-service-token";

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-bridge-run-"));
  const db = createFleetDatabase({ file: path.join(dir, "fleets.db") });
  db.createFleet({ id: "flt_real", name: "Team", ownerEmail: "owner@x", sourceTemplate: { packId: "pack-1" } });
  setFleetDatabase(db);
  process.env.FACET_INTERNAL_TOKEN = TOKEN;
  const app = express();
  createFleetBridgeRoutes(app, {});
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const base = `http://127.0.0.1:${server.address().port}`;
      resolve({
        base,
        get: (p, token = TOKEN) =>
          fetch(`${base}${p}`, { headers: token ? { "x-facet-token": token } : {} }),
        close: () =>
          new Promise((r) => {
            delete process.env.FACET_INTERNAL_TOKEN;
            server.close(r);
          }),
      });
    });
  });
}

test("端点存在：正确令牌返回 linked + fleetId（改前是路由不存在 404）", async () => {
  const h = await setup();
  try {
    const res = await h.get("/api/fleet-bridge/run?owner=owner%40x&packId=pack-1");
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.linked, true);
    assert.equal(body.fleetId, "flt_real");
    assert.equal(body.run, null, "无摘要读者时如实返回 null");
  } finally {
    await h.close();
  }
});

test("生产 factory 经 /run 解析出真 fleetId（改前 no_run_domain_fleet）", async () => {
  const h = await setup();
  try {
    const client = createRunBridgeClient({ baseUrl: h.base, token: TOKEN });
    // unify merged: the one production factory carries both method names, and
    // the /run endpoint resolves through it — method name + endpoint together.
    assert.equal(typeof client.read, "function", "unified client exposes read");
    assert.equal(await client.resolveFleetId({ ownerEmail: "owner@x", packId: "pack-1" }), "flt_real");
    const snap = await client.fetchRun({ ownerEmail: "owner@x", packId: "pack-1" });
    assert.equal(snap.status, "ok");
    assert.equal(snap.fleetId, "flt_real");
  } finally {
    await h.close();
  }
});

test("负例：无令牌/错令牌 401，/run 与 /stream 同一错误码（共用一条鉴权）", async () => {
  const h = await setup();
  try {
    for (const p of ["/api/fleet-bridge/run?owner=owner%40x&packId=pack-1", "/api/fleet-bridge/stream?owner=owner%40x&packId=pack-1"]) {
      const none = await h.get(p, null);
      assert.equal(none.status, 401, p);
      assert.equal((await none.json()).code, "fleet_bridge_unauthorized", p);
      const wrong = await h.get(p, "nope");
      assert.equal(wrong.status, 401, p);
    }
  } finally {
    await h.close();
  }
});

test("负例：缺参 400；该 (owner, packId) 无舰队 404 no_run_domain_fleet", async () => {
  const h = await setup();
  try {
    const missing = await h.get("/api/fleet-bridge/run?owner=owner%40x");
    assert.equal(missing.status, 400);
    assert.equal((await missing.json()).code, "fleet_bridge_params");

    const noFleet = await h.get("/api/fleet-bridge/run?owner=owner%40x&packId=pack-2");
    assert.equal(noFleet.status, 404);
    assert.equal((await noFleet.json()).code, "no_run_domain_fleet");

    // Another owner's pack is not visible to this owner.
    const otherOwner = await h.get("/api/fleet-bridge/run?owner=other%40x&packId=pack-1");
    assert.equal(otherOwner.status, 404);
  } finally {
    await h.close();
  }
});

test("castFromTemplate 把 workspace 送进 cast 请求体；空值不带（负例）", async () => {
  const bodies = [];
  const client = createRunBridgeClient({
    baseUrl: "http://run.invalid",
    token: "t",
    fetchImpl: async (_url, init) => {
      bodies.push(JSON.parse(init.body));
      return { status: 201, ok: true, json: async () => ({ fleet: { id: "flt_cast" } }) };
    },
  });
  assert.deepEqual(await client.castFromTemplate({ ownerEmail: "owner@x", packId: "pack-1", workspace: "ws-1" }), { status: "linked", fleetId: "flt_cast" });
  assert.equal(bodies[0].workspace, "ws-1");
  await client.castFromTemplate({ ownerEmail: "owner@x", packId: "pack-1" });
  assert.ok(!("workspace" in bodies[1]), "空 workspace 不发送字段");
});

test("放行：网关服务门与服务通道清单都含 GET /run，且不放宽 POST /run", async () => {
  assert.ok(FLEET_SERVICE_PATH_RE.test("/api/fleet-bridge/run"));
  assert.ok(FLEET_SERVICE_PATH_RE.test("/api/fleet-bridge/stream"));
  assert.ok(!FLEET_SERVICE_PATH_RE.test("/api/fleet-bridge/run/extra"));
  assert.ok(AUTH_EXEMPT_SERVICE.some(({ method, re }) => method === "GET" && re.test("/api/fleet-bridge/run")));
  assert.ok(!AUTH_EXEMPT_SERVICE.some(({ method, re }) => method === "POST" && re.test("/api/fleet-bridge/run")));
});
