// us-yz-fleet-cadence-visible — team duty cadence & last-round read face.
//
//   A1: Given 某团队已按模板 cadence 值守；When 查看团队列表；
//       Then 每队显示下次触发时间与最近回合的结果（成功/失败/进行中）。
//   A2: Given 某队连续多个回合失败；When 查看团队列表；
//       Then 该队被明确标红并给出最近一次失败原因，不显示为正常。
//
// Real path: real SQLite fleet DB + real cron work cell (temp sqlite) + real
// express loopback HTTP. The cadence task is materialized by the real
// reconcileFleet pass (not a hand-written task row), and "running" is produced
// by the kernel task actually entering working (cell.begin), not a fake field.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { createFleetDatabase, setFleetDatabase } from "../server/routes/fleets-db.js";
import { buildFleetCadenceView, fleetFailingThreshold, roundOutcomeOf } from "../lib/fleet-cadence-view.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OWNER = "owner@local";
const ENV_KEYS = [
  "FACET_WORK_STORE_URL",
  "FACET_ROOT",
  "CRON_STORAGE_PATH",
  "FACET_WORK_STORE_BACKEND",
  "FACET_WORK_LOG",
  "FACET_WORK_TICK_MS",
  "PLATFORM_FLEET_FAILING_STREAK",
];

// task-engine/cron bind their storage dir at module load, so the override must
// be in place before the dynamic import below (the existing static import chain
// was evaluated before withFleetHarness could set CRON_STORAGE_PATH).
const BOOT_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-cadence-boot-"));
const BOOT_SAVED = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
delete process.env.FACET_WORK_STORE_URL;
delete process.env.PLATFORM_FLEET_FAILING_STREAK;
process.env.FACET_ROOT = path.join(BOOT_ROOT, "facet");
process.env.CRON_STORAGE_PATH = path.join(BOOT_ROOT, "cron-store");
process.env.FACET_WORK_STORE_BACKEND = "sqlite";
process.env.FACET_WORK_LOG = "0";
process.env.FACET_WORK_TICK_MS = "60000";
const { createFleetRoutes } = await import("../server/routes/fleets.js");
const { reconcileFleet } = await import("../server/fleet-reconcile.js");
const cron = await import("../cron.js");
const { getFacetWorkCell, resetFacetWorkCellForTests } = await import("../server/facet-work-cell.js");
after(() => {
  for (const k of ENV_KEYS) {
    if (BOOT_SAVED[k] === undefined) delete process.env[k];
    else process.env[k] = BOOT_SAVED[k];
  }
  fs.rmSync(BOOT_ROOT, { recursive: true, force: true });
});

