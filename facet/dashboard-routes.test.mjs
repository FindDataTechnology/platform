// ── Facet dashboard catalog tests ──────────────────────────────────────────
//
// The catalog is the single discovery face for dashboards: built-in Facet
// boards + dashboards declared by installed packs. These tests pin:
//   - built-in entries exist without any installed pack;
//   - installed packs with manifest.dashboard appear automatically, others don't;
//   - install/uninstall changes are reflected on the next read (no host change);
//   - built-ins survive a missing/unreadable pack store, with an honest reason;
//   - hosted anonymous requests get 401.

import test from "node:test";
import assert from "node:assert/strict";
import { buildDashboardCatalogPayload, packDashboardEntries } from "./dashboard-catalog.js";
import { registerDashboardRoutes } from "./dashboard-routes.js";

const PACKS = [
  {
    packId: "alpha-pack",
    name: "Alpha Pack",
    version: "1.2.0",
    manifest: {
      dashboard: { entry: "web/index.html", assetsDir: "web/", title: "Alpha Board", height: 320 },
    },
  },
  {
    packId: "plain-pack",
    name: "Plain Pack",
    version: "0.4.0",
    manifest: {},
  },
  {
    packId: "beta-pack",
    name: "Beta Pack",
    version: "2.0.0",
    manifest: { dashboard: {} },
  },
];

function fakeApp() {
  const routes = [];
  return { routes, get(path, handler) { routes.push({ method: "get", path, handler }); }, post(path, handler) { routes.push({ method: "post", path, handler }); } };
}

function fakeRes() {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    status(code) { this.statusCode = code; return this; },
    setHeader(name, value) { this.headers[name] = value; return this; },
    json(data) { this.body = data; return this; },
  };
}

function mockDb({ ready = true, listReturns = [], listThrows = false } = {}) {
  return {
    isDbReady: () => ready,
    listInstalledPacks: () => {
      if (listThrows) throw new Error("disk I/O error");
      return listReturns;
    },
  };
}

async function callCatalog({ db = mockDb(), resolveUser = () => ({ email: "owner@local" }) } = {}) {
  const app = fakeApp();
  registerDashboardRoutes(app, { resolveUser, db });
  const route = app.routes.find((r) => r.method === "get" && r.path === "/api/dashboards");
  assert.ok(route, "GET /api/dashboards must be registered");
  assert.ok(app.routes.some((r) => r.method === "post" && r.path === "/api/dashboards/authorize"));
  const res = fakeRes();
  await route.handler({}, res);
  return res;
}

test("catalog includes built-in boards even when no pack has a dashboard", async () => {
  const res = await callCatalog({ db: mockDb({ listReturns: PACKS }) });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  const builtins = res.body.dashboards.filter((d) => d.source === "builtin");
  assert.deepEqual(builtins.map((d) => d.id), ["observability", "fleet", "connector", "artifacts", "tide-sprint", "tide-human-board"]);
  // observability.html / fleet have no standalone page — their boards live in the workbench spec, so the catalog exposes no external href.
  assert.equal(builtins[0].href, "");
  assert.equal(builtins[1].href, "");
  assert.equal(builtins[2].href, "/connector");
  assert.equal(builtins[3].href, "/artifacts");
  assert.equal(builtins[4].href, "/sprint");
  assert.equal(builtins[5].href, "#/tide");
  assert.equal(res.body.store, undefined);
  assert.equal(res.body.error, undefined);
});

test("installed packs with manifest.dashboard appear automatically; undeclared packs are excluded", async () => {
  const res = await callCatalog({ db: mockDb({ listReturns: PACKS }) });
  const packs = res.body.dashboards.filter((d) => d.source === "pack");
  assert.deepEqual(packs.map((d) => d.packId), ["alpha-pack", "beta-pack"]);
  assert.equal(packs[0].key, "pack:alpha-pack");
  assert.equal(packs[0].title, "Alpha Board");
  assert.equal(packs[0].href, "/api/pack-dashboard/alpha-pack/");
  assert.equal(packs[0].height, 320);
  assert.equal(packs[1].title, "Beta Pack", "missing dashboard.title falls back to the pack name");
});

