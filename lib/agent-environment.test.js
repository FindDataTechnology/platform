// agent-environment —— per-agent 环境与 per-user 池归属，红绿对照
// (openspec: virtualized-agent-environments, design D8 / spec agent-environment)
//
// 挡的形态：无身份的幽灵环境、同用户多 agent 误共享预算/计量、跨用户混算、
// 能力重复。纯函数。
//
// Run: node --test lib/agent-environment.test.js

import assert from "node:assert/strict";
import { test } from "node:test";

const { createEnvironment, environmentsForUser, poolShadowByUser } = await import("./agent-environment.js");

test("createEnvironment 规整维度并去重能力", () => {
  const e = createEnvironment({ envId: "e1", userId: "u1", agentId: "a1", dims: { memMB: 512, vcpu: 1 }, capabilities: ["browser", "browser", "python"] });
  assert.equal(e.dims.memMB, 512);
  assert.deepEqual(e.capabilities.sort(), ["browser", "python"]);
});

test("缺 envId / userId / agentId 一律拒绝，不造幽灵身份", () => {
  assert.throws(() => createEnvironment({ userId: "u", agentId: "a" }), /envId/);
  assert.throws(() => createEnvironment({ envId: "e", agentId: "a" }), /userId/);
  assert.throws(() => createEnvironment({ envId: "e", userId: "u" }), /agentId/);
});

test("environmentsForUser 只返回该用户的环境", () => {
  const envs = [
    createEnvironment({ envId: "e1", userId: "u1", agentId: "a" }),
    createEnvironment({ envId: "e2", userId: "u1", agentId: "b" }),
    createEnvironment({ envId: "e3", userId: "u2", agentId: "c" }),
  ];
  assert.deepEqual(environmentsForUser(envs, "u1").map((e) => e.envId).sort(), ["e1", "e2"]);
});

test("同用户多 agent：用量各自计入该用户池并聚合", () => {
  const envs = [
    { envId: "e1", userId: "u1", agentId: "a", hot: true, dims: { memMB: 400 } },
    { envId: "e2", userId: "u1", agentId: "b", hot: false, dims: { memMB: 600 } },
  ];
  const shadow = poolShadowByUser(envs, () => ({ memMB: 2000 }));
  assert.equal(shadow.u1.envCount, 2, "两 agent 环境都归到 u1");
  assert.equal(shadow.u1.declaredTotals.memMB, 1000, "按用户聚合");
  assert.equal(shadow.u1.hotFloor.memMB, 400, "热底只算热态");
});

test("跨用户不混算：各自池独立计算", () => {
  const envs = [
    { envId: "e1", userId: "u1", agentId: "a", hot: true, dims: { memMB: 1500 } },
    { envId: "e2", userId: "u2", agentId: "b", hot: true, dims: { memMB: 1500 } },
  ];
  const shadow = poolShadowByUser(envs, () => ({ memMB: 2000 }));
  assert.equal(shadow.u1.hotFloor.memMB, 1500, "u1 只看自己的");
  assert.equal(shadow.u2.hotFloor.memMB, 1500, "u2 只看自己的");
  assert.ok(shadow.u1.vsCap.memMB.ok && shadow.u2.vsCap.memMB.ok, "各用户各自未超上限");
});

test("未知归属归到空键但仍被计数，不静默丢弃", () => {
  const envs = [{ envId: "e1", userId: "", agentId: "a", hot: true, dims: { memMB: 300 } }];
  const shadow = poolShadowByUser(envs, () => ({ memMB: 1000 }));
  assert.equal(shadow[""].envCount, 1);
  assert.equal(shadow[""].hotFloor.memMB, 300);
});