async function withFleetHarness(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-cadence-"));
  const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  delete process.env.FACET_WORK_STORE_URL;
  delete process.env.PLATFORM_FLEET_FAILING_STREAK;
  process.env.FACET_ROOT = path.join(root, "facet");
  process.env.CRON_STORAGE_PATH = path.join(root, "cron-store");
  process.env.FACET_WORK_STORE_BACKEND = "sqlite";
  process.env.FACET_WORK_LOG = "0";
  process.env.FACET_WORK_TICK_MS = "60000";

  const db = createFleetDatabase({ file: path.join(root, "fleets.db") });
  db.createFleet({ id: "f1", name: "晨巡队", ownerEmail: OWNER });
  db.updateFleet("f1", { state: "active" }, { actor: "test" });
  db.createMember({
    id: "m1",
    fleetId: "f1",
    title: "巡检岗",
    targetKind: "persona",
    targetId: "p1",
    cadence: { cron: "15 4 1 1 *", tz: "Asia/Shanghai", enabled: true, promptTemplate: "巡视店铺并汇总" },
    kpiSlots: [],
  });
  setFleetDatabase(db);

  await cron.initCron({ broadcast: () => {}, runJobTurn: async () => ({ ok: true }), isBusy: () => false });
  // 模板 cadence -> 值守任务：走真实配平（reconcileFleet）物化，而不是手写任务行。
  const reconciled = await reconcileFleet({
    fleetId: "f1",
    db,
    cronApi: cron,
    resolveTarget: () => ({ alive: true, clusterName: "test-cluster" }),
  });
  assert.equal(reconciled.created.length, 1, "reconcileFleet 为 cadence 岗位物化一条值守任务");
  const job = cron.listJobs().find((j) => j.sourceTag?.fleetId === "f1" && j.sourceTag?.memberId === "m1");
  assert.ok(job?.nextRun, "物化后的值守任务带真实 nextRun");

  const app = express();
  app.use(express.json());
  createFleetRoutes(app, {
    cellUserEmail: OWNER,
    authEnabled: false,
    fleetTargetResolver: (m) => ({ alive: true, label: m.targetId, clusterName: null }),
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    return await fn({
      db,
      job,
      get: async (p) => {
        const r = await fetch(`${base}${p}`);
        return { status: r.status, body: await r.json() };
      },
      appendTurn: (over) =>
        db.appendTurnEvent({ fleetId: "f1", memberId: "m1", source: "cron", model: null, sessionId: null, ...over }),
    });
  } finally {
    await new Promise((r) => server.close(r));
    cron.shutdown();
    await resetFacetWorkCellForTests();
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("A1: 团队列表显示下次触发时间与最近回合结果（成功/失败/进行中）", async () => {
  await withFleetHarness(async ({ job, get, appendTurn }) => {
    const now = Date.now();
    appendTurn({ status: "ok", startedAt: now - 60_000, endedAt: now - 30_000 });

    let res = await get("/api/fleets");
    assert.equal(res.status, 200);
    let fleet = res.body.fleets.find((f) => f.id === "f1");
    assert.ok(fleet?.cadence, "列表行带 cadence 读数");
    assert.equal(fleet.cadence.nextTriggerAt, job.nextRun, "下次触发时间 = 物化任务 nextRun");
    assert.ok(Number.isFinite(fleet.cadence.nextTriggerAtMs), "下次触发时间可被前端格式化");
    assert.equal(fleet.cadence.nextTriggerMemberId, "m1");
    assert.equal(fleet.cadence.lastRound?.outcome, "success", "最近回合成功");
    assert.equal(fleet.cadence.lastRound?.status, "ok");
    assert.equal(fleet.cadence.lastRound?.memberId, "m1");
    assert.equal(fleet.cadence.failing, false);

    // 同一读数也随 /overview 的团队行返回（团队总览卡片同源，不多查一轮）。
    const overview = await get("/api/fleets/overview");
    assert.equal(overview.status, 200);
    const row = overview.body.fleets.find((f) => f.id === "f1");
    assert.equal(row?.cadence?.nextTriggerAt, job.nextRun);
    assert.equal(row?.cadence?.lastRound?.outcome, "success");

    appendTurn({
      status: "failed",
      errorKind: "timeout",
      error: "turn timed out",
      startedAt: now - 20_000,
      endedAt: now - 10_000,
    });
    res = await get("/api/fleets");
    fleet = res.body.fleets.find((f) => f.id === "f1");
    assert.equal(fleet.cadence.lastRound?.outcome, "failed", "最近回合失败");
    assert.equal(fleet.cadence.lastRound?.error, "turn timed out");
    assert.equal(fleet.cadence.failureStreak, 1);
    assert.equal(fleet.cadence.failing, false, "单次失败未到阈值，不标红");

    // 进行中：物化任务真的进入 working（读面照实作答，不是靠缺行猜）。
    const cell = getFacetWorkCell();
    cell.begin(job.id);
    res = await get("/api/fleets");
    fleet = res.body.fleets.find((f) => f.id === "f1");
    assert.equal(fleet.cadence.lastRound?.outcome, "running", "最近回合进行中");
    assert.equal(fleet.cadence.lastRound?.status, "running");
    assert.equal(fleet.cadence.lastRound?.memberId, "m1");
    assert.ok(fleet.cadence.nextTriggerAt, "进行中仍保留下次触发时间");
  });
});

test("A2: 连续多个回合失败标红并给出最近一次失败原因，不显示为正常", async () => {
  await withFleetHarness(async ({ get, appendTurn }) => {
    const now = Date.now();
    appendTurn({ status: "failed", errorKind: "timeout", error: "turn timed out", startedAt: now - 300_000, endedAt: now - 240_000 });
    appendTurn({ status: "failed", errorKind: "timeout", error: "turn timed out", startedAt: now - 220_000, endedAt: now - 160_000 });
    appendTurn({
      status: "failed",
      errorKind: "model_upstream",
      error: "upstream 502: model gateway unreachable",
      startedAt: now - 120_000,
      endedAt: now - 60_000,
    });

    const res = await get("/api/fleets");
    assert.equal(res.status, 200);
    const fleet = res.body.fleets.find((f) => f.id === "f1");
    assert.ok(fleet, "团队在列表里");
    const c = fleet.cadence;
    assert.equal(c.failing, true, "连续 3 回合失败必须标红（failing=true）");
    assert.equal(c.failureStreak, 3);
    assert.equal(c.failingMemberId, "m1");
    assert.equal(c.lastRound?.outcome, "failed");
    assert.equal(c.lastFailureKind, "model_upstream");
    assert.ok(c.lastFailureReason && c.lastFailureReason.length > 0, "给出最近一次失败原因");
    assert.match(c.lastFailureReason, /模型上游不可用/, "原因取最近一条失败回合的诊断");
    assert.match(c.lastFailureError, /502/, "原始错误文本同在");
    assert.equal(fleet.statusCounts?.failing, 1, "岗位层同样降档为 failing");
    assert.equal(fleet.statusCounts?.on_duty ?? 0, 0, "不显示为正常");

    // 列表卡 / 总览卡 / 管理表把 failing 落到破坏性样式 + 失败原因文案
    //（标红不只在 API 字段里）；三处都渲染下次触发与最近回合。
    const page = fs.readFileSync(path.join(ROOT, "web/src/pages/FleetsPage.tsx"), "utf8");
    assert.match(page, /cadence\?\.failing === true/);
    assert.match(page, /border-destructive/);
    assert.match(page, /fleets\.cadenceView\.failing/);
    assert.match(page, /fleet-card-next-trigger-/);
    assert.match(page, /fleet-card-last-round-/);

    const board = fs.readFileSync(path.join(ROOT, "web/src/components/fleet/TeamsOverviewBoard.tsx"), "utf8");
    assert.match(board, /cadence\?\.failing === true/);
    assert.match(board, /teams-card-failing-/);
    assert.match(board, /teams-card-next-trigger-/);
    assert.match(board, /teams-card-last-round-/);

    const manage = fs.readFileSync(path.join(ROOT, "web/src/components/fleet/TeamsManagementView.tsx"), "utf8");
    assert.match(manage, /cadence\?\.failing === true/);
    assert.match(manage, /data-failing=/);
    assert.match(manage, /border-destructive/);
    assert.match(manage, /teams-row-cadence-/);
    assert.match(manage, /teams-row-failing-/);
  });
});

test("A2 (team-wide): 不同岗位先后各失败一次，团队级连续失败同样标红", async () => {
  await withFleetHarness(async ({ db, get }) => {
    db.createFleet({ id: "f2", name: "夜巡队", ownerEmail: OWNER });
    db.updateFleet("f2", { state: "active" }, { actor: "test" });
    for (const [id, title, targetId] of [
      ["m2", "甲岗", "p2"],
      ["m3", "乙岗", "p3"],
      ["m4", "丙岗", "p4"],
    ]) {
      db.createMember({
        id,
        fleetId: "f2",
        title,
        targetKind: "persona",
        targetId,
        cadence: { cron: "15 4 1 1 *", tz: "Asia/Shanghai", enabled: true, promptTemplate: "夜巡" },
        kpiSlots: [],
      });
    }
    await reconcileFleet({
      fleetId: "f2",
      db,
      cronApi: cron,
      resolveTarget: () => ({ alive: true, clusterName: "test-cluster" }),
    });
    const now = Date.now();
    for (const [memberId, offset] of [["m2", -300_000], ["m3", -200_000], ["m4", -100_000]]) {
      db.appendTurnEvent({
        fleetId: "f2",
        memberId,
        source: "cron",
        status: "failed",
        errorKind: "timeout",
        error: `missed by ${memberId}`,
        startedAt: now + offset,
        endedAt: now + offset + 30_000,
      });
    }

    const res = await get("/api/fleets");
    assert.equal(res.status, 200);
    const fleet = res.body.fleets.find((f) => f.id === "f2");
    assert.ok(fleet?.cadence);
    assert.equal(fleet.cadence.failureStreak, 3, "跨岗位连续 3 回合失败合成团队级 streak");
    assert.equal(fleet.cadence.failing, true);
    assert.equal(fleet.cadence.failingMemberId, "m4", "最近失败落在最后失败的岗位");
    assert.equal(fleet.cadence.lastFailureError, "missed by m4");
    assert.ok(fleet.cadence.lastFailureReason, "给出最近一次失败原因");
    assert.match(fleet.cadence.lastFailureReason, /超时|missed by m4/);
    // 每个岗位自身只是 1 次失败——团队级读数独立兜住了这种情况。
    assert.equal(fleet.statusCounts?.failing ?? 0, 0);
    assert.equal(fleet.statusCounts?.on_duty, 3);
  });
});

test("unit: nextTrigger 取活跃团队最早的成员触发时间；暂停团队/停用岗位答 null", () => {
  const members = [
    { id: "m1", title: "A", cadence: { cron: "0 9 * * *" }, evidence: { nextRunAt: "2026-12-29T01:00:00.000Z" }, failureStreak: 0, lastTurn: null },
    { id: "m2", title: "B", cadence: { cron: "0 10 * * *" }, evidence: { nextRunAt: "2026-12-29T02:00:00.000Z" }, failureStreak: 0, lastTurn: null },
  ];
  const v = buildFleetCadenceView({ fleet: { state: "active" }, members });
  assert.equal(v.nextTriggerAt, "2026-12-29T01:00:00.000Z");
  assert.equal(v.nextTriggerMemberId, "m1");
  assert.equal(v.lastRound, null, "无回合 = null（尚未执行），不伪造成功");
  assert.equal(v.failing, false);

  const paused = buildFleetCadenceView({ fleet: { state: "paused" }, members });
  assert.equal(paused.nextTriggerAt, null, "暂停团队没有下次触发");

  const disabled = buildFleetCadenceView({
    fleet: { state: "active" },
    members: [{ ...members[0], cadence: { enabled: false }, evidence: {} }],
  });
  assert.equal(disabled.nextTriggerAt, null, "停用岗位不参与下次触发");

  const taskPaused = buildFleetCadenceView({
    fleet: { state: "active" },
    members: members.slice(0, 1),
    tasks: new Map([["m1", { paused: true, nextRun: "2026-12-29T01:00:00.000Z" }]]),
  });
  assert.equal(taskPaused.nextTriggerAt, null, "被暂停的物化任务不算可触发");
});

test("unit: lastRound 取团队最新回合；running 任务覆盖为进行中；skipped/interrupted 如实映射", () => {
  const members = [
    { id: "m1", title: "A", lastTurn: { status: "ok", endedAt: 1000, startedAt: 900 }, failureStreak: 0 },
    { id: "m2", title: "B", lastTurn: { status: "failed", errorKind: "timeout", error: "timed out", endedAt: 2000, startedAt: 1500 }, failureStreak: 1 },
  ];
  let v = buildFleetCadenceView({ fleet: { state: "active" }, members });
  assert.equal(v.lastRound.outcome, "failed");
  assert.equal(v.lastRound.memberId, "m2");
  assert.equal(v.lastRound.error, "timed out");

  const tasks = new Map([["m1", { state: "running", lastRun: "2026-12-28T00:00:00.000Z" }]]);
  v = buildFleetCadenceView({ fleet: { state: "active" }, members, tasks });
  assert.equal(v.lastRound.outcome, "running");
  assert.equal(v.lastRound.memberId, "m1");
  assert.equal(v.lastRound.endedAt, null);

  assert.equal(roundOutcomeOf("ok"), "success");
  assert.equal(roundOutcomeOf("failed"), "failed");
  assert.equal(roundOutcomeOf("skipped"), "skipped");
  assert.equal(roundOutcomeOf("interrupted"), "interrupted");
  assert.equal(roundOutcomeOf(null), null);
});

test("unit: 连续失败达到阈值才 failing，原因取最近一条失败回合", () => {
  const two = [
    { id: "m1", title: "A", failureStreak: 2, lastTurn: { status: "failed", errorKind: "timeout", error: "e1", endedAt: 1000, startedAt: 999 } },
    { id: "m2", title: "B", failureStreak: 2, lastTurn: { status: "failed", errorKind: "timeout", error: "e2", endedAt: 2000, startedAt: 1999 } },
  ];
  const below = buildFleetCadenceView({ fleet: { state: "active" }, members: two });
  assert.equal(below.failing, false);
  assert.equal(below.failureStreak, 2);
  assert.equal(below.lastFailureReason, "e2");

  two[1].failureStreak = 3;
  two[1].diagnosis = { verdict: "回合超时未完成" };
  const v = buildFleetCadenceView({ fleet: { state: "active" }, members: two });
  assert.equal(v.failing, true);
  assert.equal(v.failureStreak, 3);
  assert.equal(v.failingMemberId, "m2");
  assert.equal(v.lastFailureReason, "回合超时未完成");
  assert.equal(v.lastFailureKind, "timeout");
});

test("unit: 失败阈值沿用 PLATFORM_FLEET_FAILING_STREAK，默认 3", () => {
  assert.equal(fleetFailingThreshold({}), 3);
  assert.equal(fleetFailingThreshold({ PLATFORM_FLEET_FAILING_STREAK: "5" }), 5);
  assert.equal(fleetFailingThreshold({ PLATFORM_FLEET_FAILING_STREAK: "0" }), 3);
  assert.equal(fleetFailingThreshold({ PLATFORM_FLEET_FAILING_STREAK: "nope" }), 3);
});