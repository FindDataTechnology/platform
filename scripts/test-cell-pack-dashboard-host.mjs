// Tests that a 壹座 cell serves the pack-native dashboards of the packs
// INSTALLED IN THAT CELL on its own origin (server/routes/packs.js mounts the
// facet host handler). Regression for the 2026-12-27 live finding: the pack
// installed into a cell, yet the cell had no /api/pack-dashboard/* route and
// the 壹座 UI linked to a shared facet host that never had the pack.
// Run: node --test scripts/test-cell-pack-dashboard-host.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dataDir = mkdtempSync(join(tmpdir(), "cell-pack-dashboard-"));
process.env.PLATFORM_DATA_DIR = dataDir;

const PACK = "pack-cell-board";
const section = () => ({
  entry: "web/index.html",
  assetsDir: "web/",
  title: "Cell Board",
  files: { "web/index.html": "<!doctype html><title>cell</title>" },
});

const { DASHBOARD_STORE_SUBDIR, dashboardRootFor, materializeDashboardAssets, planDashboardAssets } = await import(
  "../lib/pack-dashboard-spec.js"
);
const { storeDir } = await import("../paths.js");
const { registerPackRoutes } = await import("../server/routes/packs.js");

materializeDashboardAssets({
  root: dashboardRootFor(storeDir(DASHBOARD_STORE_SUBDIR), PACK),
  plan: planDashboardAssets(section()),
});

test.after(() => rmSync(dataDir, { recursive: true, force: true }));

function fakeApp() {
  const routes = [];
  const add = (method) => (path, ...handlers) => routes.push({ method, path, handler: handlers.at(-1) });
  return {
    routes,
    get: add("get"),
    post: add("post"),
    put: add("put"),
    patch: add("patch"),
    delete: add("delete"),
    use: () => {},
  };
}

function fakeRes() {
  return {
    statusCode: 200,
    headers: {},
    ended: false,
    sentFile: null,
    status(code) { this.statusCode = code; return this; },
    setHeader(name, value) { this.headers[name] = value; return this; },
    end() { this.ended = true; return this; },
    sendFile(file, opts) { this.sentFile = { file, opts }; return this; },
  };
}

const app = fakeApp();
registerPackRoutes({
  app,
  db: { getInstalledPack: (id) => (id === PACK ? { manifest: { dashboard: section() } } : null) },
  broadcast: () => {},
});

const dashboardRoute = app.routes.find(
  (r) => r.method === "get" && r.path === "/api/pack-dashboard/:packId/*",
);

async function call(packId, urlPath) {
  const res = fakeRes();
  await dashboardRoute.handler({ params: { packId, 0: urlPath } }, res);
  return res;
}

test("cell mounts the same-origin pack dashboard host route", () => {
  assert.ok(dashboardRoute, "expected GET /api/pack-dashboard/:packId/* in cell routes");
  assert.ok(app.routes.some((r) => r.method === "get" && r.path === "/api/pack-dashboard/:packId"));
});

test("an installed cell pack's board is served with sandbox CSP", async () => {
  const res = await call(PACK, "web/index.html");
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["Content-Security-Policy"], "sandbox allow-scripts");
  assert.equal(res.headers["Content-Type"], "text/html; charset=utf-8");
  assert.equal(res.sentFile.file, join("web", "index.html"));
  assert.match(res.sentFile.opts.root, /pack-cell-board$/);
});

test("a pack not installed in this cell stays 404 even if another root has bytes", async () => {
  const res = await call("some-other-pack", "web/index.html");
  assert.equal(res.statusCode, 404);
  assert.equal(res.sentFile, null);
});
