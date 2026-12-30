#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario; needs local PostgreSQL (FACET_PG_URI)
// us-rbac-api-projection 故事场景判据（同一策略 → 人类后台视图 / Agent 能力视图 / MCP 工具）。
//
// 真跑：真 PostgreSQL（独立临时 schema，跑完 DROP）+ 真 Express loopback HTTP
// （createRbacStore + registerRbacRoutes，与线上同一套注册）。
//   A1  主体 S 在资源 R 上的动作集合 A → GET /api/rbac/views?view=agent 只返回 R×A
//       每条带 schema；未授权资源根本不出现（不是出现后再拒）；人类视图保留未授权位。
//   A2  同一份策略去掉一个动作（POST 覆盖同 id 策略）→ 下一次请求 Agent 视图即少掉该动作，
//       人类视图同步收窄；两份视图逐条一致，不出现互相解释不了的清单。
//   A3  由能力视图生成 MCP 工具（/api/rbac/mcp-tools）：name/inputSchema 来自资源动作定义
//       （RESOURCE_CATALOG），换 server 只改 x-mcp-server，不改对外能力形状。
//   A4  带 conditions 的 allow（args.amount <= 1000）不从能力视图消失，标 conditional=true
//       并原样带出 conditions；MCP 工具带 x-rbac-conditional / x-rbac-conditions；
//       无条件 deny 仍优先隐藏；非法条件保存面 400 拒收；#/rbac 可录入条件 JSON 并在
//       策略表与投影中显示条件标记（源码锚 + 既有浏览器脚本）。
//
// 用法：node scripts/test-rbac-api-projection.mjs --story us-rbac-api-projection --scenario A1|A2|A3|A4
//       node scripts/test-rbac-api-projection.mjs --all
// 退出码：0=pass｜1=fail（具名）｜2=用法/未知场景

import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const STORY = "us-rbac-api-projection";
const SCENARIOS = ["A1", "A2", "A3", "A4"];
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function argValue(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

const ALL = process.argv.includes("--all");
const STORY_ARG = argValue("--story");
const SCENARIO_ARG = argValue("--scenario");

if (!ALL) {
  if (STORY_ARG !== STORY || !SCENARIOS.includes(SCENARIO_ARG)) {
    console.error(`usage: node scripts/test-rbac-api-projection.mjs --story ${STORY} --scenario ${SCENARIOS.join("|")} | --all`);
    process.exit(2);
  }
} else if (STORY_ARG && STORY_ARG !== STORY) {
  console.error(`unknown story: ${STORY_ARG}`);
  process.exit(2);
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}
function assertEq(actual, expected, msg) {
  if (!Object.is(actual, expected)) throw new Error(`${msg}：期望 ${JSON.stringify(expected)}，实得 ${JSON.stringify(actual)}`);
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((k) => [k, canonical(value[k])]));
  }
  return value;
}
function assertDeep(actual, expected, label) {
  const a = JSON.stringify(canonical(actual));
  const b = JSON.stringify(canonical(expected));
  if (a !== b) throw new Error(`${label}：期望 ${b}，实得 ${a}`);
}

const express = (await import("express")).default;
const pg = (await import("pg")).default;
const { createRbacStore, registerRbacRoutes } = await import("../facet/rbac-routes.js");
const { RESOURCE_CATALOG } = await import("../lib/rbac-resource-catalog.js");

const PRINCIPAL = { kind: "agent", id: "proj-bot", teamId: "legal", roleId: "clerk" };
const PRINCIPAL_QS = "principal=agent:proj-bot&teamId=legal&roleId=clerk";
const TEAM = { kind: "team", id: "legal" };
const LEDGER = "tool:fd-erp-ledger-mcp";
const POST_EVENT = `${LEDGER}.post_event`;
const QUERY_BALANCE = `${LEDGER}.query_balance`;
const MYPACKS = "api:/api/mypacks";

