#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario; A1/A3 need local PostgreSQL (FACET_PG_URI)
// us-rbac-conditions-mcp 故事场景判据（openspec: agent-rbac-conditions-mcp-evidence）。
//
// 真跑四段（不 mock 裁决点、不 mock 鉴权）：
//   A1  统一条件求值/裁决（纯函数）+ 真 PostgreSQL 临时 schema + 真 Express loopback 的 facet RBAC 栈：
//       保存面 400 拒收非法条件 → 条件 allow 创建 → 满足条件 200 allow → 超限 403 default-deny →
//       缺上下文 default-deny → 脏 deny 条件 fail-closed 命中。
//   A2  真 MCP 共享卫星 host（stdio 卫星子进程）+ 统一 adapter：可信身份头 list 只投影授权工具面
//       （无条件 deny 的工具不列出、条件 allow 的工具仍列出）→ tools/call 转发前裁决，允许才到卫星 →
//       超条件/未授权/无身份/策略读面异常均 RBAC_DENIED 或空工具面，每次判定落 channel=mcp 记录。
//   A3  真平台 fleet 路由（SQLite 临时 DB）+ 真 facet 栈（PostgreSQL 临时 schema）：
//       建队模板四层权限带 conditions 编译落成员 rbac（交集保留条件）→ 团队 authorize 端点带 args/context
//       裁决 200 allow / 403 default-deny → 撤销下一请求即拒；facet 条件策略创建/授权/撤销同尺
//       （200 allow / 403 default-deny）。
//   A4  真 MCP 客户端 → Runner 共享卫星 host（远端 adapter）→ 平台 loopback /api/runner-fleet/rbac/authorize
//       （runner bearer；真 SQLite fleet_members.rbac + fleet_rbac_decisions）：turn_token 与 ACP 岗位头
//       tools/call 允许/条件拒绝、未授权工具拒绝、无身份 fail-closed、远端异常 fail-closed、被拒不转发到
//       卫星、list 无身份仅投影不隐藏工具、RUNNER_FLEET_RBAC=0 可回滚。
//
// 用法：node scripts/test-rbac-conditions-mcp.mjs --story us-rbac-conditions-mcp --scenario A1|A2|A3|A4
//       node scripts/test-rbac-conditions-mcp.mjs --all
// 退出码：0=pass｜1=fail（具名）｜2=用法/未知场景

import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import nodeAssert from "node:assert/strict";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STORY = "us-rbac-conditions-mcp";
const SCENARIOS = ["A1", "A2", "A3", "A4"];

function argValue(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

const ALL = process.argv.includes("--all");
const STORY_ARG = argValue("--story");
const SCENARIO_ARG = argValue("--scenario");

if (!ALL) {
  if (STORY_ARG !== STORY || !SCENARIOS.includes(SCENARIO_ARG)) {
    console.error(
      `usage: node scripts/test-rbac-conditions-mcp.mjs --story ${STORY} --scenario ${SCENARIOS.join("|")} | --all`,
    );
    process.exit(2);
  }
} else if (STORY_ARG && STORY_ARG !== STORY) {
  console.error(`unknown story: ${STORY_ARG}`);
  process.exit(2);
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

// ── 隔离环境：必须在 import 任何读 env/路径的模块之前设置 ────────────────────
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "rbac-conditions-mcp-"));
process.env.DB_PATH = path.join(TMP, "app.db");
process.env.PLATFORM_DB_BACKEND = "sqlite";
process.env.PLATFORM_ALLOW_SQLITE_TESTS = "1";
process.env.PLATFORM_DATA_DIR = path.join(TMP, "data");
process.env.DSH_HOME = path.join(TMP, "dsh");
process.env.CRON_STORAGE_PATH = path.join(TMP, "cron");
for (const d of [process.env.PLATFORM_DATA_DIR, process.env.DSH_HOME, process.env.CRON_STORAGE_PATH]) {
  fs.mkdirSync(d, { recursive: true });
}
// 本探针自己造签名密钥；条件裁决走 x-facet-agent-id 兼容档（RBAC_IDENTITY_REQUIRE=0）。
process.env.RBAC_IDENTITY_SECRET = randomBytes(24).toString("hex");
process.env.RBAC_IDENTITY_REQUIRE = "0";
delete process.env.RBAC_IDENTITY_AUDIENCE;

const SILENT_LOGGER = { log() {}, warn() {}, error() {} };

function readLines(file) {
  try {
    return fs
      .readFileSync(file, "utf8")
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

function sdkBaseUrl() {
  return pathToFileURL(path.join(ROOT, "node_modules/@modelcontextprotocol/sdk/dist/esm")).href;
}

/** 写一个真 stdio MCP 卫星子进程；每次 CallTool 往 SAT_CALL_LOG 追加一行，作为「是否被转发」的证据。 */
function writeSatelliteScript(dir, name, tools) {
  const file = path.join(dir, `${name}.mjs`);
  const base = sdkBaseUrl();
  const toolDefs = tools.map((t) => ({ name: t, description: t, inputSchema: { type: "object" } }));
  fs.writeFileSync(
    file,
    `import fs from "node:fs";
import { Server } from ${JSON.stringify(`${base}/server/index.js`)};
import { StdioServerTransport } from ${JSON.stringify(`${base}/server/stdio.js`)};
import { ListToolsRequestSchema, CallToolRequestSchema } from ${JSON.stringify(`${base}/types.js`)};
const s = new Server({ name: ${JSON.stringify(name)}, version: "0" }, { capabilities: { tools: {} } });
const tools = ${JSON.stringify(toolDefs)};
s.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
s.setRequestHandler(CallToolRequestSchema, async (r) => {
  const log = process.env.SAT_CALL_LOG;
  if (log) fs.appendFileSync(log, r.params.name + "\\n");
  const v = r.params.arguments?.amount ?? r.params.arguments?.x ?? "";
  return { content: [{ type: "text", text: r.params.name + ":" + String(v) }] };
});
await s.connect(new StdioServerTransport());
`,
  );
  return { name, command: process.execPath, args: [file], env: { ...process.env } };
}

async function mcpConnect(url, hostToken, headers = {}) {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
  const client = new Client({ name: "probe", version: "0" }, { capabilities: {} });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { "x-fleet-host-token": hostToken, ...headers } },
    }),
  );
  return client;
}

