// facet-slot-classes 1.1 判据（bl-facet-slot-classes--1.1 → classes-and-headroom）
//
// 每条断言都走真实台账（better-sqlite3 落盘，真 admitSession 写入 + 真
// sessionBudgetStatus / listBudgetRefusals 读回），不是构造对象断言：
//   ① live=maxLive 时 normal 拒、merge 放行；放行后 liveByClass.merge === 1；
//   ② merge 也不能超过 maxEmergencyLive（继续具名拒）；
//   ③ normal 不得借用透支额度（live 已达 maxLive、headroom>0 仍拒）；
//   ④ 不带 slotClass 的旧调用行为不变（按 normal 判、拒因不变、行里 slot_class 落 normal）。
//
// Run: node --test scripts/test-slot-classes.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

delete process.env.TIDE_TASK_LEDGER_DISABLED;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-slot-classes-"));
const ledger = await import("../lib/wave-ledger.js");
const {
  configureWaveLedgerDb,
  closeWaveDb,
  getWaveDb,
  createWave,
  admitSession,
  closeSession,
  sessionBudgetStatus,
  listBudgetRefusals,
  normalizeSlotClass,
  budgetCeilingFor,
  sessionBudgetClassColumnPlan,
  SLOT_CLASSES,
} = ledger;

let seq = 0;
const LIMITS = Object.freeze({
  maxLive: 2,
  maxEmergencyLive: 3,
  maxNewPerHour: 999,
  maxChildrenPerSession: 99,
  windowMs: 60 * 60 * 1000,
});

function freshDb(name) {
  closeWaveDb();
  const file = path.join(dir, `${name}.db`);
  configureWaveLedgerDb(file, { explicit: true });
  createWave({ customId: `wave-${name}` });
  return file;
}

const admit = (tag, slotClass) =>
  admitSession({
    sessionId: `slot-${tag}-${++seq}`,
    agent: "test-harness",
    limits: LIMITS,
    ...(slotClass === undefined ? {} : { slotClass }),
  });

test.after(() => {
  closeWaveDb();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("① live=maxLive 时 normal 拒、merge 放行", () => {
  freshDb("admit");
  assert.equal(admit("n1").ok, true);
  assert.equal(admit("n2").ok, true);

  const normalAtWall = admit("n3", "normal");
  assert.equal(normalAtWall.ok, false);
  assert.equal(normalAtWall.reason, "max-live-sessions");

  const merge = admit("m1", "merge");
  assert.equal(merge.ok, true, "merge 卡在 live=maxLive 时必须放行");

  const status = sessionBudgetStatus({ limits: LIMITS });
  assert.equal(status.liveByClass.normal, 2);
  assert.equal(status.liveByClass.merge, 1);
});

test("② merge 也不能超过 maxEmergencyLive", () => {
  freshDb("ceiling");
  assert.equal(admit("n1").ok, true);
  assert.equal(admit("n2").ok, true);
  assert.equal(admit("m1", "merge").ok, true); // live=3 = maxEmergencyLive
  const m2 = admit("m2", "merge");
  assert.equal(m2.ok, false, "透支墙 maxEmergencyLive=3 之后 merge 必须拒");
  assert.equal(m2.reason, "max-live-sessions");
});

test("③ normal 不得借用透支额度", () => {
  freshDb("borrow");
  assert.equal(admit("n1").ok, true);
  assert.equal(admit("n2").ok, true);
  const status = sessionBudgetStatus({ limits: LIMITS });
  assert.equal(status.emergencyHeadroom, 1, "透支额度对 merge 是开着的");
  const normal = admit("n3", "normal");
  assert.equal(normal.ok, false, "normal 有 headroom 也不得占用");
});

test("④ 不带 slotClass 的旧调用行为不变", () => {
  freshDb("legacy");
  const a = admit("legacy-a");
  const b = admit("legacy-b");
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.equal(a.slotClass, undefined, "admit 返回形状不新增字段给旧调用者");
  const c = admit("legacy-c");
  assert.equal(c.ok, false);
  assert.equal(c.reason, "max-live-sessions", "旧调用仍按 maxLive 硬墙拒");

  const rows = getWaveDb()
    .prepare("SELECT session_id, slot_class FROM session_budget ORDER BY opened_at")
    .all();
  assert.deepEqual(rows.map((r) => r.slot_class), ["normal", "normal"], "旧路径落库为 normal");

  const refusals = listBudgetRefusals({ limit: 5 });
  const last = refusals.at(-1);
  assert.equal(last.reason, "max-live-sessions");
  assert.equal(last.slotClass, "normal", "拒绝行可读出以什么类被拒");
});

test("枚举与迁移计划纯函数自证", () => {
  assert.deepEqual([...SLOT_CLASSES], ["normal", "merge", "emergency"]);
  assert.equal(normalizeSlotClass("merge"), "merge");
  assert.equal(normalizeSlotClass("bogus"), "normal");
  assert.equal(normalizeSlotClass(null), "normal");
  assert.deepEqual(sessionBudgetClassColumnPlan([]), ["ALTER TABLE session_budget ADD COLUMN slot_class TEXT"]);
  assert.deepEqual(sessionBudgetClassColumnPlan(["session_id", "slot_class"]), []);
});

test("budgetCeilingFor 是 admit 与预检共用的同一天花板", () => {
  const L = { maxLive: 24, maxEmergencyLive: 27 };
  assert.equal(budgetCeilingFor(L, "normal"), 24);
  assert.equal(budgetCeilingFor(L, null), 24, "旧调用者按 normal 判");
  assert.equal(budgetCeilingFor(L, "merge"), 27);
  assert.equal(budgetCeilingFor(L, "emergency"), 27);
  assert.equal(budgetCeilingFor({ maxLive: 10 }, "merge"), 10, "未配置透支时天花板仍是 maxLive");
});
