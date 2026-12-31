#!/usr/bin/env node
// Base ↔ FACET read-surface proxy (2026-12-31 Base audit).
//
// The Base shell mounts shared @platform/core read views whose data lives in
// FACET (versioned abilities, ability catalog/inventory, dashboards, workbench
// specs, Tide console + evidence, whoami). Without these same-origin doors a
// Base user gets 404 from their own origin — the exact failing pages measured
// in the Base audit. This pins the proxy contract:
//   1. all facet-hosted read prefixes forward to the FACET origin;
//   2. method/body survive (Tide intervene POST must not be dropped);
//   3. identity + internal token ride the forwarded request;
//   4. a separately configured Tide origin only receives Tide prefixes.
//
// Run: node --test scripts/test-base-surface-proxy.mjs
import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { registerFacetHostedSurfaces } from "../gateway/facet-proxy.js";

async function listen(app) {
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

test("facet-hosted read surfaces proxy same-origin with identity and methods", async () => {
  const seen = [];
  const upstream = express();
  upstream.use(express.json());
  upstream.all(/^\/api\/.*/, (req, res) => {
    seen.push({
      url: req.originalUrl,
      method: req.method,
      user: req.headers["x-facet-user"],
      token: req.headers["x-facet-token"],
      body: req.body,
    });
    res.json({ ok: true, url: req.originalUrl });
  });
  const up = await listen(upstream);

  const app = express();
  app.use(express.json());
  registerFacetHostedSurfaces(app, {
    base: up.base,
    resolveUser: () => ({ email: "owner@example.com", groups: ["creators"] }),
    token: "secret-token",
  });
  const proxy = await listen(app);
  try {
    for (const path of [
      "/api/abilities",
      "/api/ability-catalog",
      "/api/ability-inventory",
      "/api/ability-ops/facet-gateway-operations/gateway.catalog-health",
      "/api/ability-calls",
      "/api/ability-calls/stats",
      "/api/dashboards",
      "/api/workbench-specs",
      "/api/workbench-specs/investment-research-board",
      "/api/tide/attention",
      "/api/tide/tasks?limit=1",
      "/api/whoami",
    ]) {
      const r = await fetch(`${proxy.base}${path}`);
      assert.equal(r.status, 200, `${path} reaches FACET instead of 404`);
      const body = await r.json();
      assert.equal(body.url, path);
    }
    const post = await fetch(`${proxy.base}/api/tide/intervene`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ taskId: "t-1", action: "ask", text: "status?" }),
    });
    assert.equal(post.status, 200);
    const last = seen.at(-1);
    assert.equal(last.method, "POST");
    assert.deepEqual(last.body, { taskId: "t-1", action: "ask", text: "status?" });
    assert.deepEqual(JSON.parse(Buffer.from(last.user, "base64url").toString("utf8")), {
      email: "owner@example.com",
      groups: ["creators"],
    });
    assert.equal(last.token, "secret-token");

    // Ownership boundary: installed packs and pack-dashboard bytes belong to
    // the Base cell. They must not be forwarded to FACET even when a shared
    // FACET service is configured.
    const before = seen.length;
    for (const path of ["/api/mypacks", "/api/pack-dashboard/model-training/pack-overview/"]) {
      const r = await fetch(`${proxy.base}${path}`);
      assert.equal(r.status, 404, `${path} is not proxied from Base to FACET`);
    }
    assert.equal(seen.length, before, "cell-owned pack surfaces never reached FACET");
  } finally {
    await proxy.close();
    await up.close();
  }
});

test("a separate Tide origin receives only Tide prefixes", async () => {
  const hits = { main: [], tide: [] };
  const mk = (name) => {
    const app = express();
    app.all(/^\/api\/.*/, (req, res) => {
      hits[name].push(req.originalUrl);
      res.json({ ok: true });
    });
    return app;
  };
  const main = await listen(mk("main"));
  const tide = await listen(mk("tide"));
  const app = express();
  registerFacetHostedSurfaces(app, {
    base: main.base,
    tideBase: tide.base,
    resolveUser: () => null,
    token: "",
  });
  const proxy = await listen(app);
  try {
    await fetch(`${proxy.base}/api/abilities`);
    await fetch(`${proxy.base}/api/tide/attention`);
    assert.deepEqual(hits.main, ["/api/abilities"]);
    assert.deepEqual(hits.tide, ["/api/tide/attention"]);
  } finally {
    await proxy.close();
    await main.close();
    await tide.close();
  }
});

test("no configured base leaves the prefixes to the host routes (404 here)", async () => {
  const app = express();
  registerFacetHostedSurfaces(app, { base: "", tideBase: "", resolveUser: () => null, token: "" });
  app.get("/api/abilities", (_req, res) => res.json({ ok: "host" }));
  const proxy = await listen(app);
  try {
    const r = await fetch(`${proxy.base}/api/abilities`);
    assert.deepEqual(await r.json(), { ok: "host" });
  } finally {
    await proxy.close();
  }
});
