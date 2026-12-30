#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario; needs local PostgreSQL (FACET_PG_URI or TIDE_PG_*)
// us-rbac-single-decision-point 故事场景判据（product-blueprints/agent-rbac.yaml A1/A2）。
//
// 真跑：真 PostgreSQL（独立临时 schema，跑完 DROP）+ 真 Express loopback + 真 ACP 子进程/真文件读写。
// 不 mock 裁决点：工具走 createMcpRbacAdapter → evaluateToolCall → evaluate；目录走
// createAcpChatRbac → evaluateDirAccess → evaluate + facet/acp-chat.js #fsGate 真写盘；
// 业务动作走 createFacetAuthzClient → POST /api/rbac/authorize → evaluate。所有决策都用
// decisionRecord() 落进同一张 rbac_decisions，读面从 GET /api/rbac/decisions 同一响应校验。
//
//   A1  岗位 legal:clerk 声明可调工具 T（legal-mcp.search）、可改目录 D（rw）：
//       该岗位调 T 放行、真写 D 落盘；另一岗位（other:viewer，未声明）调 T 被拒；
//       工具/目录/业务动作三类判定出现在同一决策记录面，schema 完全一致
//       （principal/action/resource/verdict/reason 齐全）。
//   A2  从岗位声明中删除工具 T（DELETE 岗位工具策略，保留岗位目录声明）：同一岗位再调 T
//       被拒（岗位声明收窄）；目录 D 仍可真实写入（目录面行为不变）——翻转一处声明只影响
//       被声明的那一类；两条判定同 schema 落同一记录面。
//
// 用法：node scripts/test-rbac-single-decision-point.mjs --story us-rbac-single-decision-point --scenario A1|A2
//       node scripts/test-rbac-single-decision-point.mjs --all
// 退出码：0=pass｜1=fail（具名）｜2=用法/未知场景

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import pg from "pg";
import { createRbacStore, registerRbacRoutes } from "../facet/rbac-routes.js";
import { AcpChatSession } from "../facet/acp-chat.js";
import { createAcpChatRbac } from "../lib/rbac-acp-gate.js";
import { createFacetAuthzClient } from "../lib/rbac-business-api.js";
import { decisionRecord } from "../lib/rbac-decision.js";
import { dirPolicy, fsResource } from "../lib/rbac-directory.js";
import { createMcpRbacAdapter } from "../lib/rbac-mcp-adapter.js";

const STORY = "us-rbac-single-decision-point";
const SCENARIOS = ["A1", "A2"];
const TOOL = "legal-mcp.search";
const CLAUDE_HARNESS = "claude-code";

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
      `usage: node scripts/test-rbac-single-decision-point.mjs --story ${STORY} --scenario ${SCENARIOS.join("|")} | --all`,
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

const SILENT = { info() {}, warn() {}, error() {} };

const FAKE_AGENT_SOURCE = String.raw`
import { createInterface } from "node:readline";
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");
let pending = null;
let reqSeq = 900;
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === "initialize") return send({ jsonrpc:"2.0", id: msg.id, result:{ protocolVersion:1, agentInfo:{name:"fake-acp", version:"1.0.0"}, agentCapabilities:{} } });
  if (msg.method === "session/new") return send({ jsonrpc:"2.0", id: msg.id, result:{ sessionId:"fake-session" } });
  if (msg.method === "session/cancel") { if (pending) { send({jsonrpc:"2.0", id: pending.id, result:{stopReason:"cancelled"}}); pending=null; } return; }
  if (msg.method === "session/prompt") {
    const text = msg.params?.prompt?.[0]?.text ?? "";
    const sessionId = msg.params?.sessionId;
    const chunk = (piece) => send({ jsonrpc:"2.0", method:"session/update", params:{ sessionId, update:{ sessionUpdate:"agent_message_chunk", content:{type:"text", text: piece} } } });
    if (text.startsWith("READ ")) {
      const target = text.slice(5);
      const holder = { id: msg.id, sessionId, after: (r) => { chunk(r.error ? ("err:" + r.error.message) : ("read:" + r.result.content)); send({jsonrpc:"2.0", id: holder.id, result:{stopReason:"end_turn"}}); pending = null; } };
      pending = holder;
      send({jsonrpc:"2.0", id: ++reqSeq, method:"fs/read_text_file", params:{ path: target }});
      holder.reqId = reqSeq;
      return;
    }
    if (text.startsWith("WRITE ")) {
      const rest = text.slice(6); const i = rest.indexOf("::");
      const target = i < 0 ? rest : rest.slice(0, i); const content = i < 0 ? "" : rest.slice(i + 2);
      const holder = { id: msg.id, sessionId, after: (r) => { chunk(r.error ? ("err:" + r.error.message) : "write:ok"); send({jsonrpc:"2.0", id: holder.id, result:{stopReason:"end_turn"}}); pending = null; } };
      pending = holder;
      send({jsonrpc:"2.0", id: ++reqSeq, method:"fs/write_text_file", params:{ path: target, content }});
      holder.reqId = reqSeq;
      return;
    }
    chunk("echo:" + text);
    return send({ jsonrpc:"2.0", id: msg.id, result:{ stopReason:"end_turn" } });
  }
  if (pending && msg.id === pending.reqId) pending.after(msg);
});
`;

