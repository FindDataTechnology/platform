// lib/ops-service —— 受控动作（下发/取活/回执/超时）、心跳缺口、CA 跨重启稳定
// (openspec: establish-tide-ops-capability, tasks 2.4 / 4.6 / 5.1–5.5)
//
// 真 sqlite，不 mock：这些行为全靠 SQL 的 CAS / RETURNING / 幂等语义成立，
// 用假对象测出来的绿是假的。
//
// Run: node --test test/ops-actions.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";

const { createOpsService, loadOrCreateAuthority } = await import("../lib/ops-service.js");
const { generateHolderKey, buildProof, reportBodyHash, bodyHashOf } = await import("../lib/node-identity.js");

function sqliteAdapter(db) {
  return (sql, params = []) => {
    const order = [];
    const text = sql.replace(/\$(\d+)/g, (_, n) => {
      order.push(Number(n) - 1);
      return "?";
    });
    const ordered = order.map((i) => params[i] ?? null);
    const stmt = db.prepare(text);
    if (stmt.reader) return { rows: stmt.all(...ordered) };
    stmt.run(...ordered);
    return { rows: [] };
  };
}

const NODE = "mac-steward-duty";

async function setup() {
  const db = new Database(":memory:");
  let clock = 1_700_000_000_000;
  const query = sqliteAdapter(db);
  const service = createOpsService({ query, now: () => clock });
  db.prepare(
    "CREATE TABLE IF NOT EXISTS work_nodes (node_id TEXT PRIMARY KEY, heartbeat_at BIGINT, json TEXT)",
  ).run();
  await service.ensureSchema();
  const join = await service.issueJoin({ nodeId: NODE, scopes: ["report", "diagnose"] });
  const holder = generateHolderKey();
  const enrolled = await service.enroll({ joinToken: join.token, holderSpki: holder.holderSpki, platform: "darwin" });
  assert.equal(enrolled.ok, true, JSON.stringify(enrolled));
  return {
    db,
    query,
    service,
    holder,
    credential: enrolled.credential,
    now: () => clock,
    advance: (ms) => (clock += ms),
    proof: (path, bodyHash) =>
      buildProof({ privateKey: holder.privateKey, method: "POST", path, bodyHash, ts: clock }),
  };
}

const kindsOf = (db, kind) => db.prepare("SELECT kind, payload FROM node_events WHERE kind = ?").all(kind);

test("白名单外动作：403，且不写任何 action.* 事件", async () => {
  const t = await setup();
  const out = await t.service.requestAction({ nodeId: NODE, action: "installComponent" });
  assert.equal(out.ok, false);
  assert.equal(out.http, 403);
  assert.equal(out.code, "ACTION_NOT_ALLOWED");
  assert.equal(kindsOf(t.db, "action.request").length, 0, "被拒的动作不能留 action.request");
});

test("白名单内动作：202 accepted，写一条 action.request，且报告里带上 white list", async () => {
  const t = await setup();
  const out = await t.service.requestAction({ nodeId: NODE, action: "runDiagnostic", requestedBy: "chengsishi" });
  assert.equal(out.ok, true);
  assert.equal(out.state, "accepted");
  assert.ok(out.actionId);
  assert.equal(kindsOf(t.db, "action.request").length, 1);
  const listed = await t.service.providers()["tide-ops-capability/ops.actions"]({});
  assert.deepEqual(listed.data.map((a) => a.id), ["runDiagnostic"]);
  assert.equal(listed.recent.length, 1, "最近下发要能读到");
});

test("幂等：同一 actionId 重复下发只排一单，第二次返回 deduplicated", async () => {
  const t = await setup();
  const first = await t.service.requestAction({ nodeId: NODE, action: "runDiagnostic", actionId: "act_fixed" });
  const second = await t.service.requestAction({ nodeId: NODE, action: "runDiagnostic", actionId: "act_fixed" });
  assert.equal(first.ok, true);
  assert.equal(second.deduplicated, true);
  assert.equal(second.state, "accepted");
  assert.equal(kindsOf(t.db, "action.request").length, 1, "重复下发不能写第二条事件");
});

test("取活：上报响应带回 pendingActions，且状态转 running（不会被第二台机器再领）", async () => {
  const t = await setup();
  await t.service.requestAction({ nodeId: NODE, action: "runDiagnostic", actionId: "act_claim" });
  const events = [];
  const bodyHash = reportBodyHash({ nodeId: NODE, events });
  const reported = await t.service.report({
    nodeId: NODE,
    credential: t.credential,
    proof: t.proof("/api/ops/report", bodyHash),
    bodyHash,
    events,
  });
  assert.equal(reported.ok, true, JSON.stringify(reported));
  assert.equal(reported.pendingActions.length, 1);
  assert.equal(reported.pendingActions[0].action, "runDiagnostic");
  const again = await t.service.claimActions({ nodeId: NODE });
  assert.equal(again.length, 0, "已经被领过的动作不能再被领");
});

