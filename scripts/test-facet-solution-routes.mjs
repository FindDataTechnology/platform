// Regression: solution projection must read domains.json from FACET_WEB_DIST.
//
// Real deployment shape (2026-12-06): FACET_DATA_ROOT=/data/facet is a PVC that
// has packs.db but no web/ subtree; the SPA bundle (and domains.json) lives at
// /app/facet/web/dist. The first cut keyed the loader off dataRoot, so every
// GET /api/solutions/:id returned 404 "domain not found" in production while
// fixture tests that put domains.json under dataRoot stayed green.
//
// Two arms:
//   webDist arm  → 200 with the domain (must pass)
//   dataRoot arm → 404 (documents the shape that shipped broken; keeps the
//                  assertion honest — if loadDomains ignored webDist, arm 1
//                  would return 404 and fail)

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import express from "express";
import { registerSolutionRoutes } from "../facet/solution-routes.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-solution-"));
const dataRoot = path.join(tmp, "data"); // PVC shape: no web/ subtree
const webDist = path.join(tmp, "app", "web", "dist");
fs.mkdirSync(dataRoot, { recursive: true });
fs.mkdirSync(webDist, { recursive: true });
fs.writeFileSync(
  path.join(webDist, "domains.json"),
  JSON.stringify({
    schema: "domains-site/v1",
    domains: [{ id: "serious-text", label: "严肃文本", faces: [], packs: [] }],
  }),
);

function mount(opts) {
  const app = express();
  registerSolutionRoutes(app, { resolveUser: () => null, dataRoot, ...opts });
  return app;
}

async function get(app, pathname) {
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const res = await fetch(`http://127.0.0.1:${port}${pathname}`);
  const body = await res.text();
  server.close();
  return { status: res.status, body };
}

// Arm 1: webDist given (the fixed production wiring) → domain resolves.
{
  const { status, body } = await get(mount({ webDist }), "/api/solutions/serious-text");
  assert.equal(status, 200, `webDist arm expected 200, got ${status}: ${body}`);
  assert.equal(JSON.parse(body).id, "serious-text");
  console.log("ok 1 webDist arm resolves domain");
}

// Arm 2: dataRoot only (the broken shape) → loader finds nothing, 404.
{
  const { status } = await get(mount({}), "/api/solutions/serious-text");
  assert.equal(status, 404, "dataRoot-only arm must 404 — proves webDist is load-bearing");
  console.log("ok 2 dataRoot-only arm 404 (webDist is load-bearing)");
}

// Unknown id stays a clean 404 on the fixed wiring.
{
  const { status, body } = await get(mount({ webDist }), "/api/solutions/__nope__");
  assert.equal(status, 404);
  assert.match(body, /domain not found/);
  console.log("ok 3 unknown id 404");
}

// Evidence placeholder contract unchanged.
{
  const { status, body } = await get(mount({ webDist }), "/api/solutions/serious-text/evidence");
  assert.equal(status, 200);
  assert.equal(JSON.parse(body).available, false);
  console.log("ok 4 evidence placeholder");
}


// Canonical ability model: top-level abilityCatalog + domainBindings hydrate
// domain details and the cross-domain catalog; inventory endpoint is served.
{
  const webDist2 = path.join(tmp, "app2", "web", "dist");
  fs.mkdirSync(webDist2, { recursive: true });
  fs.writeFileSync(
    path.join(webDist2, "domains.json"),
    JSON.stringify({
      schema: "domains-site/v1",
      domains: [{ id: "serious-text", label: "严肃文本", backing: { packBindings: [] }, faces: [], packs: [] }],
      abilityCatalog: [{ id: "research", label: "法律检索", skills: ["s1"] }],
      domainBindings: [{ domainId: "serious-text", abilityId: "research", relation: "owns" }],
    }),
  );
  const app = mount({ webDist: webDist2 });
  const detail = await get(app, "/api/solutions/serious-text");
  assert.equal(detail.status, 200);
  assert.equal(JSON.parse(detail.body).abilities?.[0]?.id, "research");
  const catalog = await get(app, "/api/ability-catalog");
  assert.equal(catalog.status, 200);
  const cat = JSON.parse(catalog.body);
  assert.equal(cat.summary.abilities, 1);
  assert.equal(cat.summary.skills, 1);
  assert.equal(cat.bindings[0].abilityId, "research");
  const inv = await get(app, "/api/ability-inventory");
  assert.equal(inv.status, 200);
  assert.equal(JSON.parse(inv.body).abilities.total, 1);
  console.log("ok 5 canonical abilityCatalog + domainBindings hydrate");
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log("facet solution routes: 5/5");