test("install/uninstall lifecycle is reflected by re-reading the catalog, no host change", () => {
  const before = packDashboardEntries(PACKS.filter((p) => p.packId === "alpha-pack"));
  assert.deepEqual(before.map((b) => b.packId), ["alpha-pack"]);
  const afterInstall = packDashboardEntries(PACKS);
  assert.deepEqual(afterInstall.map((b) => b.packId), ["alpha-pack", "beta-pack"]);
  const afterUninstall = packDashboardEntries(PACKS.filter((p) => p.packId !== "beta-pack"));
  assert.deepEqual(afterUninstall.map((b) => b.packId), ["alpha-pack"]);
});

test("store not ready → built-ins still listed, honest store reason", async () => {
  const res = await callCatalog({ db: mockDb({ ready: false }) });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.dashboards.filter((d) => d.source === "builtin").length, 6);
  assert.equal(res.body.dashboards.filter((d) => d.source === "pack").length, 0);
  assert.deepEqual(res.body.store, { ready: false, reason: "store_not_ready" });
});

test("installed packs unreadable → built-ins still usable, error reason is surfaced", async () => {
  const res = await callCatalog({ db: mockDb({ ready: true, listThrows: true }) });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.dashboards.filter((d) => d.source === "builtin").length, 6);
  assert.equal(res.body.error?.reason, "installed_packs_unreadable");
  assert.equal(typeof res.body.error?.detail, "string");
  assert.ok(res.body.error.detail.length <= 200);
});

test("hosted anonymous request → 401", async () => {
  const res = await callCatalog({ resolveUser: () => null });
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.loginUrl, "/auth/login");
});

test("payload projection accepts custom built-ins without pack-specific branching", () => {
  const payload = buildDashboardCatalogPayload({
    builtins: [{ id: "x", title: "X Board", description: "custom", href: "/x.html", kind: "static", openMode: "new-tab" }],
    packs: [],
    now: 123,
    platformDeclarations: [],
  });
  assert.equal(payload.sampledAt, 123);
  assert.equal(payload.dashboards.length, 1);
  assert.equal(payload.dashboards[0].key, "builtin:x");
  assert.equal(payload.dashboards[0].source, "builtin");
});

test("layer providers project their declared dashboards through the same catalog", () => {
  const payload = buildDashboardCatalogPayload({ builtins: [], packs: [], now: 9 });
  const layerBoards = payload.dashboards.filter((d) => d.source === "layer");
  assert.ok(layerBoards.some((d) => d.key === "layer:knowledge:knowledge-workbench" && d.owner === "layer:knowledge"));
  assert.ok(layerBoards.some((d) => d.key === "layer:memory:memory-workbench" && d.href.endsWith("/memory")));
  assert.ok(layerBoards.some((d) => d.key === "layer:rbac:rbac-console" && d.href === "#/rbac"));
});

test("platform workbench URL env overrides replace only the configured layer link", async () => {
  const prevMemory = process.env.FACET_MEMORY_WORKBENCH_URL;
  const prevKnowledge = process.env.FACET_KNOWLEDGE_WORKBENCH_URL;
  process.env.FACET_MEMORY_WORKBENCH_URL = "http://127.0.0.1:49375/portal";
  delete process.env.FACET_KNOWLEDGE_WORKBENCH_URL;
  try {
    const res = await callCatalog({ db: mockDb({ listReturns: [] }) });
    const memory = res.body.dashboards.find((d) => d.key === "layer:memory:memory-workbench");
    const knowledge = res.body.dashboards.find((d) => d.key === "layer:knowledge:knowledge-workbench");
    assert.equal(memory.href, "http://127.0.0.1:49375/portal");
    assert.match(knowledge.href, /\/knowledge$/);
    assert.ok(!knowledge.href.includes("49375"));
  } finally {
    if (prevMemory === undefined) delete process.env.FACET_MEMORY_WORKBENCH_URL;
    else process.env.FACET_MEMORY_WORKBENCH_URL = prevMemory;
    if (prevKnowledge === undefined) delete process.env.FACET_KNOWLEDGE_WORKBENCH_URL;
    else process.env.FACET_KNOWLEDGE_WORKBENCH_URL = prevKnowledge;
  }
});