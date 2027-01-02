// lib/ops-service —— 链断点结案（真 sqlite，不 mock）
// (openspec: establish-tide-ops-capability, tasks 2.x / 4.x)
//
// 并发写留下的历史分叉是既成事实（append-only 不改旧行）。取证完必须能"结案"，
// 否则同一条永久挂在 degraded 上，把新问题淹掉。但结案必须是精确的：
// 只对 (nodeId, at, code) 那一条生效，同一台机器出现新的分叉照样报。
//
// Run: node --test test/ops-chain-ack.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";

const { createOpsService } = await import("../lib/ops-service.js");

const NODE = "win-xinru3-acp";
const FENCE = 1_798_857_000_000; // 链闸生效时刻（早于它写入的分叉绕开唯一索引）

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

function makeService() {
  const db = new Database(":memory:");
  let clock = FENCE + 60_000;
  const service = createOpsService({ query: sqliteAdapter(db), now: () => clock });
  return { db, service, clock: () => clock, setClock: (v) => (clock = v) };
}

/** 造一段"并发写留下的分叉"：两条后继挂在同一个 prev_hash 上。 */
async function seedFork({ db, service, at, prevHash = null }) {
  await service.ensureSchema();
  const rowHash = service.events.rowHash;
  const h1 = rowHash({ prevHash, nodeId: NODE, at, kind: "heartbeat", subject: null, severity: "info", payload: null });
  const h2 = rowHash({ prevHash: h1, nodeId: NODE, at: at + 1, kind: "heartbeat", subject: null, severity: "info", payload: null });
  const hFork = rowHash({ prevHash: h1, nodeId: NODE, at: at + 2, kind: "heartbeat", subject: "fork", severity: "info", payload: null });
  const ins = db.prepare(
    `INSERT INTO node_events (node_id, at, kind, subject, severity, payload, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  ins.run(NODE, at, "heartbeat", null, "info", null, prevHash, h1);
  ins.run(NODE, at + 1, "heartbeat", null, "info", null, h1, h2);
  ins.run(NODE, at + 2, "heartbeat", "fork", "info", null, h1, hFork);
  // 心跳账里有它（否则不在判定清单里）；第二次造分叉时换成 upsert
  db.prepare(
    `INSERT INTO ops_heartbeats (node_id, last_at, platform, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (node_id) DO UPDATE SET last_at = EXCLUDED.last_at`,
  ).run(NODE, FENCE + 60_000, "win32", FENCE + 60_000);
  return { h1 };
}

test("未结案的分叉会举牌（degraded），并带出断点位置", async () => {
  const { db, service } = makeService();
  await seedFork({ db, service, at: FENCE - 100_000 });

  const verdict = await service.opsVerdict();
  const item = (verdict.data.items ?? []).find((i) => i.id === `chain-${NODE}`);
  assert.ok(item, JSON.stringify(verdict.data.items));
  assert.equal(item.level, "degraded");
  assert.equal(verdict.data.level, "degraded");
});

test("结案后不再举牌，但留痕在 acknowledged 里", async () => {
  const { db, service } = makeService();
  const { h1 } = await seedFork({ db, service, at: FENCE - 100_000 });
  const before = await service.opsVerdict();
  const forkAt = ((before.data.items ?? []).find((i) => i.id === `chain-${NODE}`)?.evidence.match(/在 (\d+) 处/) ?? [])[1];

  const ack = await service.ackChain({ nodeId: NODE, at: Number(forkAt), code: "CHAIN_FORK", forkOf: h1, note: "回滚重装期间两份代理同时写，非改写" });
  assert.equal(ack.ok, true, JSON.stringify(ack));

  const after = await service.opsVerdict();
  assert.equal((after.data.items ?? []).some((i) => i.id === `chain-${NODE}`), false, JSON.stringify(after.data.items));
  assert.equal(after.data.acknowledged.length, 1);
  assert.equal(after.data.acknowledged[0].code, "CHAIN_FORK");
  assert.equal(after.data.level, "ok");

  const listed = await service.listChainAcks({ nodeId: NODE });
  assert.equal(listed.data.length, 1);
  assert.match(listed.data[0].note, /回滚重装/);
});

test("结案是精确的：同一台机器上另一处新分叉照样举牌", async () => {
  const { db, service } = makeService();
  await seedFork({ db, service, at: FENCE - 100_000 });
  const first = await service.opsVerdict();
  const firstAt = Number(((first.data.items ?? []).find((i) => i.id === `chain-${NODE}`)?.evidence.match(/在 (\d+) 处/) ?? [])[1]);
  await service.ackChain({ nodeId: NODE, at: firstAt, code: "CHAIN_FORK", note: "第一处" });

  // 在链尾之后再造一处新分叉（prev 指向当前链尾），验证"结案"只对具体那一处生效
  const tail = db.prepare(`SELECT hash FROM node_events WHERE node_id = ? ORDER BY at DESC LIMIT 1`).get(NODE).hash;
  await seedFork({ db, service, at: FENCE - 50_000, prevHash: tail });

  const second = await service.opsVerdict();
  const item = (second.data.items ?? []).find((i) => i.id === `chain-${NODE}`);
  assert.ok(item, `新分叉必须报：${JSON.stringify(second.data.items)}`);
  assert.equal(second.data.level, "degraded");
});
