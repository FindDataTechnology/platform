// ── us-rbac-local-directory：岗位声明本地目录读改权限，运行时强制执行 ────────
// A1 读 /a、写 /b 成功；写 /a 被拒且文件不变并留下决策记录（读≠写）
// A2 /b 从 rw 降 ro 后写被拒且 reason 指向降级后的声明；翻回 rw 恢复
// A3 ACP 二进制不发权限请求时，读面如实呈现「工具/目录限制未生效（无权限请求面）」
// 全程真子进程 ACP + 真文件 IO + 生产同款 createAcpChatRbac（evaluateDirAccess + 落库留痕）。
// Run: node --test test/rbac-local-directory.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { evaluateDirAccess, dirPolicy, fsResource, permissionSurfaceStatus } from "../lib/rbac-directory.js";
import { createAcpChatRbac } from "../lib/rbac-acp-gate.js";
import { aggregateSurface, SURFACE_ALARM_CODE } from "../lib/rbac-surface-alarm.js";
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
    chunk("echo:" + text);
    return send({ jsonrpc:"2.0", id: msg.id, result:{ stopReason:"end_turn" } });
  }
  if (pending && msg.id === pending.reqId) pending.after(msg);
});
`;

function makeTempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-rbac-dir-story-"));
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
  return {
    id: `acp-rbac-dir-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    harness: "claude-code",
    cwd: workspace,
    model: null,
    title: "新对话",
    createdAt: at,
    updatedAt: at,
    turns: [],
  };
}

const team = { kind: "team", id: "legal" };
const role = { kind: "role", id: "legal:clerk" };
const principal = { kind: "agent", id: "legal-bot", teamId: "legal", roleId: "clerk" };

/** 真实 createAcpChatRbac 使用的内存 store：livePolicies 每次实时读，recordDecision 落数组。 */
function makeStore(policies) {
  const store = {
    policies,
    decisions: [],
    async livePolicies() {
      return store.policies;
    },
    async recordDecision(record) {
      store.decisions.push(record);
    },
  };
  return store;
}

function storyPolicies(a, b, bMode = "rw") {
  return [
    dirPolicy({ id: "team-a-rw", principal: team, dir: a, mode: "rw" }),
    dirPolicy({ id: "team-b-rw", principal: team, dir: b, mode: "rw" }),
    dirPolicy({ id: "role-a-ro", principal: role, dir: a, mode: "ro" }),
    dirPolicy({ id: "role-b", principal: role, dir: b, mode: bMode }),
  ];
}

function makeRbac(store) {
  return createAcpChatRbac({ store, principal: () => principal, channel: "acp-chat" });
}

