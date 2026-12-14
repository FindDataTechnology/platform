// Boot self-heals 启动路径判据（rewire-fleet-boot-reconcile 2.1 / 3.x）。
//
// 为什么需要这个文件：test-fleet-boot-reconcile.mjs / test-cron-interruption-turn-event.mjs
// 都直接 import 函数、直接调——模块在、函数没删，测试永远绿，但这接不住
// 「server.js 不再调用它们」（44d551270 大清理顺手删掉的就是调用点）。
// 本文件断言的是 **runBootSelfHeals 这条启动路径本身**会跑两条 seam：
//   1. bootReconcileFleets（有节奏无作业 → 补出作业）
//   2. sweepInterruptedTurnEvents（interrupted 补记回合事件）
// 并钉住生产接缝（未注入 recordEvent/markRecorded 时）真的经真实 recorder 落库，
// 而不是只测桩函数。

import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "boot-selfheals-"));
process.env.CRON_STORAGE_PATH = tmpRoot;
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.PLATFORM_DATA_DIR = tmpRoot;
process.env.DSH_HOME = path.join(tmpRoot, "dsh");
process.env.PLATFORM_CRON_CATCHUP = "0";
fs.mkdirSync(process.env.DSH_HOME, { recursive: true });
fs.writeFileSync(path.join(tmpRoot, "jobs.json"), "[]");

const db0 = await import("../db.js");
await db0.initDb();
const chatHistory = await import("../chat-history.js");
await chatHistory.initChatHistory();
const engine = await import("../task-engine.js");
await engine.initTaskEngine({ broadcast: () => {}, runTurn: async () => ({ ok: true }), isBusy: () => false });

const fleetDb = await import("../server/routes/fleets-db.js");
const cron = await import("../cron.js");
const { runBootSelfHeals } = await import("../server/boot-selfheals.js");