async function withRbacStack(fn) {
  const pgUrl = process.env.FACET_PG_URI || process.env.RBAC_API_PROJECTION_PG_URI || "";
  if (!pgUrl) throw new Error("未配置 FACET_PG_URI：A1-A4 需要真 PostgreSQL（临时 schema）");

  const schema = `rbac_api_projection_${process.pid}_${randomUUID().slice(0, 8)}`;
  const client = new pg.Client({ connectionString: pgUrl });
  await client.connect();
  await client.query(`CREATE SCHEMA ${schema}`);
  await client.query(`SET search_path TO ${schema}`);

  const store = createRbacStore({ query: (sql, params) => client.query(sql, params), defaultEffect: "deny" });
  const human = { email: "owner@local" };
  const app = express();
  app.use(express.json());
  registerRbacRoutes(app, { resolveUser: () => human, store });

  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, { headers = {}, body } = {}) => {
    const h = { ...headers };
    if (body !== undefined) h["content-type"] = "application/json";
    const r = await fetch(base + p, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
    const text = await r.text();
    let json = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = { raw: text.slice(0, 300) };
    }
    return { status: r.status, body: json, text };
  };

  try {
    return await fn({ call, store, client, schema });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => {});
    await client.end().catch(() => {});
  }
}

async function putPolicy(call, policy) {
  const res = await call("POST", "/api/rbac/policies", { body: policy });
  assert(res.status === 201, `策略写入失败 ${policy.id} status=${res.status} ${res.text.slice(0, 200)}`);
  return res.body.policy;
}

const teamTools = (over = {}) => ({
  id: "proj-team-tools",
  principal: TEAM,
  resource: `${LEDGER}.*`,
  actions: ["call"],
  effect: "allow",
  mode: "enforce",
  ...over,
});
const teamMypacks = (over = {}) => ({
  id: "proj-team-mypacks",
  principal: TEAM,
  resource: MYPACKS,
  actions: ["read", "create"],
  effect: "allow",
  mode: "enforce",
  ...over,
});

async function getViews(call, query = "") {
  const res = await call("GET", `/api/rbac/views?${PRINCIPAL_QS}${query ? `&${query}` : ""}`);
  assert(res.status === 200 && res.body.ok === true, `GET /api/rbac/views 失败 status=${res.status} ${res.text.slice(0, 200)}`);
  return res.body;
}

async function getMcpTools(call, server = "facet") {
  const res = await call("GET", `/api/rbac/mcp-tools?${PRINCIPAL_QS}&server=${encodeURIComponent(server)}`);
  assert(res.status === 200 && res.body.ok === true, `GET /api/rbac/mcp-tools 失败 status=${res.status} ${res.text.slice(0, 200)}`);
  return res.body.tools;
}

function humanAllowedMap(humanView) {
  const map = new Map();
  for (const r of humanView.resources ?? []) {
    const allowed = (r.actions ?? []).filter((a) => a.allowed === true).map((a) => a.action).sort();
    if (allowed.length > 0) map.set(r.resource, allowed);
  }
  return map;
}

function agentActionMap(agentView) {
  const map = new Map();
  for (const r of agentView.resources ?? []) {
    map.set(r.resource, (r.actions ?? []).map((a) => a.action).sort());
  }
  return map;
}

function sortedEntries(map) {
  return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
}

function catalogActionSchema(resource, action) {
  const entry = RESOURCE_CATALOG.find((e) => e.resource === resource);
  return entry?.actions?.[action]?.schema ?? null;
}

