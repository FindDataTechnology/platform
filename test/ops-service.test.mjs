// lib/ops-service —— 机器身份 + 事件账本端到端（真 sqlite，不 mock）
// (openspec: establish-tide-ops-capability, tasks 1.x / 2.x / 4.x)
//
// Run: node --test test/ops-service.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";
import { createHash } from "node:crypto";

const sha256Hex16 = (s) => createHash("sha256").update(Buffer.from(String(s), "base64url")).digest("hex").slice(0, 16);

const { createOpsService } = await import("../lib/ops-service.js");
const { generateHolderKey, buildProof, reportBodyHash, bodyHashOf } = await import("../lib/node-identity.js");

/** 把 $n 改成匿名 ?（按出现顺序重排参数），让同一份 SQL 在 PG 与 sqlite 上都跑。 */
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

function makeService({ ttlMs = 24 * 3600 * 1000 } = {}) {
  const db = new Database(":memory:");
  let clock = 1_700_000_000_000;
  const service = createOpsService({
    query: sqliteAdapter(db),
    now: () => clock,
    credentialTtlMs: ttlMs,
  });
  return { db, service, clock: () => clock, advance: (ms) => (clock += ms) };
}

const NODE = "mac-steward-duty";

function proof({ holder, path, bodyHash, ts }) {
  return buildProof({ privateKey: holder.privateKey, method: "POST", path, bodyHash, ts });
}

async function enrollNode({ service, nodeId = NODE, scopes = ["report", "diagnose"] }) {
  await service.ensureSchema();
  const join = await service.issueJoin({ nodeId, scopes });
  const holder = generateHolderKey();
  const enrolled = await service.enroll({ joinToken: join.token, holderSpki: holder.holderSpki, platform: "darwin" });
  assert.equal(enrolled.ok, true, JSON.stringify(enrolled));
  return { holder, enrolled, join };
}

async function reportOnce({ service, clock, nodeId = NODE, holder, credential, events }) {
  const bodyHash = reportBodyHash({ nodeId, events });
  return service.report({
    nodeId,
    credential,
    proof: proof({ holder, path: "/api/ops/report", bodyHash, ts: clock() }),
    method: "POST",
    path: "/api/ops/report",
    bodyHash,
    events,
  });
}

test("enroll：一次性 join token 换 24h 凭据，token 不能复用", async () => {
  const { service, clock } = makeService();
  const { holder, enrolled, join } = await enrollNode({ service, clock });
  assert.match(enrolled.credential, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  assert.equal(enrolled.claims.sub, "spiffe://finddata/node/mac-steward-duty");
  assert.ok(enrolled.claims.exp - enrolled.claims.iat >= 24 * 3600 * 1000 - 1);

  const again = await service.enroll({ joinToken: join.token, holderSpki: holder.holderSpki });
  assert.equal(again.ok, false);
  assert.equal(again.code, "JOIN_TOKEN_USED");
});

test("report：事件进账本、可回放、哈希链通过", async () => {
  const { service, clock } = makeService();
  const { holder, enrolled } = await enrollNode({ service, clock });
  const out = await reportOnce({
    service,
    clock,
    holder,
    credential: enrolled.credential,
    events: [
      { kind: "agent.start", subject: "ops-agent", payload: { pid: 4242, platform: "darwin" } },
      { kind: "disk.pressure", subject: "/", severity: "warn", payload: { usedPct: 91 } },
    ],
  });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.accepted, 2);

  const replay = await service.opsNodeEvents({ nodeId: NODE });
  assert.deepEqual(replay.data.map((e) => e.kind), ["identity.enroll", "agent.start", "disk.pressure"]);

  const chain = await service.events.verifyChain({ nodeId: NODE });
  assert.equal(chain.ok, true, JSON.stringify(chain));
});

test("report：nonce 重放被拒（同一 proof 用两次）", async () => {
  const { service, clock } = makeService();
  const { holder, enrolled } = await enrollNode({ service, clock });
  const events = [{ kind: "heartbeat", payload: { load: 0.4 } }];
  const bodyHash = reportBodyHash({ nodeId: NODE, events });
  const p = proof({ holder, path: "/api/ops/report", bodyHash, ts: clock() });

  const first = await service.report({ nodeId: NODE, credential: enrolled.credential, proof: p, method: "POST", path: "/api/ops/report", bodyHash, events });
  assert.equal(first.ok, true);
  const second = await service.report({ nodeId: NODE, credential: enrolled.credential, proof: p, method: "POST", path: "/api/ops/report", bodyHash, events });
  assert.equal(second.ok, false);
  assert.equal(second.code, "PROOF_REPLAY");
});

