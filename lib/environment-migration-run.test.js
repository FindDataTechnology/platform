// environment-migration-run —— 迁移执行（排空/快照/重建/恢复/回滚）
// (openspec: virtualized-agent-environments, task 3.3 执行半；适配器注入)
//
// Run: node --test lib/environment-migration-run.test.js

import assert from "node:assert/strict";
import { test } from "node:test";

const { runMigration } = await import("./environment-migration-run.js");

const host = (id, extra = {}) => ({ hostId: id, capabilities: { browser: true }, capacity: { memMB: 4096 }, used: { memMB: 0 }, load: 1, ...extra });
const dead = [host("cur", { capabilities: { browser: false } }), host("alt", { load: 2 })];
const req = { capabilities: ["browser"] };

function okAdapters(log = []) {
  return {
    snapshot: async (e) => { log.push("snapshot"); return { ok: true, ref: `snap:${e}` }; },
    provision: async (e, t) => { log.push(`provision:${t}`); return { ok: true, id: `prov:${e}` }; },
    restore: async (e, ref) => { log.push(`restore:${ref}`); return { ok: true, env: e }; },
    resume: async (e) => { log.push("resume"); return { ok: true, env: e }; },
    discard: async () => { log.push("discard"); },
    release: async () => { log.push("release"); },
  };
}

test("正常迁移：快照→重建→恢复→resume 顺序执行", async () => {
  const log = [];
  const r = await runMigration({ envId: "e", currentHostId: "cur", required: req, candidates: dead, adapters: okAdapters(log) });
  assert.equal(r.moved, true);
  assert.equal(r.target, "alt");
  assert.equal(r.snapshotRef, "snap:e");
  assert.deepEqual(log, ["snapshot", "provision:alt", "restore:snap:e", "resume"]);
});

test("有进行中回合 → 排空优先，不执行任何适配器", async () => {
  const log = [];
  const r = await runMigration({ envId: "e", currentHostId: "cur", required: req, candidates: dead, busy: true, adapters: okAdapters(log) });
  assert.equal(r.moved, false);
  assert.equal(r.reason, "drain_first");
  assert.deepEqual(log, [], "未触碰适配器");
});

test("快照失败 → 不动源", async () => {
  const log = [];
  const a = { ...okAdapters(log), snapshot: async () => { log.push("snapshot"); return { ok: false }; } };
  const r = await runMigration({ envId: "e", currentHostId: "cur", required: req, candidates: dead, adapters: a });
  assert.equal(r.moved, false);
  assert.equal(r.reason, "snapshot_failed");
  assert.deepEqual(log, ["snapshot"]);
});

test("目标重建失败 → release 目标，源未动", async () => {
  const log = [];
  const a = { ...okAdapters(log), provision: async () => { log.push("provision"); return { ok: false }; } };
  const r = await runMigration({ envId: "e", currentHostId: "cur", required: req, candidates: dead, adapters: a });
  assert.equal(r.reason, "provision_failed");
  assert.ok(log.includes("release"));
});

test("恢复失败 → 丢弃目标、源完整可回退", async () => {
  const log = [];
  const a = { ...okAdapters(log), restore: async () => { log.push("restore"); return { ok: false }; } };
  const r = await runMigration({ envId: "e", currentHostId: "cur", required: req, candidates: dead, adapters: a });
  assert.equal(r.reason, "restore_failed");
  assert.equal(r.rollback, "source_intact");
  assert.ok(log.includes("discard"));
});

test("resume 失败 → 丢弃目标、源完整", async () => {
  const log = [];
  const a = { ...okAdapters(log), resume: async () => { log.push("resume"); return { ok: false }; } };
  const r = await runMigration({ envId: "e", currentHostId: "cur", required: req, candidates: dead, adapters: a });
  assert.equal(r.reason, "resume_failed");
  assert.equal(r.rollback, "source_intact");
});

test("无合格目标 → no_target，不执行", async () => {
  const log = [];
  const r = await runMigration({ envId: "e", currentHostId: "cur", required: req, candidates: [host("cur", { capabilities: { browser: false } })], adapters: okAdapters(log) });
  assert.equal(r.moved, false);
  assert.equal(r.reason, "no_target");
  assert.deepEqual(log, []);
});