// ── A1：Agent 视图只返回 R × A 且每条带 schema；未授权资源不出现 ─────────────
async function scenarioA1() {
  return withRbacStack(async ({ call }) => {
    await putPolicy(call, teamTools());
    await putPolicy(call, teamMypacks());

    const views = await getViews(call);
    assert(views.ok === true && views.human && views.agent, "views 响应应同时含 human 与 agent 两份视图");
    assertEq(views.agent.principal.kind, "agent", "agent 视图 principal.kind");
    assertEq(views.agent.principal.id, PRINCIPAL.id, "agent 视图 principal.id");
    assertEq(views.agent.principal.teamId, PRINCIPAL.teamId, "agent 视图 principal.teamId");
    assertEq(views.agent.principal.roleId, PRINCIPAL.roleId, "agent 视图 principal.roleId");

    const agentView = await getViews(call, "view=agent");
    assert(agentView.view.view === "agent", `view=agent 应返回 view=agent，实得 ${agentView.view.view}`);
    const agentResources = agentView.view.resources.map((r) => r.resource).sort();
    assertDeep(
      agentResources,
      [MYPACKS, QUERY_BALANCE, POST_EVENT].sort(),
      "Agent 视图资源集合（只应等于 R × A）",
    );

    // 每个动作都带 schema（来自资源动作定义，对象形状）。
    for (const res of agentView.view.resources) {
      assert(Array.isArray(res.actions) && res.actions.length > 0, `${res.resource} 应有至少一个动作`);
      for (const act of res.actions) {
        assert(act.schema && typeof act.schema === "object" && act.schema.type === "object", `${res.resource}#${act.action} 必须带 schema`);
      }
    }

    // 未授权资源 / 动作根本不出现（不是先出现再靠调用时拒绝）。
    const mypacks = agentView.view.resources.find((r) => r.resource === MYPACKS);
    assertDeep(mypacks.actions.map((a) => a.action).sort(), ["create", "read"], "mypacks Agent 动作集合");
    for (const forbidden of ["api:/api/rbac/policies", "fs:/srv/data/*", "api:erp-ledger/query_balance", "api:erp-ledger/post_journal"]) {
      assert(!agentResources.includes(forbidden), `未授权资源不得出现在 Agent 视图：${forbidden}`);
    }

    // 人类视图：资源目录全列出，未授权位可见但 allowed=false；已授权位同步为 true。
    const humanView = await getViews(call, "view=human");
    assert(humanView.view.view === "human", `view=human 应返回 view=human，实得 ${humanView.view.view}`);
    assertDeep(
      humanView.view.resources.map((r) => r.resource).sort(),
      RESOURCE_CATALOG.map((e) => e.resource).sort(),
      "人类视图应列出完整资源目录",
    );
    const mypacksHuman = humanView.view.resources.find((r) => r.resource === MYPACKS);
    assertDeep(mypacksHuman.allowedActions.sort(), ["create", "read"], "mypacks 人类视图 allowedActions");
    assertEq(mypacksHuman.actions.find((a) => a.action === "delete").allowed, false, "未授权动作 allowed=false");
    const rbacHuman = humanView.view.resources.find((r) => r.resource === "api:/api/rbac/policies");
    assertDeep(rbacHuman.allowedActions, [], "未授权资源人类视图 allowedActions 为空");

    // 同一颗裁决点的运行时口径：未授权调用被拒（default-deny），已授权放行。
    const allowAuthorize = await call("POST", "/api/rbac/authorize", {
      body: { principal: PRINCIPAL, action: "call", resource: POST_EVENT },
    });
    assert(allowAuthorize.status === 200 && allowAuthorize.body.decision === true, `已授权动作 authorize 应放行：${allowAuthorize.text.slice(0, 200)}`);
    const denyAuthorize = await call("POST", "/api/rbac/authorize", {
      body: { principal: PRINCIPAL, action: "delete", resource: MYPACKS },
    });
    assert(denyAuthorize.status === 200 && denyAuthorize.body.decision === false && denyAuthorize.body.verdict === "default-deny", `未授权动作 authorize 应 default-deny：${denyAuthorize.text.slice(0, 200)}`);

    return `Agent 视图=${agentResources.join(",")}（每条带 schema）；未授权资源缺席；人类视图全目录标 allowed`;
  });
}

