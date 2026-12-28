#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario; needs local PostgreSQL (FACET_PG_URI or TIDE_PG_*)
// us-rbac-local-directory 故事场景判据（岗位声明本地目录读改权限，运行时强制执行）。
//
// 真跑：真 PostgreSQL（独立临时 schema，跑完 DROP）+ 真 Express loopback（registerRbacRoutes +
// createRbacStore，与生产 facet/index.js 同一套接线）+ 真 ACP 子进程（facet/acp-chat.js #fsGate）
// + 真临时目录文件读写。目录策略经 POST /api/rbac/policies 落库、生产同款 createAcpChatRbac
// （evaluateDirAccess）裁决、decisionRecord 落 rbac_decisions，再从 GET /api/rbac/decisions 读回校验。
//
//   A1  岗位声明读 /a（ro）、读写 /b（rw）：读 /a、写 /b 成功（文件真落盘）；写 /a 被拒
//       （文件不变）并留下 update deny 决策记录，reason/policyId 指向 role-a-ro（读≠写，负例自证）。
//   A2  同一岗位的 /b 从 rw 降为 ro（同 id upsert）：同一写 /b 被拒且不落盘，决策记录 reason
//       指向降级后的声明 role-b；翻回 rw 后同一写恢复放行（负例对照）。
//   A3  ACP 二进制从不发 session/request_permission（无裁决落点）：该会话跑过回合后，
//       snapshot().rbac 与 GET /api/rbac/surface 都如实呈现
//       「工具/目录限制未生效（无权限请求面）」（enforced=false / dirEnforced=false / 硬报警），
//       不静默呈现为已生效。
//
// 用法：node scripts/test-rbac-local-directory.mjs --story us-rbac-local-directory --scenario A1|A2|A3
//       node scripts/test-rbac-local-directory.mjs --all
// 退出码：0=pass｜1=fail（具名）｜2=用法/未知场景/缺环境

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import pg from "pg";
import { createRbacStore, registerRbacRoutes } from "../facet/rbac-routes.js";
import { AcpChatSession } from "../facet/acp-chat.js";
import { createAcpChatRbac } from "../lib/rbac-acp-gate.js";
import { dirPolicy, fsResource } from "../lib/rbac-directory.js";

const STORY = "us-rbac-local-directory";
const SCENARIOS = ["A1", "A2", "A3"];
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
      `usage: node scripts/test-rbac-local-directory.mjs --story ${STORY} --scenario ${SCENARIOS.join("|")} | --all`,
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

const PG_URL = resolvePgUrl();
if (!PG_URL) {
  console.error("BLOCKED(needs-environment): 未配置 FACET_PG_URI / TIDE_PG_*：A1/A2/A3 需要真 PostgreSQL（临时 schema）");
  process.exit(2);
}

/** 真 PG + 真 Express 的 facet RBAC 栈（同生产 registerRbacRoutes + createRbacStore；临时 schema）。 */
async function withRbacStack(fn) {
  process.env.RBAC_IDENTITY_REQUIRE = "0";

  const schema = `rbac_ld_${process.pid}_${randomUUID().slice(0, 8)}`;
  const client = new pg.Client({ connectionString: PG_URL });
  await client.connect();
  await client.query(`CREATE SCHEMA ${schema}`);
  await client.query(`SET search_path TO ${schema}`);

  const store = createRbacStore({
    query: (sql, params) => client.query(sql, params),
    defaultEffect: "deny",
  });
  const human = { email: "owner@local" };
  let snapshots = [];
  const app = express();
  app.use(express.json());
  registerRbacRoutes(app, { resolveUser: () => human, store, getSessionSnapshots: () => snapshots });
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
    return { status: r.status, body: json, text };
  };

  try {
    return await fn({ base, call, store, setSnapshots: (list) => { snapshots = list; } });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => {});
    await client.end().catch(() => {});
  }
}

