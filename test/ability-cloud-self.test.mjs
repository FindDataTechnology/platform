// 客户自助面（ability-cloud-self/1）的边界契约。
//
// 这块最容易出的错不是崩溃，而是**语义被读错**：quota=null 被当成"无限"、撤销的设备
// 从列表里消失导致"为什么这台调不了"变成猜谜、快过期的授权看不出快过期。
// 所以这里逐条钉死，而不是只测"能返回 JSON"。
import assert from "node:assert/strict";
import test from "node:test";

import { buildAbilityCloudSelf, grantView, ABILITY_CLOUD_SELF_SCHEMA } from "../lib/ability-cloud-self.js";

const NOW = Date.UTC(2027, 0, 2, 8, 0, 0);

test("quota=null 不等于无限：remaining 保持 null，并有一条明说的 note", () => {
  const self = buildAbilityCloudSelf({
    subject: "u@x",
    grants: [{ abilityId: "a1", version: "1.0.0", tools: ["t1"], quota: null, expiresAt: null }],
    usageOf: () => ({ calls: 7, seconds: 3, lastAt: NOW }),
    now: NOW,
  });
  const g = self.grants[0];
  assert.equal(g.quota, null);
  assert.equal(g.remaining.calls, null, "没设配额就不能报一个数字");
  assert.equal(g.remaining.seconds, null);
  assert.equal(g.exhausted, false, "没有配额维度就不该被判用尽");
  assert.equal(g.used.calls, 7);
  assert.ok(self.notes.some((n) => n.includes("quota=null")), "必须明说 null 不是无限");
});

test("设了配额：remaining 递减到底线为 0，且 exhausted 只为触底的那一维成立", () => {
  const view = grantView(
    { abilityId: "a1", quota: { calls: 10, seconds: null }, tools: [] },
    { calls: 10, seconds: 42, lastAt: NOW },
    NOW,
  );
  assert.deepEqual(view.remaining, { calls: 0, seconds: null });
  assert.equal(view.exhausted, true);

  const partial = grantView(
    { abilityId: "a1", quota: { calls: 10, seconds: 60 }, tools: [] },
    { calls: 3, seconds: 90, lastAt: NOW },
    NOW,
  );
  assert.deepEqual(partial.remaining, { calls: 7, seconds: 0 }, "秒数超了要夹到 0，不能是负数");
  assert.equal(partial.exhausted, true, "任一维度触底即用尽");
});

test("已撤销的设备仍出现在列表里（带 revoked），activeDevices 只数没撤销的", () => {
  const self = buildAbilityCloudSelf({
    subject: "u@x",
    devices: [
      { deviceId: "mbp", name: "MacBook", pairedAt: NOW - 1000, revokedAt: null },
      { deviceId: "old", name: "旧机器", pairedAt: NOW - 5000, revokedAt: NOW - 2000 },
    ],
    now: NOW,
  });
  assert.equal(self.devices.length, 2);
  assert.equal(self.totals.devices, 2);
  assert.equal(self.totals.activeDevices, 1);
  const old = self.devices.find((d) => d.deviceId === "old");
  assert.equal(old.revoked, true);
  assert.equal(old.revokedAt, NOW - 2000);
  assert.ok(self.notes.some((n) => n.includes("已撤销")));
});

test("快过期的授权能看出快过期：expiresInSeconds 是剩余秒，不是时间戳", () => {
  const self = buildAbilityCloudSelf({
    subject: "u@x",
    grants: [{ abilityId: "a1", version: "1.0.0", quota: null, expiresAt: NOW + 90_000 }],
    now: NOW,
  });
  assert.equal(self.grants[0].expiresInSeconds, 90);
  assert.equal(self.grants[0].expiresAt, NOW + 90_000);
});

test("totals 汇总的是使用量，不是授权数乘出来的估算", () => {
  const usage = { a1: { calls: 5, seconds: 10, lastAt: NOW }, a2: { calls: 2, seconds: 1, lastAt: NOW } };
  const self = buildAbilityCloudSelf({
    subject: "u@x",
    grants: [
      { abilityId: "a2", version: "1.0.0", quota: { calls: 10, seconds: null } },
      { abilityId: "a1", version: "2.0.0", quota: null },
    ],
    usageOf: (id) => usage[id],
    now: NOW,
  });
  assert.deepEqual(self.grants.map((g) => g.abilityId), ["a1", "a2"], "按 abilityId 排序，页面才稳定");
  assert.equal(self.totals.calls, 7);
  assert.equal(self.totals.seconds, 11);
  assert.equal(self.totals.grants, 2);
});

test("全是空投影也不炸：schema 固定、totals 为 0、notes 不编造", () => {
  const self = buildAbilityCloudSelf({ subject: "u@x", now: NOW });
  assert.equal(self.schema, ABILITY_CLOUD_SELF_SCHEMA);
  assert.deepEqual(self.devices, []);
  assert.deepEqual(self.grants, []);
  assert.deepEqual(self.totals, { devices: 0, activeDevices: 0, grants: 0, exhaustedGrants: 0, calls: 0, seconds: 0 });
  assert.deepEqual(self.notes, []);
  assert.equal(self.host.profile, "cloud");
});