// ── A2：去掉一个动作 → Agent 视图下一请求即收窄，人类视图同步 ────────────────
async function scenarioA2() {
  return withRbacStack(async ({ call }) => {
    await putPolicy(call, teamTools());
    await putPolicy(call, teamMypacks());

    // 基线：mypacks 有 read+create，ledger 两个工具都有。
    const before = await getViews(call);
    const beforeHuman = humanAllowedMap(before.human);
    const beforeAgent = agentActionMap(before.agent);
    assertDeep(sortedEntries(beforeAgent), sortedEntries(beforeHuman), "A2 基线两份视图必须一致");
    assertDeep(beforeAgent.get(MYPACKS), ["create", "read"], "基线 mypacks 动作");

    // 从动作集合 A 里去掉 create（同一 id 覆盖保存，立即生效）。
    await putPolicy(call, teamMypacks({ actions: ["read"] }));
    const afterViews = await getViews(call);
    const afterAgent = agentActionMap(afterViews.agent);
    const afterHuman = humanAllowedMap(afterViews.human);
    assertDeep(afterAgent.get(MYPACKS), ["read"], "去掉 create 后 Agent 视图下一次请求即少掉该动作");
    assertDeep(afterHuman.get(MYPACKS), ["read"], "人类视图同步收窄");
    const mypacksHuman = afterViews.human.resources.find((r) => r.resource === MYPACKS);
    assertEq(mypacksHuman.actions.find((a) => a.action === "create").allowed, false, "人类视图 create 标 allowed=false");
    assertDeep(sortedEntries(afterAgent), sortedEntries(afterHuman), "收窄后两份视图仍逐条一致");

    // 再收窄工具面：团队资源从通配收成只剩 query_balance → post_event 从双视图与 MCP 清单一起消失。
    await putPolicy(call, teamTools({ resource: QUERY_BALANCE }));
    const narrowed = await getViews(call);
    const narrowedAgent = agentActionMap(narrowed.agent);
    const narrowedHuman = humanAllowedMap(narrowed.human);
    assertEq(narrowedAgent.has(POST_EVENT), false, "收窄后 post_event 不得再出现在 Agent 视图");
    assertEq(narrowedHuman.has(POST_EVENT), false, "收窄后 post_event 不得再出现在人类 allowed 面");
    assertDeep(narrowedAgent.get(QUERY_BALANCE), ["call"], "query_balance 仍放行");
    assertDeep(sortedEntries(narrowedAgent), sortedEntries(narrowedHuman), "再次收窄后两份视图仍逐条一致");

    const tools = await getMcpTools(call, "facet");
    assertDeep(
      tools.map((t) => t["x-rbac-resource"]).sort(),
      [QUERY_BALANCE],
      "MCP 工具清单与能力视图同步（post_event 随策略收窄消失）",
    );

    return `去掉 create → Agent/人类视图同收窄为 read；收窄工具面 → post_event 从双视图与 MCP 工具清单一起消失`;
  });
}

// ── A3：MCP 工具 schema 来自资源动作定义，换 server 不改能力形状 ─────────────
async function scenarioA3() {
  return withRbacStack(async ({ call }) => {
    await putPolicy(call, teamTools());
    await putPolicy(call, teamMypacks());

    const toolsAlpha = await getMcpTools(call, "alpha-mcp");
    const toolsBeta = await getMcpTools(call, "beta-mcp");
    assert(toolsAlpha.length > 0, "应投影出至少一个 MCP 工具");
    assertDeep(
      toolsAlpha.map((t) => t.name).sort(),
      ["erp_post_event", "erp_query_balance"],
      "MCP 工具 name 来自资源动作定义（toolName）",
    );
    assertDeep(
      toolsAlpha.map(({ "x-mcp-server": _s, ...rest }) => rest),
      toolsBeta.map(({ "x-mcp-server": _s, ...rest }) => rest),
      "换 server 后 name/description/inputSchema/x-rbac-* 完全一致（能力形状不变）",
    );
    assert(
      toolsAlpha.every((t) => t["x-mcp-server"] === "alpha-mcp") && toolsBeta.every((t) => t["x-mcp-server"] === "beta-mcp"),
      "仅 x-mcp-server 来源标签随 server 变化",
    );

    // 每个工具的入参 schema 逐字等于 RESOURCE_CATALOG 里资源动作定义的那一份。
    for (const tool of toolsAlpha) {
      const resource = tool["x-rbac-resource"];
      const action = tool["x-rbac-action"];
      const fromCatalog = catalogActionSchema(resource, action);
      assert(fromCatalog && typeof fromCatalog === "object", `目录里找不到 ${resource}#${action} 的动作定义`);
      assertDeep(tool.inputSchema, fromCatalog, `${tool.name} 的 inputSchema 必须来自资源动作定义`);
    }

    // MCP 工具清单必须由能力视图派生：与 Agent 视图里的 kind=tool 资源 × 动作逐条对齐。
    const agentView = await getViews(call, "view=agent");
    const expected = [];
    for (const res of agentView.view.resources) {
      if (res.kind !== "tool" && !res.toolName) continue;
      for (const act of res.actions) {
        if (act.schema) expected.push(`${res.resource}#${act.action}`);
      }
    }
    const got = toolsAlpha.map((t) => `${t["x-rbac-resource"]}#${t["x-rbac-action"]}`).sort();
    assertDeep(got, expected.sort(), "MCP 工具清单 = 由能力视图派生的工具资源动作集");
    // api 族的 mypacks 在能力视图里存在，但不是 MCP 工具。
    assert(toolsAlpha.every((t) => !String(t["x-rbac-resource"]).startsWith("api:")), "api 资源不进 MCP 工具面");

    return `2 个 MCP 工具 schema 均等于资源动作定义；alpha/beta 换 server 仅 x-mcp-server 变；工具集由能力视图派生`;
  });
}

