// environment-pool —— 影子账本的红绿对照
// (openspec: virtualized-agent-environments, design D3 / spec environment-pool)
//
// 每条都在挡一种「池子读数骗人」的形态：冷态冒充占物理、超卖沉默、浮点钱漂移、
// 缺维度把求和弄成 NaN。纯函数，无 IO。
//
// Run: node --test lib/environment-pool.test.js

import assert from "node:assert/strict";
import { test } from "node:test";

const { computePoolShadow, allocationOverflow, ALERT_RATIO } = await import("./environment-pool.js");

test("热底只算热态：冷态占声明额度但不占真实物理", () => {
  const envs = [
    { envId: "a", hot: true, dims: { memMB: 512, vcpu: 1 } },
    { envId: "b", hot: false, dims: { memMB: 512, vcpu: 1 } },
  ];
  const r = computePoolShadow({ environments: envs, pool: { memMB: 4096, vcpu: 8 } });
  assert.equal(r.declaredTotals.memMB, 1024, "声明总量含冷态");
  assert.equal(r.hotFloor.memMB, 512, "热底只含热态");
  assert.equal(r.hotCount, 1);
  assert.equal(r.envCount, 2);
});

test("空池不炸：零环境、零上限时比例为 0 而非 NaN", () => {
  const r = computePoolShadow({});
  assert.equal(r.envCount, 0);
  assert.equal(r.vsCap.memMB.ratio, 0);
  assert.deepEqual(r.alerts, []);
  assert.deepEqual(r.overCap, []);
});

test("热集逼近上限：告警点名 top 占用环境，按内存降序", () => {
  const envs = [
    { envId: "small", hot: true, dims: { memMB: 100 } },
    { envId: "big", hot: true, dims: { memMB: 800 } },
    { envId: "mid", hot: true, dims: { memMB: 100 } },
  ];
  // 1000 上限，热集 1000 -> ratio 1.0 >= ALERT_RATIO
  const r = computePoolShadow({ environments: envs, pool: { memMB: 1000 } });
  assert.ok(r.vsCap.memMB.ratio >= ALERT_RATIO);
  assert.ok(r.alerts.some((a) => a.dim === "memMB" && a.code === "hot_floor_near_cap"));
  assert.deepEqual(r.topConsumers.map((e) => e.envId), ["big", "small", "mid"]);
});

test("超卖但物理未超：overCap 如实暴露，且不误报为 near_cap 告警", () => {
  // 声明 3000 > 上限 2000（超卖），但只有一个是热的 500（物理远低于上限）
  const envs = [
    { envId: "h", hot: true, dims: { memMB: 500 } },
    { envId: "c1", hot: false, dims: { memMB: 1250 } },
    { envId: "c2", hot: false, dims: { memMB: 1250 } },
  ];
  const r = computePoolShadow({ environments: envs, pool: { memMB: 2000 } });
  assert.ok(r.overCap.some((o) => o.dim === "memMB" && o.over === 1000), "超卖被暴露");
  assert.ok(!r.alerts.some((a) => a.dim === "memMB" && a.code === "hot_floor_near_cap"), "物理未超不报 near_cap");
});

test("缺维度与 NaN 当 0，不污染求和", () => {
  const envs = [
    { envId: "a", hot: true, dims: { memMB: NaN, vcpu: 2 } },
    { envId: "b", hot: true, dims: {} },
  ];
  const r = computePoolShadow({ environments: envs, pool: { memMB: 100, vcpu: 8 } });
  assert.equal(r.declaredTotals.memMB, 0);
  assert.equal(r.hotFloor.vcpu, 2);
  assert.ok(Number.isFinite(r.declaredTotals.memMB));
});

test("钱用整数微-美元累加：不出现浮点漂移丢额度", () => {
  const envs = [
    { envId: "a", hot: true, dims: { budgetMicros: 333333 } },
    { envId: "b", hot: true, dims: { budgetMicros: 333333 } },
    { envId: "c", hot: true, dims: { budgetMicros: 333334 } },
  ];
  const r = computePoolShadow({ environments: envs, pool: { budgetMicros: 1000000 } });
  assert.equal(r.hotFloor.budgetMicros, 1000000, "恰好装满，整除无漂移");
  assert.ok(r.vsCap.budgetMicros.ok);
});

test("超总量拒绝：新增使某维度超上限则点名该维度", () => {
  const existing = [{ dims: { memMB: 1500, vcpu: 4 } }];
  const over = allocationOverflow({ memMB: 800, vcpu: 1 }, existing, { memMB: 2000, vcpu: 8 });
  assert.deepEqual(over.map((o) => o.dim), ["memMB"]);
  assert.equal(over[0].over, 300);
});

test("未超总量时 allocationOverflow 返回空数组", () => {
  const existing = [{ dims: { memMB: 500 } }];
  const over = allocationOverflow({ memMB: 500 }, existing, { memMB: 2000 });
  assert.deepEqual(over, []);
});