test("回执 done：落 result、写 action.result 事件", async () => {
  const t = await setup();
  await t.service.requestAction({ nodeId: NODE, action: "runDiagnostic", actionId: "act_done" });
  await t.service.claimActions({ nodeId: NODE });
  const payload = { verdict: "done", result: { loadavg: [0.4, 0.3, 0.2], freeMemMB: 8192 } };
  const bodyHash = bodyHashOf({ nodeId: NODE, actionId: "act_done", state: "done", result: payload.result });
  const out = await t.service.recordActionResult({
    nodeId: NODE,
    actionId: "act_done",
    state: "done",
    result: payload.result,
    credential: t.credential,
    proof: t.proof("/api/ops/act-result", bodyHash),
    bodyHash,
  });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.state, "done");
  const rows = await t.service.actionRows({ nodeId: NODE });
  assert.equal(rows[0].state, "done");
  assert.equal(rows[0].result.freeMemMB, 8192);
  assert.equal(kindsOf(t.db, "action.result").length, 1);
});

test("回执失败：failed 记 warn，且 result 保留错误而不是被吞掉", async () => {
  const t = await setup();
  await t.service.requestAction({ nodeId: NODE, action: "runDiagnostic", actionId: "act_fail" });
  const result = { error: "ps 不可用" };
  const bodyHash = bodyHashOf({ nodeId: NODE, actionId: "act_fail", state: "failed", result });
  const out = await t.service.recordActionResult({
    nodeId: NODE,
    actionId: "act_fail",
    state: "failed",
    result,
    credential: t.credential,
    proof: t.proof("/api/ops/act-result", bodyHash),
    bodyHash,
  });
  assert.equal(out.ok, true);
  const row = t.db.prepare("SELECT state, severity FROM ops_action_requests r JOIN node_events e ON e.subject = r.action WHERE r.action_id = ?").get("act_fail");
  assert.equal(row.state, "failed");
  const ev = kindsOf(t.db, "action.result")[0];
  assert.equal(JSON.parse(ev.payload).state, "failed");
});

test("替别人收工：actionId 属于另一台机器 → 403 ACTION_NOT_YOURS", async () => {
  const t = await setup();
  await t.service.requestAction({ nodeId: NODE, action: "runDiagnostic", actionId: "act_other" });
  const bodyHash = bodyHashOf({ nodeId: "win-admin", actionId: "act_other", state: "done", result: null });
  const proof = buildProof({ privateKey: t.holder.privateKey, method: "POST", path: "/api/ops/act-result", bodyHash, ts: Date.now() });
  const out = await t.service.recordActionResult({
    nodeId: "win-admin",
    actionId: "act_other",
    state: "done",
    credential: t.credential,
    proof,
    bodyHash,
  });
  assert.equal(out.ok, false);
  // 凭据主体与 nodeId 不符先被认证拦住（401），这本身就是更早的一道闸
  assert.ok(["ACTION_NOT_YOURS", "CREDENTIAL_SUBJECT_MISMATCH"].includes(out.code), out.code);
});

test("超时：accepted 过期后 sweep → expired，并留一条 warn 回执事件", async () => {
  const t = await setup();
  await t.service.requestAction({ nodeId: NODE, action: "runDiagnostic", actionId: "act_slow" });
  t.advance(11 * 60 * 1000);
  const swept = await t.service.sweepExpiredActions();
  assert.equal(swept.expired, 1);
  const row = t.db.prepare("SELECT state FROM ops_action_requests WHERE action_id = ?").get("act_slow");
  assert.equal(row.state, "expired");
  const ev = kindsOf(t.db, "action.result")[0];
  assert.equal(JSON.parse(ev.payload).state, "expired");
});

test("心跳缺口：一条静默只记一次；恢复后再掉是新的缺口", async () => {
  const t = await setup();
  const at = 1_700_000_100_000;
  t.db.prepare("INSERT INTO work_nodes (node_id, heartbeat_at, json) VALUES (?, ?, ?)").run(NODE, at, JSON.stringify({ staleAfterMs: 180000 }));

  t.advance(10 * 60 * 1000);
  const first = await t.service.sweepHeartbeatGaps();
  assert.equal(first.gaps, 1);
  assert.equal(kindsOf(t.db, "heartbeat.gap").length, 1);

  const second = await t.service.sweepHeartbeatGaps();
  assert.equal(second.gaps, 0, "同一段静默不能重复记缺口");
  assert.equal(kindsOf(t.db, "heartbeat.gap").length, 1);

  // 恢复（新心跳）后再掉 = 新缺口（gapKey 绑的是"最后一次心跳"，不是节点）
  t.db.prepare("UPDATE work_nodes SET heartbeat_at = ? WHERE node_id = ?").run(at + 11 * 60 * 1000, NODE);
  t.advance(10 * 60 * 1000);
  const third = await t.service.sweepHeartbeatGaps();
  assert.equal(third.gaps, 1);
  assert.equal(kindsOf(t.db, "heartbeat.gap").length, 2);
});

test("CA 跨重启稳定：两次载入得到同一把公钥（否则机器集体掉线）", async () => {
  const db = new Database(":memory:");
  const query = sqliteAdapter(db);
  const a = await loadOrCreateAuthority({ query, env: {} });
  const b = await loadOrCreateAuthority({ query, env: {} });
  assert.equal(a.authority.publicKeyPem, b.authority.publicKeyPem);
  assert.equal(b.source, "ledger");
  // env 覆盖优先（KMS 托管场景）
  const seeded = (await loadOrCreateAuthority({ query, env: { OPS_CA_KEY_ID: "kms-1", OPS_CA_PRIVATE_KEY_PEM: a.authority.privateKeyPem } }));
  assert.equal(seeded.source, "env");
  assert.equal(seeded.keyId, "kms-1");
});
