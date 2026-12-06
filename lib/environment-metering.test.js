// environment-metering —— 按 env 分摊 + 按用户聚合
// (openspec: virtualized-agent-environments, task 4.2)
//
// Run: node --test lib/environment-metering.test.js

import assert from "node:assert/strict";
import { test } from "node:test";

const { allocateUsageByEnv, turnUsageToEnvRow } = await import("./environment-metering.js");

test("按 envId 汇总用量，并按 userId 聚合", () => {
  const rows = [
    { envId: "e1", userId: "u1", cpuSeconds: 10, memGbHours: 2, budgetMicros: 300000 },
    { envId: "e1", userId: "u1", cpuSeconds: 5, memGbHours: 1, budgetMicros: 200000 },
    { envId: "e2", userId: "u1", cpuSeconds: 7, memGbHours: 3 },
    { envId: "e3", userId: "u2", cpuSeconds: 1 },
  ];
  const { byEnv, byUser } = allocateUsageByEnv(rows);
  assert.equal(byEnv.e1.cpuSeconds, 15);
  assert.equal(byEnv.e1.memGbHours, 3);
  assert.equal(byEnv.e1.budgetMicros, 500000);
  assert.equal(byEnv.e2.cpuSeconds, 7);
  assert.equal(byUser.u1.cpuSeconds, 22, "u1 = e1+e2");
  assert.equal(byUser.u1.memGbHours, 6);
  assert.equal(byUser.u2.cpuSeconds, 1);
});

test("无 envId 的行不进账，不归属幽灵", () => {
  const { byEnv } = allocateUsageByEnv([{ userId: "u1", cpuSeconds: 99 }, { envId: "", cpuSeconds: 1 }]);
  assert.deepEqual(byEnv, {});
});

test("整数累加，无浮点漂移", () => {
  const { byEnv } = allocateUsageByEnv([
    { envId: "e", userId: "u", budgetMicros: 333333 },
    { envId: "e", userId: "u", budgetMicros: 333333 },
    { envId: "e", userId: "u", budgetMicros: 333334 },
  ]);
  assert.equal(byEnv.e.budgetMicros, 1000000);
});

test("turnUsageToEnvRow：cpu_ms→秒、mem_mb_ms→GB·h，带 env/user 归属", () => {
  // 512MB 常驻 1 小时 = 512*3.6e6 MB·ms = 0.5 GB·h；1.5s CPU。
  const row = turnUsageToEnvRow({ envId: "e1", userId: "u1", usage: { cpu_ms: 1500, mem_mb_ms: 512 * 3_600_000 } });
  assert.equal(row.envId, "e1");
  assert.equal(row.userId, "u1");
  assert.equal(row.cpuSeconds, 1.5);
  assert.ok(Math.abs(row.memGbHours - 0.5) < 1e-9);
});

test("turnUsageToEnvRow：无 envId 或无用量 → null，不造零行", () => {
  assert.equal(turnUsageToEnvRow({ usage: { cpu_ms: 1 } }), null);
  assert.equal(turnUsageToEnvRow({ envId: "e" }), null);
  assert.equal(turnUsageToEnvRow({ envId: "e", usage: {} }), null);
});