function errText(err) {
  return `${err?.message ?? ""}\n${JSON.stringify(err ?? {})}`;
}

// ── 真 PostgreSQL 临时 schema + 真 Express loopback 的 facet RBAC 栈 ─────────
async function withFacetStack(fn) {
  const pgUrl = process.env.FACET_PG_URI || "";
  if (!pgUrl) throw new Error("未配置 FACET_PG_URI：A1/A3 需要真 PostgreSQL（临时 schema）");

  const express = (await import("express")).default;
  const pg = (await import("pg")).default;
  const { createRbacStore, registerRbacRoutes, rbacMiddleware } = await import("../facet/rbac-routes.js");

  const schema = `rbac_cond_mcp_${process.pid}_${randomUUID().slice(0, 8)}`;
  const client = new pg.Client({ connectionString: pgUrl });
  await client.connect();
  await client.query(`CREATE SCHEMA ${schema}`);
  await client.query(`SET search_path TO ${schema}`);

  const store = createRbacStore({
    query: (sql, params) => client.query(sql, params),
    defaultEffect: "deny",
  });
  const human = { email: "owner@local" };
  const app = express();
  app.use(express.json());
  registerRbacRoutes(app, { resolveUser: () => human, store });
  let handlerHits = 0;
  app.use(rbacMiddleware({ resolveUser: () => human, store, channel: "facet-api" }));
  app.post("/api/packs", (_req, res) => {
    handlerHits += 1;
    res.json({ ok: true, reached: "packs-handler" });
  });

  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, { headers = {}, body } = {}) => {
    const h = { ...headers };
    if (body !== undefined) h["content-type"] = "application/json";
    const r = await fetch(base + p, {
      method,
      headers: h,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    let json = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = { raw: text.slice(0, 300) };
    }
    return { status: r.status, body: json, text, headers: r.headers };
  };

  try {
    return await fn({ base, call, store, client, schema, getHandlerHits: () => handlerHits });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => {});
    await client.end().catch(() => {});
  }
}

