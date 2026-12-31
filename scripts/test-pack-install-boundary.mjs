#!/usr/bin/env node
// Pack install ↔ runtime ownership boundary (2026-12-31).
//
// Base (壹座) is the only install authority: install/uninstall writes
// installed_packs and serves the pack's dashboard bytes from its own cell.
// FACET only reads installed_packs (/api/mypacks read-only projection) and
// owns the runtime/read faces built on top (dashboards/workbench/abilities).
// Pins the seam so a future "fix Base 404" cannot quietly proxy installed-pack
// bytes to a shared FACET whose installed_packs is unrelated to the cell.
//
// Run: node --test scripts/test-pack-install-boundary.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FACET_HOSTED_SURFACE_PATHS } from "../gateway/facet-proxy.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(root, rel), "utf8");

test("Base cell owns installed_packs and pack-dashboard bytes; FACET proxy never sees them", () => {
  assert.ok(!FACET_HOSTED_SURFACE_PATHS.includes("/api/mypacks"), "/api/mypacks must not proxy");
  assert.ok(!FACET_HOSTED_SURFACE_PATHS.some((p) => p.startsWith("/api/mypacks/")), "/api/mypacks/* must not proxy");
  assert.ok(!FACET_HOSTED_SURFACE_PATHS.includes("/api/pack-dashboard"), "/api/pack-dashboard must not proxy");
  assert.ok(
    !FACET_HOSTED_SURFACE_PATHS.some((p) => p.startsWith("/api/pack-dashboard/")),
    "/api/pack-dashboard/* must not proxy",
  );
  // Runtime catalog still forwards.
  assert.ok(FACET_HOSTED_SURFACE_PATHS.includes("/api/dashboards"));
  assert.ok(FACET_HOSTED_SURFACE_PATHS.includes("/api/workbench-specs"));
  assert.ok(FACET_HOSTED_SURFACE_PATHS.includes("/api/ability-ops/*"));
});

test("Base mounts cell-side install/read routes and its own pack-dashboard host", () => {
  const src = read("server/routes/packs.js");
  assert.match(src, /app\.get\("\/api\/mypacks"/, "Base serves GET /api/mypacks");
  assert.match(src, /app\.post\("\/api\/mypacks\/install"/, "Base owns POST /api/mypacks/install");
  assert.match(src, /app\.delete\("\/api\/mypacks\/:packId"/, "Base owns DELETE /api/mypacks/:packId");
  assert.match(src, /registerPackDashboardRoutes\(app/, "Base mounts its own /api/pack-dashboard host");
});

test("FACET /api/mypacks is a read-only projection and writes stay closed", () => {
  const src = read("facet/index.js");
  assert.match(src, /app\.head\("\/api\/mypacks"/, "HEAD stays with the 501 stub");
  assert.match(src, /registerMypacksRoutes\(app/, "FACET serves the read projection");
  const readAt = src.indexOf("registerMypacksRoutes(app");
  const stubAt = src.indexOf('app.all("/api/mypacks"');
  assert.ok(readAt >= 0 && stubAt > readAt, "read face mounts before the write stub");
  assert.match(src, /code: "INSTALL_IS_A_BASE_SURFACE"/, "write stub names the Base authority");
  const routes = read("facet/mypacks-routes.js");
  assert.ok(!/app\.(post|put|patch|delete)\(/.test(routes), "FACET mypacks route file registers no writes");
});

test("Base /dashboards labels the ownership boundary in the shared view", () => {
  const page = read("web/src/pages/PackWorkbenchPage.tsx");
  assert.match(page, /host="base"/, "Base passes host=base to the shared workbench");
  const view = read("packages/core/src/shared/components/workbench/PackWorkbenchView.tsx");
  assert.match(view, /data-testid="facet-workbench-source-boundary"/);
  assert.match(view, /facetWorkbench\.baseBoundaryNote/);
  assert.match(view, /facetWorkbench\.baseHomeEyebrow/);
  for (const locale of ["zh-CN", "en", "es", "fr", "ja"]) {
    const data = JSON.parse(read(`packages/core/src/shared/locales/${locale}/common.json`));
    assert.ok(data.facetWorkbench.baseBoundaryNote, `${locale} has baseBoundaryNote`);
    assert.ok(data.facetWorkbench.baseHomeEyebrow, `${locale} has baseHomeEyebrow`);
  }
});
