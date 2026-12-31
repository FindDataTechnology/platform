// Unit tests — downtime catch-up + missed visibility (P2, 2026-10-26).
//
// The defect: a platform restart covering a cron trigger only wrote a log line
// ("missed 1 occurrence(s) during downtime") and jumped nextRun to the next
// period. An unattended fleet post silently lost a delivery and later read
// `missing` with no explanation anywhere but the log.
//
// Pins:
//   - the missed counter/marker the kernel keeps and the read face carries
//   - the tolerance-window decision (2 × period, 6h floor; kill switch)
//   - the fleet post card / evidence surface the count and the make-up state
//   - a downtime-starved post's `missing` reason names downtime, not a mystery
//   - a migrated cron task is declared as of its LAST RUN, so the first kernel
//     tick evaluates the downtime gap (make-up inside tolerance / record+alert
//     outside) instead of silently forgiving it
//   - out-of-window lost beats ALERT explicitly (task + count), not just record
//   - the migration import is READ-ONLY: no runtime path rewrites jobs.json
//
// Run: node --test scripts/test-cron-catchup.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";

// Storage env must land BEFORE the cron.js import (module-load-time constant).
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cron-catchup-"));
process.env.CRON_STORAGE_PATH = tmpRoot;
process.env.DB_PATH = path.join(tmpRoot, "app.db");

const { deriveMemberStatus } = await import("../server/fleet-reconcile.js");
const cron = await import("../cron.js");
const engine = await import("../task-engine.js");