async function waitDecisions(call, query, wantCount, timeoutMs = 3000) {
  const started = Date.now();
  let last = [];
  while (Date.now() - started < timeoutMs) {
    const r = await call("GET", `/api/rbac/decisions?${query}&limit=200`);
    if (r.status === 200 && Array.isArray(r.body.decisions)) {
      last = r.body.decisions;
      if (last.length >= wantCount) return last;
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  return last;
}

// ── A1：条件策略语义 + 保存面 400 + facet HTTP 实测 ──────────────────────────
async function scenarioA1() {
  const { evaluate, validatePolicy } = await import("../lib/rbac-decision.js");
  const { evaluateConditions } = await import("../lib/rbac-conditions.js");

  const AGENT = "agent-cond-a1";
  const principal = { kind: "agent", id: AGENT, teamId: "team-cond" };
  const allowPolicy = {
    id: "p-cond-allow",
    principal: { kind: "agent", id: AGENT },
    resource: "api:packs/publish",
    actions: ["create"],
    effect: "allow",
    mode: "enforce",
    conditions: { field: "args.amount", op: "lte", value: 1000 },
  };

  // 纯内核：满足 / 不满足 / 不传上下文
  const ok = evaluate({
    principal,
    action: "create",
    resource: "api:packs/publish",
    policies: [allowPolicy],
    defaultEffect: "deny",
    context: { args: { amount: 500 } },
  });
  assert(ok.decision === true && ok.verdict === "allow" && ok.policyId === "p-cond-allow", "条件满足应 allow");
  const over = evaluate({
    principal,
    action: "create",
    resource: "api:packs/publish",
    policies: [allowPolicy],
    defaultEffect: "deny",
    context: { args: { amount: 1500 } },
  });
  assert(over.decision === false && over.verdict === "default-deny", "条件不满足应按默认档拒绝");
  const noCtx = evaluate({
    principal,
    action: "create",
    resource: "api:packs/publish",
    policies: [allowPolicy],
    defaultEffect: "deny",
  });
  assert(noCtx.decision === false && noCtx.verdict === "default-deny", "缺上下文时带条件的 allow 不得命中");

  // 非法条件：保存面（validatePolicy）拒收；运行期脏 deny 条件 fail-closed 命中
  const badCond = { field: "secret.key", op: "eq", value: 1 };
  const badCheck = validatePolicy({ ...allowPolicy, id: "p-bad", conditions: badCond });
  assert(badCheck.ok === false && badCheck.errors.some((e) => e.includes("conditions 非法")), "保存面应拒收非法条件");
  const dirtyDeny = {
    id: "p-dirty-deny",
    principal: { kind: "agent", id: AGENT },
    resource: "api:packs/publish",
    actions: ["create"],
    effect: "deny",
    mode: "enforce",
    conditions: { field: "args.amount", op: "bogus", value: 1 },
  };
  const dirtyRes = evaluate({
    principal,
    action: "create",
    resource: "api:packs/publish",
    policies: [allowPolicy, dirtyDeny],
    defaultEffect: "deny",
    context: { args: { amount: 100 } },
  });
  assert(dirtyRes.decision === false && dirtyRes.verdict === "deny" && /fail-closed/.test(dirtyRes.reason), "非法 deny 条件应按命中 fail-closed");
  assert(evaluateConditions(badCond, null).ok === false, "缺上下文求值应返回 ok:false");

  return withFacetStack(async ({ call, getHandlerHits }) => {
    // 1) 保存面直接 400 拒收非法条件，且不落库
    const bads = [
      badCond,
      { field: "args.amount", op: "regex", value: ".*" },
      { field: "args.amount", op: "lte", value: "1000" },
      { all: [] },
    ];
    for (let i = 0; i < bads.length; i += 1) {
      const r = await call("POST", "/api/rbac/policies", {
        body: {
          id: `bad-cond-${i}`,
          principal: { kind: "agent", id: AGENT },
          resource: "api:packs/publish",
          actions: ["create"],
          effect: "allow",
          mode: "enforce",
          conditions: bads[i],
        },
      });
      assert(r.status === 400, `非法条件 #${i} 应 400，实得 ${r.status} ${r.text.slice(0, 200)}`);
      assert(r.body.ok === false, `非法条件响应 ok 应为 false：${r.text.slice(0, 200)}`);
      assert(/conditions/.test(String(r.body.error ?? "")), `非法条件错误应点名 conditions：${r.text.slice(0, 200)}`);
    }
    const listed0 = await call("GET", "/api/rbac/policies");
    assert(listed0.status === 200 && listed0.body.count === 0, `非法策略不应落库：${listed0.text.slice(0, 200)}`);

    // 2) 创建合法条件 allow 策略
    const created = await call("POST", "/api/rbac/policies", { body: allowPolicy });
    assert(created.status === 201, `创建条件策略应 201，实得 ${created.status} ${created.text.slice(0, 200)}`);
    assert(created.body.policy?.conditions?.field === "args.amount", "读回策略缺 conditions");

    const agentHeaders = { "x-facet-agent-id": AGENT };
    const hitsBefore = getHandlerHits();

    // 3) 满足条件 → 200 allow 且到 handler
    const small = await call("POST", "/api/packs", { headers: agentHeaders, body: { amount: 300 } });
    assert(small.status === 200, `条件满足应 200，实得 ${small.status} ${small.text.slice(0, 200)}`);
    assert(small.body.reached === "packs-handler", "条件满足未到 handler");
    assert(small.headers.get("x-rbac-verdict") === "allow", `x-rbac-verdict=${small.headers.get("x-rbac-verdict")}`);
    assert(getHandlerHits() === hitsBefore + 1, "handler 命中次数不对");

    // 4) 不满足条件 → 403 default-deny 且不到 handler
    const big = await call("POST", "/api/packs", { headers: agentHeaders, body: { amount: 3000 } });
    assert(big.status === 403, `超条件应 403，实得 ${big.status} ${big.text.slice(0, 200)}`);
    assert(big.body.code === "RBAC_DENIED", `code=${big.body.code}`);
    assert(big.body.verdict === "default-deny", `verdict=${big.body.verdict}`);
    assert(big.body.policyId === null, `policyId=${big.body.policyId}`);
    assert(getHandlerHits() === hitsBefore + 1, "被拒请求仍摸到了 handler");

    // 5) 缺上下文（空 body / 无 args）→ 默认档拒绝；authorize 端点同结果且落决策
    const empty = await call("POST", "/api/packs", { headers: agentHeaders, body: {} });
    assert(empty.status === 403 && empty.body.verdict === "default-deny", `缺上下文应 403 default-deny，实得 ${empty.status} ${empty.text.slice(0, 200)}`);
    const authNoArgs = await call("POST", "/api/rbac/authorize", {
      headers: agentHeaders,
      body: { action: "create", resource: "api:packs/publish" },
    });
    assert(authNoArgs.status === 200 && authNoArgs.body.decision === false && authNoArgs.body.verdict === "default-deny", `authorize 缺上下文应拒：${authNoArgs.text.slice(0, 200)}`);
    const authOk = await call("POST", "/api/rbac/authorize", {
      headers: agentHeaders,
      body: { action: "create", resource: "api:packs/publish", args: { amount: 300 } },
    });
    assert(authOk.status === 200 && authOk.body.decision === true && authOk.body.verdict === "allow", `authorize 满足条件应 allow：${authOk.text.slice(0, 200)}`);

    // 6) 决策记录可按主体读到相反判定（channel=facet-api）
    const rows = await waitDecisions(call, `principal=${encodeURIComponent(AGENT)}`, 2);
    assert(rows.length >= 2, `决策记录应 >=2 条，实得 ${rows.length}`);
    assert(rows.some((r) => r.decision === true && r.verdict === "allow" && r.channel === "facet-api"), "应有 allow 决策记录");
    assert(rows.some((r) => r.decision === false && r.verdict === "default-deny"), "应有 default-deny 决策记录");

    return "条件策略保存 400 → 满足 200 allow → 超限/缺上下文 403 default-deny → 脏 deny fail-closed";
  });
}

// ── A2：MCP 共享卫星 host + 统一 adapter 的工具面与调用前强制 ────────────────
async function scenarioA2() {
  const { createMcpSatelliteHost } = await import("../server/mcp-satellite-host.js");
  const { createMcpRbacAdapter } = await import("../lib/rbac-mcp-adapter.js");

  const dir = fs.mkdtempSync(path.join(TMP, "a2-"));
  const logFile = path.join(dir, "calls.log");
  const sat = writeSatelliteScript(dir, "alpha", ["read_tool", "write_tool", "blocked_tool", "denied_tool"]);
  sat.env = { ...process.env, SAT_CALL_LOG: logFile };

  const policies = [
    {
      id: "alpha-read",
      principal: { kind: "agent", id: "m_1" },
      resource: "tool:alpha.read_tool",
      actions: ["call"],
      effect: "allow",
      mode: "enforce",
    },
    {
      id: "alpha-write-small",
      principal: { kind: "agent", id: "m_1" },
      resource: "tool:alpha.write_tool",
      actions: ["call"],
      effect: "allow",
      mode: "enforce",
      conditions: { field: "args.x", op: "lte", value: 10 },
    },
    {
      id: "alpha-denied-allow",
      principal: { kind: "agent", id: "m_1" },
      resource: "tool:alpha.denied_tool",
      actions: ["call"],
      effect: "allow",
      mode: "enforce",
    },
    {
      id: "alpha-denied-deny",
      principal: { kind: "agent", id: "m_1" },
      resource: "tool:alpha.denied_tool",
      actions: ["call"],
      effect: "deny",
      mode: "enforce",
    },
  ];
  const audit = [];
  const adapter = createMcpRbacAdapter({
    resolvePolicies: () => policies,
    defaultEffect: "deny",
    onDecision: (payload) => audit.push({ phase: payload.phase, record: payload.record }),
  });
  const host = createMcpSatelliteHost({
    satellites: [sat],
    port: 0,
    logger: SILENT_LOGGER,
    authToken: "host-tok",
    rbac: adapter,
  });

  const agentHeaders = { "x-fleet-fleet-id": "fleet_1", "x-fleet-member-id": "m_1" };
  let c = null;
  try {
    await host.start();
    const base = `http://127.0.0.1:${host.port}/alpha/mcp`;

    // 1) 身份头调用：list 只投影授权工具面（条件 allow 仍列出、无条件 deny 不列出、未授权不列出）
    c = await mcpConnect(base, "host-tok", agentHeaders);
    const listed = await c.listTools();
    assert(
      JSON.stringify(listed.tools.map((t) => t.name).sort()) === JSON.stringify(["read_tool", "write_tool"]),
      `list 投影应为 read_tool/write_tool，实得 ${JSON.stringify(listed.tools.map((t) => t.name))}`,
    );

    // 2) call 在转发前裁决：允许才到卫星
    const read = await c.callTool({ name: "read_tool", arguments: { x: 1 } });
    assert(read.content[0].text === "read_tool:1", `read_tool 结果不对：${JSON.stringify(read).slice(0, 200)}`);
    const small = await c.callTool({ name: "write_tool", arguments: { x: 10 } });
    assert(small.content[0].text === "write_tool:10", `write_tool 条件内结果不对：${JSON.stringify(small).slice(0, 200)}`);
    assert(readLines(logFile).join(",") === "read_tool,write_tool", `卫星调用记录不对：${JSON.stringify(readLines(logFile))}`);

    // 3) 超条件 / 未授权 / 无条件 deny：RBAC_DENIED 且不转发到卫星
    await nodeAssert.rejects(
      () => c.callTool({ name: "write_tool", arguments: { x: 11 } }),
      (err) => /RBAC_DENIED/.test(errText(err)),
      "超条件参数必须被拒",
    );
    await nodeAssert.rejects(
      () => c.callTool({ name: "blocked_tool", arguments: { x: 1 } }),
      (err) => /RBAC_DENIED/.test(errText(err)),
      "未授权工具必须被拒",
    );
    await nodeAssert.rejects(
      () => c.callTool({ name: "denied_tool", arguments: {} }),
      (err) => /RBAC_DENIED/.test(errText(err)),
      "无条件 deny 工具必须被拒",
    );
    assert(readLines(logFile).join(",") === "read_tool,write_tool", "被拒调用不应转发到卫星");
    await c.close();
    c = null;

    // 4) 无身份：list 空工具面、call RBAC_DENIED
    const anon = await mcpConnect(base, "host-tok");
    try {
      assert((await anon.listTools()).tools.length === 0, "无身份 list 应为空工具面");
      await nodeAssert.rejects(
        () => anon.callTool({ name: "read_tool", arguments: {} }),
        (err) => /RBAC_DENIED/.test(errText(err)),
        "无身份 call 必须 fail-closed",
      );
    } finally {
      await anon.close();
    }
    assert(readLines(logFile).join(",") === "read_tool,write_tool", "无身份调用不应转发到卫星");

    // 5) 每次判定落决策记录且 channel=mcp（list 与 call、allow 与 deny 都在）
    await new Promise((r) => setTimeout(r, 20));
    assert(audit.length >= 8, `应产生决策记录，实得 ${audit.length}`);
    assert(audit.every((a) => a.record.channel === "mcp"), "决策记录 channel 应全为 mcp");
    assert(audit.some((a) => a.phase === "list"), "应有 list 阶段判定记录");
    assert(audit.some((a) => a.phase === "call" && a.record.decision === true), "应有 call allow 记录");
    assert(audit.some((a) => a.phase === "call" && a.record.decision === false), "应有 call deny 记录");

    // 6) 策略读面异常：list 空、call RBAC_DENIED、不转发
    const failDir = fs.mkdtempSync(path.join(TMP, "a2-fail-"));
    const failLog = path.join(failDir, "calls.log");
    const sat2 = writeSatelliteScript(failDir, "alpha", ["read_tool", "write_tool", "blocked_tool", "denied_tool"]);
    sat2.env = { ...process.env, SAT_CALL_LOG: failLog };
    const failing = createMcpRbacAdapter({
      resolvePolicies: () => {
        throw new Error("policy store down");
      },
      defaultEffect: "deny",
    });
    const host2 = createMcpSatelliteHost({
      satellites: [sat2],
      port: 0,
      logger: SILENT_LOGGER,
      authToken: "host-tok",
      rbac: failing,
    });
    try {
      await host2.start();
      const c2 = await mcpConnect(`http://127.0.0.1:${host2.port}/alpha/mcp`, "host-tok", agentHeaders);
      try {
        assert((await c2.listTools()).tools.length === 0, "策略读面异常时 list 应为空工具面");
        await nodeAssert.rejects(
          () => c2.callTool({ name: "read_tool", arguments: {} }),
          (err) => /RBAC_DENIED/.test(errText(err)) && /策略读面失败/.test(errText(err)),
          "策略读面异常应 RBAC_DENIED + fail-closed",
        );
      } finally {
        await c2.close();
      }
      assert(readLines(failLog).length === 0, "策略异常时不应转发到卫星");
    } finally {
      await host2.stop();
    }

    return "list 只投影授权工具面（条件工具保留、硬 deny 隐藏）→ call 转发前强制 → 每次判定 channel=mcp";
  } finally {
    if (c) await c.close().catch(() => {});
    await host.stop();
  }
}

// ── A3：建队模板条件编译 + 团队 authorize + facet 条件策略创建/授权/撤销 ───────
async function scenarioA3() {
  const express = (await import("express")).default;
  const dbModule = await import("../db.js");
  const cron = await import("../cron.js");
  const chatHistory = await import("../chat-history.js");
  const engine = await import("../task-engine.js");
  const { createFleetDatabase, setFleetDatabase } = await import("../server/routes/fleets-db.js");
  const { createFleetRoutes } = await import("../server/routes/fleets.js");

  let server = null;
  let fleetDb = null;
  try {
    fs.writeFileSync(path.join(process.env.CRON_STORAGE_PATH, "jobs.json"), "[]");
    await dbModule.initDb();
    await chatHistory.initChatHistory();
    await engine.initTaskEngine({
      broadcast: () => {},
      runTurn: async () => ({ ok: true }),
      isBusy: () => false,
    });
    fleetDb = createFleetDatabase({ file: path.join(TMP, "a3-fleets.db") });
    setFleetDatabase(fleetDb);

    const manifest = {
      name: "条件 RBAC 队",
      agents: [{ id: "tpl-cond", name: "Conditional Publisher" }],
      mcpServers: [{ registryName: "erp", allowTools: ["erp.post_event"] }],
      fleet: {
        name: "条件 RBAC 队",
        members: [
          {
            ref: "publisher",
            title: "Publisher",
            target: { kind: "pack-preset", packId: "pack_rbac_cond", presetId: "tpl-cond" },
            rbac: [
              {
                action: "call",
                resource: "tool:erp.post_event",
                conditions: { field: "args.amount", op: "lte", value: 1000 },
              },
              { action: "update", resource: "api:packs/publish" },
            ],
          },
        ],
        rbac: {
          userPreferences: [
            {
              action: "call",
              resource: "tool:erp.*",
              conditions: { field: "args.amount", op: "lte", value: 1500 },
            },
            { action: "update", resource: "api:packs/*" },
          ],
          teamGrants: [
            {
              action: "call",
              resource: "tool:erp.post_event",
              conditions: { field: "env.tenant", op: "eq", value: "acme" },
            },
            { action: "update", resource: "api:packs/publish" },
          ],
        },
      },
    };
    dbModule.upsertInstalledPack({
      packId: "pack_rbac_cond",
      name: manifest.fleet.name,
      version: "1.0.0",
      manifest,
      report: { agents: [{ id: "tpl-cond", status: "installed" }], skills: [] },
    });

    const app = express();
    app.use(express.json());
    createFleetRoutes(app, {
      authEnabled: false,
      cellUserEmail: "owner@test",
      fleetTargetResolver: (m) => ({ alive: m?.targetId !== "ghost", label: m?.targetId ?? "?", clusterName: null }),
    });
    server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (method, p, body) => {
      const r = await fetch(base + p, {
        method,
        headers: body !== undefined ? { "content-type": "application/json" } : {},
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const text = await r.text();
      let json = {};
      try {
        json = text ? JSON.parse(text) : {};
      } catch {
        json = { raw: text.slice(0, 300) };
      }
      return { status: r.status, body: json, text };
    };

    // 1) 建队模板编译：四层交集保留 conditions 并落到成员 rbac
    const created = await call("POST", "/api/fleets/from-template", { packId: "pack_rbac_cond" });
    assert(created.status === 201 && created.body.ok === true, `from-template 应 201，实得 ${created.status} ${created.text.slice(0, 200)}`);
    const fleetId = created.body.fleet.id;
    const member = fleetDb.listMembers(fleetId)[0];
    assert(member?.rbac?.permissions?.length >= 2, `成员 rbac 未落地：${JSON.stringify(member?.rbac)}`);
    const toolPerm = member.rbac.permissions.find((p) => p.action === "call" && p.resource === "tool:erp.post_event");
    assert(toolPerm, `成员 rbac 缺工具权限：${JSON.stringify(member.rbac.permissions)}`);
    const condJson = JSON.stringify(toolPerm.conditions ?? null);
    assert(toolPerm.conditions && condJson.includes("args.amount") && condJson.includes("env.tenant"), `交集后条件丢失：${condJson}`);

    const authUrl = `/api/fleets/${fleetId}/members/${member.id}/rbac/authorize`;
    const authBody = (extra = {}) => ({ action: "call", resource: "tool:erp.post_event", ...extra });

    // 2) 团队 authorize 带 args/context：满足三层条件 200 allow
    const allow = await call("POST", authUrl, authBody({ args: { amount: 500 }, context: { env: { tenant: "acme" } } }));
    assert(allow.status === 200 && allow.body.ok === true && allow.body.allowed === true, `团队 authorize 满足应 200 allow：${allow.status} ${allow.text.slice(0, 200)}`);

    // 3) 超 role 条件 / 错租户 / 缺上下文 → 403 default-deny
    const over = await call("POST", authUrl, authBody({ args: { amount: 5000 }, context: { env: { tenant: "acme" } } }));
    assert(over.status === 403 && over.body.error === "RBAC_DENIED" && over.body.verdict === "default-deny", `超条件应 403 default-deny：${over.status} ${over.text.slice(0, 200)}`);
    const wrongTenant = await call("POST", authUrl, authBody({ args: { amount: 500 }, context: { env: { tenant: "other" } } }));
    assert(wrongTenant.status === 403 && wrongTenant.body.verdict === "default-deny", `错租户应 403 default-deny：${wrongTenant.status} ${wrongTenant.text.slice(0, 200)}`);
    const noContext = await call("POST", authUrl, authBody());
    assert(noContext.status === 403 && noContext.body.verdict === "default-deny", `缺上下文应 403 default-deny：${noContext.status} ${noContext.text.slice(0, 200)}`);

    // 4) 决策记录落库：allow 与 deny 相反判定都按成员可查
    const decs = await call("GET", `/api/fleets/${fleetId}/members/${member.id}/rbac/decisions?limit=50`);
    assert(decs.status === 200 && Array.isArray(decs.body.decisions) && decs.body.decisions.length >= 4, `团队决策记录不足：${decs.text.slice(0, 200)}`);
    assert(decs.body.decisions.some((r) => r.decision === true && r.verdict === "allow"), "团队决策缺 allow 记录");
    assert(decs.body.decisions.some((r) => r.decision === false && r.verdict === "default-deny"), "团队决策缺 deny 记录");

    // 5) 撤销工具权限 → 下一请求即拒
    const revoked = await call("DELETE", `/api/fleets/${fleetId}/members/${member.id}/rbac`, {
      action: "call",
      resource: "tool:erp.post_event",
    });
    assert(revoked.status === 200 && revoked.body.ok === true && revoked.body.removed >= 1, `撤销应 200：${revoked.status} ${revoked.text.slice(0, 200)}`);
    const afterRevoke = await call("POST", authUrl, authBody({ args: { amount: 500 }, context: { env: { tenant: "acme" } } }));
    assert(afterRevoke.status === 403 && afterRevoke.body.error === "RBAC_DENIED" && afterRevoke.body.verdict === "default-deny", `撤销后下一请求应拒：${afterRevoke.status} ${afterRevoke.text.slice(0, 200)}`);

    // 6) facet 条件策略创建/授权/撤销，与 platform 同尺（200 allow / 403 default-deny）
    const facetSummary = await withFacetStack(async ({ call: fcall, getHandlerHits }) => {
      const FAGENT = "agent-cond-a3";
      const pid = "pol-cond-a3";
      const createdF = await fcall("POST", "/api/rbac/policies", {
        body: {
          id: pid,
          principal: { kind: "agent", id: FAGENT },
          resource: "api:packs/publish",
          actions: ["create"],
          effect: "allow",
          mode: "enforce",
          conditions: { field: "args.amount", op: "lte", value: 1000 },
        },
      });
      assert(createdF.status === 201, `facet 条件策略创建应 201：${createdF.status} ${createdF.text.slice(0, 200)}`);
      const headers = { "x-facet-agent-id": FAGENT };
      const hits0 = getHandlerHits();
      const fAllow = await fcall("POST", "/api/packs", { headers, body: { amount: 500 } });
      assert(fAllow.status === 200 && fAllow.body.reached === "packs-handler", `facet 满足条件应 200 allow：${fAllow.status} ${fAllow.text.slice(0, 200)}`);
      const fDeny = await fcall("POST", "/api/packs", { headers, body: { amount: 5000 } });
      assert(fDeny.status === 403 && fDeny.body.code === "RBAC_DENIED" && fDeny.body.verdict === "default-deny", `facet 超条件应 403 default-deny：${fDeny.status} ${fDeny.text.slice(0, 200)}`);
      assert(getHandlerHits() === hits0 + 1, "facet 被拒请求不得摸到 handler");
      const fRevoked = await fcall("DELETE", `/api/rbac/policies/${pid}`);
      assert(fRevoked.status === 200, `facet 撤销应 200：${fRevoked.status} ${fRevoked.text.slice(0, 200)}`);
      const fAfter = await fcall("POST", "/api/packs", { headers, body: { amount: 500 } });
      assert(fAfter.status === 403 && fAfter.body.verdict === "default-deny", `facet 撤销后下一请求应拒：${fAfter.status} ${fAfter.text.slice(0, 200)}`);
      return "facet 条件策略创建 201 → 500 200 allow → 5000 403 default-deny → 撤销后 500 403";
    });

    return `platform 模板条件交集 → 200 allow / 403 default-deny → 撤销即拒；${facetSummary}`;
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve)).catch(() => {});
    try {
      cron.shutdown?.();
      await engine.idle?.();
    } catch {
      /* ignore */
    }
    try {
      fleetDb?.close?.();
    } catch {
      /* ignore */
    }
    await new Promise((r) => setTimeout(r, 30));
  }
}

// ── A4：Runner 共享 MCP host + 远端平台裁决（turn_token / 岗位头 / fail-closed） ─
async function scenarioA4() {
  const express = (await import("express")).default;
  const { createMcpSatelliteHost } = await import("../server/mcp-satellite-host.js");
  const { createRunnerFleetRbacAdapter } = await import("../agent-runner/fleet-bridge.js");
  const { authorizeRunnerToolCall } = await import("../lib/rbac-runner-bridge.js");
  const { createFleetDatabase } = await import("../server/routes/fleets-db.js");
  const { loadConfig } = await import("../agent-runner/config.js");

  const fleetDb = createFleetDatabase({ file: path.join(TMP, "a4-fleets.db") });
  fleetDb.createFleet({ id: "fleet_runner", name: "Runner 条件队", ownerEmail: "owner@test" });
  fleetDb.createMember({
    id: "m_runner",
    fleetId: "fleet_runner",
    title: "值班岗",
    targetKind: "pack-preset",
    targetId: "pack_runner",
    ref: "worker",
    rbac: {
      version: 1,
      permissions: [
        {
          action: "call",
          resource: "tool:erp.post_event",
          conditions: { field: "args.amount", op: "lte", value: 1000 },
        },
        { action: "call", resource: "tool:erp.escalate" },
      ],
    },
  });

  const turnByToken = (token) =>
    token === "tk_live" ? { turnId: "turn_1", fleetId: "fleet_runner", memberId: "m_runner" } : null;

  const rbacHits = [];
  const platform = express();
  platform.use(express.json());
  // 与 server.js /api/runner-fleet/rbac/authorize 同逻辑：runner bearer 门内 → authorizeRunnerToolCall
  // → 有成员坐标的裁决落 fleet_rbac_decisions（SQLite 临时库，真 append/list）。
  platform.post("/api/runner-fleet/rbac/authorize", (req, res) => {
    if (req.headers.authorization !== "Bearer runner-tok") {
      return res.status(401).json({ error: "runner only" });
    }
    rbacHits.push({ auth: req.headers.authorization, body: req.body });
    try {
      const out = authorizeRunnerToolCall({
        body: req.body ?? {},
        turnByToken,
        getMember: (id) => fleetDb.getMember(id),
        getFleet: (id) => fleetDb.getFleet(id),
      });
      if (out.status >= 400) return res.status(out.status).json({ error: out.error });
      if (out.record && out.member) {
        fleetDb.appendRbacDecision({ fleetId: out.member.fleetId, memberId: out.member.id, record: out.record });
      }
      return res.json({
        ok: true,
        allowed: out.allowed,
        verdict: out.verdict,
        reason: out.reason,
        policyId: out.policyId ?? null,
        projectionOnly: out.projectionOnly === true,
      });
    } catch {
      return res.status(500).json({ error: "runner rbac authorize failed" });
    }
  });
  const platformServer = platform.listen(0, "127.0.0.1");
  await new Promise((resolve) => platformServer.once("listening", resolve));
  const platformBase = `http://127.0.0.1:${platformServer.address().port}`;

  const dir = fs.mkdtempSync(path.join(TMP, "a4-"));
  const logFile = path.join(dir, "calls.log");
  const sat = writeSatelliteScript(dir, "erp", ["post_event", "escalate", "hidden_tool"]);
  sat.env = { ...process.env, SAT_CALL_LOG: logFile };

  const remoteAdapter = createRunnerFleetRbacAdapter({
    url: platformBase,
    token: "runner-tok",
    log: { warn() {} },
    timeoutMs: 2500,
  });
  const host = createMcpSatelliteHost({
    satellites: [sat],
    port: 0,
    logger: SILENT_LOGGER,
    authToken: "host-tok",
    rbac: remoteAdapter,
  });

  let cTurn = null;
  let cAcp = null;
  let cAnon = null;
  let hostRemoteFail = null;
  let hostRollback = null;
  try {
    await host.start();
    const base = `http://127.0.0.1:${host.port}/erp/mcp`;

    // 0) runner bearer 门：无 bearer 401（不产生裁决）
    const door = await fetch(`${platformBase}/api/runner-fleet/rbac/authorize`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ server: "erp", tool: "post_event", phase: "call", turnToken: "tk_live" }),
    });
    assert(door.status === 401, `无 runner bearer 应 401，实得 ${door.status}`);

    // 1) 无身份 tools/list：仅做工具面投影，不隐藏工具
    cAnon = await mcpConnect(base, "host-tok");
    const anonList = await cAnon.listTools();
    assert(
      JSON.stringify(anonList.tools.map((t) => t.name).sort()) === JSON.stringify(["escalate", "hidden_tool", "post_event"]),
      `无身份 list 应投影全部工具，实得 ${JSON.stringify(anonList.tools.map((t) => t.name))}`,
    );
    assert(rbacHits.length === 0, "无身份 list 不应打远端裁决");

    // 2) 无身份 tools/call：本地 fail-closed，不发远端、不转发卫星
    await nodeAssert.rejects(
      () => cAnon.callTool({ name: "post_event", arguments: { amount: 500 } }),
      (err) => /RBAC_DENIED/.test(errText(err)),
      "无身份 call 必须 fail-closed",
    );
    assert(rbacHits.length === 0, "无身份 call 不应发远端裁决");
    assert(readLines(logFile).length === 0, "无身份 call 不应转发到卫星");
    await cAnon.close();
    cAnon = null;

    // 3) turn_token 调用：条件满足 → 远端裁决 allow → 到卫星 → 落 fleet_rbac_decisions
    cTurn = await mcpConnect(base, "host-tok");
    const ok = await cTurn.callTool({ name: "post_event", arguments: { amount: 500, turn_token: "tk_live" } });
    assert(ok.content[0].text === "post_event:500", `turn_token 放行调用结果不对：${JSON.stringify(ok).slice(0, 200)}`);
    assert(rbacHits.length === 1, `应打一次远端裁决，实得 ${rbacHits.length}`);
    assert(rbacHits[0].auth === "Bearer runner-tok", `runner bearer 未带上：${rbacHits[0].auth}`);
    assert(rbacHits[0].body.turnToken === "tk_live" && rbacHits[0].body.server === "erp" && rbacHits[0].body.tool === "post_event", `远端裁决体不对：${JSON.stringify(rbacHits[0].body)}`);
    assert(rbacHits[0].body.args?.amount === 500, "远端裁决未带 args");
    assert(readLines(logFile).join(",") === "post_event", `卫星调用记录不对：${JSON.stringify(readLines(logFile))}`);

    // 4) 条件不满足 → RBAC_DENIED 且不转发卫星
    await nodeAssert.rejects(
      () => cTurn.callTool({ name: "post_event", arguments: { amount: 5000, turn_token: "tk_live" } }),
      (err) => /RBAC_DENIED/.test(errText(err)),
      "条件不满足应 RBAC_DENIED",
    );
    assert(readLines(logFile).join(",") === "post_event", "条件不满足不应转发到卫星");

    // 5) 未授权工具 → RBAC_DENIED 且不转发卫星
    await nodeAssert.rejects(
      () => cTurn.callTool({ name: "hidden_tool", arguments: { turn_token: "tk_live" } }),
      (err) => /RBAC_DENIED/.test(errText(err)),
      "未授权工具应 RBAC_DENIED",
    );
    assert(readLines(logFile).join(",") === "post_event", "未授权工具不应转发到卫星");
    await cTurn.close();
    cTurn = null;

    // 6) ACP 岗位头路径：list 只投影授权工具面（条件工具保留）；call 按岗位身份裁决
    cAcp = await mcpConnect(base, "host-tok", {
      "x-fleet-fleet-id": "fleet_runner",
      "x-fleet-member-id": "m_runner",
      "x-fleet-persona": "worker",
    });
    const acpList = await cAcp.listTools();
    assert(
      JSON.stringify(acpList.tools.map((t) => t.name).sort()) === JSON.stringify(["escalate", "post_event"]),
      `ACP 岗位头 list 应只投影授权工具面，实得 ${JSON.stringify(acpList.tools.map((t) => t.name))}`,
    );
    const hitsBeforeAcp = rbacHits.length;
    const acpCall = await cAcp.callTool({ name: "post_event", arguments: { amount: 500 } });
    assert(acpCall.content[0].text === "post_event:500", `ACP 岗位头调用结果不对：${JSON.stringify(acpCall).slice(0, 200)}`);
    const acpHit = rbacHits.slice(hitsBeforeAcp).find((h) => h.body?.phase === "call");
    assert(acpHit && acpHit.body.identity?.fleetId === "fleet_runner" && acpHit.body.identity?.memberId === "m_runner", `ACP 岗位头身份未送到平台：${JSON.stringify(acpHit?.body)}`);
    assert(readLines(logFile).join(",") === "post_event,post_event", "ACP 岗位头放行调用应到卫星");
    await cAcp.close();
    cAcp = null;

    // 7) 决策落 fleet_rbac_decisions：allow / deny 都在，channel=mcp-runner
    const rows = fleetDb.listRbacDecisions("fleet_runner", "m_runner", { limit: 100 });
    assert(rows.length >= 4, `fleet_rbac_decisions 应有 >=4 条，实得 ${rows.length}`);
    assert(rows.every((r) => r.channel === "mcp-runner"), `决策 channel 应全为 mcp-runner：${JSON.stringify(rows.map((r) => r.channel))}`);
    assert(rows.some((r) => r.decision === true && r.verdict === "allow" && r.resource === "tool:erp.post_event"), "缺 allow 决策行");
    assert(rows.some((r) => r.decision === false && r.verdict === "default-deny" && r.resource === "tool:erp.post_event"), "缺条件拒绝决策行");
    assert(rows.some((r) => r.decision === false && r.resource === "tool:erp.hidden_tool"), "缺未授权工具决策行");
    assert(rows.some((r) => r.policyId === "team-rbac:fleet_runner:m_runner:0"), `缺编译策略 policyId：${JSON.stringify(rows.map((r) => r.policyId))}`);

    // 8) 远端裁决异常：fail-closed，不转发卫星；list 无身份仍只投影
    const failDir = fs.mkdtempSync(path.join(TMP, "a4-fail-"));
    const failLog = path.join(failDir, "calls.log");
    const sat2 = writeSatelliteScript(failDir, "erp", ["post_event", "escalate", "hidden_tool"]);
    sat2.env = { ...process.env, SAT_CALL_LOG: failLog };
    const brokenAdapter = createRunnerFleetRbacAdapter({
      url: "http://127.0.0.1:1",
      token: "runner-tok",
      log: { warn() {} },
      timeoutMs: 600,
    });
    hostRemoteFail = createMcpSatelliteHost({
      satellites: [sat2],
      port: 0,
      logger: SILENT_LOGGER,
      authToken: "host-tok",
      rbac: brokenAdapter,
    });
    await hostRemoteFail.start();
    const cFail = await mcpConnect(`http://127.0.0.1:${hostRemoteFail.port}/erp/mcp`, "host-tok");
    try {
      const failList = await cFail.listTools();
      assert(failList.tools.length === 3, `远端异常时无身份 list 仍应投影工具面，实得 ${failList.tools.length}`);
      await nodeAssert.rejects(
        () => cFail.callTool({ name: "post_event", arguments: { amount: 500, turn_token: "tk_live" } }),
        (err) => /RBAC_DENIED/.test(errText(err)) && /fail-closed/.test(errText(err)),
        "远端裁决异常应 RBAC_DENIED + fail-closed",
      );
    } finally {
      await cFail.close();
    }
    assert(readLines(failLog).length === 0, "远端异常不应转发到卫星");

    // 9) RUNNER_FLEET_RBAC=0 可回滚：config 关掉 adapter，host 无 rbAC 钩子时无身份调用照旧
    const onCfg = loadConfig({ AGENT_RUNNER_FLEET_BRIDGE_URL: platformBase, AGENT_RUNNER_FLEET_BRIDGE_TOKEN: "runner-tok" });
    const offCfg = loadConfig({ AGENT_RUNNER_FLEET_BRIDGE_URL: platformBase, AGENT_RUNNER_FLEET_BRIDGE_TOKEN: "runner-tok", RUNNER_FLEET_RBAC: "0" });
    assert(onCfg.fleetBridgeRbac === true, "RUNNER_FLEET_RBAC 默认应开");
    assert(offCfg.fleetBridgeRbac === false, "RUNNER_FLEET_RBAC=0 应关闭 RBAC adapter");

    const rbDir = fs.mkdtempSync(path.join(TMP, "a4-rollback-"));
    const rbLog = path.join(rbDir, "calls.log");
    const sat3 = writeSatelliteScript(rbDir, "erp", ["post_event", "escalate", "hidden_tool"]);
    sat3.env = { ...process.env, SAT_CALL_LOG: rbLog };
    hostRollback = createMcpSatelliteHost({
      satellites: [sat3],
      port: 0,
      logger: SILENT_LOGGER,
      authToken: "host-tok",
      rbac: offCfg.fleetBridgeRbac ? remoteAdapter : null,
    });
    await hostRollback.start();
    const cRb = await mcpConnect(`http://127.0.0.1:${hostRollback.port}/erp/mcp`, "host-tok");
    try {
      const rbCall = await cRb.callTool({ name: "post_event", arguments: { amount: 500 } });
      assert(rbCall.content[0].text === "post_event:500", `回滚态调用应照旧放行：${JSON.stringify(rbCall).slice(0, 200)}`);
    } finally {
      await cRb.close();
    }
    assert(readLines(rbLog).join(",") === "post_event", "回滚态应转发到卫星");

    return "turn_token/ACP 岗位头远端裁决 → 落 fleet_rbac_decisions → 条件/未授权/无身份/远端异常 fail-closed 不转发 → 回滚开关";
  } finally {
    if (cTurn) await cTurn.close().catch(() => {});
    if (cAcp) await cAcp.close().catch(() => {});
    if (cAnon) await cAnon.close().catch(() => {});
    if (hostRemoteFail) await hostRemoteFail.stop().catch(() => {});
    if (hostRollback) await hostRollback.stop().catch(() => {});
    await host.stop().catch(() => {});
    await new Promise((resolve) => platformServer.close(resolve)).catch(() => {});
    try {
      fleetDb?.close?.();
    } catch {
      /* ignore */
    }
  }
}

const RUNNERS = { A1: scenarioA1, A2: scenarioA2, A3: scenarioA3, A4: scenarioA4 };

async function main() {
  const wanted = ALL ? SCENARIOS : [SCENARIO_ARG];
  let passed = 0;
  const failures = [];
  for (const id of wanted) {
    try {
      const summary = await RUNNERS[id]();
      console.log(`PASS ${STORY} ${id} — ${summary}`);
      passed += 1;
    } catch (err) {
      console.error(`FAIL ${STORY} ${id} — ${err?.message || err}`);
      failures.push(id);
    }
  }
  console.log(`RBAC_CONDITIONS_MCP ${failures.length ? "fail" : "pass"} (${passed}/${wanted.length})`);
  return failures.length ? 1 : 0;
}

let code = 1;
try {
  code = await main();
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}
process.exit(code);