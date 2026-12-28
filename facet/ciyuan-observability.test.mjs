import test from "node:test";
import assert from "node:assert/strict";
import { buildCiyuanLayer, readCiyuanSnapshot } from "./ciyuan-observability.js";
import { buildInfraMarkdown, buildInfraOverview, registerInfraRoutes } from "./infra-routes.js";

const NOW = () => new Date("2026-12-29T06:00:00.000Z");

function snapshot(overrides = {}) {
  return {
    reachable: true,
    adminConfigured: true,
    checkedAt: "2026-12-29T06:00:00.000Z",
    health: { ok: true, status: 200, error: null },
    stats: {
      total_users: 3,
      active_users: 1,
      total_api_keys: 5,
      active_api_keys: 4,
      total_accounts: 9,
      normal_accounts: 7,
      error_accounts: 1,
      today_requests: 42,
      total_requests: 420,
      today_actual_cost: 1.25,
      total_actual_cost: 18.5,
    },
    ops: { health_score: 98, sla: 0.999, error_rate: 0.001 },
    groups: [{ id: 1, name: "默认分组", platform: "openai", status: "active", rateMultiplier: 1 }],
    accounts: {
      total: 9,
      items: [{ id: 1, name: "主账号", platform: "openai", type: "oauth", status: "active", schedulable: true, priority: 1 }],
    },
    errors: {},
    ...overrides,
  };
}

test("ciyuan layer is honest when unconfigured", async () => {
  const layer = await buildCiyuanLayer({ baseUrl: "", now: NOW });
  assert.equal(layer.id, "ciyuan");
  assert.equal(layer.order, 6);
  assert.equal(layer.status, "unconfigured");
  assert.equal(layer.summary.find((r) => r.key === "accounts")?.value, null);
  assert.ok(layer.gaps.some((g) => g.code === "ciyuan_not_configured"));
  assert.ok(layer.gaps.some((g) => g.code === "ciyuan_mcp_binding_absent"));
  assert.equal(layer.details.readonly, true);
});

test("ciyuan layer surfaces read-only summary without copying billing truth", async () => {
  const layer = await buildCiyuanLayer({
    baseUrl: "http://127.0.0.1:32080/",
    workbenchUrl: "http://127.0.0.1:32080",
    snapshotFn: async () => snapshot(),
    now: NOW,
  });
  assert.equal(layer.status, "ok");
  assert.equal(layer.summary.find((r) => r.key === "health")?.value, "在线");
  assert.equal(layer.summary.find((r) => r.key === "accounts")?.value, 7);
  assert.equal(layer.summary.find((r) => r.key === "todayCost")?.value, "$1.2500");
  assert.equal(layer.details.readonly, true);
  assert.equal(layer.details.accounts.items.length, 1);
  assert.equal(layer.details.stats.total_actual_cost, 18.5);
  assert.equal(layer.human.links[0].label, "打开词元工作台");
  assert.equal(layer.human.links[0].href, "http://127.0.0.1:32080");
  assert.ok(layer.sources.some((s) => s.id === "health" && s.state === "ok"));
  assert.ok(layer.sources.some((s) => s.id === "admin_dashboard" && s.state === "ok"));
  assert.ok(layer.gaps.some((g) => g.code === "ciyuan_mcp_binding_absent"));
});

test("ciyuan layer clears the MCP gap when the ciyuan pack declares its read-only bridge", async () => {
  const layer = await buildCiyuanLayer({
    baseUrl: "http://127.0.0.1:32080",
    packs: [
      {
        packId: "ciyuan",
        name: "萬星词元",
        mcpBindings: [
          {
            server: "ciyuan-admin",
            allowTools: [
              "ciyuan_get_dashboard",
              "ciyuan_get_ops_overview",
              "ciyuan_list_groups",
              "ciyuan_list_accounts",
            ],
          },
        ],
      },
    ],
    snapshotFn: async () => snapshot(),
    now: NOW,
  });
  assert.ok(!layer.gaps.some((g) => g.code === "ciyuan_mcp_binding_absent"));
  assert.deepEqual(layer.details.mcpBinding, {
    bound: true,
    servers: ["ciyuan-admin"],
    tools: [
      { name: "ciyuan_get_dashboard", server: "ciyuan-admin" },
      { name: "ciyuan_get_ops_overview", server: "ciyuan-admin" },
      { name: "ciyuan_list_groups", server: "ciyuan-admin" },
      { name: "ciyuan_list_accounts", server: "ciyuan-admin" },
    ],
  });
  assert.match(layer.agent.scopes.find((s) => s.label === "MCP 管理面")?.value ?? "", /已声明只读绑定：ciyuan-admin/);
});