test("report：篡改请求体（bodyHash 不符）→ 证明失败", async () => {
  const { service, clock } = makeService();
  const { holder, enrolled } = await enrollNode({ service, clock });
  const honest = [{ kind: "heartbeat", payload: { load: 1 } }];
  const bodyHash = reportBodyHash({ nodeId: NODE, events: honest });
  const out = await service.report({
    nodeId: NODE,
    credential: enrolled.credential,
    proof: proof({ holder, path: "/api/ops/report", bodyHash, ts: clock() }),
    method: "POST",
    path: "/api/ops/report",
    bodyHash: bodyHashOf({ nodeId: NODE, events: [{ kind: "heartbeat", payload: { load: 99 } }] }),
    events: [{ kind: "heartbeat", payload: { load: 99 } }],
  });
  assert.equal(out.ok, false);
  assert.equal(out.code, "PROOF_INVALID");
});

test("revoke：撤登记即生效，下一次上报直接 403（不依赖缓存）", async () => {
  const { service, clock } = makeService();
  const { holder, enrolled } = await enrollNode({ service, clock });
  const events = [{ kind: "heartbeat" }];
  const before = await reportOnce({ service, clock, holder, credential: enrolled.credential, events });
  assert.equal(before.ok, true);

  const revoked = await service.revoke({ nodeId: NODE, reason: "测试" });
  assert.equal(revoked.ok, true);

  const after = await reportOnce({ service, clock, holder, credential: enrolled.credential, events });
  assert.equal(after.ok, false);
  assert.equal(after.http, 403);
  assert.equal(after.code, "IDENTITY_REVOKED");

  const replay = await service.opsNodeEvents({ nodeId: NODE });
  assert.ok(replay.data.some((e) => e.kind === "credential.revoke"), "撤销必须留事件");
});

test("过期凭据：到期后必须轮换，否则 401", async () => {
  const { service, clock, advance } = makeService({ ttlMs: 60_000 });
  const { holder, enrolled } = await enrollNode({ service, clock });
  advance(61_000);
  const out = await reportOnce({ service, clock, holder, credential: enrolled.credential, events: [{ kind: "heartbeat" }] });
  assert.equal(out.ok, false);
  assert.equal(out.code, "CREDENTIAL_EXPIRED");
});

test("rotate：新凭据可用、旧凭据立即失效（序列比对），且留轮换事件", async () => {
  const { service, clock } = makeService();
  const { holder, enrolled } = await enrollNode({ service, clock });
  const bodyHash = bodyHashOf({ nodeId: NODE, newHolderSpki: null });
  const rotated = await service.rotate({
    nodeId: NODE,
    credential: enrolled.credential,
    proof: proof({ holder, path: "/api/ops/rotate", bodyHash, ts: clock() }),
    method: "POST",
    path: "/api/ops/rotate",
    bodyHash,
  });
  assert.equal(rotated.ok, true, JSON.stringify(rotated));
  assert.notEqual(rotated.claims.jti, enrolled.claims.jti);

  const replay = await service.opsNodeEvents({ nodeId: NODE });
  assert.ok(replay.data.some((e) => e.kind === "credential.rotate"));

  const fresh = await reportOnce({ service, clock, holder, credential: rotated.credential, events: [{ kind: "heartbeat" }] });
  assert.equal(fresh.ok, true, JSON.stringify(fresh));

  const stale = await reportOnce({ service, clock, holder, credential: enrolled.credential, events: [{ kind: "heartbeat" }] });
  assert.equal(stale.ok, false);
  assert.equal(stale.code, "CREDENTIAL_SUPERSEDED");
});

test("凭据被挪用（无对应私钥）→ 证明失败", async () => {
  const { service, clock } = makeService();
  const { enrolled } = await enrollNode({ service, clock });
  const thief = generateHolderKey();
  const events = [{ kind: "heartbeat" }];
  const bodyHash = reportBodyHash({ nodeId: NODE, events });
  const out = await service.report({
    nodeId: NODE,
    credential: enrolled.credential,
    proof: buildProof({ privateKey: thief.privateKey, method: "POST", path: "/api/ops/report", bodyHash, ts: clock() }),
    method: "POST",
    path: "/api/ops/report",
    bodyHash,
    events,
  });
  assert.equal(out.ok, false);
  assert.equal(out.code, "PROOF_INVALID");
});

test("账本被改写 → verifyChain 报断点（append-only 可验证）", async () => {
  const { service, clock, db } = makeService();
  const { holder, enrolled } = await enrollNode({ service, clock });
  await reportOnce({
    service,
    clock,
    holder,
    credential: enrolled.credential,
    events: [{ kind: "heartbeat" }, { kind: "service.state", subject: "facet", payload: { state: "running" } }],
  });
  assert.equal((await service.events.verifyChain({ nodeId: NODE })).ok, true);

  db.prepare(`UPDATE node_events SET payload = '{"state":"running","tampered":true}' WHERE kind = 'service.state'`).run();
  const chain = await service.events.verifyChain({ nodeId: NODE });
  assert.equal(chain.ok, false);
  assert.equal(chain.code, "CHAIN_TAMPERED");
});