test("A1 读 /a、写 /b 成功，写 /a 被拒且文件不变并留下决策记录（读≠写）", async () => {
  const { root, workspace, a, b, agent } = makeTempRoot();
  const store = makeStore(storyPolicies(a, b));
  const rbac = makeRbac(store);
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
    assert.match(writeA.blocks.at(-1).text, /role-a-ro/);
    assert.equal(fs.readFileSync(path.join(a, "note.txt"), "utf8"), "hello", "被拒写入不得改动文件");

    // 决策记录在 authorize 返回前已落盘（无需等待异步 tick）。
    assert.equal(store.decisions.length, 3, "读/写/拒三笔都应留决策记录");
    const readRec = store.decisions.find((d) => d.action === "read" && d.decision === true);
    const writeRec = store.decisions.find((d) => d.action === "update" && d.decision === true);
    const denyRec = store.decisions.find((d) => d.action === "update" && d.decision === false);
    assert.ok(readRec && writeRec && denyRec, "缺 allow/deny 决策记录");
    assert.equal(readRec.resource, fsResource(path.join(a, "note.txt")));
    assert.equal(writeRec.resource, fsResource(path.join(b, "out.txt")));
    assert.equal(denyRec.resource, fsResource(path.join(a, "note.txt")));
    assert.equal(denyRec.policyId, "role-a-ro");
    assert.match(denyRec.reason, /role-a-ro 仅允许 read，不含 update/);
    assert.equal(denyRec.principalId, "legal-bot");
    assert.equal(denyRec.channel, "acp-fs");

    // 纯裁决面同口径（POST /api/rbac/dir-check 走的也是 evaluateDirAccess）。
    const pure = evaluateDirAccess({ principal, action: "update", path: path.join(a, "note.txt"), policies: store.policies });
    assert.equal(pure.allowed, false);
    assert.equal(pure.policyId, "role-a-ro");
  } finally {
    await session?.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("A2 /b 从 rw 降 ro → 写被拒且 reason 指向降级后声明；翻回 rw 恢复", async () => {
  const { root, workspace, a, b, agent } = makeTempRoot();
  const store = makeStore(storyPolicies(a, b, "rw"));
  const rbac = makeRbac(store);
  let session;
  try {
    session = new AcpChatSession({ record: recordFor({ workspace }), storeDir: path.join(root, "acp-chat"), log: SILENT, spawnSpecFor: spawnSpecFor(agent), rbac });

    const ok = await session.runTurn("WRITE b/first.txt::one", () => {});
    assert.equal(ok.blocks.at(-1).text, "write:ok");

    // 降级：/b 从 rw → ro（与 POST /api/rbac/policies 同 id upsert 等价）
    store.policies = storyPolicies(a, b, "ro");
    const denied = await session.runTurn("WRITE b/second.txt::two", () => {});
    assert.match(denied.blocks.at(-1).text, /^err:RBAC denied/);
    assert.equal(fs.existsSync(path.join(b, "second.txt")), false, "降级后不得落盘");
    const lastDeny = store.decisions.filter((d) => d.decision === false).at(-1);
    assert.ok(lastDeny, "降级拒绝必须留决策记录");
    assert.equal(lastDeny.action, "update");
    assert.equal(lastDeny.policyId, "role-b");
    assert.match(lastDeny.reason, /目录声明 role-b 仅允许 read，不含 update/);
    assert.equal(lastDeny.resource, fsResource(path.join(b, "second.txt")));

    // 翻回 rw：同一写恢复放行
    store.policies = storyPolicies(a, b, "rw");
    const restored = await session.runTurn("WRITE b/second.txt::two", () => {});
    assert.equal(restored.blocks.at(-1).text, "write:ok");
    assert.equal(fs.readFileSync(path.join(b, "second.txt"), "utf8"), "two");
    const restoredRec = store.decisions.filter((d) => d.decision === true).at(-1);
    assert.ok(["role-b", "team-b-rw"].includes(restoredRec.policyId), `恢复放行命中 ${restoredRec.policyId}`);
    assert.equal(restoredRec.resource, fsResource(path.join(b, "second.txt")));
  } finally {
    await session?.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("A3 ACP 二进制从不发权限请求 → 读面如实呈现未生效（无权限请求面）并报警", async () => {
  const { root, workspace, a, b, agent } = makeTempRoot();
  const store = makeStore(storyPolicies(a, b));
  const rbac = makeRbac(store);
  let session;
  try {
    session = new AcpChatSession({ record: recordFor({ workspace }), storeDir: path.join(root, "acp-chat"), log: SILENT, spawnSpecFor: spawnSpecFor(agent), rbac });
    // 假二进制从不发 session/request_permission：文件 fs 请求被闸住了，但工具面没有裁决落点，
    // 读面仍必须如实说「工具/目录限制未生效（无权限请求面）」，不能装作已生效。
    const result = await session.runTurn("READ a/note.txt", () => {});
    assert.equal(result.status, "done");
    const snap = session.snapshot();
    const status = snap.rbac;
    assert.equal(status.sawPermissionRequest, false);
    assert.equal(status.permissionSurface, "none");
    assert.equal(status.toolEnforced, false);
    assert.equal(status.dirEnforced, false);
    assert.equal(status.enforced, false);
    assert.equal(status.reason, "工具/目录限制未生效（无权限请求面）");
    assert.equal(status.alarm?.code, SURFACE_ALARM_CODE);

    const agg = aggregateSurface([{ id: snap.id, harness: snap.harness, rbac: status }]);
    assert.equal(agg.ok, false);
    assert.equal(agg.unenforced, 1);
    assert.equal(agg.alarms[0].reason, "工具/目录限制未生效（无权限请求面）");

    // 纯函数口径：有权限请求面才 enforced；dirGated 为真也不得跳过权限面要求。
    const noSurface = permissionSurfaceStatus({ harness: "some-acp", sawPermissionRequest: false, dirGated: true });
    assert.equal(noSurface.enforced, false);
    assert.equal(noSurface.dirEnforced, false);
    assert.equal(noSurface.reason, "工具/目录限制未生效（无权限请求面）");
    const withSurface = permissionSurfaceStatus({ harness: "some-acp", sawPermissionRequest: true, dirGated: true });
    assert.equal(withSurface.enforced, true);
    assert.equal(withSurface.dirEnforced, true);
    assert.equal(withSurface.reason, null);
  } finally {
    await session?.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("目录策略拒绝经符号链接逃逸：b/to-a -> a 时写 b/to-a/new.txt 仍按 /a 判拒", async () => {
  const { root, workspace, a, b, agent } = makeTempRoot();
  fs.symlinkSync(a, path.join(b, "to-a"), "dir");
  const store = makeStore(storyPolicies(a, b));
  const rbac = makeRbac(store);
  let session;
  try {
    session = new AcpChatSession({ record: recordFor({ workspace }), storeDir: path.join(root, "acp-chat"), log: SILENT, spawnSpecFor: spawnSpecFor(agent), rbac });
    const res = await session.runTurn("WRITE b/to-a/new.txt::escape", () => {});
    assert.match(res.blocks.at(-1).text, /^err:RBAC denied/);
    assert.equal(fs.existsSync(path.join(a, "new.txt")), false, "符号链接不得绕过 /a 只读声明");
    const deny = store.decisions.at(-1);
    assert.equal(deny.decision, false);
    assert.equal(deny.resource, fsResource(path.join(a, "new.txt")));
    assert.equal(deny.policyId, "role-a-ro");
  } finally {
    await session?.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("createAcpChatRbac 在返回前等待决策记录落盘（慢审计不丢记录）", async () => {
  const { root, a, b } = makeTempRoot();
  try {
    const recorded = [];
    const policies = storyPolicies(a, b);
    const store = {
      async livePolicies() {
        return policies;
      },
      async recordDecision(record) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        recorded.push(record);
      },
    };
    const rbac = createAcpChatRbac({ store, principal: () => principal, channel: "acp-chat" });
    const out = await rbac.authorize({ principal, action: "update", resource: fsResource(path.join(a, "note.txt")), channel: "acp-fs" });
    assert.equal(out.decision, false);
    assert.equal(recorded.length, 1, "authorize 返回时决策记录必须已顺序落盘");
    assert.equal(recorded[0].policyId, "role-a-ro");
    assert.match(recorded[0].reason, /role-a-ro 仅允许 read，不含 update/);
    assert.equal(recorded[0].channel, "acp-fs");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("显式 deny 策略的理由不被「声明缺动作」改写；context 与 resource 透传", () => {
  const a = "/tmp/ws-a";
  const policies = [
    dirPolicy({ id: "agent-a-ro", principal, dir: a, mode: "ro" }),
    dirPolicy({ id: "deny-a-update", principal, dir: a, mode: "rw", effect: "deny" }),
  ];
  const out = evaluateDirAccess({ principal, action: "update", resource: fsResource(`${a}/x.txt`), policies });
  assert.equal(out.allowed, false);
  assert.equal(out.policyId, "deny-a-update");
  assert.match(out.reason, /命中 deny 策略 deny-a-update/);

  // 条件策略：context 透传给 evaluate；缺上下文 fail-closed 拒，带上下文放行。
  const condPolicy = { ...dirPolicy({ id: "cond-a", principal, dir: a, mode: "rw" }), conditions: { field: "args.env", op: "eq", value: "prod" } };
  const noCtx = evaluateDirAccess({ principal, action: "update", path: `${a}/c.txt`, policies: [condPolicy] });
  assert.equal(noCtx.allowed, false);
  const withCtx = evaluateDirAccess({ principal, action: "update", path: `${a}/c.txt`, policies: [condPolicy], context: { args: { env: "prod" } } });
  assert.equal(withCtx.allowed, true);
});

test("facet 宿主 acp 会话目录闸接线走 createAcpChatRbac（不是裸 evaluate）", () => {
  const src = fs.readFileSync(new URL("../facet/index.js", import.meta.url), "utf8");
  assert.match(src, /import\s*\{\s*createAcpChatRbac\s*\}\s*from\s*"\.\.\/lib\/rbac-acp-gate\.js"/);
  assert.match(src, /const acpChatRbac = createAcpChatRbac\(\{/);
  assert.doesNotMatch(src, /import\s*\{\s*evaluate as rbacEvaluate\s*\}/);
});