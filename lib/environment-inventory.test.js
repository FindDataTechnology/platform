// environment-inventory —— cell 行到环境事实的映射，红绿对照
// (openspec: virtualized-agent-environments, task 1.1)
//
// 挡的形态：把非 running 当成占物理、字节单位算错、半行造出幽灵环境、
// 输入顺序影响读面。纯函数。
//
// Run: node --test lib/environment-inventory.test.js

import assert from "node:assert/strict";
import { test } from "node:test";

const { environmentFactFromCell, environmentFactsFromCells, bytesToMB } = await import("./environment-inventory.js");
const { computePoolShadow } = await import("./environment-pool.js");

test("running cell 是热态，内存按 lastFootprintBytes 折算", () => {
  const f = environmentFactFromCell({ cellId: "c1", ownerEmail: "a@x", state: "running", lastFootprintBytes: 512 * 1024 * 1024 });
  assert.equal(f.hot, true);
  assert.equal(f.dims.memMB, 512);
  assert.equal(f.owner, "a@x");
});

test("非 running 状态不是热态（starting/stopping/error/unbound）", () => {
  for (const state of ["starting", "stopping", "error", "unbound"]) {
    assert.equal(environmentFactFromCell({ cellId: "c", state }).hot, false, state);
  }
});

test("无 lastFootprintBytes 或无运行态时内存为 0，不报 NaN", () => {
  const f = environmentFactFromCell({ cellId: "c", state: "unbound" });
  assert.equal(f.dims.memMB, 0);
  assert.ok(Number.isFinite(f.dims.memMB));
});

test("缺 cellId 的行不造幽灵环境", () => {
  assert.equal(environmentFactFromCell({ state: "running" }), null);
  assert.equal(environmentFactFromCell({}), null);
  assert.equal(environmentFactFromCell(null), null);
});

test("清单按 envId 排序，与输入顺序无关", () => {
  const out = environmentFactsFromCells([
    { cellId: "b", state: "running" },
    { cellId: "a", state: "running" },
    { state: "running" }, // 无 id，应被丢
  ]);
  assert.deepEqual(out.map((e) => e.envId), ["a", "b"]);
});

test("字节折算：边界与非正数不越界", () => {
  assert.equal(bytesToMB(0), 0);
  assert.equal(bytesToMB(-5), 0);
  assert.equal(bytesToMB(NaN), 0);
  assert.equal(bytesToMB(1024 * 1024), 1);
});

test("接入池影子：热底只来自 running 行的内存", () => {
  const facts = environmentFactsFromCells([
    { cellId: "hot", state: "running", lastFootprintBytes: 400 * 1024 * 1024 },
    { cellId: "cold", state: "unbound", lastFootprintBytes: 900 * 1024 * 1024 },
  ]);
  const r = computePoolShadow({ environments: facts, pool: { memMB: 2000 } });
  assert.equal(r.hotFloor.memMB, 400, "冷态虽有 footprint 但不占物理");
  assert.equal(r.declaredTotals.memMB, 1300);
});
