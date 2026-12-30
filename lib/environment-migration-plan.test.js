// environment-migration-plan —— 迁移决策（排空优先 + 目标/unknown 区分）
// (openspec: virtualized-agent-environments, tasks 3.1-3.3 决策半)
//
// Run: node --test lib/environment-migration-plan.test.js

import assert from "node:assert/strict";
import { test } from "node:test";

const { planMigration } = await import("./environment-migration-plan.js");

const host = (id, extra = {}) => ({ hostId: id, capabilities: { browser: true }, capacity: { memMB: 4096 }, used: { memMB: 0 }, load: 1, ...extra });

test("当前落点合格 → 不迁移", () => {
  const r = planMigration({ envId: "e", currentHostId: "cur", required: { capabilities: ["browser"] }, candidates: [host("cur")] });
  assert.equal(r.migrate, false);
  assert.equal(r.reason, "current_ok");
});

test("当前落点不可用、另有合格目标、空闲 → 迁移到目标", () => {
  const r = planMigration({
    envId: "e", currentHostId: "cur", required: { capabilities: ["browser"] },
    candidates: [host("cur", { capabilities: { browser: false } }), host("alt", { load: 2 })],
  });
  assert.equal(r.migrate, true);
  assert.equal(r.target, "alt");
  assert.equal(r.reason, "move");
});

test("有进行中回合 → 排空优先，不立即迁移但保留目标", () => {
  const r = planMigration({
    envId: "e", currentHostId: "cur", required: { capabilities: ["browser"] }, busy: true,
    candidates: [host("cur", { capabilities: { browser: false } }), host("alt")],
  });
  assert.equal(r.migrate, false);
  assert.equal(r.reason, "drain_first");
  assert.equal(r.target, "alt");
});

test("无合格目标 → no_target", () => {
  const r = planMigration({ envId: "e", currentHostId: "cur", required: { capabilities: ["browser"] }, candidates: [host("cur", { capabilities: { browser: false } })] });
  assert.equal(r.migrate, false);
  assert.equal(r.reason, "no_target");
});

test("候选能力未知 → unknown（不当成可迁）", () => {
  const r = planMigration({ envId: "e", currentHostId: "cur", required: { capabilities: ["browser"] }, candidates: [{ hostId: "cur", capabilities: {} }, { hostId: "x", capabilities: {} }] });
  assert.equal(r.migrate, false);
  assert.equal(r.reason, "unknown");
});
