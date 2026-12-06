// environment-placement —— 能力三态 + 池容量 + 迁移目标，红绿对照
// (openspec: virtualized-agent-environments, tasks 3.1/3.2)
//
// 挡的形态：能力未知被当合格、容量不足与能力不匹配混淆、当前落点坏了却不给迁移目标、
// 择优不可解释、探针过期仍合格。纯函数。
//
// Run: node --test lib/environment-placement.test.js

import assert from "node:assert/strict";
import { test } from "node:test";

const { placeEnvironment } = await import("./environment-placement.js");

const host = (id, extra = {}) => ({ hostId: id, capabilities: { browser: true }, capacity: { memMB: 4096 }, used: { memMB: 0 }, load: 1, ...extra });

test("都合格时按负载择优", () => {
  const r = placeEnvironment({ required: { capabilities: ["browser"] }, candidates: [host("a", { load: 5 }), host("b", { load: 1 })] });
  assert.equal(r.chosen, "b");
  assert.equal(r.verdict, "eligible");
});

test("缺能力明确不匹配并点名缺项", () => {
  const r = placeEnvironment({ required: { capabilities: ["browser"] }, candidates: [host("a", { capabilities: { browser: false } })] });
  assert.equal(r.chosen, null);
  assert.equal(r.verdict, "ineligible");
  assert.deepEqual(r.reasons.find((x) => x.hostId === "a").missing, ["browser"]);
});

test("能力未知不算合格：只有未知候选时整体 unknown", () => {
  const r = placeEnvironment({ required: { capabilities: ["browser"] }, candidates: [host("a", { capabilities: {} })] });
  assert.equal(r.chosen, null);
  assert.equal(r.verdict, "unknown");
});

test("能力合格但池容量不足：与能力不匹配可区分", () => {
  const r = placeEnvironment({ required: { capabilities: ["browser"], dims: { memMB: 3000 } }, candidates: [host("a", { capacity: { memMB: 4096 }, used: { memMB: 2000 } })] });
  const reason = r.reasons.find((x) => x.hostId === "a");
  assert.equal(reason.reason, "capacity_short");
  assert.equal(reason.reason !== "capability_missing", true);
  assert.equal(r.chosen, null);
});

test("探针过期退化为未知", () => {
  const r = placeEnvironment({ required: { capabilities: ["browser"] }, candidates: [host("a", { probedAt: 1000 })], now: 100000, staleMs: 5000 });
  assert.equal(r.verdict, "unknown");
});

test("当前主机合格则粘滞不迁", () => {
  const r = placeEnvironment({ required: { capabilities: ["browser"] }, candidates: [host("cur", { load: 9 }), host("other", { load: 1 })], currentHostId: "cur" });
  assert.equal(r.currentOk, true);
  assert.equal(r.chosen, "cur", "粘滞优先于更低负载");
  assert.equal(r.migrationTarget, null);
});

test("当前主机不可用时给出迁移目标", () => {
  const r = placeEnvironment({
    required: { capabilities: ["browser"] },
    candidates: [host("cur", { capabilities: { browser: false } }), host("other", { load: 2 })],
    currentHostId: "cur",
  });
  assert.equal(r.currentOk, false);
  assert.equal(r.migrationTarget, "other");
  assert.equal(r.chosen, "other");
});

test("无候选时判不匹配、不派随机主机", () => {
  const r = placeEnvironment({ required: { capabilities: ["browser"] }, candidates: [] });
  assert.equal(r.chosen, null);
  assert.equal(r.verdict, "ineligible");
});

test("无能力与维度要求时任一候选合格", () => {
  const r = placeEnvironment({ required: {}, candidates: [host("a", { capabilities: {} })] });
  assert.equal(r.verdict, "eligible");
  assert.equal(r.chosen, "a");
});