test("ciyuan layer degrades when health is up but admin read face is unavailable", async () => {
  const degraded = await buildCiyuanLayer({
    baseUrl: "http://ciyuan.local",
    snapshotFn: async () => snapshot({
      adminConfigured: false,
      stats: null,
      ops: null,
      groups: [],
      accounts: { total: 0, items: [] },
      errors: { admin: "admin credential not configured" },
    }),
    now: NOW,
  });
  assert.equal(degraded.status, "degraded");
  assert.equal(degraded.summary.find((r) => r.key === "health")?.value, "在线");
  assert.equal(degraded.summary.find((r) => r.key === "accounts")?.value, null);
  assert.ok(degraded.gaps.some((g) => g.code === "ciyuan_admin_not_configured"));

  const down = await buildCiyuanLayer({
    baseUrl: "http://ciyuan.local",
    snapshotFn: async () => snapshot({
      reachable: false,
      health: { ok: false, status: 0, error: "connect ECONNREFUSED" },
      stats: null,
      ops: null,
      groups: [],
      accounts: { total: 0, items: [] },
      errors: {},
    }),
    now: NOW,
  });
  assert.equal(down.status, "unavailable");
  assert.equal(down.summary.find((r) => r.key === "health")?.value, "不可达");
  assert.ok(down.gaps.some((g) => g.code === "ciyuan_unreachable"));
});

test("ciyuan layer warns honestly when account list read fails", async () => {
  const layer = await buildCiyuanLayer({
    baseUrl: "http://ciyuan.local",
    snapshotFn: async () => snapshot({
      groups: [],
      accounts: { total: 0, items: [] },
      errors: { accounts: "HTTP 403", ops: "HTTP 404" },
    }),
    now: NOW,
  });
  assert.equal(layer.status, "ok");
  assert.ok(layer.gaps.some((g) => g.code === "ciyuan_accounts_unavailable"));
  assert.ok(layer.gaps.some((g) => g.code === "ciyuan_ops_unavailable"));
});

test("readCiyuanSnapshot probes /health and uses injected admin port", async () => {
  let fetchedUrl = null;
  const admin = {
    degraded: () => false,
    readDashboardStats: async () => ({ total_users: 1 }),
    readOpsOverview: async () => ({ health_score: 100 }),
    listGroupsOverview: async () => [],
    listAccounts: async () => ({ items: [], total: 0 }),
  };
  const snap = await readCiyuanSnapshot({
    baseUrl: "http://127.0.0.1:32080",
    admin,
    now: NOW,
    fetchImpl: async (url) => {
      fetchedUrl = String(url);
      return { ok: true, status: 200 };
    },
  });
  assert.equal(fetchedUrl, "http://127.0.0.1:32080/health");
  assert.equal(snap.reachable, true);
  assert.equal(snap.adminConfigured, true);
  assert.equal(snap.stats.total_users, 1);
});

test("infra overview includes ciyuan layer and shares it in markdown", async () => {
  const overview = await buildInfraOverview({
    viewer: { email: "owner@local", groups: [] },
    mcpEntriesFn: () => [],
    skillsEntriesFn: () => [],
    installedPacksFn: () => ({ packs: [], store: { ready: true } }),
    knowledgeBase: "",
    memoryBase: "",
    ciyuanBase: "http://127.0.0.1:32080",
    ciyuanSnapshotFn: async () => snapshot(),
    platformBase: "",
    tokenSecret: "",
    env: { FACET_CIYUAN_WORKBENCH_URL: "http://127.0.0.1:32080" },
    now: NOW,
  });
  const layer = overview.layers.find((l) => l.id === "ciyuan");
  assert.ok(layer);
  assert.equal(layer.status, "ok");
  assert.ok(overview.capabilities.dashboards.some((d) => d.key === "layer:ciyuan:ciyuan-workbench" && d.href === "http://127.0.0.1:32080"));
  const md = buildInfraMarkdown(overview);
  assert.match(md, /## 词元 \(Ciyuan\) — ok/);
  assert.match(md, /### Ciyuan accounts \(up to 20\)/);
});

test("ciyuan summary route carries no-credentials CORS for sandboxed pack dashboard", async () => {
  const routes = new Map();
  const app = {
    get(path, handler) { routes.set(`GET ${path}`, handler); },
    options(path, handler) { routes.set(`OPTIONS ${path}`, handler); },
  };
  registerInfraRoutes(app, {
    resolveUser: () => ({ email: "owner@local", groups: [] }),
    installedPacksFn: () => ({ packs: [], store: { ready: true } }),
    ciyuanBase: "http://127.0.0.1:32080",
    ciyuanSnapshotFn: async () => snapshot(),
    platformBase: "",
    tokenSecret: "",
    env: {},
    now: NOW,
  });
  const makeRes = () => {
    const headers = {};
    const out = { headers, statusCode: 200, body: null };
    out.setHeader = (k, v) => { headers[k.toLowerCase()] = v; };
    out.status = (code) => { out.statusCode = code; return out; };
    out.json = (body) => { out.body = body; return out; };
    out.type = () => out;
    out.send = (body) => { out.body = body; return out; };
    out.sendStatus = (code) => { out.statusCode = code; return out; };
    return out;
  };
  const optRes = makeRes();
  await routes.get("OPTIONS /api/infra/ciyuan/summary")({}, optRes);
  assert.equal(optRes.statusCode, 204);
  assert.equal(optRes.headers["access-control-allow-origin"], "*");
  assert.equal(optRes.headers["access-control-allow-credentials"], "false");

  const getRes = makeRes();
  await routes.get("GET /api/infra/ciyuan/summary")({ headers: {}, query: {} }, getRes);
  assert.equal(getRes.statusCode, 200);
  assert.equal(getRes.headers["access-control-allow-origin"], "*");
  assert.equal(getRes.body.ok, true);
  assert.equal(getRes.body.layer.id, "ciyuan");
});
