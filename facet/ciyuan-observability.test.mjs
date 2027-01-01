import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildCiyuanDoctor,
  buildCiyuanDoctorMarkdown,
  buildCiyuanLayer,
  inspectLocalRecipe,
  inspectOperatorMcpConfig,
  readCiyuanMcpChannels,
  readCiyuanRuntimeStatus,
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
        name: "万星词元",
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
      name: "万星词元",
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

test("inspectLocalRecipe reports metadata without reading .env contents", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ciyuan-recipe-"));
  try {
    const home = path.join(root, "home");
    const stateDir = path.join(home, ".facet", "ciyuan-local");
    fs.mkdirSync(path.join(stateDir, "bin"), { recursive: true });
    const envPath = path.join(stateDir, ".env");
    fs.writeFileSync(envPath, "SUB2API_ADMIN_KEY=super-secret-value\n", { mode: 0o600 });
    fs.chmodSync(envPath, 0o600);
    fs.writeFileSync(path.join(stateDir, "bin", "sub2api"), "#!/bin/sh\n", { mode: 0o755 });
    const plistDir = path.join(home, "Library", "LaunchAgents");
    fs.mkdirSync(plistDir, { recursive: true });
    fs.writeFileSync(path.join(plistDir, "cloud.finddata.ciyuan-local.plist"), "<plist/>");

    const recipe = await inspectLocalRecipe({
      env: { HOME: home, FACET_CIYUAN_URL: "http://127.0.0.1:9999" },
      launchctlFn: async () => ({ loaded: true, runtimeState: "running", pid: 4321 }),
      portProbeFn: async () => true,
      now: NOW,
    });
    assert.equal(recipe.detected, true);
    assert.equal(recipe.baseUrl, "http://127.0.0.1:32080");
    assert.equal(recipe.listeners.http.listening, true);
    assert.equal(recipe.listeners.redis.listening, true);
    assert.equal(recipe.state, "present");
    assert.equal(recipe.envFile.mode, "600");
    assert.equal(recipe.envFile.safe, true);
    assert.equal(recipe.binary.exists, true);
    assert.equal(recipe.service.plistExists, true);
    assert.equal(recipe.service.loaded, true);
    assert.equal(recipe.service.pid, 4321);
    assert.equal(recipe.secretsRead, false);
    assert.ok(!JSON.stringify(recipe).includes("super-secret-value"));

    const layer = await buildCiyuanLayer({
      baseUrl: "http://127.0.0.1:32080",
      snapshotFn: async () => snapshot(),
      localRecipe: recipe,
      now: NOW,
    });
    assert.equal(layer.details.localRecipe.state, "present");
    assert.ok(layer.sources.some((s) => s.id === "local_recipe" && s.state === "ok"));
    assert.match(layer.agent.scopes.find((s) => s.label === "本地部署")?.value ?? "", /launchd running/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("local recipe gaps surface permissive .env, missing binary and stopped launchd service", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ciyuan-recipe-warn-"));
  try {
    const home = path.join(root, "home");
    const stateDir = path.join(home, ".facet", "ciyuan-local");
    fs.mkdirSync(stateDir, { recursive: true });
    const envPath = path.join(stateDir, ".env");
    fs.writeFileSync(envPath, "SUB2API_ADMIN_KEY=secret\n");
    fs.chmodSync(envPath, 0o644);
    const plistDir = path.join(home, "Library", "LaunchAgents");
    fs.mkdirSync(plistDir, { recursive: true });
    fs.writeFileSync(path.join(plistDir, "cloud.finddata.ciyuan-local.plist"), "<plist/>");

    const recipe = await inspectLocalRecipe({
      env: { HOME: home },
      launchctlFn: async () => ({ loaded: false, runtimeState: null, pid: null, error: null }),
      portProbeFn: async () => false,
      now: NOW,
    });
    assert.equal(recipe.detected, true);
    assert.equal(recipe.listeners.http.listening, false);
    assert.equal(recipe.listeners.redis.listening, false);
    assert.equal(recipe.state, "warning");
    assert.equal(recipe.envFile.safe, false);
    assert.equal(recipe.envFile.mode, "644");

    const layer = await buildCiyuanLayer({
      baseUrl: "http://127.0.0.1:32080",
      snapshotFn: async () => snapshot(),
      localRecipeFn: async () => recipe,
      now: NOW,
    });
    assert.equal(layer.details.localRecipe.state, "warning");
    assert.ok(layer.sources.some((s) => s.id === "local_recipe" && s.state === "unavailable"));
    assert.ok(layer.gaps.some((g) => g.code === "ciyuan_local_env_permissive"));
    assert.ok(layer.gaps.some((g) => g.code === "ciyuan_local_binary_missing"));
    assert.ok(layer.gaps.some((g) => g.code === "ciyuan_local_service_not_loaded"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("absent local recipe is skipped without false gaps; runtime status works read-only", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ciyuan-recipe-empty-"));
  try {
    const recipe = await inspectLocalRecipe({ env: { HOME: root }, now: NOW });
    assert.equal(recipe.detected, false);
    assert.equal(recipe.state, "absent");

    const layer = await buildCiyuanLayer({
      baseUrl: "http://127.0.0.1:32080",
      snapshotFn: async () => snapshot(),
      localRecipeFn: async () => recipe,
      now: NOW,
    });
    assert.ok(layer.sources.some((s) => s.id === "local_recipe" && s.state === "skipped"));
    assert.ok(!layer.gaps.some((g) => g.code.startsWith("ciyuan_local_")));

    const status = await readCiyuanRuntimeStatus({
      env: { FACET_CIYUAN_URL: "http://ciyuan.test/" },
      fetchImpl: async () => ({ ok: true, status: 200 }),
      localRecipe: recipe,
      now: NOW,
    });
    assert.equal(status.readonly, true);
    assert.equal(status.baseUrl, "http://ciyuan.test");
    assert.equal(status.health.ok, true);
    assert.equal(status.localRecipe.detected, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("buildCiyuanDoctor reports a clean pass for a fully wired ciyuan layer", async () => {
  const layer = await buildCiyuanLayer({
    baseUrl: "http://127.0.0.1:32080",
    packs: [{ packId: "ciyuan", mcpBindings: [{ server: "ciyuan-admin", allowTools: ["ciyuan_get_dashboard"] }] }],
    snapshotFn: async () => snapshot(),
    env: { SUB2API_BASE_URL: "http://localhost:32080/" },
    mcpChannelsFn: async () => ({
      checkedAt: "2026-12-29T06:00:00.000Z",
      anyLive: true,
      operator: { id: "operator", state: "mounted", mounted: true, detail: "mcp.json" },
      gateway: { id: "gateway", state: "registered", registered: true, enabled: true, detail: "gateway" },
    }),
    localRecipe: {
      detected: true,
      state: "present",
      stateDir: "/tmp/ciyuan-local",
      baseUrl: "http://127.0.0.1:32080",
      envFile: { path: "/tmp/ciyuan-local/.env", exists: true, mode: "600", safe: true },
      binary: { path: "/tmp/ciyuan-local/bin/sub2api", exists: true },
      service: { label: "cloud.finddata.ciyuan-local", plistExists: true, loaded: true, runtimeState: "running", pid: 4321, checked: true },
      listeners: { http: { host: "127.0.0.1", port: 32080, listening: true }, redis: { host: "127.0.0.1", port: 6390, listening: true } },
    },
    now: NOW,
  });
  const doctor = layer.details.doctor;
  assert.equal(doctor.status, "ok");
  assert.equal(doctor.summary.total, 8);
  assert.equal(doctor.summary.fail, 0);
  assert.equal(doctor.summary.warn, 0);
  assert.equal(doctor.summary.pass, 8);
  assert.deepEqual(doctor.actions, []);
  assert.deepEqual(
    doctor.checks.map((c) => [c.id, c.status]),
    [
      ["health", "pass"],
      ["admin_read", "pass"],
      ["endpoint_consistency", "pass"],
      ["mcp_binding", "pass"],
      ["mcp_channel", "pass"],
      ["local_recipe", "pass"],
      ["local_ports", "pass"],
      ["gaps", "pass"],
    ],
  );
});

test("buildCiyuanDoctor surfaces warnings and failures with fix hints", async () => {
  const unconfigured = await buildCiyuanLayer({ baseUrl: "", now: NOW });
  const d0 = unconfigured.details.doctor;
  assert.equal(d0.status, "fail");
  assert.ok(d0.checks.some((c) => c.id === "health" && c.status === "skip" && c.fix));
  assert.ok(d0.checks.some((c) => c.id === "mcp_binding" && c.status === "warn"));
  assert.ok(d0.checks.some((c) => c.id === "gaps" && c.status === "fail"));

  const broken = await buildCiyuanLayer({
    baseUrl: "http://127.0.0.1:32080",
    packs: [{ packId: "ciyuan", mcpBindings: [{ server: "ciyuan-admin", allowTools: ["ciyuan_get_dashboard"] }] }],
    snapshotFn: async () => snapshot(),
    mcpChannelsFn: async () => ({
      checkedAt: "2026-12-29T06:00:00.000Z",
      anyLive: false,
      operator: { id: "operator", state: "absent", mounted: false, detail: "未挂载" },
      gateway: { id: "gateway", state: "absent", registered: false, enabled: false, detail: "未注册" },
    }),
    localRecipe: {
      detected: true,
      state: "warning",
      stateDir: "/tmp/ciyuan-local",
      envFile: { path: "/tmp/ciyuan-local/.env", exists: true, mode: "644", safe: false },
      binary: { path: "/tmp/ciyuan-local/bin/sub2api", exists: true },
      service: { label: "cloud.finddata.ciyuan-local", plistExists: false, loaded: false, checked: false },
    },
    now: NOW,
  });
  const d1 = broken.details.doctor;
  assert.equal(d1.status, "fail");
  assert.ok(d1.checks.some((c) => c.id === "mcp_channel" && c.status === "fail"));
  const recipeCheck = d1.checks.find((c) => c.id === "local_recipe");
  assert.equal(recipeCheck.status, "fail");
  assert.match(recipeCheck.fix || "", /chmod 600 \/tmp\/ciyuan-local\/\.env/);
  assert.equal(typeof buildCiyuanDoctor(broken).summary.fail, "number");
});

test("endpoint consistency warns on split FACET/MCP/recipe instances and renders remediation markdown", async () => {
  const layer = await buildCiyuanLayer({
    baseUrl: "http://127.0.0.1:32080",
    packs: [{ packId: "ciyuan", mcpBindings: [{ server: "ciyuan-admin", allowTools: ["ciyuan_get_dashboard"] }] }],
    snapshotFn: async () => snapshot(),
    env: { SUB2API_BASE_URL: "http://127.0.0.1:32090" },
    mcpChannelsFn: async () => ({
      checkedAt: "2026-12-29T06:00:00.000Z",
      anyLive: true,
      operator: { id: "operator", state: "mounted", mounted: true, detail: "mcp.json" },
      gateway: { id: "gateway", state: "registered", registered: true, enabled: true, detail: "gateway" },
    }),
    localRecipe: {
      detected: true,
      state: "present",
      stateDir: "/tmp/ciyuan-local",
      baseUrl: "http://127.0.0.1:32081",
      envFile: { path: "/tmp/ciyuan-local/.env", exists: true, mode: "600", safe: true },
      binary: { path: "/tmp/ciyuan-local/bin/sub2api", exists: true },
      service: { label: "cloud.finddata.ciyuan-local", plistExists: true, loaded: true, runtimeState: "running", pid: 4321, checked: true },
    },
    now: NOW,
  });
  const doctor = layer.details.doctor;
  assert.equal(doctor.status, "warn");
  const check = doctor.checks.find((c) => c.id === "endpoint_consistency");
  assert.equal(check.status, "warn");
  assert.match(check.detail, /MCP SUB2API_BASE_URL=http:\/\/127\.0\.0\.1:32090/);
  assert.match(check.detail, /本地 recipe=http:\/\/127\.0\.0\.1:32081/);
  assert.deepEqual(doctor.actions.map((a) => a.id), ["endpoint_consistency"]);
  assert.match(doctor.actions[0].fix, /FACET_CIYUAN_URL/);
  assert.deepEqual(layer.details.endpoints, {
    facetBaseUrl: "http://127.0.0.1:32080",
    workbenchUrl: "http://127.0.0.1:32080",
    mcpBaseUrl: "http://127.0.0.1:32090",
    localRecipeBaseUrl: "http://127.0.0.1:32081",
  });
  const md = buildCiyuanDoctorMarkdown(layer);
  assert.match(md, /# 万星词元 · 统一只读自检/);
  assert.match(md, /\| 端点一致性 \| ! warn \|/);
  assert.match(md, /## 修复计划/);
  assert.match(md, /1\. \*\*端点一致性\*\*/);
});

test("ciyuan doctor route serves JSON and Markdown with no-credentials CORS", async () => {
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
    const out = { headers, statusCode: 200, body: null, typeValue: null };
    out.setHeader = (k, v) => { headers[k.toLowerCase()] = v; };
    out.status = (code) => { out.statusCode = code; return out; };
    out.json = (body) => { out.body = body; return out; };
    out.type = (v) => { out.typeValue = v; return out; };
    out.send = (body) => { out.body = body; return out; };
    out.sendStatus = (code) => { out.statusCode = code; return out; };
    return out;
  };
  const optRes = makeRes();
  await routes.get("OPTIONS /api/infra/ciyuan/doctor")({}, optRes);
  assert.equal(optRes.statusCode, 204);
  assert.equal(optRes.headers["access-control-allow-origin"], "*");

  const jsonRes = makeRes();
  await routes.get("GET /api/infra/ciyuan/doctor")({ headers: {}, query: {} }, jsonRes);
  assert.equal(jsonRes.statusCode, 200);
  assert.equal(jsonRes.body.ok, true);
  assert.equal(jsonRes.body.readonly, true);
  assert.equal(jsonRes.body.doctor.checks.length, 8);
  assert.ok(jsonRes.body.doctor.checks.some((c) => c.id === "endpoint_consistency"));
  assert.equal(jsonRes.body.endpoints.facetBaseUrl, "http://127.0.0.1:32080");
  assert.equal(jsonRes.headers["access-control-allow-origin"], "*");

  const mdRes = makeRes();
  await routes.get("GET /api/infra/ciyuan/doctor")({ headers: {}, query: { format: "markdown" } }, mdRes);
  assert.equal(mdRes.statusCode, 200);
  assert.match(mdRes.typeValue, /text\/markdown/);
  assert.match(String(mdRes.body), /# 万星词元 · 统一只读自检/);

  const mdRouteRes = makeRes();
  await routes.get("GET /api/infra/ciyuan/doctor.md")({ headers: {}, query: {} }, mdRouteRes);
  assert.equal(mdRouteRes.statusCode, 200);
  assert.match(String(mdRouteRes.body), /\| 检查项 \| 状态 \| 详情 \| 修复 \|/);
});

test("local port probe flags stopped service listener, orphan listener and missing Redis", () => {
  const baseLayer = (overrides = {}) => {
    const recipe = {
      detected: true,
      state: "present",
      stateDir: "/tmp/ciyuan-local",
      baseUrl: "http://127.0.0.1:32080",
      envFile: { path: "/tmp/ciyuan-local/.env", exists: true, mode: "600", safe: true },
      binary: { path: "/tmp/ciyuan-local/bin/sub2api", exists: true },
      service: { label: "cloud.finddata.ciyuan-local", plistExists: true, loaded: true, runtimeState: "running", pid: 4321, checked: true },
      listeners: { http: { host: "127.0.0.1", port: 32080, listening: true }, redis: { host: "127.0.0.1", port: 6390, listening: true } },
      ...overrides,
    };
    return {
      status: "ok",
      gaps: [],
      details: {
        baseUrl: "http://127.0.0.1:32080",
        endpoints: {
          facetBaseUrl: "http://127.0.0.1:32080",
          workbenchUrl: "http://127.0.0.1:32080",
          mcpBaseUrl: "http://127.0.0.1:32080",
          localRecipeBaseUrl: "http://127.0.0.1:32080",
        },
        health: { ok: true, status: 200, error: null },
        stats: { total_users: 1 },
        mcpBinding: { bound: true, servers: ["ciyuan-admin"], tools: [{ name: "ciyuan_get_dashboard", server: "ciyuan-admin" }] },
        mcpChannels: { anyLive: true, operator: { state: "mounted" }, gateway: { state: "registered", enabled: true } },
        localRecipe: recipe,
      },
    };
  };

  const stopped = buildCiyuanDoctor(baseLayer({ listeners: { http: { port: 32080, listening: false }, redis: { port: 6390, listening: true } } }));
  const stoppedCheck = stopped.checks.find((c) => c.id === "local_ports");
  assert.equal(stoppedCheck.status, "fail");
  assert.match(stoppedCheck.fix, /facet-local\.sh status/);
  assert.equal(stopped.status, "fail");

  const orphan = buildCiyuanDoctor(baseLayer({
    service: { label: "cloud.finddata.ciyuan-local", plistExists: false, loaded: false, runtimeState: null, pid: null, checked: true },
  }));
  const orphanCheck = orphan.checks.find((c) => c.id === "local_ports");
  assert.equal(orphanCheck.status, "warn");
  assert.match(orphanCheck.fix, /重复启动/);
  assert.deepEqual(orphan.actions.map((a) => a.id), ["local_ports"]);

  const noRedis = buildCiyuanDoctor(baseLayer({ listeners: { http: { port: 32080, listening: true }, redis: { port: 6390, listening: false } } }));
  const redisCheck = noRedis.checks.find((c) => c.id === "local_ports");
  assert.equal(redisCheck.status, "warn");
  assert.match(redisCheck.fix, /Redis/);
});

test("inspectLocalRecipe probes local ports without reading .env or using FACET_CIYUAN_URL as recipe baseUrl", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ciyuan-recipe-ports-"));
  try {
    const stateDir = path.join(root, ".facet", "ciyuan-local");
    fs.mkdirSync(stateDir, { recursive: true });
    const calls = [];
    const recipe = await inspectLocalRecipe({
      env: { HOME: root, FACET_CIYUAN_URL: "http://127.0.0.1:39999", CIYUAN_LOCAL_PORT: "32180", CIYUAN_LOCAL_REDIS_PORT: "6391" },
      launchctlFn: async () => ({ loaded: true, runtimeState: "running", pid: 777 }),
      portProbeFn: async (host, port) => {
        calls.push([host, port]);
        return port === 32180;
      },
      now: NOW,
    });
    assert.deepEqual(calls, [["127.0.0.1", 32180], ["127.0.0.1", 6391]]);
    assert.equal(recipe.baseUrl, "http://127.0.0.1:32180");
    assert.equal(recipe.listeners.http.listening, true);
    assert.equal(recipe.listeners.redis.listening, false);
    assert.equal(recipe.secretsRead, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Windows local recipe: bundled exe via deploy.json, schtasks state, Windows ACL, no false launchd gaps", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ciyuan-recipe-win-"));
  try {
    const home = path.join(root, "home");
    const stateDir = path.join(home, ".facet", "ciyuan-local");
    fs.mkdirSync(path.join(stateDir, "run"), { recursive: true });
    fs.writeFileSync(path.join(stateDir, ".env"), "SUB2API_ADMIN_KEY=win-secret-value\n", { mode: 0o644 });
    fs.writeFileSync(path.join(stateDir, "run-ciyuan.cmd"), "@echo off\r\n");
    fs.writeFileSync(path.join(stateDir, "run", "server.pid"), "9876\n");
    const bundledExe = path.join(root, "resources", "ciyuan", "win32-x64", "sub2api.exe");
    fs.mkdirSync(path.dirname(bundledExe), { recursive: true });
    fs.writeFileSync(bundledExe, "MZ-test");
    fs.writeFileSync(
      path.join(stateDir, "deploy.json"),
      JSON.stringify({
        version: 1,
        platform: "win32",
        mode: "native",
        noDocker: true,
        port: 32081,
        redis: { port: 6391 },
        sub2apiExe: bundledExe,
      }),
    );
    const calls = [];
    const recipe = await inspectLocalRecipe({
      env: { HOME: home },
      platform: "win32",
      schtasksFn: async (arg) => {
        calls.push(arg);
        return { loaded: true, runtimeState: "running", pid: null };
      },
      portProbeFn: async () => true,
      now: NOW,
    });
    assert.equal(recipe.platform, "win32");
    assert.equal(recipe.detected, true);
    assert.equal(recipe.state, "present");
    assert.equal(recipe.envFile.mode, "ACL");
    assert.equal(recipe.envFile.safe, true);
    assert.equal(recipe.envFile.permissionModel, "windows-acl");
    assert.equal(recipe.binary.exists, true);
    assert.equal(recipe.binary.path, bundledExe);
    assert.equal(recipe.binary.source, "bundled");
    assert.equal(recipe.service.kind, "schtasks");
    assert.equal(recipe.service.label, "cloud.finddata.ciyuan-local");
    assert.equal(recipe.service.taskFileExists, true);
    assert.equal(recipe.service.loaded, true);
    assert.equal(recipe.service.runtimeState, "running");
    assert.equal(recipe.service.pid, 9876);
    assert.equal(recipe.service.plistExists, false);
    assert.equal(recipe.baseUrl, "http://127.0.0.1:32081");
    assert.equal(recipe.listeners.http.port, 32081);
    assert.equal(recipe.listeners.redis.port, 6391);
    assert.equal(recipe.secretsRead, false);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].taskName, "cloud.finddata.ciyuan-local");
    assert.ok(!JSON.stringify(recipe).includes("win-secret-value"));

    const layer = await buildCiyuanLayer({
      baseUrl: "http://127.0.0.1:32081",
      snapshotFn: async () => snapshot(),
      env: { SUB2API_BASE_URL: "http://127.0.0.1:32081" },
      packs: [{ packId: "ciyuan", mcpBindings: [{ server: "ciyuan-admin", allowTools: ["ciyuan_get_dashboard"] }] }],
      mcpChannelsFn: async () => ({
        checkedAt: "2026-12-29T06:00:00.000Z",
        anyLive: true,
        operator: { id: "operator", state: "mounted", mounted: true, detail: "mcp.json" },
        gateway: { id: "gateway", state: "registered", registered: true, enabled: true, detail: "gateway" },
      }),
      localRecipe: recipe,
      now: NOW,
    });
    const doctor = layer.details.doctor;
    assert.equal(doctor.status, "ok", JSON.stringify(doctor.checks));
    assert.equal(doctor.summary.pass, 8);
    assert.equal(layer.gaps.some((g) => g.code === "ciyuan_local_env_permissive"), false);
    const ports = doctor.checks.find((c) => c.id === "local_ports");
    assert.equal(ports.status, "pass");
    assert.match(ports.detail, /Windows 登录任务 pid 9876/);
    assert.doesNotMatch(ports.detail, /launchd/);
    const localRecipe = doctor.checks.find((c) => c.id === "local_recipe");
    assert.match(localRecipe.detail, /Windows 登录任务 running/);
    assert.match(layer.sources.find((s) => s.id === "local_recipe").detail, /Windows 登录任务 running/);
    assert.match(layer.agent.scopes.find((s) => s.label === "本地部署")?.value ?? "", /Windows 登录任务 running/);
    assert.ok(!JSON.stringify(recipe).includes("win-secret-value"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Windows local recipe: unregistered task and missing exe surface Windows-specific fixes", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ciyuan-recipe-win-bad-"));
  try {
    const home = path.join(root, "home");
    const stateDir = path.join(home, ".facet", "ciyuan-local");
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(path.join(stateDir, ".env"), "SUB2API_ADMIN_KEY=secret\n");
    fs.writeFileSync(path.join(stateDir, "run-ciyuan.cmd"), "@echo off\r\n");
    fs.writeFileSync(
      path.join(stateDir, "deploy.json"),
      JSON.stringify({ version: 1, platform: "win32", sub2apiExe: path.join(root, "missing", "sub2api.exe") }),
    );
    const recipe = await inspectLocalRecipe({
      env: { HOME: home },
      platform: "win32",
      schtasksFn: async () => ({ loaded: false, runtimeState: null, pid: null, error: null }),
      portProbeFn: async () => false,
      now: NOW,
    });
    assert.equal(recipe.state, "partial");
    assert.equal(recipe.binary.exists, false);
    assert.equal(recipe.binary.path, path.join(stateDir, "bin", "sub2api.exe"));
    assert.equal(recipe.service.taskFileExists, true);
    assert.equal(recipe.service.loaded, false);

    const layer = await buildCiyuanLayer({
      baseUrl: "http://127.0.0.1:32080",
      snapshotFn: async () => snapshot(),
      localRecipeFn: async () => recipe,
      now: NOW,
    });
    const gaps = Object.fromEntries(layer.gaps.map((g) => [g.code, g.message]));
    assert.match(gaps.ciyuan_local_binary_missing, /node scripts\\ciyuan-local-deploy\.mjs/);
    assert.match(gaps.ciyuan_local_service_not_loaded, /Windows 登录任务/);
    assert.match(gaps.ciyuan_local_service_not_loaded, /schtasks/);
    assert.doesNotMatch(gaps.ciyuan_local_service_not_loaded, /launchd/);
    const doctor = layer.details.doctor;
    const localRecipe = doctor.checks.find((c) => c.id === "local_recipe");
    assert.equal(localRecipe.status, "fail");
    assert.match(localRecipe.fix, /ciyuan-local-deploy\.mjs/);
    assert.doesNotMatch(localRecipe.fix, /facet-local\.sh/);
    const ports = doctor.checks.find((c) => c.id === "local_ports");
    assert.equal(ports.status, "fail");
    assert.doesNotMatch(ports.fix, /facet-local\.sh/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Windows local recipe: orphan listener and stopped task messages are platform-aware", () => {
  const recipeBase = {
    detected: true,
    state: "present",
    stateDir: "C:\\Users\\u\\.facet\\ciyuan-local",
    baseUrl: "http://127.0.0.1:32080",
    envFile: { path: ".env", exists: true, mode: "ACL", safe: true, permissionModel: "windows-acl" },
    binary: { path: "C:\\ciyuan\\sub2api.exe", exists: true },
    service: {
      kind: "schtasks",
      label: "cloud.finddata.ciyuan-local",
      taskName: "cloud.finddata.ciyuan-local",
      taskFile: "run-ciyuan.cmd",
      taskFileExists: true,
      loaded: false,
      runtimeState: null,
      pid: null,
      checked: true,
      plistExists: false,
    },
    listeners: {
      http: { host: "127.0.0.1", port: 32080, listening: true },
      redis: { host: "127.0.0.1", port: 6390, listening: true },
    },
  };
  const layer = {
    status: "ok",
    gaps: [],
    details: {
      baseUrl: "http://127.0.0.1:32080",
      endpoints: { facetBaseUrl: "http://127.0.0.1:32080", workbenchUrl: "http://127.0.0.1:32080", mcpBaseUrl: "http://127.0.0.1:32080", localRecipeBaseUrl: "http://127.0.0.1:32080" },
      health: { ok: true, status: 200, error: null },
      stats: { total_users: 1 },
      mcpBinding: { bound: true, servers: ["ciyuan-admin"], tools: [{ name: "ciyuan_get_dashboard", server: "ciyuan-admin" }] },
      mcpChannels: { anyLive: true, operator: { state: "mounted" }, gateway: { state: "registered", enabled: true } },
      localRecipe: recipeBase,
    },
  };
  const orphan = buildCiyuanDoctor(layer).checks.find((c) => c.id === "local_ports");
  assert.equal(orphan.status, "warn");
  assert.match(orphan.detail, /Windows 登录任务未加载/);
  assert.match(orphan.fix, /Windows 登录任务未注册/);
  assert.match(orphan.fix, /node scripts\\ciyuan-local-deploy\.mjs/);
  assert.doesNotMatch(orphan.fix, /launchd/);

  const stopped = buildCiyuanDoctor({
    ...layer,
    details: {
      ...layer.details,
      localRecipe: {
        ...recipeBase,
        state: "present",
        service: { ...recipeBase.service, loaded: false, taskFileExists: true },
        listeners: { http: { port: 32080, listening: false }, redis: { port: 6390, listening: true } },
      },
    },
  }).checks.find((c) => c.id === "local_ports");
  assert.equal(stopped.status, "fail");
  assert.match(stopped.fix, /ciyuan-local-deploy\.mjs/);
  assert.doesNotMatch(stopped.fix, /facet-local\.sh/);
});