test("verdict：账本可读但没有节点 → unknown（不画成 ok）", async () => {
  const { service } = makeService();
  await service.ensureSchema();
  const v = await service.opsVerdict({});
  assert.equal(v.data.level, "unknown");
  assert.ok(v.reason, "必须给出降级原因");
});

test("ops.actions：白名单只读动作可读，每项都标明是否改机器", async () => {
  const { service } = makeService();
  await service.ensureSchema();
  const out = await service.opsActions({});
  assert.equal(out.ok, true);
  assert.ok(out.data.length >= 1);
  for (const a of out.data) assert.equal(typeof a.mutating, "boolean");
  assert.ok(
    out.data.some((a) => a.id === "runDiagnostic" && a.mutating === false),
    "首版只开只读诊断：失败了不会让机器更糟",
  );
  const provider = service.providers()["tide-ops-capability/ops.actions"];
  assert.equal(typeof provider, "function");
  assert.ok((await provider({})).data.length >= 1);
});

test("requestAction：白名单外的动作一律拒绝，且不写 action.* 事件", async () => {
  const { service, db } = makeService();
  await service.ensureSchema();
  const denied = await service.requestAction({ nodeId: NODE, action: "installComponent", args: { pkg: "osquery" } });
  assert.equal(denied.ok, false);
  assert.equal(denied.http, 403);
  assert.equal(denied.code, "ACTION_NOT_ALLOWED");
  const noName = await service.requestAction({ nodeId: NODE });
  assert.equal(noName.code, "ACTION_REQUIRED");
  const rows = db.prepare(`SELECT count(*) AS c FROM node_events WHERE kind LIKE 'action.%'`).get();
  assert.equal(Number(rows.c), 0);
});

test("心跳账：上报即落 ops_heartbeats，ops.nodes 判为 online（不进调度账本的机器也能被看见）", async () => {
  const { service, clock, advance } = makeService();
  const { holder, enrolled } = await enrollNode({ service });
  const rep = await reportOnce({
    service,
    clock,
    holder,
    credential: enrolled.credential,
    events: [{ kind: "heartbeat", subject: NODE }],
  });
  assert.equal(rep.ok, true, JSON.stringify(rep));

  const nodes = await service.opsNodes();
  const self = nodes.data.find((n) => n.nodeId === NODE);
  assert.ok(self, JSON.stringify(nodes));
  // 只读调度账本(fleet.work_nodes)时这台机器是"no_heartbeat_ledger"；并读运维心跳账后应判 online
  assert.equal(self.state, "online");
  assert.equal(self.heartbeatLedger, "ops.heartbeats");
  assert.equal(self.evidenceGap, null);

  // 静默超过 staleAfterMs 后必须掉成 silent（在线判定不能只写在注册那一刻）
  advance(10 * 60 * 1000);
  const later = await service.opsNodes();
  assert.equal(later.data.find((n) => n.nodeId === NODE)?.state, "silent");
});

test("一台机器一份登记：同一 nodeId 重复登记是更新凭据，不新增第二份身份", async () => {
  const { service } = makeService();
  await enrollNode({ service });
  const before = await service.opsIdentities();
  assert.equal(before.data.filter((i) => i.nodeId === NODE).length, 1);

  // 换一把持有者公钥重新登记（例如机器重装后重新接入）——必须仍是同一行
  const join2 = await service.issueJoin({ nodeId: NODE, scopes: ["report"] });
  const holder2 = generateHolderKey();
  const again = await service.enroll({ joinToken: join2.token, holderSpki: holder2.holderSpki });
  assert.equal(again.ok, true, JSON.stringify(again));

  const after = await service.opsIdentities();
  const rows = after.data.filter((i) => i.nodeId === NODE);
  assert.equal(rows.length, 1, "同一台机器不能有第二份身份");
  assert.equal(rows[0].holderFingerprint, sha256Hex16(holder2.holderSpki));
});

test("撤销的机器退出 ops.nodes 清单（历史仍在账本里，不进「现在要看的机器」）", async () => {
  const { service } = makeService();
  const { holder, enrolled } = await enrollNode({ service });
  await reportOnce({
    service,
    clock: () => 1_700_000_000_000,
    holder,
    credential: enrolled.credential,
    events: [{ kind: "heartbeat", subject: NODE }],
  });
  assert.ok((await service.opsNodes()).data.some((n) => n.nodeId === NODE));

  await service.revoke({ nodeId: NODE, reason: "e2e 演练结束" });
  const after = await service.opsNodes();
  assert.equal(after.data?.some((n) => n.nodeId === NODE) ?? false, false, "已撤销节点不应再出现在在线清单");
});