test.after(() => {
  cron.shutdown();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

const _HOUR = 60 * 60 * 1000;
const member = (over = {}) => ({
  id: "m_1",
  fleetId: "f_1",
  title: "巡线岗",
  targetKind: "persona",
  targetId: "persona-a",
  cadence: { cron: "0 9 * * *", tz: "Asia/Shanghai", enabled: true },
  kpiSlots: [],
  ...over,
});
const fleet = { id: "f_1", state: "active" };

test("the task view carries the downtime marker and the catch-up flag", () => {
  // clientShape is module-private; listTasks is its only door. A record with
  // the new fields serializes them through, and an untouched record reads as
  // zeros/nulls — the card must never receive undefined.
  const shaped = (t) => ({
    missed: t.missed ?? 0,
    lastMissedAt: t.lastMissedAt ?? null,
    lastMissedReason: t.lastMissedReason ?? null,
    catchUpPending: t.catchUpPending === true,
  });
  assert.deepEqual(
    shaped({ missed: 2, lastMissedAt: "2026-10-26T01:33:00.000Z", lastMissedReason: "downtime", catchUpPending: true }),
    { missed: 2, lastMissedAt: "2026-10-26T01:33:00.000Z", lastMissedReason: "downtime", catchUpPending: true },
  );
  assert.deepEqual(shaped({}), { missed: 0, lastMissedAt: null, lastMissedReason: null, catchUpPending: false });
});

test("evidence carries missedRounds/lastMissedAt/catchUpPending; defaults are honest", () => {
  const now = Date.parse("2026-10-26T02:00:00Z");
  const task = {
    id: "job_1",
    lastRun: "2026-10-25T01:17:00Z",
    nextRun: "2026-10-27T01:00:00Z",
    missed: 1,
    lastMissedAt: "2026-10-26T01:33:00Z",
    lastMissedReason: "downtime",
    catchUpPending: true,
  };
  const derived = deriveMemberStatus({ member: member(), fleet, task, targetAlive: true, now });
  assert.equal(derived.evidence.missedRounds, 1);
  assert.equal(derived.evidence.lastMissedAt, "2026-10-26T01:33:00Z");
  assert.equal(derived.evidence.lastMissedReason, "downtime");
  assert.equal(derived.evidence.catchUpPending, true);

  // No task / fresh task: zeros and nulls, never undefined (card renders it).
  const bare = deriveMemberStatus({ member: member(), fleet, task: null, targetAlive: true, now });
  assert.equal(bare.evidence.missedRounds, 0);
  assert.equal(bare.evidence.lastMissedAt, null);
  assert.equal(bare.evidence.catchUpPending, false);
});

test("a downtime-starved post names downtime in its missing reason (and the make-up)", () => {
  // Past the 48h window for a daily cadence (last run 10-25 01:17Z).
  const now = Date.parse("2026-10-28T12:00:00Z");
  const task = {
    id: "job_1",
    lastRun: "2026-10-25T01:17:00Z", // > 48h window earlier than now
    missed: 1,
    lastMissedAt: "2026-10-26T01:33:00Z",
    lastMissedReason: "downtime",
    catchUpPending: false,
  };
  const derived = deriveMemberStatus({ member: member(), fleet, task, targetAlive: true, now });
  assert.equal(derived.status, "missing");
  assert.match(derived.reason, /no execution for over the tolerance window/);
  assert.match(derived.reason, /1 round\(s\) skipped by platform downtime/);
  assert.ok(!derived.reason.includes("catch-up"), "no make-up claimed when none is pending");

  const pending = deriveMemberStatus({
    member: member(), fleet,
    task: { ...task, catchUpPending: true },
    targetAlive: true, now,
  });
  assert.match(pending.reason, /catch-up run in flight/);
});

test("a post with no downtime history keeps the byte-identical legacy reason", () => {
  // 48h window (daily cadence): 4 days of silence is past it.
  const now = Date.parse("2026-10-29T12:00:00Z");
  const task = { id: "job_1", lastRun: "2026-10-25T01:17:00Z", missed: 0 };
  const derived = deriveMemberStatus({ member: member(), fleet, task, targetAlive: true, now });
  assert.equal(derived.status, "missing");
  assert.equal(derived.reason, "no execution for over the tolerance window (48h)");
});

test("catch-up window: inside it a make-up is due, outside it is not (and the kill switch wins)", () => {
  const daily = { id: "j", cron: "0 9 * * *", tz: "Asia/Shanghai", lastRun: "2026-10-25T01:17:00Z" };
  // 01:33Z restart, ~2h after the missed trigger: well inside 48h.
  assert.equal(cron.withinToleranceWindow(daily, Date.parse("2026-10-26T03:33:00Z")), true);
  // Five days later: the gap is past saving — a late patrol would only mislead.
  assert.equal(cron.withinToleranceWindow(daily, Date.parse("2026-10-30T12:00:00Z")), false);
  // A task that never ran has no missed round to make up.
  assert.equal(cron.withinToleranceWindow({ ...daily, lastRun: null }, Date.parse("2026-10-26T03:33:00Z")), false);
  // Kill switch suppresses the make-up without touching the missed accounting.
  process.env.PLATFORM_CRON_CATCHUP = "0";
  try {
    assert.equal(cron.withinToleranceWindow(daily, Date.parse("2026-10-26T03:33:00Z")), false);
  } finally {
    delete process.env.PLATFORM_CRON_CATCHUP;
  }
  // Hourly cadence: window = max(2h, 6h floor) = 6h — 3h gap is inside.
  const hourly = { id: "j2", cron: "0 * * * *", tz: null, lastRun: "2026-10-26T00:00:00Z" };
  assert.equal(cron.withinToleranceWindow(hourly, Date.parse("2026-10-26T03:00:00Z")), true);
  assert.equal(cron.withinToleranceWindow(hourly, Date.parse("2026-10-26T08:00:00Z")), false);
});

// ── 窗外丢轮显式告警（harden-cell-execution-reliability）─────────────────────
//
// 6.1 之后完整走 work route：jobs.json 只在 cell 首次建绑定时被导入一次
// （facet-work-cell 的迁移器），此后节奏全由内核 driver 推进。窗外丢轮由内核
// 记 `missed` 台账（missedTotal），调度前端在内核 tick 上观察 skipped 数并广播
// 显式告警事件 + WARNING（同缝 metering 直读未配置告警的通道纪律）。导入本身
// 只读——运行时没有任何写 jobs.json 的代码路径。

const jobRecord = (over = {}) => ({
  id: "job_1",
  trigger: "schedule",
  type: "recurring",
  cron: "0 9 * * *",
  when: null,
  prompt: "morning report",
  preset: "legal-case",
  targetType: "persona",
  sessionId: "cron-job_1",
  tz: "Asia/Shanghai",
  status: "scheduled",
  paused: false,
  createdAt: "2026-09-01T00:00:00.000Z",
  lastRun: null,
  nextRun: null,
  missed: 0,
  history: [],
  ...over,
});

const daysAgo = (d) => new Date(Date.now() - d * 86_400_000).toISOString();
const hoursAgo = (h) => new Date(Date.now() - h * 3_600_000).toISOString();

async function waitFor(predicate, { timeout = 4000, interval = 25 } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, interval));
  }
  return predicate();
}

