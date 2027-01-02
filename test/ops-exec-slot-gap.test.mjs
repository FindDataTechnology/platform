// lib/ops-service —— "在线但没事件"要分两种（真 sqlite，不 mock）
// (openspec: establish-tide-ops-capability, tasks 2.x / 4.x)
//
// 机队里同时存在两种"在线但账本里没有事件"的机器：
//   1) 装了代理、有身份，但一轮也没报上来 → 真缺口，判定必须报；
//   2) 只是调度账本里的执行位（同一台物理机的第二个 harness、纯调度节点），
//      本来就没有 ops 身份 → 机器状态由同机的兄弟节点代表，不该长期把判定染红。
// 这组测试钉住两者的区分，防止"为了看起来全绿"把第 1 种也一起吞掉。
//
// Run: node --test test/ops-exec-slot-gap.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";

const { createOpsService } = await import("../lib/ops-service.js");
const { generateHolderKey } = await import("../lib/node-identity.js");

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
  let clock = 1_700_000_000_000;
  db.exec(`CREATE TABLE work_nodes (node_id TEXT PRIMARY KEY, heartbeat_at BIGINT, json TEXT)`);
  const service = createOpsService({ query: sqliteAdapter(db), now: () => clock });
  return { db, service, clock: () => clock, advance: (ms) => (clock += ms) };
}

const insWorkNode = (db, nodeId, at) =>
  db.prepare(`INSERT INTO work_nodes (node_id, heartbeat_at, json) VALUES (?, ?, '{}')`).run(nodeId, at);

test("调度账本里的执行位（没有 ops 身份）→ no_agent，但不进 verdict 的缺口", async () => {
  const { db, service, clock } = makeService();
  await service.ensureSchema();
  insWorkNode(db, "win-admin-desktop-acp", clock());

  const nodes = await service.opsNodes();
  const slot = nodes.data.find((n) => n.nodeId === "win-admin-desktop-acp");
  assert.equal(slot.state, "online");
  assert.equal(slot.identityStatus, "none");
  assert.equal(slot.evidenceGap, "no_agent");

  const verdict = await service.opsVerdict();
  const ids = (verdict.data.items ?? []).map((i) => i.id);
  assert.equal(ids.includes("events-missing"), false, `不该报缺口：${JSON.stringify(verdict.data.items)}`);
});

test("有身份、心跳在、但一轮事件都没有 → agent_no_events，verdict 必须报 degraded", async () => {
  const { db, service, clock } = makeService();
  await service.ensureSchema();
  const join = await service.issueJoin({ nodeId: "win-xinru3-acp", scopes: ["report"] });
  const holder = generateHolderKey();
  const enrolled = await service.enroll({ joinToken: join.token, holderSpki: holder.holderSpki });
  assert.equal(enrolled.ok, true, JSON.stringify(enrolled));

  // 心跳账里有它（在线），但事件账本里一条也没有。
  // 登记本身会写一条 identity.enroll（正常），这里删掉它来模拟"装了代理、一轮也没报"。
  db.prepare(`DELETE FROM node_events WHERE node_id = ?`).run("win-xinru3-acp");
  db.prepare(`INSERT INTO ops_heartbeats (node_id, last_at, platform, updated_at) VALUES (?, ?, ?, ?)`)
    .run("win-xinru3-acp", clock(), "win32", clock());

  const nodes = await service.opsNodes();
  const row = nodes.data.find((n) => n.nodeId === "win-xinru3-acp");
  assert.ok(row, JSON.stringify(nodes.data.map((n) => n.nodeId)));
  assert.equal(row.state, "online");
  assert.equal(row.identityStatus, "active");
  assert.equal(row.evidenceGap, "agent_no_events");

  const verdict = await service.opsVerdict();
  const gap = (verdict.data.items ?? []).find((i) => i.id === "events-missing");
  assert.ok(gap, `有身份没事件必须进判定：${JSON.stringify(verdict.data.items)}`);
  assert.equal(gap.level, "degraded");
});