/** 每个场景独立的真工作区：/a（含 note.txt）+ /b + 假 ACP agent（真子进程）。 */
async function withWorkspace(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rbac-ld-root-"));
  const workspace = fs.realpathSync(root);
  const dirA = path.join(workspace, "a");
  const dirB = path.join(workspace, "b");
  fs.mkdirSync(dirA, { recursive: true });
  fs.mkdirSync(dirB, { recursive: true });
  fs.writeFileSync(path.join(dirA, "note.txt"), "hello");
  const agent = path.join(root, "fake-acp-agent.mjs");
  fs.writeFileSync(agent, FAKE_AGENT_SOURCE);
  try {
    return await fn({ root, workspace, dirA, dirB, agent });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const team = { kind: "team", id: "legal" };
const role = { kind: "role", id: "legal:clerk" };
const clerk = { kind: "agent", id: "clerk-bot", teamId: "legal", roleId: "clerk" };

async function seedStoryPolicies(call, dirA, dirB) {
  const policies = [
    dirPolicy({ id: "team-a-rw", principal: team, dir: dirA, mode: "rw" }),
    dirPolicy({ id: "team-b-rw", principal: team, dir: dirB, mode: "rw" }),
    dirPolicy({ id: "role-a-ro", principal: role, dir: dirA, mode: "ro" }),
    dirPolicy({ id: "role-b", principal: role, dir: dirB, mode: "rw" }),
  ];
  for (const p of policies) {
    const r = await call("POST", "/api/rbac/policies", { body: p });
    assert(r.status === 201, `seed policy ${p.id} status=${r.status} ${r.text.slice(0, 240)}`);
  }
  return policies;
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
  return { id: `acp-ld-${randomUUID().slice(0, 8)}`, harness: CLAUDE_HARNESS, cwd: workspace, model: null, title: "new", createdAt: at, updatedAt: at, turns: [] };
}

function makeSession({ root, workspace, agent, store }) {
  const rbac = createAcpChatRbac({ store, principal: () => clerk, channel: "acp-chat" });
  return new AcpChatSession({
    record: recordFor(workspace),
    storeDir: path.join(root, "acp-chat"),
    log: SILENT,
    spawnSpecFor: spawnSpecFor(agent),
    rbac,
  });
}

async function decisions(call) {
  const r = await call("GET", "/api/rbac/decisions?limit=200");
  assert(r.status === 200 && Array.isArray(r.body.decisions), `GET decisions status=${r.status}`);
  return r.body.decisions;
}

async function waitDecisions(call, predicate, timeoutMs = 4000) {
  const started = Date.now();
  let last = [];
  while (Date.now() - started < timeoutMs) {
    last = await decisions(call);
    if (predicate(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return last;
}

// ── A1：读 /a、写 /b 成功，写 /a 被拒且留决策记录（读≠写）────────────────────
async function scenarioA1() {
  return withRbacStack(async ({ call, store }) => {
    return withWorkspace(async ({ root, workspace, dirA, dirB, agent }) => {
      await seedStoryPolicies(call, dirA, dirB);
      const session = makeSession({ root, workspace, agent, store });
      try {
        const readA = await session.runTurn("READ a/note.txt", () => {});
        assert(readA.status === "done", `读 /a turn status=${readA.status}`);
        assert(readA.blocks.at(-1)?.text === "read:hello", `读 /a 应成功，实际 ${readA.blocks.at(-1)?.text}`);

        const writeB = await session.runTurn("WRITE b/out.txt::written", () => {});
        assert(writeB.blocks.at(-1)?.text === "write:ok", `写 /b 应成功，实际 ${writeB.blocks.at(-1)?.text}`);
        assert(fs.readFileSync(path.join(dirB, "out.txt"), "utf8") === "written", "写 /b 文件未真实落盘");

        const writeA = await session.runTurn("WRITE a/note.txt::hacked", () => {});
        assert(/^err:RBAC denied/.test(writeA.blocks.at(-1)?.text ?? ""), `写 /a 应被拒，实际 ${writeA.blocks.at(-1)?.text}`);
        assert(fs.readFileSync(path.join(dirA, "note.txt"), "utf8") === "hello", "写 /a 被拒后文件内容不得变化");

        // 读面 dir-check 同口径：读 /a 放行、写 /a 被拒
        const checkRead = await call("POST", "/api/rbac/dir-check", { body: { principal: clerk, action: "read", path: path.join(dirA, "note.txt") } });
        assert(checkRead.status === 200 && checkRead.body.allowed === true, `dir-check read 应放行：${checkRead.text.slice(0, 240)}`);
        const checkWrite = await call("POST", "/api/rbac/dir-check", { body: { principal: clerk, action: "update", path: path.join(dirA, "note.txt") } });
        assert(checkWrite.status === 200 && checkWrite.body.allowed === false, `dir-check update 应被拒：${checkWrite.text.slice(0, 240)}`);

        const noteRes = fsResource(path.join(dirA, "note.txt"));
        const outRes = fsResource(path.join(dirB, "out.txt"));
        // 统一决策面里同一笔 deny 同时有 ACP 运行时（channel=acp-fs）与 dir-check（channel=dir-check）
        // 两条记录；按 channel 分别取，避免 newest-first 排序把 dir-check 记录误认成 ACP 运行时记录。
        const rows = await waitDecisions(
          call,
          (list) => list.length >= 5 && list.some((r) => r.channel === "acp-fs" && r.action === "update" && r.decision === false && r.resource === noteRes),
        );
        const acpRows = rows.filter((r) => r.channel === "acp-fs");
        const readRec = acpRows.find((r) => r.action === "read" && r.decision === true && r.resource === noteRes);
        const writeRec = acpRows.find((r) => r.action === "update" && r.decision === true && r.resource === outRes);
        const denyRec = acpRows.find((r) => r.action === "update" && r.decision === false && r.resource === noteRes);
        assert(readRec, `决策面缺 ACP 读 /a allow 记录：${JSON.stringify(rows)}`);
        assert(writeRec, `决策面缺 ACP 写 /b allow 记录：${JSON.stringify(rows)}`);
        assert(denyRec, `决策面缺 ACP 写 /a deny 记录：${JSON.stringify(rows)}`);
        assert(denyRec.policyId === "role-a-ro", `写 /a deny 应指向 role-a-ro，实际 ${denyRec.policyId}`);
        assert(/role-a-ro 仅允许 read，不含 update/.test(denyRec.reason ?? ""), `写 /a deny reason 不对：${denyRec.reason}`);
        assert(denyRec.principalId === clerk.id && denyRec.channel === "acp-fs", `deny 记录 principal/channel 不对：${JSON.stringify(denyRec)}`);

        // dir-check 两次调用也落同一决策面（channel=dir-check），与 ACP 运行时同口径。
        const checkReadRec = rows.find((r) => r.channel === "dir-check" && r.action === "read" && r.decision === true && r.resource === noteRes);
        const checkWriteRec = rows.find((r) => r.channel === "dir-check" && r.action === "update" && r.decision === false && r.resource === noteRes);
        assert(checkReadRec, `决策面缺 dir-check 读 /a allow 记录：${JSON.stringify(rows)}`);
        assert(checkWriteRec, `决策面缺 dir-check 写 /a deny 记录：${JSON.stringify(rows)}`);
        assert(checkWriteRec.policyId === "role-a-ro" && /role-a-ro 仅允许 read，不含 update/.test(checkWriteRec.reason ?? ""), `dir-check deny 记录口径不一致：${JSON.stringify(checkWriteRec)}`);
        // 纯裁决面同口径（不落库）：allowed=false 且 policyId/reason 指向 role-a-ro。
        assert(checkWrite.body.policyId === "role-a-ro", `dir-check update policyId=${checkWrite.body.policyId}`);

        return {
          ok: true,
          summary: `readA=${readRec.verdict} writeB=${writeRec.verdict} writeA=${denyRec.verdict} (${denyRec.reason}) file=unchanged rows=${rows.length}`,
        };
      } finally {
        await session.stop();
      }
    });
  });
}

// ── A2：/b 从 rw 降 ro → 写被拒 reason 指向降级后声明；翻回 rw 恢复 ───────────
async function scenarioA2() {
  return withRbacStack(async ({ call, store }) => {
    return withWorkspace(async ({ root, workspace, dirA, dirB, agent }) => {
      await seedStoryPolicies(call, dirA, dirB);
      const session = makeSession({ root, workspace, agent, store });
      try {
        const ok = await session.runTurn("WRITE b/first.txt::one", () => {});
        assert(ok.blocks.at(-1)?.text === "write:ok", `降级前写 /b 应成功，实际 ${ok.blocks.at(-1)?.text}`);
        assert(fs.readFileSync(path.join(dirB, "first.txt"), "utf8") === "one", "降级前写 /b 未落盘");

        // 降级：/b 从 rw 降为 ro（同 id POST 更新声明）
        const down = await call("POST", "/api/rbac/policies", {
          body: dirPolicy({ id: "role-b", principal: role, dir: dirB, mode: "ro" }),
        });
        assert(down.status === 201, `降级 role-b 失败 status=${down.status} ${down.text.slice(0, 240)}`);
        assert(JSON.stringify(down.body.policy?.actions) === JSON.stringify(["read"]), `降级后 actions=${JSON.stringify(down.body.policy?.actions)}`);

        const denied = await session.runTurn("WRITE b/second.txt::two", () => {});
        assert(/^err:RBAC denied/.test(denied.blocks.at(-1)?.text ?? ""), `降级后写 /b 应被拒，实际 ${denied.blocks.at(-1)?.text}`);
        assert(!fs.existsSync(path.join(dirB, "second.txt")), "降级后写 /b 被拒仍落盘");

        const rows = await waitDecisions(
          call,
          (list) => list.some((r) => r.action === "update" && r.decision === false && r.resource === fsResource(path.join(dirB, "second.txt"))),
        );
        const denyRec = rows.find((r) => r.action === "update" && r.decision === false && r.resource === fsResource(path.join(dirB, "second.txt")));
        assert(denyRec, `决策面缺降级后写 /b deny 记录：${JSON.stringify(rows)}`);
        assert(denyRec.policyId === "role-b", `降级 deny 应指向 role-b，实际 ${denyRec.policyId}`);
        assert(/目录声明 role-b 仅允许 read，不含 update/.test(denyRec.reason ?? ""), `降级 deny reason 未指向降级后的声明：${denyRec.reason}`);

        // 翻回 rw：同一写恢复放行
        const up = await call("POST", "/api/rbac/policies", {
          body: dirPolicy({ id: "role-b", principal: role, dir: dirB, mode: "rw" }),
        });
        assert(up.status === 201, `翻回 rw 失败 status=${up.status} ${up.text.slice(0, 240)}`);
        assert(JSON.stringify(up.body.policy?.actions) === JSON.stringify(["read", "update"]), `翻回后 actions=${JSON.stringify(up.body.policy?.actions)}`);
        const restored = await session.runTurn("WRITE b/second.txt::two", () => {});
        assert(restored.blocks.at(-1)?.text === "write:ok", `翻回 rw 后写 /b 应恢复放行，实际 ${restored.blocks.at(-1)?.text}`);
        assert(fs.readFileSync(path.join(dirB, "second.txt"), "utf8") === "two", "翻回 rw 后文件未落盘");

        const rowsAfter = await waitDecisions(
          call,
          (list) => list.some((r) => r.action === "update" && r.decision === true && r.resource === fsResource(path.join(dirB, "second.txt"))),
        );
        const allowRec = rowsAfter.find((r) => r.action === "update" && r.decision === true && r.resource === fsResource(path.join(dirB, "second.txt")));
        assert(allowRec, `决策面缺恢复后写 /b allow 记录：${JSON.stringify(rowsAfter)}`);

        return {
          ok: true,
          summary: `first=write:ok downgraded=${denyRec.verdict} (${denyRec.reason}) restored=${allowRec.verdict} file=two`,
        };
      } finally {
        await session.stop();
      }
    });
  });
}

// ── A3：ACP 二进制不发权限请求 → 读面如实呈现未生效（无权限请求面）────────────
async function scenarioA3() {
  return withRbacStack(async ({ call, store, setSnapshots }) => {
    return withWorkspace(async ({ root, workspace, dirA, dirB, agent }) => {
      await seedStoryPolicies(call, dirA, dirB);
      const session = makeSession({ root, workspace, agent, store });
      try {
        const res = await session.runTurn("READ a/note.txt", () => {});
        assert(res.status === "done", `A3 turn status=${res.status}`);
        const snap = session.snapshot();
        const status = snap.rbac;
        assert(status, "snapshot().rbac 缺生效状态读面");
        assert(status.sawPermissionRequest === false, `sawPermissionRequest=${status.sawPermissionRequest}（假二进制从不发权限请求）`);
        assert(status.permissionSurface === "none", `permissionSurface=${status.permissionSurface}`);
        assert(status.enforced === false, `enforced=${status.enforced} 应为 false`);
        assert(status.dirEnforced === false, `dirEnforced=${status.dirEnforced} 应为 false`);
        assert(status.reason === "工具/目录限制未生效（无权限请求面）", `snapshot reason=${status.reason}`);
        assert(status.alarm?.code === "RBAC_SURFACE_UNENFORCED", `surface alarm code=${status.alarm?.code}`);

        setSnapshots([snap]);
        const surface = await call("GET", "/api/rbac/surface");
        assert(surface.status === 200 && surface.body.ok === false, `surface 读面应报警：status=${surface.status} ${surface.text.slice(0, 240)}`);
        assert(surface.body.unenforced >= 1, `surface.unenforced=${surface.body.unenforced}`);
        const row = (surface.body.sessions ?? []).find((s) => s.id === snap.id);
        assert(row?.rbac, `surface.sessions 缺会话 ${snap.id}`);
        assert(row.rbac.enforced === false && row.rbac.dirEnforced === false, `surface session rbac=${JSON.stringify(row.rbac)}`);
        assert(row.rbac.reason === "工具/目录限制未生效（无权限请求面）", `surface session reason=${row.rbac.reason}`);
        const alarm = (surface.body.alarms ?? []).find((a) => a.code === "RBAC_SURFACE_UNENFORCED" && a.sessionId === snap.id);
        assert(alarm, `surface.alarms 缺 ${snap.id} 的硬报警：${JSON.stringify(surface.body.alarms)}`);
        assert(alarm.reason === "工具/目录限制未生效（无权限请求面）", `alarm.reason=${alarm.reason}`);

        return {
          ok: true,
          summary: `sawPermissionRequest=false enforced=false dirEnforced=false reason=${status.reason} alarm=${alarm.code}`,
        };
      } finally {
        await session.stop();
      }
    });
  });
}

const RUNNERS = { A1: scenarioA1, A2: scenarioA2, A3: scenarioA3 };
const toRun = ALL ? SCENARIOS : [SCENARIO_ARG];

try {
  let passed = 0;
  for (const name of toRun) {
    const out = await RUNNERS[name]();
    console.log(`${STORY} ${name} PASS ${out.summary}`);
    passed += 1;
  }
  console.log(`RBAC_LOCAL_DIRECTORY_ACCEPTANCE ${passed}/${toRun.length} passed`);
} catch (err) {
  console.error(`${STORY} ${toRun.join("/")} FAIL ${err?.message || err}`);
  process.exit(1);
}