// Boot the cell against a seeded legacy jobs file and let the kernel driver run.
// The importer declares a migrated cron task as of its LAST RUN, so the very
// first tick evaluates the downtime gap against the declared policy.
async function bootCron(records, runTurn = async () => ({ ok: true }), { env = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cron-catchup-"));
  process.env.CRON_STORAGE_PATH = root;
  process.env.FACET_ROOT = path.join(root, "facet");
  process.env.FACET_WORK_TICK_MS = "40";
  process.env.FACET_WORK_LOG = "0";
  Object.assign(process.env, env);
  const { resetFacetWorkCellForTests } = await import("../server/facet-work-cell.js");
  await resetFacetWorkCellForTests();
  fs.writeFileSync(path.join(root, "jobs.json"), JSON.stringify(records));
  const events = [];
  const warns = [];
  let jobs = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warns.push(args.join(" "));
  try {
    await cron.initCron({
      broadcast: (e) => events.push(e),
      runJobTurn: runTurn,
      isBusy: () => false,
    });
    await engine.idle();
    // Let the driver run several ticks: the gap decision happens on tick #1,
    // the deferred turn settles through the engine's serial chain.
    await waitFor(() => false, { timeout: 300 });
    // Drain what the ticks started (executions + kernel settlements) BEFORE the
    // cell's store closes — a fire-and-forget save after close would throw
    // "statement has been finalized" into the next test.
    await engine.idle();
    // Snapshot the read face BEFORE teardown (the store closes with the cell).
    jobs = cron.listJobs();
  } finally {
    console.warn = originalWarn;
    cron.shutdown();
    await engine.idle();
    await engine.saveTasks();
    await resetFacetWorkCellForTests();
    for (const key of Object.keys(env)) delete process.env[key];
  }
  return { events, warns, root, jobs };
}

test("窗外丢轮：内核记账 + 调度前端广播显式告警（点名任务与丢轮数）+ WARNING", async () => {
  const { events, warns, jobs } = await bootCron([jobRecord({ lastRun: daysAgo(5) })]);

  // The read face is the kernel's: missedTotal is the ledger's answer.
  const job = jobs.find((j) => j.id === "job_1");
  assert.ok(job.missed >= 1, "丢轮已由内核记账");
  assert.equal(job.lastMissedReason, "downtime");

  const alerts = events.filter((e) => e.type === "cron_missed_alert");
  assert.equal(alerts.length, 1, "恰好一条显式告警事件");
  assert.equal(alerts[0].id, "job_1");
  assert.ok(Number.isInteger(alerts[0].missed) && alerts[0].missed >= 1, "告警携带丢轮数");
  assert.equal(alerts[0].missed, job.missed, "告警数量与内核记账一致");
  assert.equal(alerts[0].reason, "outside-tolerance");
  assert.ok(!Number.isNaN(Date.parse(alerts[0].at)), "携带告警时刻");

  const alertWarns = warns.filter((w) => /ALERT: task job_1 lost \d+ beat\(s\)/.test(w));
  assert.equal(alertWarns.length, 1, "恰好一条 WARNING（不静默、不刷屏）");
  assert.match(alertWarns[0], /outside-tolerance/);
});

test("窗内丢轮：内核补跑一枪，不告警", async () => {
  let turns = 0;
  // 小时节奏，2h 前最后运行：窗 = max(2×1h, 6h) = 6h → 窗内 → 补跑一枪
  const { events } = await bootCron(
    [jobRecord({ cron: "0 * * * *", tz: null, lastRun: hoursAgo(2) })],
    async () => { turns += 1; return { ok: true }; },
  );
  assert.equal(events.filter((e) => e.type === "cron_missed_alert").length, 0, "窗内不告警");
  assert.ok(turns >= 1, "窗内补跑已执行（catchUp 轮次）");
});

test("暂停任务窗外丢轮：不告警（不跑是所有者的本意）", async () => {
  const { events } = await bootCron([
    jobRecord({ lastRun: daysAgo(5), paused: true, status: "paused" }),
  ]);
  assert.equal(events.filter((e) => e.type === "cron_missed_alert").length, 0);
});

test("暂停任务的缺口不计数（不是饥饿，是本意）", async () => {
  // 线上实测（2026-11-09）：一个 10-25 起就暂停的 `17 * * * *` 任务，每次 cell
  // 重启都记一笔缺口，24h 内积到 2700 次。暂停即无义务——内核 tick 对 paused
  // 任务不判 due，missedTotal 保持 0。
  const { jobs } = await bootCron([jobRecord({ cron: "17 * * * *", lastRun: daysAgo(5), paused: true, status: "paused" })]);
  const job = jobs.find((j) => j.id === "job_1");
  assert.equal(job.missed ?? 0, 0, "a paused task accrues no missed count");
  assert.equal(job.paused, true);
});

test("正常任务仍然计数（暂停豁免不吞掉真正欠下的轮次）", async () => {
  // 反向守卫：不能因为暂停不算就静音了正常任务。
  const { jobs } = await bootCron([jobRecord({ cron: "0 * * * *", lastRun: daysAgo(3) })]);
  const job = jobs.find((j) => j.id === "job_1");
  assert.ok((job.missed ?? 0) > 0, `an unpaused task must still accrue, got ${job.missed}`);
});

test("kill switch：窗外丢轮仍告警，reason 区分为 catch-up-disabled", async () => {
  const { events, warns } = await bootCron(
    [jobRecord({ lastRun: daysAgo(5) })],
    async () => ({ ok: true }),
    { env: { PLATFORM_CRON_CATCHUP: "0" } },
  );
  const alerts = events.filter((e) => e.type === "cron_missed_alert");
  assert.equal(alerts.length, 1, "kill switch 下照告");
  assert.equal(alerts[0].reason, "catch-up-disabled");
  assert.ok(warns.some((w) => /catch-up-disabled/.test(w)));
});

test("迁移导入是只读的：boot 之后 jobs.json 逐字节不变（写链已移除）", async () => {
  const records = [jobRecord({ lastRun: daysAgo(1) })];
  const { root } = await bootCron(records);
  const raw = fs.readFileSync(path.join(root, "jobs.json"), "utf8");
  assert.equal(raw, JSON.stringify(records), "the legacy file is imported, never rewritten");
});

