import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildCiyuanLayer,
  inspectOperatorMcpConfig,
  readCiyuanMcpChannels,
  readCiyuanSnapshot,
} from "./ciyuan-observability.js";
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

test("readCiyuanMcpChannels inspects operator mcp.json and fd-mcp-gateway registration", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ciyuan-channels-"));
  const cfg = path.join(dir, "mcp.json");
  fs.writeFileSync(
    cfg,
    JSON.stringify({
      mcpServers: {
        "ciyuan-admin": {
          command: "node",
          args: ["ciyuan-mcp.js"],
          envRefs: ["SUB2API_BASE_URL", "SUB2API_ADMIN_KEY"],
        },
      },
    }),
  );
  let requested = null;
  let requestHeaders = null;
  const channels = await readCiyuanMcpChannels({
    env: { MCP_CONFIG_PATH: cfg, FD_GATEWAY_URL: "http://127.0.0.1:7391" },
    now: NOW,
    fetchImpl: async (url, init) => {
      requested = String(url);
      requestHeaders = init?.headers;
      return {
        ok: true,
        status: 200,
        json: async () => ({ servers: [{ name: "ciyuan-admin", enabled: true, transport: "stdio", health_status: "healthy" }] }),
      };
    },
  });
  assert.equal(requested, "http://127.0.0.1:7391/api/servers");
  assert.equal(requestHeaders.accept, "application/json");
  assert.equal(channels.checkedAt, "2026-12-29T06:00:00.000Z");
  assert.equal(channels.anyLive, true);
  assert.equal(channels.operator.state, "mounted");
  assert.equal(channels.operator.mounted, true);
  assert.equal(channels.operator.transport, "stdio");
  assert.deepEqual(channels.operator.envRefs, ["SUB2API_BASE_URL", "SUB2API_ADMIN_KEY"]);
  assert.equal(channels.gateway.state, "registered");
  assert.equal(channels.gateway.registered, true);
  assert.equal(channels.gateway.enabled, true);
  assert.equal(channels.gateway.endpoint, "/mcp/ciyuan-admin");
  assert.equal(channels.gateway.transport, "stdio");
  assert.equal(channels.gateway.healthStatus, "healthy");
});

test("operator mcp config and gateway states degrade honestly when absent or unreachable", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ciyuan-channels-"));
  const missing = path.join(dir, "missing.json");
  assert.equal(inspectOperatorMcpConfig({ configPath: missing }).state, "absent");
  const invalid = path.join(dir, "invalid.json");
  fs.writeFileSync(invalid, "{not json");
  assert.equal(inspectOperatorMcpConfig({ configPath: invalid }).state, "invalid");

  let urls = [];
  const unconfigured = await readCiyuanMcpChannels({
    env: {},
    configPath: missing,
    now: NOW,
    fetchImpl: async (url) => {
      urls.push(String(url));
      throw new Error("should not fetch without FD_GATEWAY_URL");
    },
  });
  assert.deepEqual(urls, []);
  assert.equal(unconfigured.anyLive, false);
  assert.equal(unconfigured.operator.state, "absent");
  assert.equal(unconfigured.gateway.state, "unconfigured");

  const unreachable = await readCiyuanMcpChannels({
    env: { FD_GATEWAY_URL: "http://127.0.0.1:9" },
    configPath: missing,
    now: NOW,
    fetchImpl: async () => {
      throw new Error("connect ECONNREFUSED");
    },
  });
  assert.equal(unreachable.anyLive, false);
  assert.equal(unreachable.gateway.state, "unreachable");
  assert.match(unreachable.gateway.detail, /ECONNREFUSED/);

  const absentGw = await readCiyuanMcpChannels({
    env: { FD_GATEWAY_URL: "http://127.0.0.1:7391" },
    configPath: missing,
    now: NOW,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ servers: [] }) }),
  });
  assert.equal(absentGw.gateway.state, "absent");
  assert.equal(absentGw.gateway.registered, false);
});

test("ciyuan layer distinguishes declared binding from a live MCP channel", async () => {
  const packs = [
    {
      packId: "ciyuan",
      name: "萬星词元",
      mcpBindings: [{ server: "ciyuan-admin", allowTools: ["ciyuan_get_dashboard"] }],
    },
  ];
  const offline = await buildCiyuanLayer({
    baseUrl: "http://127.0.0.1:32080",
    packs,
    snapshotFn: async () => snapshot(),
    env: { MCP_CONFIG_PATH: path.join(os.tmpdir(), "definitely-missing-ciyuan-mcp.json") },
    now: NOW,
  });
  assert.ok(!offline.gaps.some((g) => g.code === "ciyuan_mcp_binding_absent"));
  assert.ok(offline.gaps.some((g) => g.code === "ciyuan_mcp_channel_absent"));
  assert.ok(offline.sources.some((s) => s.id === "mcp_operator" && s.state === "skipped"));
  assert.ok(offline.sources.some((s) => s.id === "mcp_gateway" && s.state === "skipped"));

  const live = await buildCiyuanLayer({
    baseUrl: "http://127.0.0.1:32080",
    packs,
    snapshotFn: async () => snapshot(),
    env: {},
    mcpChannelsFn: async () => ({
      checkedAt: "2026-12-29T06:00:00.000Z",
      anyLive: true,
      operator: { id: "operator", state: "mounted", mounted: true, detail: "mcp.json" },
      gateway: { id: "gateway", state: "registered", registered: true, enabled: true, detail: "gateway" },
    }),
    now: NOW,
  });
  assert.ok(!live.gaps.some((g) => g.code === "ciyuan_mcp_channel_absent"));
  assert.ok(live.sources.some((s) => s.id === "mcp_operator" && s.state === "ok"));
  assert.ok(live.sources.some((s) => s.id === "mcp_gateway" && s.state === "ok"));
  assert.equal(live.details.mcpChannels.operator.state, "mounted");
  assert.equal(live.details.mcpChannels.gateway.state, "registered");
  assert.match(live.agent.scopes.find((s) => s.label === "MCP 管理面")?.value ?? "", /operator 已挂载 · gateway 已注册/);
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
  assert.equal(layer.details.mcpChannels.gateway.state, "unconfigured");
  assert.ok(layer.sources.some((s) => s.id === "mcp_operator"));
  assert.ok(layer.sources.some((s) => s.id === "mcp_gateway"));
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
