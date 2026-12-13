// environment-pool-store —— 用户池上限 + 分配 + pin 的红绿对照
// (openspec: virtualized-agent-environments, tasks 2.2-2.4)
//
// 挡的形态：超上限分配被放行、同一环境重分配重复占额、并发写互相覆盖、
// pin 被调节器覆盖。用 better-sqlite3 :memory: 真跑 SQL。
//
// Run: node --test lib/environment-pool-store.test.js

import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";

const { setPoolCap, getPoolCap, allocateEnvironment, pinDimension, pinnedDimensions, environmentFactsFromStore } = await import("./environment-pool-store.js");

function freshDb() {
  return new Database(":memory:");
}

test("setPoolCap 首次插入 version=1，getPoolCap 读回维度", () => {
  const db = freshDb();
  assert.deepEqual(setPoolCap(db, "u1", { memMB: 2048, vcpu: 4 }), { ok: true, version: 1 });
  const p = getPoolCap(db, "u1");
  assert.equal(p.version, 1);
  assert.equal(p.dims.memMB, 2048);
  assert.equal(p.dims.vcpu, 4);
});

test("版本乐观并发：过期 expectedVersion 被拒，不覆盖", () => {
  const db = freshDb();
  setPoolCap(db, "u1", { memMB: 1000 }); // v1
  const ok = setPoolCap(db, "u1", { memMB: 2000 }, { expectedVersion: 1 });
  assert.deepEqual(ok, { ok: true, version: 2 });
  const stale = setPoolCap(db, "u1", { memMB: 9 }, { expectedVersion: 1 });
  assert.equal(stale.ok, false);
  assert.equal(stale.reason, "version_conflict");
  assert.equal(getPoolCap(db, "u1").dims.memMB, 2000, "冲突写不改值");
});

test("分配在上限内通过", () => {
  const db = freshDb();
  setPoolCap(db, "u1", { memMB: 1000 });
  assert.deepEqual(allocateEnvironment(db, { envId: "e1", userId: "u1", agentId: "a", dims: { memMB: 600 } }), { ok: true });
});

test("超上限分配被拒并报维度", () => {
  const db = freshDb();
  setPoolCap(db, "u1", { memMB: 1000 });
  allocateEnvironment(db, { envId: "e1", userId: "u1", agentId: "a", dims: { memMB: 800 } });
  const r = allocateEnvironment(db, { envId: "e2", userId: "u1", agentId: "b", dims: { memMB: 400 } });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "over_cap");
  assert.ok(r.overflow.some((o) => o.dim === "memMB"));
});

test("同一环境重分配不重复占额", () => {
  const db = freshDb();
  setPoolCap(db, "u1", { memMB: 1000 });
  allocateEnvironment(db, { envId: "e1", userId: "u1", agentId: "a", dims: { memMB: 600 } });
  // Re-allocating e1 to 800 must count only itself once (600→800), not 600+800.
  assert.deepEqual(allocateEnvironment(db, { envId: "e1", userId: "u1", agentId: "a", dims: { memMB: 800 } }), { ok: true });
});

test("无池上限时拒绝分配", () => {
  const db = freshDb();
  const r = allocateEnvironment(db, { envId: "e1", userId: "nobody", agentId: "a", dims: { memMB: 10 } });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "no_pool");
});

test("pin 的维度不被调节器覆盖", () => {
  const db = freshDb();
  setPoolCap(db, "u1", { memMB: 1000 });
  allocateEnvironment(db, { envId: "e1", userId: "u1", agentId: "a", dims: { memMB: 500 } });
  assert.deepEqual(pinDimension(db, "e1", "memMB", true), { ok: true, pinned: ["memMB"] });
  assert.deepEqual(pinnedDimensions(db, "e1"), ["memMB"]);
  // Regulator tries to shrink to 100; pinned memMB keeps 500.
  allocateEnvironment(db, { envId: "e1", userId: "u1", agentId: "a", dims: { memMB: 100 } });
  const facts = environmentFactsFromStore(db, { userId: "u1" });
  assert.equal(facts.find((f) => f.envId === "e1").dims.memMB, 500, "pin 胜出");
});

test("environmentFactsFromStore 产出池影子可用事实（含 hot）", () => {
  const db = freshDb();
  setPoolCap(db, "u1", { memMB: 2048 });
  allocateEnvironment(db, { envId: "e1", userId: "u1", agentId: "a", dims: { memMB: 600 } });
  const facts = environmentFactsFromStore(db, { userId: "u1", isHot: (id) => id === "e1" });
  assert.equal(facts.length, 1);
  assert.equal(facts[0].envId, "e1");
  assert.equal(facts[0].hot, true);
  assert.equal(facts[0].dims.memMB, 600);
});
