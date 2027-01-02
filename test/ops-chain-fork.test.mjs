// lib/node-events —— 链闸与分叉定性（真 sqlite，不 mock）
// (openspec: establish-tide-ops-capability, tasks 2.x / 4.x)
//
// 背景：2027-01-02 机队接入时 win-xinru3-acp 出现一处链断点，取证后确认是
// 两个写者（回滚重装期间新旧代理各跑了一轮）同时读到同一个链头，各自追加一条
// 后继 —— 是并发分叉，不是账本被改写。这组测试钉住两件事：
//   1) 此后同一条链的同一个 prev_hash 只允许挂一个后继（链闸）；
//   2) 校验能把"并发分叉"与"内容被改"分开，前者不该按篡改报警。
//
// Run: node --test test/ops-chain-fork.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";

const { createNodeEventStore, CHAIN_GUARD_SINCE_AT } = await import("../lib/node-events.js");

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

async function makeStore({ hooks = {} } = {}) {
  const db = new Database(":memory:");
  const query = sqliteAdapter(db);
  const store = createNodeEventStore({
    query: (sql, params) => {
      if (hooks.beforeQuery) hooks.beforeQuery(sql, params);
      return query(sql, params);
    },
    exec: query,
  });
  await store.ensureSchema();
  return { db, store, query };
}

const NODE = "win-xinru3-acp";

test("链闸：同一个 prev_hash 下第二条后继被唯一约束挡住", async () => {
  const { db, store } = await makeStore();
  const now = CHAIN_GUARD_SINCE_AT + 10_000;
  const [first] = await store.append({ nodeId: NODE, events: [{ kind: "heartbeat", subject: "x" }], now });

  // 模拟另一个写者拿着同一个链头（null → first.hash 的竞争：这里直接拿 first 的 prev_hash）
  const head = db.prepare("SELECT prev_hash FROM node_events WHERE hash = ?").get(first.hash).prev_hash;
  const rival = store.rowHash({ prevHash: head, nodeId: NODE, at: now + 500, kind: "heartbeat", subject: "y", severity: "info", payload: null });
  assert.throws(
    () => db.prepare(
      `INSERT INTO node_events (node_id, at, kind, subject, severity, payload, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(NODE, now + 500, "heartbeat", "y", "info", null, head, rival),
    /UNIQUE constraint failed/,
  );
});

test("并发写：第二个写者撞唯一冲突后重读链头，链保持连续", async () => {
  const now = CHAIN_GUARD_SINCE_AT + 20_000;
  let injected = false;
  const { store, db } = await makeStore({
    hooks: {
      beforeQuery: (sql, params) => {
        // 第一次 INSERT 之前，插一条"对手"事件抢走这个链头
        if (injected || !/^INSERT INTO node_events/i.test(sql.trim())) return;
        injected = true;
        const prev = db.prepare("SELECT hash FROM node_events WHERE node_id = ? ORDER BY at DESC LIMIT 1").get(NODE);
        const rivalAt = now + 1;
        const rivalHash = store.rowHash({
          prevHash: prev?.hash ?? null, nodeId: NODE, at: rivalAt, kind: "heartbeat", subject: "rival", severity: "info", payload: null,
        });
        db.prepare(
          `INSERT INTO node_events (node_id, at, kind, subject, severity, payload, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(NODE, rivalAt, "heartbeat", "rival", "info", null, prev?.hash ?? null, rivalHash);
      },
    },
  });

  const written = await store.append({
    nodeId: NODE,
    events: [{ kind: "heartbeat", subject: "a" }, { kind: "disk.pressure", subject: "C:" }],
    now,
  });
  assert.equal(written.length, 2);
  assert.equal(injected, true, "对手事件确实插入过");
  const chain = await store.verifyChain({ nodeId: NODE });
  assert.equal(chain.ok, true, JSON.stringify(chain));
  assert.equal(chain.checked, 3);
});

test("并发分叉（历史遗留，guard 之前写入）判为 CHAIN_FORK，不判改写", async () => {
  const { db, store } = await makeStore();
  const t0 = CHAIN_GUARD_SINCE_AT - 100_000; // 早于链闸生效时刻，绕开唯一索引
  const h1 = store.rowHash({ prevHash: null, nodeId: NODE, at: t0, kind: "heartbeat", subject: null, severity: "info", payload: null });
  const h2 = store.rowHash({ prevHash: h1, nodeId: NODE, at: t0 + 1, kind: "heartbeat", subject: null, severity: "info", payload: null });
  const hFork = store.rowHash({ prevHash: h1, nodeId: NODE, at: t0 + 2, kind: "heartbeat", subject: "fork", severity: "info", payload: null });
  const ins = db.prepare(
    `INSERT INTO node_events (node_id, at, kind, subject, severity, payload, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  ins.run(NODE, t0, "heartbeat", null, "info", null, null, h1);
  ins.run(NODE, t0 + 1, "heartbeat", null, "info", null, h1, h2);
  ins.run(NODE, t0 + 2, "heartbeat", "fork", "info", null, h1, hFork);

  const chain = await store.verifyChain({ nodeId: NODE });
  assert.equal(chain.ok, false);
  assert.equal(chain.code, "CHAIN_FORK");
  assert.equal(chain.at, t0 + 2);
  assert.equal(chain.forkOf, h1);
});

test("改写内容仍然判 CHAIN_TAMPERED（分叉定性不放宽篡改检测）", async () => {
  const { db, store } = await makeStore();
  const now = CHAIN_GUARD_SINCE_AT + 30_000;
  await store.append({ nodeId: NODE, events: [{ kind: "service.state", subject: "docker", severity: "warn" }], now });
  db.prepare(`UPDATE node_events SET severity = 'info' WHERE node_id = ?`).run(NODE);

  const chain = await store.verifyChain({ nodeId: NODE });
  assert.equal(chain.ok, false);
  assert.equal(chain.code, "CHAIN_TAMPERED");
});

test("prev_hash 指向链上不存在的 hash → CHAIN_BROKEN（被删/被换）", async () => {
  const { db, store } = await makeStore();
  const t0 = CHAIN_GUARD_SINCE_AT - 50_000;
  const ghost = "0".repeat(64);
  const h = store.rowHash({ prevHash: ghost, nodeId: NODE, at: t0, kind: "heartbeat", subject: null, severity: "info", payload: null });
  db.prepare(
    `INSERT INTO node_events (node_id, at, kind, subject, severity, payload, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(NODE, t0, "heartbeat", null, "info", null, ghost, h);

  const chain = await store.verifyChain({ nodeId: NODE });
  assert.equal(chain.ok, false);
  assert.equal(chain.code, "CHAIN_BROKEN");
});
