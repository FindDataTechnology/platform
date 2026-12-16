// fix-wave-open-leak 1.1 — createWave 同舰队互斥按「波里还有没有活着的工作」判定：
//  - 僵尸波（open + ≥1 张卡且全部终态）自动 close，记 wave.auto_closed_stale 后放行；
//  - 活卡波（offered/running/queued/…）仍拒，互斥保护面不缩；
//  - 零张卡 / 任务账本不可用 → 仍拒（未知 ≠ 僵尸，既有波级互斥语义不破）。
//
// Run: node --test lib/wave-ledger.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  classifyOpenWaveCensus,
  configureWaveLedgerDb,
  createWave,
  getWaveDb,
  getWaveLedger,
  listWaves,
  closeWave,
  createTask,
  offerTask,
  taskTransitionById,
} from "./wave-ledger.js";

const __waveTestDir = fs.mkdtempSync(path.join(os.tmpdir(), "wave-ledger-open-leak-"));
configureWaveLedgerDb(path.join(__waveTestDir, "fleets.db"));

function createCard(waveId, taskId, changeId) {
  return createTask({
    taskId,
    waveId,
    changeId,
    repo: "/tmp/repo",
    baseSha: "deadbeef",
    branch: "tide/test",
    acceptance: [{ id: "a", text: "done" }],
  });
}

function staleEvents(waveId) {
  return getWaveDb()
    .prepare("SELECT detail FROM wave_events WHERE wave_id = ? AND kind = 'wave.auto_closed_stale'")
    .all(waveId);
}

test("classifyOpenWaveCensus：unknown / active / empty / stale 四态", () => {
  assert.equal(classifyOpenWaveCensus(null), "unknown");
  assert.equal(classifyOpenWaveCensus({ total: 0, active: [], statuses: {} }), "empty");
  assert.equal(
    classifyOpenWaveCensus({ total: 1, active: [{ taskId: "t", status: "running" }], statuses: { running: 1 } }),
    "active",
  );
  assert.equal(classifyOpenWaveCensus({ total: 1, active: [], statuses: { done: 1 } }), "stale");
});

test("僵尸波：open + 全终态卡 ⇒ 自动关闭、记 wave.auto_closed_stale 并放行新波", () => {
  const w1 = createWave({ fleetId: "ZOMBIE-1" });
  assert.equal(getWaveLedger(w1.waveId).status, "open");

  createCard(w1.waveId, "zombie-task-cancelled", "change-z1");
  createCard(w1.waveId, "zombie-task-done", "change-z2");
  assert.equal(taskTransitionById("zombie-task-cancelled", "cancelled", { reason: "zombie" }).ok, true);
  for (const next of ["offered", "leased", "running", "done"]) {
    assert.equal(taskTransitionById("zombie-task-done", next).ok, true, `transition -> ${next}`);
  }

  const w2 = createWave({ fleetId: "ZOMBIE-1" });
  assert.notEqual(w2.waveId, w1.waveId);

  const oldLedger = getWaveLedger(w1.waveId);
  assert.equal(oldLedger.status, "closed", "僵尸波必须被自动关闭");
  assert.ok(oldLedger.closedAt, "closedAt 必须写入");
  assert.equal(getWaveLedger(w2.waveId).status, "open", "新波必须开出");
  assert.equal(getWaveLedger(w2.waveId).fleetId, "ZOMBIE-1");

  const events = staleEvents(w1.waveId);
  assert.equal(events.length, 1, "必须恰好记一条 wave.auto_closed_stale 事件");
  const detail = JSON.parse(events[0].detail);
  assert.equal(detail.reason, "all_tasks_terminal");
  assert.equal(detail.fleetId, "ZOMBIE-1");
  assert.equal(detail.taskCount, 2);
  assert.deepEqual(detail.statuses, { cancelled: 1, done: 1 });

  const stillOpen = listWaves({ fleetId: "ZOMBIE-1" })
    .filter((id) => getWaveLedger(id).status === "open");
  assert.deepEqual(stillOpen, [w2.waveId], "同舰队只留新波一支 open");
  closeWave(w2.waveId);
});

