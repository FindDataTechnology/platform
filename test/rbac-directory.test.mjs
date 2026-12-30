// ── us-rbac-local-directory：目录读改运行时强制 ─────────────────────────────
// Run: node --test test/rbac-directory.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { evaluateDirAccess, dirPolicy, permissionSurfaceStatus, fsResource } from "../lib/rbac-directory.js";
import { AcpChatSession } from "../facet/acp-chat.js";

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
    if (text === "PERM") {
      pending = { id: msg.id, sessionId, kind: "perm" };
      send({jsonrpc:"2.0", id: ++reqSeq, method:"session/request_permission", params:{ sessionId, toolCall:{ toolCallId:"t1", title:"read file", kind:"read" }, options:[{ optionId:"allow_once", kind:"allow_once" }] }});
      pending.reqId = reqSeq;
      return;
    }
    chunk("echo:" + text);
    return send({ jsonrpc:"2.0", id: msg.id, result:{ stopReason:"end_turn" } });
  }
  if (pending && msg.id === pending.reqId) {
    if (pending.kind === "perm") {
      const outcome = msg.result?.outcome;
      const sessionId = pending.sessionId;
      send({ jsonrpc:"2.0", method:"session/update", params:{ sessionId, update:{ sessionUpdate:"agent_message_chunk", content:{ type:"text", text: "perm:" + (outcome?.outcome || "none") } } } });
      send({ jsonrpc:"2.0", id: pending.id, result:{ stopReason:"end_turn" } });
      pending = null;
      return;
    }
    pending.after(msg);
  }
});
`;

function makeTempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-rbac-dir-"));
  const workspace = fs.realpathSync(root);
  const a = path.join(workspace, "a");
  const b = path.join(workspace, "b");
  fs.mkdirSync(a, { recursive: true });
  fs.mkdirSync(b, { recursive: true });
  fs.writeFileSync(path.join(a, "note.txt"), "hello");
  const agent = path.join(root, "fake-acp-agent.mjs");
  fs.writeFileSync(agent, FAKE_AGENT_SOURCE);
  return { root, workspace, a, b, agent };
}

function spawnSpecFor(agent) {
  return (_harness, { cwd }) => ({
    command: process.execPath,
    args: [agent],
    env: { ...process.env, FAKE_ACP_CWD: cwd },
  });
}

function recordFor({ workspace }) {
  const at = new Date().toISOString();
  return { id: "acp-rbac-test", harness: "claude-code", cwd: workspace, model: null, title: "新对话", createdAt: at, updatedAt: at, turns: [] };
}

test("A1 读 /a、写 /b 成功，写 /a 被拒并留决策记录（读≠写）", async () => {
  const { root, workspace, a, b, agent } = makeTempRoot();
  const rolePrincipal = { kind: "role", id: "legal:clerk" };
  let policies = [
    // 团队授权是继承底，岗位声明只许在下述范围内收窄（us-rbac-role-inheritance）。
    dirPolicy({ id: "team-a-rw", principal: { kind: "team", id: "legal" }, dir: a, mode: "rw" }),
    dirPolicy({ id: "team-b-rw", principal: { kind: "team", id: "legal" }, dir: b, mode: "rw" }),
    dirPolicy({ id: "role-a-ro", principal: rolePrincipal, dir: a, mode: "ro" }),
    dirPolicy({ id: "role-b-rw", principal: rolePrincipal, dir: b, mode: "rw" }),
  ];
  const audit = [];
  const principal = { kind: "agent", id: "legal-bot", teamId: "legal", roleId: "clerk" };
  const rbac = {
    principal,
    authorize: async ({ action, resource }) => {
      const out = evaluateDirAccess({ principal, action, path: resource.slice("fs:".length), policies });
      audit.push({ action, resource, allowed: out.allowed, reason: out.reason, policyId: out.policyId });
      return { decision: out.allowed, verdict: out.verdict, reason: out.reason, policyId: out.policyId };
    },
  };
  let session;
  try {
    session = new AcpChatSession({ record: recordFor({ workspace }), storeDir: path.join(root, "acp-chat"), log: SILENT, spawnSpecFor: spawnSpecFor(agent), rbac });

    const readA = await session.runTurn("READ a/note.txt", () => {});
    assert.equal(readA.status, "done");
    assert.equal(readA.blocks.at(-1).text, "read:hello");

    const writeB = await session.runTurn("WRITE b/out.txt::written", () => {});
    assert.equal(writeB.status, "done");
    assert.equal(writeB.blocks.at(-1).text, "write:ok");
    assert.equal(fs.readFileSync(path.join(b, "out.txt"), "utf8"), "written");

    const writeA = await session.runTurn("WRITE a/note.txt::hacked", () => {});
    assert.equal(writeA.status, "done");
    assert.match(writeA.blocks.at(-1).text, /^err:RBAC denied/);
    assert.equal(fs.readFileSync(path.join(a, "note.txt"), "utf8"), "hello");
    const denyRecord = audit.find((x) => x.allowed === false);
    assert.ok(denyRecord, "写 /a 被拒必须留决策记录");
    assert.equal(denyRecord.action, "update");
    assert.match(denyRecord.reason, /role-a-ro 仅允许 read，不含 update/);
    assert.equal(denyRecord.resource, fsResource(path.join(a, "note.txt")));
  } finally {
    await session?.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("A2 /b 从 rw 降 ro → 写被拒且 reason 指向降级后声明；翻回 rw 恢复", async () => {
  const { root, workspace, a, b, agent } = makeTempRoot();
  const rolePrincipal = { kind: "role", id: "legal:clerk" };
  const principal = { kind: "agent", id: "legal-bot", teamId: "legal", roleId: "clerk" };
  const makePolicies = (bMode) => [
    dirPolicy({ id: "team-a-rw", principal: { kind: "team", id: "legal" }, dir: a, mode: "rw" }),
    dirPolicy({ id: "team-b-rw", principal: { kind: "team", id: "legal" }, dir: b, mode: "rw" }),
    dirPolicy({ id: "role-a-ro", principal: rolePrincipal, dir: a, mode: "ro" }),
    dirPolicy({ id: "role-b", principal: rolePrincipal, dir: b, mode: bMode }),
  ];
  let policies = makePolicies("rw");
  const audit = [];
  const rbac = {
    principal,
    authorize: async ({ action, resource }) => {
      const out = evaluateDirAccess({ principal, action, path: resource.slice("fs:".length), policies });
      audit.push({ action, resource, allowed: out.allowed, reason: out.reason, policyId: out.policyId });
      return { decision: out.allowed, verdict: out.verdict, reason: out.reason, policyId: out.policyId };
    },
  };
  let session;
  try {
    session = new AcpChatSession({ record: recordFor({ workspace }), storeDir: path.join(root, "acp-chat"), log: SILENT, spawnSpecFor: spawnSpecFor(agent), rbac });

    const ok = await session.runTurn("WRITE b/first.txt::one", () => {});
    assert.equal(ok.blocks.at(-1).text, "write:ok");

    // 降级：/b 从 rw → ro
    policies = makePolicies("ro");
    const denied = await session.runTurn("WRITE b/second.txt::two", () => {});
    assert.match(denied.blocks.at(-1).text, /^err:RBAC denied/);
    assert.equal(fs.existsSync(path.join(b, "second.txt")), false);
    const lastDeny = audit.filter((x) => x.allowed === false).at(-1);
    assert.match(lastDeny.reason, /目录声明 role-b 仅允许 read，不含 update/);
    assert.equal(lastDeny.policyId, "role-b");

    // 翻回 rw：同一写恢复放行
    policies = makePolicies("rw");
    const restored = await session.runTurn("WRITE b/second.txt::two", () => {});
    assert.equal(restored.blocks.at(-1).text, "write:ok");
    assert.equal(fs.readFileSync(path.join(b, "second.txt"), "utf8"), "two");
  } finally {
    await session?.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("A3 ACP 二进制从不发权限请求 → 读面如实呈现未生效（无权限请求面）", async () => {
  const { root, workspace, a, agent } = makeTempRoot();
  const rbac = {
    principal: { kind: "agent", id: "legal-bot", teamId: "legal", roleId: "clerk" },
    authorize: async () => ({ decision: true, verdict: "allow", reason: "test" }),
  };
  let session;
  try {
    session = new AcpChatSession({ record: recordFor({ workspace }), storeDir: path.join(root, "acp-chat"), log: SILENT, spawnSpecFor: spawnSpecFor(agent), rbac });
    // 这个假二进制从不发 session/request_permission
    const result = await session.runTurn("READ a/note.txt", () => {});
    assert.equal(result.status, "done");
    const status = session.snapshot().rbac;
    assert.equal(status.sawPermissionRequest, false);
    assert.equal(status.permissionSurface, "none");
    assert.equal(status.enforced, false);
    assert.equal(status.reason, "工具/目录限制未生效（无权限请求面）");
    // 纯函数口径同样诚实
    assert.deepEqual(
      permissionSurfaceStatus({ harness: "some-acp", sawPermissionRequest: false, dirGated: true }).reason,
      "工具/目录限制未生效（无权限请求面）",
    );
    assert.equal(permissionSurfaceStatus({ sawPermissionRequest: true }).enforced, true);
    assert.equal(a.length > 0, true);
  } finally {
    await session?.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("收到 session/request_permission 时计入权限面（enforced=true）", async () => {
  const { root, workspace, agent } = makeTempRoot();
  const rbac = {
    principal: { kind: "agent", id: "legal-bot", teamId: "legal", roleId: "clerk" },
    authorize: async () => ({ decision: true, verdict: "allow", reason: "test" }),
  };
  let session;
  try {
    session = new AcpChatSession({ record: recordFor({ workspace }), storeDir: path.join(root, "acp-chat"), log: SILENT, spawnSpecFor: spawnSpecFor(agent), rbac });
    const result = await session.runTurn("PERM", (event, payload) => {
      if (event === "permission_request" && payload?.permission?.id) {
        session.resolvePermission(payload.permission.id, { optionId: "allow_once" });
      }
    });
    assert.equal(result.blocks.at(-1).text, "perm:selected");
    const status = session.snapshot().rbac;
    assert.equal(status.sawPermissionRequest, true);
    assert.equal(status.enforced, true);
    assert.equal(status.reason, null);
  } finally {
    await session?.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});