// ── A4：条件 allow 投影 + MCP 条件元数据 + 无条件 deny 优先 + 保存面 + #/rbac ──
async function scenarioA4() {
  return withRbacStack(async ({ call }) => {
    const cond = { field: "args.amount", op: "lte", value: 1000 };
    await putPolicy(call, teamMypacks());
    const savedCond = await putPolicy(call, {
      id: "proj-cond-post",
      principal: TEAM,
      resource: POST_EVENT,
      actions: ["call"],
      effect: "allow",
      mode: "enforce",
      conditions: cond,
    });
    assertDeep(savedCond.conditions, cond, "条件策略落库原样保留 conditions");

    // 非法条件保存面 400 拒收，不落库。
    const bad = await call("POST", "/api/rbac/policies", {
      body: {
        id: "proj-bad-cond",
        principal: TEAM,
        resource: POST_EVENT,
        actions: ["call"],
        effect: "allow",
        mode: "enforce",
        conditions: { field: "args.amount", op: "regex", value: ".*" },
      },
    });
    assert(bad.status === 400 && bad.body.ok === false, `非法条件应 400 拒收：${bad.status} ${bad.text.slice(0, 200)}`);
    assert(/conditions 非法/.test(bad.body.error ?? ""), `400 错误应点名 conditions 非法：${bad.body.error}`);
    const listed = await call("GET", "/api/rbac/policies?includeRevoked=1");
    assert(
      !(listed.body.policies ?? []).some((p) => p.id === "proj-bad-cond"),
      "非法条件策略不得落库",
    );

    // 条件 allow 不从能力视图消失：标 conditional=true 并原样带出 conditions。
    const views = await getViews(call);
    const postAgent = views.agent.resources.find((r) => r.resource === POST_EVENT);
    assert(Boolean(postAgent), "条件 allow 不能从 Agent 能力视图消失");
    assertEq(postAgent.actions[0].verdict, "conditional-allow", "条件 allow verdict");
    assertEq(postAgent.actions[0].conditional, true, "Agent 视图 conditional=true");
    assertDeep(postAgent.actions[0].conditions, [cond], "Agent 视图原样带出 conditions");
    assertDeep(postAgent.conditionalActions, ["call"], "Agent 视图 conditionalActions");
    assert(postAgent.actions[0].schema && typeof postAgent.actions[0].schema === "object", "条件动作也带 schema");

    const postHuman = views.human.resources.find((r) => r.resource === POST_EVENT);
    assertEq(postHuman.actions[0].allowed, true, "人类视图条件 allow allowed=true");
    assertEq(postHuman.actions[0].conditional, true, "人类视图条件 allow conditional=true");
    assertDeep(postHuman.actions[0].conditions, [cond], "人类视图原样带出 conditions");

    // MCP 工具带 x-rbac-conditional / x-rbac-conditions。
    let tools = await getMcpTools(call, "erp");
    const postTool = tools.find((t) => t["x-rbac-resource"] === POST_EVENT);
    assert(Boolean(postTool), "MCP 工具清单应包含条件工具（调用时按参数裁决）");
    assertEq(postTool["x-rbac-conditional"], true, "MCP x-rbac-conditional=true");
    assertDeep(postTool["x-rbac-conditions"], [cond], "MCP x-rbac-conditions 原样带出");
    assert(/带条件约束/.test(postTool.description ?? ""), "MCP 工具描述标明带条件约束");
    assertDeep(postTool.inputSchema, catalogActionSchema(POST_EVENT, "call"), "条件工具 inputSchema 仍来自资源动作定义");

    // 条件真实可判：满足条件放行，超限拒绝（证明投影里的 conditional 不是装饰）。
    const small = await call("POST", "/api/rbac/authorize", {
      body: { principal: PRINCIPAL, action: "call", resource: POST_EVENT, args: { account: "a1", amount: 500 } },
    });
    assert(small.status === 200 && small.body.decision === true, `条件内调用应放行：${small.text.slice(0, 200)}`);
    const large = await call("POST", "/api/rbac/authorize", {
      body: { principal: PRINCIPAL, action: "call", resource: POST_EVENT, args: { account: "a1", amount: 1001 } },
    });
    assert(large.status === 200 && large.body.decision === false, `超条件调用应拒绝：${large.text.slice(0, 200)}`);

    // 无条件 deny 仍优先隐藏（即使同一资源有 allow 覆盖）：加 query_balance 的 allow + 无条件 deny。
    await putPolicy(call, teamTools({ resource: QUERY_BALANCE }));
    await putPolicy(call, {
      id: "proj-deny-balance",
      principal: PRINCIPAL,
      resource: QUERY_BALANCE,
      actions: ["call"],
      effect: "deny",
      mode: "enforce",
    });
    const viewsAfter = await getViews(call);
    assert(
      !viewsAfter.agent.resources.some((r) => r.resource === QUERY_BALANCE),
      "无条件 deny 必须优先隐藏 query_balance（Agent 视图）",
    );
    assert(
      viewsAfter.agent.resources.some((r) => r.resource === POST_EVENT),
      "条件 allow 的 post_event 仍保留在 Agent 视图",
    );
    const balanceHuman = viewsAfter.human.resources.find((r) => r.resource === QUERY_BALANCE);
    assertEq(balanceHuman.actions.find((a) => a.action === "call").allowed, false, "无条件 deny 在人类视图 allowed=false");
    tools = await getMcpTools(call, "erp");
    assert(!tools.some((t) => t["x-rbac-resource"] === QUERY_BALANCE), "无条件 deny 必须从 MCP 工具清单隐藏 query_balance");
    const postToolAfter = tools.find((t) => t["x-rbac-resource"] === POST_EVENT);
    assert(postToolAfter && postToolAfter["x-rbac-conditional"] === true, "MCP 条件工具在 deny 相邻策略下仍带条件元数据");

    // #/rbac 可见面：可录入条件 JSON，策略表与投影都显示条件标记（源码锚 + 浏览器验收脚本在位）。
    const ui = readFileSync(path.join(ROOT, "facet", "web", "src", "RbacView.tsx"), "utf8");
    assert(ui.includes("条件（JSON，可选）"), "#/rbac 应提供条件 JSON 录入框");
    assert(ui.includes("JSON.parse(form.conditions)"), "#/rbac 保存前应解析条件 JSON");
    assert(ui.includes("conditions !== undefined ? { conditions }"), "#/rbac 保存请求应携带 conditions");
    assert(ui.includes("条件：{JSON.stringify(p.conditions)}"), "#/rbac 策略表应显示条件标记与 JSON 内容");
    assert(ui.includes("· 条件"), "#/rbac 投影面板应给条件动作打条件标记");
    assert(ui.includes("/api/rbac/views?") && ui.includes("/api/rbac/mcp-tools?"), "#/rbac 投影请求双视图与 MCP 工具清单");
    const browserCheck = readFileSync(path.join(ROOT, "scripts", "browser-check-rbac-conditions.mjs"), "utf8");
    assert(browserCheck.includes("BROWSER_CONDITIONS_OK"), "既有真浏览器条件验收脚本应在位");

    return `条件 allow 双视图/工具均带条件且不消失；无条件 deny 优先隐藏；非法条件 400；#/rbac 条件录入与标记源码锚齐全`;
  });
}

const failures = [];
const selected = ALL ? SCENARIOS : [SCENARIO_ARG];
for (const scenario of selected) {
  try {
    const run = { A1: scenarioA1, A2: scenarioA2, A3: scenarioA3, A4: scenarioA4 }[scenario];
    const detail = await run();
    console.log(`PASS ${STORY} ${scenario} — ${detail}`);
  } catch (e) {
    failures.push({ scenario, message: e?.message ?? String(e) });
    console.error(`FAIL ${STORY} ${scenario} — ${e?.message ?? e}`);
  }
}
if (failures.length) {
  console.error(`RBAC_API_PROJECTION failed (${failures.length}/${selected.length}): ${failures.map((f) => `${f.scenario}`).join(",")}`);
  process.exit(1);
}
console.log("RBAC_API_PROJECTION pass");