test("活卡波仍拒：offered / running 卡 ⇒ throw 点名波次且不自动关（互斥不破）", () => {
  const w = createWave({ fleetId: "ACTIVE-1" });
  createCard(w.waveId, "active-task-offered", "change-a1");
  assert.equal(offerTask("active-task-offered").ok, true);

  assert.throws(
    () => createWave({ fleetId: "ACTIVE-1" }),
    (e) =>
      /already has an open wave/.test(e.message) &&
      e.message.includes("ACTIVE-1") &&
      e.message.includes(w.waveId) &&
      /active task/.test(e.message),
  );
  assert.equal(getWaveLedger(w.waveId).status, "open");

  // offered → leased → running 同样占位
  assert.equal(taskTransitionById("active-task-offered", "leased").ok, true);
  assert.equal(taskTransitionById("active-task-offered", "running").ok, true);
  assert.throws(
    () => createWave({ fleetId: "ACTIVE-1" }),
    (e) => /already has an open wave/.test(e.message) && e.message.includes(w.waveId),
  );
  assert.equal(getWaveLedger(w.waveId).status, "open");
  assert.equal(staleEvents(w.waveId).length, 0, "活波绝不能被记成 auto_closed_stale");

  assert.equal(taskTransitionById("active-task-offered", "cancelled").ok, true);
  closeWave(w.waveId);
});

test("零张卡的 open 波仍是占位者（新建波不是僵尸，既有波级互斥语义不破）", () => {
  const w = createWave({ fleetId: "EMPTY-1" });
  assert.throws(
    () => createWave({ fleetId: "EMPTY-1" }),
    (e) =>
      /already has an open wave/.test(e.message) &&
      e.message.includes(w.waveId) &&
      /no cards yet/.test(e.message),
  );
  assert.equal(getWaveLedger(w.waveId).status, "open");
  assert.equal(staleEvents(w.waveId).length, 0);
  closeWave(w.waveId);

  const w2 = createWave({ fleetId: "EMPTY-1" });
  assert.equal(getWaveLedger(w2.waveId).status, "open");
  closeWave(w2.waveId);
});

test("任务账本不可用（TIDE_TASK_LEDGER_DISABLED=1）⇒ 退回旧波级拒绝，不当僵尸", () => {
  const prev = process.env.TIDE_TASK_LEDGER_DISABLED;
  process.env.TIDE_TASK_LEDGER_DISABLED = "1";
  let w = null;
  try {
    w = createWave({ fleetId: "DISABLED-1" });
    assert.throws(
      () => createWave({ fleetId: "DISABLED-1" }),
      (e) => /already has an open wave/.test(e.message) && e.message.includes(w.waveId),
    );
    assert.equal(getWaveLedger(w.waveId).status, "open");
  } finally {
    if (prev === undefined) delete process.env.TIDE_TASK_LEDGER_DISABLED;
    else process.env.TIDE_TASK_LEDGER_DISABLED = prev;
    if (w) closeWave(w.waveId);
  }
});

test("自动关僵尸波只作用于同舰队，别的舰队 open 波不受影响", () => {
  const z = createWave({ fleetId: "ISO-Z" });
  const b = createWave({ fleetId: "ISO-B" });
  createCard(z.waveId, "iso-z-task", "change-iso-z");
  assert.equal(taskTransitionById("iso-z-task", "cancelled", { reason: "iso" }).ok, true);

  const z2 = createWave({ fleetId: "ISO-Z" });
  assert.equal(getWaveLedger(z.waveId).status, "closed");
  assert.equal(getWaveLedger(b.waveId).status, "open", "别的舰队的 open 波不得被误关");
  assert.equal(staleEvents(b.waveId).length, 0);
  closeWave(z2.waveId);
  closeWave(b.waveId);
});
test("互斥粒度 (fleet, change)：同舰队不同 change 各开各波；同 change 活卡仍拒；同 change 僵尸自动关", () => {
  const a = createWave({ fleetId: "SCOPE-1", changeId: "change-a" });
  createCard(a.waveId, "scope-a-task", "change-a");
  assert.throws(
    () => createWave({ fleetId: "SCOPE-1", changeId: "change-a" }),
    (e) =>
      /already has an open wave/.test(e.message) &&
      e.message.includes(a.waveId) &&
      /active task/.test(e.message),
  );

  const b = createWave({ fleetId: "SCOPE-1", changeId: "change-b" });
  assert.notEqual(b.waveId, a.waveId);
  assert.equal(getWaveLedger(a.waveId).status, "open", "别 change 开波不得动到活波");
  assert.equal(getWaveLedger(b.waveId).status, "open");

  assert.equal(taskTransitionById("scope-a-task", "cancelled", { reason: "scope-test" }).ok, true);
  const a2 = createWave({ fleetId: "SCOPE-1", changeId: "change-a" });
  assert.equal(getWaveLedger(a.waveId).status, "closed", "同 change 僵尸波自动关");
  assert.equal(staleEvents(a.waveId).length, 1);
  assert.equal(getWaveLedger(a2.waveId).status, "open");
  assert.equal(getWaveLedger(b.waveId).status, "open", "别 change 的波不得被误关");

  closeWave(a2.waveId);
  closeWave(b.waveId);
});