test.after(() => {
  cron.shutdown?.();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

const HOURLY = { cron: "0 * * * *", tz: "Asia/Shanghai", enabled: true, promptTemplate: "巡视并报数 {{fleetContext}}" };
const rosterFn = (id) => `r-${id}`;
const fleetJobs = (fleetId) =>
  cron.listJobs().filter((j) => j?.sourceTag?.fleetId === fleetId && j.trigger === "schedule");

let seq = 0;
function fixtureFleet() {
  seq += 1;
  return fleetDb.getFleetDatabase().createFleet({
    id: `fl_sh_${Date.now()}_${seq}`,
    name: `启动自愈验 ${seq}`,
    ownerEmail: "owner@example.com",
    state: "active",
  });
}
function fixtureMember(fleetId, { cadence = HOURLY, target = "persona-a" } = {}) {
  seq += 1;
  return fleetDb.getFleetDatabase().createMember({
    id: `m_sh_${Date.now()}_${seq}`,
    fleetId,
    title: `岗 ${seq}`,
    targetKind: "persona",
    targetId: target,
    kpiSlots: [],
    cadence,
  });
}

test("runBootSelfHeals：启动路径两条 seam 都被调用（boot 收敛 + interrupted 补记）", async () => {
  const fleet = fixtureFleet();
  const member = fixtureMember(fleet.id);
  assert.equal(fleetJobs(fleet.id).length, 0, "前置：带外建的死岗无作业");

  const recordEventCalls = [];
  const markRecordedCalls = [];
  const out = await runBootSelfHeals({
    db: fleetDb.getFleetDatabase(),
    cronApi: cron,
    resolveTarget: (m) => ({ alive: m.targetId === "persona-a", clusterName: null }),
    rosterPresetId: rosterFn,
    recordEvent: (job, outcome, meta) => recordEventCalls.push({ job: job.id, outcome, meta }),
    markRecorded: (id) => markRecordedCalls.push(id),
  });

  // seam 1：死岗补出作业
  const jobs = fleetJobs(fleet.id);
  assert.equal(jobs.length, 1, "boot reconcile 补齐了作业");
  assert.equal(jobs[0].sourceTag.memberId, member.id);
  assert.ok(out.bootReconcile.results.some((r) => r.fleetId === fleet.id && r.created.length === 1), "结果点名新建");

  // seam 2：interrupted 补记（本库此刻无 interrupted 记录 ⇒ 零事件，但调用路径要走到）
  assert.equal(typeof out.sweepInterrupted.recorded, "number", "sweep 结果结构完整");
});

test("runBootSelfHeals 生产接缝：interrupted 记录经真实 recorder 落库，二跑不重复", async () => {
  const fleet = fixtureFleet();
  const member = fixtureMember(fleet.id);

  // 造一条载入时 running→interrupted 的记录（模拟重启打断）
  // CLOCK-ANCHORED fixture (2026-12-14): a fixed wall-clock cron ("30 9 * * 1-5")
  // made this test flip red the moment the runner's clock passed the window —
  // 08:24Z green, 09:51Z red on IDENTICAL code, because the driver's first tick
  // caught up the just-passed window and ran the job to done. The test judges
  // the LOAD-time rewrite (running→interrupted), not catch-up firing, so the
  // fixture must guarantee its next window is in the FUTURE: an annual cron
  // (Jan 1 00:00) is never within the test's runtime, whatever the wall clock.
  const nowMs = Date.now();
  const record = {
    id: "job_sh_1",
    type: "recurring",
    cron: "0 0 1 1 *",
    prompt: "日报",
    preset: "daily-report",
    state: "running",
    status: "running",
    paused: false,
    lastRun: new Date(nowMs - 120_000).toISOString(),
    nextRun: new Date(nowMs + 3_600_000).toISOString(),
    createdAt: nowMs - 86_400_000,
    history: [],
    sourceTag: { fleetId: fleet.id, memberId: member.id },
  };
  await engine.saveTasks();
  fs.writeFileSync(path.join(tmpRoot, "jobs.json"), JSON.stringify([record]));
  await cron.initCron({
    broadcast: () => {},
    runJobTurn: async () => ({ ok: true }),
    isBusy: () => false,
  });
  await engine.idle();
  assert.equal(engine.getRecord("job_sh_1").state, "interrupted", "载入改写已生效");

  // 包住真实 appendTurnEvent：生产路径未经注入 seam，必须真的走到 recorder
  const db = fleetDb.getFleetDatabase();
  const realAppend = db.appendTurnEvent.bind(db);
  const stored = [];
  db.appendTurnEvent = (...args) => {
    stored.push(args[0]);
    return realAppend(...args);
  };

  await runBootSelfHeals({
    db,
    cronApi: cron,
    resolveTarget: (m) => ({ alive: m.targetId === "persona-a", clusterName: null }),
    rosterPresetId: rosterFn,
  });
  assert.equal(stored.length, 1, "真实 recorder 收到一次写入");
  assert.equal(stored[0].status, "interrupted", "补记的是 interrupted 回合");
  assert.equal(stored[0].fleetId, fleet.id);
  assert.equal(stored[0].memberId, member.id);
  assert.ok(Number.isFinite(engine.getRecord("job_sh_1").interruptionRecordedAt), "已打标");

  const before = stored.length;
  await runBootSelfHeals({
    db,
    cronApi: cron,
    resolveTarget: (m) => ({ alive: m.targetId === "persona-a", clusterName: null }),
    rosterPresetId: rosterFn,
  });
  assert.equal(stored.length, before, "幂等：二跑零写入");
});

test("engine 未就绪：两条 seam 全部跳过，不硬来", async () => {
  const fleet = fixtureFleet();
  fixtureMember(fleet.id);
  let recordEventCalls = 0;
  const out = await runBootSelfHeals({
    db: fleetDb.getFleetDatabase(),
    cronApi: { listJobs: () => [], addJob: async () => { throw new Error("must not be called"); } },
    resolveTarget: () => ({ alive: true, clusterName: null }),
    rosterPresetId: rosterFn,
    recordEvent: () => { recordEventCalls += 1; },
    markRecorded: () => true,
    isEngineReady: () => false,
  });
  assert.deepEqual(out, { bootReconcile: { skipped: true }, sweepInterrupted: { skipped: true } });
  assert.equal(recordEventCalls, 0, "sweep seam 不被调用");
  assert.equal(fleetJobs(fleet.id).length, 0, "boot reconcile 不被调用");
});