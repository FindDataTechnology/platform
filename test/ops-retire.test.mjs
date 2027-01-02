// lib/ops-service —— 退役机器不再参与在编判定（真 sqlite，不 mock）
// (openspec: establish-tide-ops-capability, tasks 12.x)
//
// 一台机器撤了、换了、或者是误注册留下的空壳，账本里的历史删不得（append-only）。
// 但如果它继续参与"谁静默 / 谁没事件"的判定，判定就永远挂在 degraded 上，真正要看的问题被淹掉。
// 退役 = 从在编机队里摘出去，历史留着备查；和链断点结案是同一个道理。
//
// Run: node --test test/ops-retire.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";

const { createOpsService } = await import("../lib/ops-service.js");

const LIVE = "node-live";   // 在编、但这台报了静默
const HEALTHY = "node-healthy"; // 在编且新鲜：留着它，判定才走 nodes-silent 而不是"池内全静默"
const GHOST = "cheap4";    // 误注册的空壳：同一个 IP、不同的 nodeId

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
    // pg 的 DELETE 会给 rowCount，sqlite 给 changes；适配层要把它带出去，
    // 否则"复员删掉了 1 条"在 CLI 上显示成 0，看起来像没生效。
    const info = stmt.run(...ordered);
    return { rows: [], rowCount: info.changes };
  };
}

function makeService() {
  const db = new Database(":memory:");
  let clock = 1_798_870_000_000;
  const service = createOpsService({ query: sqliteAdapter(db), now: () => clock });
  return { db, service, setClock: (v) => (clock = v) };
}

const NOW = 1_798_870_000_000;

/** 往心跳账里放一台机器：last_at 越早越静默。 */
function seedBeat({ db, nodeId, at }) {
  db.prepare(
    `INSERT INTO ops_heartbeats (node_id, last_at, platform, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (node_id) DO UPDATE SET last_at = EXCLUDED.last_at`,
  ).run(nodeId, at, "linux", at);
}

const STALE = NOW - 30 * 60 * 1000;

test("在编的静默机器会举牌（对照组）", async () => {
  const { db, service } = makeService();
  await service.ensureSchema();
  seedBeat({ db, nodeId: GHOST, at: STALE });
  seedBeat({ db, nodeId: HEALTHY, at: NOW });
  const v = await service.opsVerdict();
  const item = (v.data.items ?? []).find((i) => i.id === "nodes-silent");
  assert.ok(item, JSON.stringify(v.data.items));
  assert.equal(v.data.level, "degraded");
  assert.match(item.evidence, new RegExp(GHOST));
});

test("退役之后不再举牌，且退役记录在返回里留痕", async () => {
  const { db, service } = makeService();
  await service.ensureSchema();
  seedBeat({ db, nodeId: GHOST, at: STALE });
  seedBeat({ db, nodeId: HEALTHY, at: NOW });

  const retired = await service.retireNode({ nodeId: GHOST, note: "误注册空壳：改名前 enroll 产生了重复节点" });
  assert.equal(retired.ok, true, JSON.stringify(retired));

  const v = await service.opsVerdict();
  assert.equal((v.data.items ?? []).some((i) => i.id === "nodes-silent"), false, JSON.stringify(v.data.items));
  assert.equal(v.data.level, "ok");
  assert.equal(v.data.retired.length, 1);
  assert.equal(v.data.retired[0].nodeId, GHOST);
  assert.match(v.data.retired[0].note, /误注册/);
  // 依据里要写清还读了退役表，否则读者无从复查
  assert.ok((v.sources ?? []).some((s) => s.id === "fleet.ops_retired_nodes"), JSON.stringify(v.sources));
});

test("退役只影响那一台：别的在编机器静默照样报", async () => {
  const { db, service } = makeService();
  await service.ensureSchema();
  seedBeat({ db, nodeId: GHOST, at: STALE });
  seedBeat({ db, nodeId: LIVE, at: STALE });
  seedBeat({ db, nodeId: HEALTHY, at: NOW });

  await service.retireNode({ nodeId: GHOST, note: "退掉空壳" });
  const v = await service.opsVerdict();
  const item = (v.data.items ?? []).find((i) => i.id === "nodes-silent");
  assert.ok(item, JSON.stringify(v.data.items));
  assert.match(item.evidence, new RegExp(LIVE));
  assert.equal(item.evidence.includes(GHOST), false);
});

test("复员后重新参与判定（退错了能撤销）", async () => {
  const { db, service } = makeService();
  await service.ensureSchema();
  seedBeat({ db, nodeId: GHOST, at: STALE });
  seedBeat({ db, nodeId: HEALTHY, at: NOW });
  await service.retireNode({ nodeId: GHOST, note: "先退" });
  assert.equal((await service.opsVerdict()).data.level, "ok");

  const back = await service.reinstateNode({ nodeId: GHOST });
  assert.equal(back.ok, true);
  assert.equal(back.removed, 1);
  const v = await service.opsVerdict();
  // 只有这一台在编、且它就是静默的那台 → 走"池内全静默"分支（incident），不是 degraded。
  // 这里只关心"复员后重新参与判定"，不把等级绑死。
  assert.notEqual(v.data.level, "ok", JSON.stringify(v.data.items));
  assert.ok((v.data.items ?? []).some((i) => String(i.evidence).includes(GHOST) || i.id === "pool-offline"), JSON.stringify(v.data.items));
  assert.equal((await service.listRetiredNodes()).data.length, 0);
});
