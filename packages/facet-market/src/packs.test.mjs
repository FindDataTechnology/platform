// Package tests for packages/facet-market/src/packs.js
// (adapted from scripts/test-packs-route-surface.mjs — the gateway-level
// guard that used to import ../gateway/packs.js now imports the package).

import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as shim from "../../../gateway/packs.js";
import * as pkg from "./packs.js";

// Lazy tmpdir: no I/O at module load (concurrent node --test runners share
// this module; top-level side effects are a known failure family).
let tmpRoot;
process.on("exit", () => { if (tmpRoot) rmSync(tmpRoot, { recursive: true, force: true }); });

test("shim re-exports match the package's named exports exactly", () => {
  const pkgKeys = Object.keys(pkg).sort();
  const shimKeys = Object.keys(shim).sort();
  assert.deepEqual(shimKeys, pkgKeys, "gateway shim must re-export the package's exports name-for-name");
  // Name equality alone admits a fake shim that redefines the same names with
  // different bindings; the move promises zero behavior change, so every
  // re-exported binding must be the package's own binding (===).
  const shimMap = Object.entries(shim).sort(([a], [b]) => a.localeCompare(b));
  const pkgMap = Object.entries(pkg).sort(([a], [b]) => a.localeCompare(b));
  for (const [name, shimBinding] of shimMap) {
    const pkgBinding = pkgMap.find(([n]) => n === name)?.[1];
    assert.equal(shimBinding, pkgBinding, `shim binding drifted from the package: ${name}`);
  }
});

function buildApp() {
  tmpRoot ??= mkdtempSync(join(tmpdir(), "fd-facet-market-surface-"));
  const registry = pkg.createPackRegistry({ file: join(tmpRoot, `packs-${Math.random().toString(36).slice(2)}.db`) });
  const app = express();
  pkg.registerPackRoutes(app, {
    registry,
    resolveUser: () => null,
    rejectUnauthenticated: (_q, r) => r.status(401).json({ error: "auth" }),
    creatorGroups: ["creators"],
    adminGroups: ["admin"],
    deployConfig: {
      registryUrl: "https://mcp.example.test",
      token: "runner-svc-token",
      runnerBaseUrl: "http://runner.tailnet",
      packsPublicBase: "https://packs.example.test",
      fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) }),
      sub2api: null,
    },
  });
  return app;
}

function routeTable(app) {
  const stack = (app._router?.stack ?? []).filter((layer) => layer.route);
  const rows = [];
  for (const layer of stack) {
    const methods = Object.keys(layer.route.methods)
      .filter((m) => m !== "_all")
      .map((m) => m.toUpperCase())
      .sort();
    for (const method of methods) rows.push(`${method} ${layer.route.path}`);
  }
  return rows;
}

test("packs: the route inventory is frozen (an extraction cannot drop one silently)", () => {
  const table = routeTable(buildApp());

  assert.deepEqual(table.sort(), EXPECTED_ROUTES.slice().sort());
});

test("packs: no duplicate method+path (Express dispatches the first match)", () => {
  const table = routeTable(buildApp());
  const seen = new Map();
  const dupes = [];
  for (const row of table) {
    if (seen.has(row)) dupes.push(row);
    seen.set(row, true);
  }
  assert.deepEqual(dupes, [], `duplicate registrations: ${dupes.join(", ")}`);
});

test("packs: every route stays under the /api/packs prefix", () => {
  const stray = routeTable(buildApp()).filter((row) => !row.split(" ")[1].startsWith("/api/packs"));
  assert.deepEqual(stray, [], `routes escaped the /api/packs prefix: ${stray.join(", ")}`);
});

test("packs: the routes the product cannot lose are present", () => {
  const table = new Set(routeTable(buildApp()));
  const loadBearing = [
    "POST /api/packs",
    "GET /api/packs",
    "GET /api/packs/:id",
    "GET /api/packs/:id/versions/:version",
    "POST /api/packs/:id/subscribe",
    "POST /api/packs/:id/versions/:version/deploy",
    "GET /api/packs/billing/me",
    "POST /api/packs/validate",
  ];
  for (const route of loadBearing) assert.ok(table.has(route), `missing load-bearing route: ${route}`);
});

const EXPECTED_ROUTES = [
  "POST /api/packs",
  "POST /api/packs/validate",
  "POST /api/packs/coverage",
  "GET /api/packs",
  "GET /api/packs/curation/coverage",
  "GET /api/packs/curation/display-gaps",
  "GET /api/packs/facets",
  "GET /api/packs/official",
  "PUT /api/packs/:id/curation",
  "PUT /api/packs/:id/visibility",
  "GET /api/packs/:id/versions",
  "GET /api/packs/serving-status",
  "GET /api/packs/:id",
  "GET /api/packs/:id/versions/:version",
  "GET /api/packs/:id/versions/:version/skills/:skill/files/*",
  "GET /api/packs/:id/versions/:version/skills/:skill",
  "POST /api/packs/:id/versions/:version/deploy",
  "GET /api/packs/billing/me",
  "GET /api/packs/billing/snapshot",
  "GET /api/packs/:id/billing-bindings",
  "GET /api/packs/:id/deeds",
  "GET /api/packs/:id/secret-bindings",
  "GET /api/packs/billing/board",
  "GET /api/packs/internal/llm-key/:keyRef",
  "GET /api/packs/internal/secret/:ref",
  "GET /api/packs/internal/deployments",
  "GET /api/packs/internal/deployments/:id",
  "GET /api/packs/internal/author/:id",
  "POST /api/packs/internal/verifications",
  "GET /api/packs/internal/verifications/:id",
  "GET /api/packs/internal/runners",
  "POST /api/packs/internal/deployments/:packId/:agentId/host-settle",
  "POST /api/packs/internal/matters/:packId/:agentId/open",
  "GET /api/packs/internal/matters/:packId/:agentId",
  "GET /api/packs/internal/matters/:packId/:agentId/:mid",
  "POST /api/packs/internal/visitor-actor/:packId/:agentId",
  "POST /api/packs/preview-pillars",
  "DELETE /api/packs/internal/visitor-actor/:packId/:agentId",
  "POST /api/packs/internal/connector-action/:packId/:agentId",
  "GET /api/packs/:id/deployments",
  "GET /api/packs/:id/matters",
  "POST /api/packs/:id/matters/:mid/reply",
  "POST /api/packs/:id/matters/:mid/close",
  "POST /api/packs/:id/deployments/:agentId/pause",
  "POST /api/packs/:id/deployments/:agentId/resume",
  "POST /api/packs/:id/deployments/:agentId/kill",
  "GET /api/packs/:id/deployments/:agentId/config",
  "PUT /api/packs/:id/deployments/:agentId/config",
  "GET /api/packs/internal/deployments/:id/:agentId/config",
  "PUT /api/packs/internal/deployments/:id/:agentId/config",
  "POST /api/packs/:id/unpublish",
  "POST /api/packs/:id/subscribe",
  "DELETE /api/packs/:id/subscribe",
  "GET /api/packs/subscriptions/updates",
  "GET /api/packs/subscriptions/mine",
];