/** 解析真 PG 连接（与 facet/index.js 的 PG 车道同口径：FACET_PG_URI → TIDE_PG_* 离散变量）。 */
function resolvePgUrl() {
  const env = process.env;
  if (env.FACET_PG_URI) return env.FACET_PG_URI;
  if (env.FACET_PG_URL) return env.FACET_PG_URL;
  if (env.PLATFORM_PG_URI) return env.PLATFORM_PG_URI;
  const host = env.TIDE_PG_HOST || env.FACET_PG_HOST || env.PG_HOST;
  const database = env.TIDE_PG_DATABASE || env.FACET_PG_DATABASE || env.PG_DATABASE;
  if (!host || !database) return null;
  const port = env.TIDE_PG_PORT || env.FACET_PG_PORT || env.PG_PORT || "5432";
  const user = env.TIDE_PG_USER || env.FACET_PG_USER || env.PG_USER || "";
  const pass = env.TIDE_PG_PASSWORD || env.FACET_PG_PASSWORD || env.PG_PASSWORD || "";
  const auth = user ? `${encodeURIComponent(user)}${pass ? `:${encodeURIComponent(pass)}` : ""}@` : "";
  return `postgresql://${auth}${host}:${port}/${database}`;
}

/** 真 PG + 真 Express 的 facet RBAC 栈（同生产 registerRbacRoutes + createRbacStore；临时 schema）。 */
async function withRbacStack(fn) {
  const pgUrl = resolvePgUrl();
  if (!pgUrl) throw new Error("未配置 FACET_PG_URI / TIDE_PG_*：A1/A2 需要真 PostgreSQL（临时 schema）");
  process.env.RBAC_IDENTITY_REQUIRE = "0";

  const schema = `rbac_sdp_${process.pid}_${randomUUID().slice(0, 8)}`;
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
    return await fn({ base, call, store });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => {});
    await client.end().catch(() => {});
  }
}

