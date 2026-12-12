#!/usr/bin/env node
// surface-mcp-declaration-drift 3.x: the machine-read face carries the same
// name-level wake fields as /api/monitoring/health, and refuses anonymous
// callers. Run: node --test scripts/test-mcp-declaration-drift.mjs

import assert from "node:assert/strict";
import express from "express";
import http from "node:http";
import { test } from "node:test";

process.env.PACK_USAGE_TOKEN = "drift-ops-token";

const { createMonitoringRoutes } = await import("../server/routes/monitoring.js");

const drift = {
  at: 1,
  mcpUnregistered: ["fd-open-data-mcp"],
  mcpUnregisteredKnown: true,
  mcpUnregisteredAmbiguous: [],
  mcpDeclaredCount: 2,
  mcpRegisteredCount: 1,
};

test("ops drift read: bearer returns only the drift fields; anon/bad refused", async () => {
  const app = express();
  app.locals.wakeMetrics = () => ({ ...drift, totalMs: 900, mcpDeclared: 2 });
  createMonitoringRoutes(app);
  const server = http.createServer(app).listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = (headers) => fetch(base + "/api/ops/mcp-declaration-drift", { headers })
    .then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
  try {
    const ok = await get({ Authorization: "Bearer drift-ops-token" });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body.mcpUnregistered, ["fd-open-data-mcp"]);
    assert.equal(ok.body.mcpUnregisteredKnown, true);
    assert.equal(ok.body.mcpDeclaredCount, 2);
    assert.equal(ok.body.mcpRegisteredCount, 1);
    // No whole-health payload crosses this ops route: memory/clusters/uptime stay out.
    assert.equal(ok.body.memory, undefined);
    assert.equal(ok.body.clusters, undefined);
    assert.equal(ok.body.totalMs, undefined);
    const anon = await get({});
    assert.equal(anon.status, 401);
    const bad = await get({ Authorization: "Bearer wrong" });
    assert.equal(bad.status, 401);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("ops drift read: unmeasured comparison stays null, never a hollow 0", async () => {
  const app = express();
  app.locals.wakeMetrics = () => ({
    at: null,
    mcpUnregistered: null,
    mcpUnregisteredKnown: null,
    mcpUnregisteredAmbiguous: null,
    mcpDeclaredCount: null,
    mcpRegisteredCount: null,
  });
  createMonitoringRoutes(app);
  const server = http.createServer(app).listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const r = await fetch(base + "/api/ops/mcp-declaration-drift", {
      headers: { Authorization: "Bearer drift-ops-token" },
    }).then(async (x) => ({ status: x.status, body: await x.json() }));
    assert.equal(r.status, 200);
    assert.equal(r.body.mcpUnregisteredKnown, null);
    assert.equal(r.body.mcpUnregistered, null);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