/** 每个场景独立的真工作区：目录 D + 假 ACP agent（真子进程）。 */
async function withWorkspace(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rbac-sdp-root-"));
  const workspace = fs.realpathSync(root);
  const dirD = path.join(workspace, "d");
  fs.mkdirSync(dirD, { recursive: true });
  const agent = path.join(root, "fake-acp-agent.mjs");
  fs.writeFileSync(agent, FAKE_AGENT_SOURCE);
  try {
    return await fn({ root, workspace, dirD, agent });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const team = { kind: "team", id: "legal" };
const role = { kind: "role", id: "legal:clerk" };
const clerk = { kind: "agent", id: "clerk-bot", teamId: "legal", roleId: "clerk" };
const outsider = { kind: "agent", id: "other-bot", teamId: "other", roleId: "viewer" };

async function seedStoryPolicies(call, dirD) {
  const policies = [
    { id: "team-tool", principal: team, resource: `tool:${TOOL}`, actions: ["call"], effect: "allow", mode: "enforce" },
    { id: "role-tool", principal: role, resource: `tool:${TOOL}`, actions: ["call"], effect: "allow", mode: "enforce" },
    dirPolicy({ id: "team-dir", principal: team, dir: dirD, mode: "rw" }),
    dirPolicy({ id: "role-dir", principal: role, dir: dirD, mode: "rw" }),
  ];
  for (const p of policies) {
    const r = await call("POST", "/api/rbac/policies", { body: p });
    assert(r.status === 201, `seed policy ${p.id} status=${r.status} ${r.text.slice(0, 240)}`);
  }
  return policies;
}

function makeMcpAdapter(store) {
  return createMcpRbacAdapter({
    resolvePrincipal: () => null,
    resolvePolicies: async () => ({ policies: await store.livePolicies() }),
    defaultEffect: "deny",
    onDecision: ({ record }) => store.recordDecision(record),
  });
}

function spawnSpecFor(agent) {
  return (_harness, { cwd }) => ({
    command: process.execPath,
    args: [agent],
    env: { ...process.env, FAKE_ACP_CWD: cwd },
  });
}

function recordFor(workspace) {
  const at = new Date().toISOString();
  return { id: `acp-sdp-${randomUUID().slice(0, 8)}`, harness: CLAUDE_HARNESS, cwd: workspace, model: null, title: "new", createdAt: at, updatedAt: at, turns: [] };
}

async function waitDecisions(call, wantCount, timeoutMs = 4000) {
  const started = Date.now();
  let last = [];
  while (Date.now() - started < timeoutMs) {
    const r = await call("GET", "/api/rbac/decisions?limit=200");
    if (r.status === 200 && Array.isArray(r.body.decisions)) {
      last = r.body.decisions;
      if (last.length >= wantCount) return last;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return last;
}

// 统一决策记录 schema（decisionRecord 产出）；工具/目录/业务动作落库后读回必须同 key 集。
const SCHEMA_KEYS = Object.keys(
  decisionRecord(
    {
      principal: { kind: "agent", id: "probe" },
      action: "call",
      resource: `tool:${TOOL}`,
      verdict: "allow",
      decision: true,
      enforced: false,
      policyId: "p",
      mode: "enforce",
      reason: "probe",
    },
    { channel: "probe" },
  ),
).sort();

function assertSameSchema(rows, label) {
  for (const row of rows) {
    assert(
      JSON.stringify(Object.keys(row).sort()) === JSON.stringify(SCHEMA_KEYS),
      `${label}: 决策记录 schema 不一致 keys=${Object.keys(row).sort().join(",")}`,
    );
    assert(row.principalKind === "agent" && typeof row.principalId === "string" && row.principalId.length > 0, `${label}: 缺 principal (${row.principalKind}:${row.principalId})`);
    assert(typeof row.action === "string" && row.action.length > 0, `${label}: 缺 action`);
    assert(typeof row.resource === "string" && row.resource.length > 0, `${label}: 缺 resource`);
    assert(typeof row.verdict === "string" && row.verdict.length > 0, `${label}: 缺 verdict`);
    assert(typeof row.reason === "string" && row.reason.length > 0, `${label}: 缺 reason`);
  }
}

// ── A1：岗位声明工具 T + 目录 D → 前者两类放行，未声明岗位调 T 被拒；同一记录面同 schema ──
async function scenarioA1() {
  return withRbacStack(async ({ base, call, store }) => {
    return withWorkspace(async ({ root, workspace, dirD, agent }) => {
      await seedStoryPolicies(call, dirD);

      const adapter = makeMcpAdapter(store);
      const rbac = createAcpChatRbac({ store, principal: () => clerk, channel: "acp-fs" });
      let session = null;
      try {
        // 1) 岗位 clerk 调工具 T → 放行
        const clerkTool = await adapter.decide({ principal: clerk, server: "legal-mcp", tool: "search" });
        assert(clerkTool.allowed === true, `岗位 clerk 调 ${TOOL} 应放行，实际 allowed=${clerkTool.allowed} reason=${clerkTool.reason}`);
        assert(clerkTool.verdict === "allow", `岗位 clerk 调 ${TOOL} verdict=${clerkTool.verdict}`);

        // 2) 岗位 clerk 写目录 D → 真落盘放行
        session = new AcpChatSession({
          record: recordFor(workspace),
          storeDir: path.join(root, "acp-chat"),
          log: SILENT,
          spawnSpecFor: spawnSpecFor(agent),
          rbac,
        });
        const writeRes = await session.runTurn("WRITE d/from-clerk.txt::hello-from-clerk", () => {});
        assert(writeRes.status === "done", `目录写 turn status=${writeRes.status}`);
        assert(writeRes.blocks.at(-1)?.text === "write:ok", `目录写应放行落盘，实际 ${writeRes.blocks.at(-1)?.text}`);
        assert(fs.readFileSync(path.join(dirD, "from-clerk.txt"), "utf8") === "hello-from-clerk", "目录 D 文件内容未写入");

        // 3) 另一岗位（未声明）调工具 T → 被拒
        const outsiderTool = await adapter.decide({ principal: outsider, server: "legal-mcp", tool: "search" });
        assert(outsiderTool.allowed === false, `未声明岗位调 ${TOOL} 应被拒，实际 allowed=${outsiderTool.allowed}`);
        assert(outsiderTool.verdict === "default-deny", `未声明岗位 verdict=${outsiderTool.verdict}`);

        // 4) 业务动作走同一裁决入口 POST /api/rbac/authorize（createFacetAuthzClient）→ 未声明被拒但同面留痕
        const businessClient = createFacetAuthzClient({ baseUrl: base });
        const biz = await businessClient.authorize({
          principal: clerk,
          action: "read",
          resource: "api:erp-ledger/query_balance",
          channel: "business-api:erp-ledger",
        });
        assert(biz.decision === false, `业务动作未声明应被拒，实际 decision=${biz.decision}`);
        assert(biz.resource === "api:erp-ledger/query_balance", `业务动作 resource=${biz.resource}`);

        // 5) 同一决策记录面（GET /api/rbac/decisions 一个响应）里校验全部四条判定与同 schema
        const rows = await waitDecisions(call, 4);
        assert(rows.length === 4, `期望 4 条决策记录，实际 ${rows.length}`);
        assertSameSchema(rows, "A1");

        const fsTarget = fsResource(path.join(dirD, "from-clerk.txt"));
        const toolAllow = rows.find((r) => r.principalId === clerk.id && r.action === "call" && r.resource === `tool:${TOOL}` && r.decision === true);
        const dirAllow = rows.find((r) => r.principalId === clerk.id && r.action === "update" && r.resource === fsTarget && r.decision === true);
        const toolDeny = rows.find((r) => r.principalId === outsider.id && r.action === "call" && r.resource === `tool:${TOOL}` && r.decision === false);
        const bizDeny = rows.find((r) => r.principalId === clerk.id && r.action === "read" && r.resource === "api:erp-ledger/query_balance" && r.decision === false);
        assert(toolAllow, `决策面缺 clerk 工具 allow 记录：${JSON.stringify(rows)}`);
        assert(dirAllow, `决策面缺 clerk 目录 allow 记录：${JSON.stringify(rows)}`);
        assert(toolDeny, `决策面缺 outsider 工具 deny 记录：${JSON.stringify(rows)}`);
        assert(bizDeny, `决策面缺 clerk 业务动作 deny 记录：${JSON.stringify(rows)}`);
        assert(toolAllow.channel === "mcp" && dirAllow.channel === "acp-fs" && bizDeny.channel === "business-api:erp-ledger", "渠道标记不对");

        return {
          ok: true,
          summary: `skill=${clerk.id} tool=${toolAllow.verdict} dir=${dirAllow.verdict} outsider=${toolDeny.verdict} biz=${bizDeny.verdict} rows=${rows.length} schema=EQUAL`,
        };
      } finally {
        await session?.stop?.();
      }
    });
  });
}

// ── A2：移除岗位工具 T 声明 → 同岗位再调 T 被拒，目录面行为不变 ───────────────
async function scenarioA2() {
  return withRbacStack(async ({ call, store }) => {
    return withWorkspace(async ({ root, workspace, dirD, agent }) => {
      await seedStoryPolicies(call, dirD);

      // 从岗位声明中移除工具 T 的授权（只撤销岗位工具策略；团队授权与岗位目录声明保留）
      const revoked = await call("DELETE", "/api/rbac/policies/role-tool");
      assert(revoked.status === 200 && revoked.body?.policy?.revokedAt, `撤销岗位工具声明失败 status=${revoked.status} ${revoked.text.slice(0, 200)}`);
      const policyList = await call("GET", "/api/rbac/policies?includeRevoked=1");
      assert(policyList.status === 200, `读策略失败 status=${policyList.status}`);
      const byId = new Map((policyList.body.policies ?? []).map((p) => [p.id, p]));
      assert(byId.get("role-tool")?.revokedAt, "role-tool 未标记 revokedAt");
      assert(!byId.get("role-dir")?.revokedAt, "role-dir 不应被撤销");
      assert(!byId.get("team-tool")?.revokedAt, "team-tool 仍应保留（拒绝来自岗位声明收窄而非团队授权消失）");

      const adapter = makeMcpAdapter(store);
      const rbac = createAcpChatRbac({ store, principal: () => clerk, channel: "acp-fs" });
      let session = null;
      try {
        // 1) 同一岗位再次调工具 T → 被拒
        const toolAfter = await adapter.decide({ principal: clerk, server: "legal-mcp", tool: "search" });
        assert(toolAfter.allowed === false, `移除岗位工具声明后应被拒，实际 allowed=${toolAfter.allowed}`);
        assert(toolAfter.verdict === "deny", `移除后 verdict=${toolAfter.verdict}（应 deny）`);
        assert(/岗位声明收窄|未覆盖/.test(toolAfter.reason ?? ""), `拒绝原因未指向岗位声明收窄：${toolAfter.reason}`);

        // 2) 目录面行为不变：同一岗位真写目录 D 仍放行落盘
        session = new AcpChatSession({
          record: recordFor(workspace),
          storeDir: path.join(root, "acp-chat"),
          log: SILENT,
          spawnSpecFor: spawnSpecFor(agent),
          rbac,
        });
        const writeRes = await session.runTurn("WRITE d/after-revoke.txt::dir-still-works", () => {});
        assert(writeRes.status === "done", `目录写 turn status=${writeRes.status}`);
        assert(writeRes.blocks.at(-1)?.text === "write:ok", `目录面应行为不变（仍放行），实际 ${writeRes.blocks.at(-1)?.text}`);
        assert(fs.readFileSync(path.join(dirD, "after-revoke.txt"), "utf8") === "dir-still-works", "撤销工具声明后目录文件未写入");

        // 3) 两条判定同 schema 落同一决策记录面
        const rows = await waitDecisions(call, 2);
        assert(rows.length === 2, `期望 2 条决策记录，实际 ${rows.length}`);
        assertSameSchema(rows, "A2");

        const fsTarget = fsResource(path.join(dirD, "after-revoke.txt"));
        const toolDeny = rows.find((r) => r.principalId === clerk.id && r.action === "call" && r.resource === `tool:${TOOL}` && r.decision === false);
        const dirAllow = rows.find((r) => r.principalId === clerk.id && r.action === "update" && r.resource === fsTarget && r.decision === true);
        assert(toolDeny, `决策面缺工具 deny 记录：${JSON.stringify(rows)}`);
        assert(dirAllow, `决策面缺目录 allow 记录：${JSON.stringify(rows)}`);
        assert(toolDeny.verdict === "deny" && /岗位声明收窄|未覆盖/.test(toolDeny.reason ?? ""), `工具拒绝记录 verdict/reason 不对：${JSON.stringify(toolDeny)}`);
        assert(dirAllow.verdict === "allow", `目录记录 verdict=${dirAllow.verdict}`);

        return {
          ok: true,
          summary: `role-tool revoked; tool=${toolDeny.verdict} (${toolDeny.reason}) dir=${dirAllow.verdict} file=written rows=${rows.length} schema=EQUAL`,
        };
      } finally {
        await session?.stop?.();
      }
    });
  });
}

const RUNNERS = { A1: scenarioA1, A2: scenarioA2 };
const toRun = ALL ? SCENARIOS : [SCENARIO_ARG];

try {
  for (const name of toRun) {
    const out = await RUNNERS[name]();
    console.log(`${STORY} ${name} PASS ${out.summary}`);
  }
} catch (err) {
  console.error(`${STORY} ${toRun.join("/")} FAIL ${err?.message || err}`);
  process.exit(1);
}