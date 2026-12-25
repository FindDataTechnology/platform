// tide-budget-ledger-desync 1.1 判据（bl-tide-budget-ledger-desync--1.1 → desync-tests-green）
//
// 实测（2026-12-17 21:0x，真台账 ~/.facet/tide.db）：running 11 卡里 2 张没有
// open 的 session_budget 行，live 只数 open 行 ⇒ 并发闸少算。根因是会话复用：
// 段 worker 的行挂在「起 worker 的那张卡」上，那张卡转终态后 stale_reap 把行关了，
// 后续卡片仍跑在同一个 worker 上却不再 admit（reap 修的是「有行无任务」，这是
// 反方向「有任务无行」）。本文件钉三面：
//   ① 读侧反向对账：running 卡无 open 行 → live 仍按卡计，并落具名
//      session.budget_row_missing 事件（按 attempt 幂等，不刷屏）；已有 open 行的
//      running 卡只计一次（不重复计）；
//   ② 写侧兜底：startTask 成功后恰有一条 open session（缺则补 task:… 行并落
//      session.budget_backfill；先 admit 过的正常路径不补、不重）；
//   ③ 回归：reap 四形态（terminal 即关 / running 永不 / 非 running 超窗关 /
//      无 taskId 不判）不变。
//
// 全部走真实台账（better-sqlite3 落盘 → startTask/sessionBudgetStatus → 真
// session_budget / task_ledger / task_events 行），不是构造 payload 断言对象。
//
// Run: node --test scripts/test-tide-budget-desync.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

delete process.env.TIDE_TASK_LEDGER_DISABLED;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-budget-desync-"));

const ledger = await import("../lib/wave-ledger.js");
const {
  configureWaveLedgerDb,
  closeWaveDb,
  getWaveDb,
  createWave,
  createTask,
  offerTask,
  claimTask,
  startTask,
  admitSession,
  sessionBudgetStatus,
  reapStaleBudgetSessions,
} = ledger;

const WIDE = Object.freeze({ maxLive: 99, maxNewPerHour: 999, maxChildrenPerSession: 99, windowMs: 60 * 60 * 1000 });

function freshDb(name) {
  closeWaveDb();
  const file = path.join(dir, `${name}.db`);
  configureWaveLedgerDb(file);
  createWave({ customId: `wave-${name}` });
  return file;
}

function seedTask(db, { taskId, waveId, status, attempt = 1 }) {
  const t = Date.now();
  db.prepare(`INSERT INTO task_ledger
    (task_id, wave_id, repo, base_sha, branch, acceptance, deliverable, kind, needs, status, attempt, priority, card, created_at, updated_at)
    VALUES (?, ?, 'repo', 'base', 'branch', '[]', 'required', 'implement', '[]', ?, ?, 0, '{}', ?, ?)`)
    .run(taskId, waveId, status, attempt, t, t);
}

function openSessionRow(db, { sessionId, taskId, openedAt, closedAt = null }) {
  db.prepare("INSERT INTO session_budget (session_id, task_id, parent_id, agent, pack, opened_at, closed_at) VALUES (?, ?, NULL, NULL, NULL, ?, ?)")
    .run(sessionId, taskId, openedAt, closedAt);
}

function sessionRows(db, taskId) {
  return db.prepare("SELECT * FROM session_budget WHERE task_id = ?").all(taskId);
}

function eventsOf(db, taskId, kind) {
  return db.prepare("SELECT * FROM task_events WHERE task_id = ? AND kind = ? ORDER BY id").all(taskId, kind);
}

// ── ① 读侧反向对账 ─────────────────────────────────────────────────────────

test("负例：running 卡无 open session ⇒ live 仍按卡计且落具名 budget_row_missing（幂等）", () => {
  freshDb("reverse");
  const db = getWaveDb();
  const waveId = "wave-reverse";
  const now = Date.now();

  // 真活：running + open 行（20min 前开的，reap 不碰 running）
  seedTask(db, { taskId: "run-open", waveId, status: "running" });
  openSessionRow(db, { sessionId: "s-run-open", taskId: "run-open", openedAt: now - 20 * 60_000 });
  // 失同步形态 A：running 但从未有行（实测 3 卡里的 1 张）
  seedTask(db, { taskId: "run-none", waveId, status: "running" });
  // 失同步形态 B：running 且历史全 closed（实测 6 卡里的 3 张）
  seedTask(db, { taskId: "run-closed", waveId, status: "running" });
  openSessionRow(db, { sessionId: "s-run-closed", taskId: "run-closed", openedAt: now - 40 * 60_000, closedAt: now - 30 * 60_000 });
  // 非 running 但对账不该动它：年轻 open 行（窗内 reap 不关）仍按行计
  seedTask(db, { taskId: "ready-open", waveId, status: "ready" });
  openSessionRow(db, { sessionId: "s-ready-open", taskId: "ready-open", openedAt: now - 1_000 });

  // 负例先证：只数 open 行 = 2 —— 与真实 live（4 条通道：2 running+行、2 running 无行）
  // 恰好少 2，正是「并发闸少算」在真数据上的形态。
  const rowsOnly = db.prepare("SELECT COUNT(*) AS n FROM session_budget WHERE closed_at IS NULL").get().n;
  assert.equal(rowsOnly, 2);

  const status = sessionBudgetStatus({ now, limits: WIDE });
  assert.equal(status.live, 4, "2 条 open 行 + 2 张无行 running 卡，各计一次");
  assert.deepEqual(status.missingBudget, ["run-closed", "run-none"], "按卡点名，不静默");

  // 具名事件：每张失同步卡一条，事件名带 budget_row_missing
  const noneEvents = eventsOf(db, "run-none", "session.budget_row_missing");
  const closedEvents = eventsOf(db, "run-closed", "session.budget_row_missing");
  assert.equal(noneEvents.length, 1);
  assert.equal(closedEvents.length, 1);
  assert.equal(JSON.parse(noneEvents[0].detail).taskId, "run-none");
  assert.equal(JSON.parse(noneEvents[0].detail).reason, "budget_row_missing");
  // 有行的卡不落 missing 事件
  assert.equal(eventsOf(db, "run-open", "session.budget_row_missing").length, 0);

  // 幂等：再读一次同一个 attempt，不重复落事件（读面会被每张 offered 卡各调一次）
  sessionBudgetStatus({ now: now + 1_000, limits: WIDE });
  assert.equal(eventsOf(db, "run-none", "session.budget_row_missing").length, 1);
  assert.equal(eventsOf(db, "run-closed", "session.budget_row_missing").length, 1);

  // 只读探针（applyReap:false）也照实计数，但一条事件都不写
  const eventsBefore = db.prepare("SELECT COUNT(*) AS n FROM task_events WHERE kind = 'session.budget_row_missing'").get().n;
  const probe = sessionBudgetStatus({ now: now + 2_000, limits: WIDE, applyReap: false });
  assert.equal(probe.live, 4);
  assert.deepEqual(probe.missingBudget, ["run-closed", "run-none"]);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM task_events WHERE kind = 'session.budget_row_missing'").get().n, eventsBefore);
});

test("正例：running 卡已有 open session ⇒ 只计一次，且不落 missing 事件", () => {
  freshDb("no-double");
  const db = getWaveDb();
  const waveId = "wave-no-double";
  const now = Date.now();
  seedTask(db, { taskId: "t-once", waveId, status: "running" });
  openSessionRow(db, { sessionId: "s-once", taskId: "t-once", openedAt: now - 5 * 60_000 });

  const status = sessionBudgetStatus({ now, limits: WIDE });
  assert.equal(status.live, 1, "行 + 卡不得算两次");
  assert.deepEqual(status.missingBudget, []);
  assert.equal(eventsOf(db, "t-once", "session.budget_row_missing").length, 0);
});

// ── ② 写闸：admitSession 按真负载判满（review must-fix）──────────────────
//
// 复现（wave_reviews 2267）：10 条 open 行 + 1 张 running 无行卡、maxLive=11，
// 读面 live 已算 11，admitSession 却只数 open 行（10<11）仍放行第 11 行——
// 真负载 12>11，proposal 后果 1「并发闸放行超过真实负载」原样复现。

test("写闸：running 卡无行计入 admitSession——满额拒新卡，自愈卡不因自己缺行被卡死", () => {
  freshDb("admit-gate");
  const db = getWaveDb();
  const waveId = "wave-admit-gate";
  const now = Date.now();
  const LIMITS = { maxLive: 11, maxNewPerHour: 999, maxChildrenPerSession: 99, windowMs: 60 * 60 * 1000 };

  for (let i = 0; i < 10; i += 1) {
    seedTask(db, { taskId: `row-${i}`, waveId, status: "running" });
    openSessionRow(db, { sessionId: `s-${i}`, taskId: `row-${i}`, openedAt: now - 60_000 });
  }
  seedTask(db, { taskId: "run-norow", waveId, status: "running" });

  // 读面口径：真负载 11
  assert.equal(sessionBudgetStatus({ now, limits: LIMITS }).live, 11);

  // 写闸必须同样判满：再开一条真负载到 12 > 11
  const refused = admitSession({ sessionId: "s-new", taskId: "new-card", limits: LIMITS, now });
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, "max-live-sessions");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM session_budget WHERE session_id = 's-new'").get().n, 0, "拒了就不许落行");

  // 自愈路径不被自己卡死：给缺行卡本人 admit 时，这一行本就归它——不计入自己的 missing
  const heal = admitSession({ sessionId: "s-heal", taskId: "run-norow", limits: LIMITS, now });
  assert.equal(heal.ok, true);
  // 自愈后真负载 = 11 条行，再开新卡仍拒
  const refusedAfterHeal = admitSession({ sessionId: "s-new-2", taskId: "new-card", limits: LIMITS, now });
  assert.equal(refusedAfterHeal.ok, false);
  assert.equal(refusedAfterHeal.reason, "max-live-sessions");

  // 负控：额度放宽到 12 时同形态放行，证明拒绝来自负载而不是恒拒
  const underCap = admitSession({ sessionId: "s-new-3", taskId: "new-card", limits: { ...LIMITS, maxLive: 12 }, now });
  assert.equal(underCap.ok, true);
});

// ── ③ 写侧兜底：startTask 成功后恰有一条 open session ──────────────────────

function readyToRun(taskId, waveId) {
  createTask({
    taskId, waveId, repo: "/tmp/repo", baseSha: "deadbeef", branch: "tide/desync",
    acceptance: [{ id: "a", text: "done" }],
  });
  assert.equal(offerTask(taskId).ok, true);
  assert.equal(claimTask(taskId, { agent: "w1" }).ok, true);
}

test("写侧：卡转 running 缺行 ⇒ startTask 补恰一条 open 行并落 session.budget_backfill", () => {
  freshDb("backfill");
  const db = getWaveDb();
  const waveId = "wave-backfill";
  const now = Date.now();
  readyToRun("t-backfill", waveId);

  const started = startTask("t-backfill", { agent: "w1", now });
  assert.equal(started.ok, true);
  const rows = sessionRows(db, "t-backfill");
  assert.equal(rows.length, 1, "恰一条，不是零条也不是两条");
  assert.equal(rows[0].closed_at, null);
  assert.match(rows[0].session_id, /^task:t-backfill:/);
  const backfills = eventsOf(db, "t-backfill", "session.budget_backfill");
  assert.equal(backfills.length, 1);
  assert.equal(JSON.parse(backfills[0].detail).via, "startTask");

  // running 重入（dispatch 重试走 reused 分支）：不缺就不补
  const again = startTask("t-backfill", { agent: "w1", now: now + 1_000 });
  assert.equal(again.ok, true);
  assert.equal(sessionRows(db, "t-backfill").length, 1);

  // 已在 running 且缺行（段 worker 复用形态）：reused 分支同样补，恰一条
  const db2Task = "t-reused";
  seedTask(db, { taskId: db2Task, waveId, status: "running" });
  const reused = startTask(db2Task, { now: now + 2_000 });
  assert.equal(reused.ok, true);
  assert.equal(reused.reused, true);
  assert.match(reused.budgetBackfill ?? "", /^task:t-reused:/);
  const reusedRows = sessionRows(db, db2Task);
  assert.equal(reusedRows.length, 1, "reused 分支补恰一条");
  assert.equal(reusedRows[0].closed_at, null);
  assert.equal(eventsOf(db, db2Task, "session.budget_backfill").length, 1);
});

test("写侧：先 admit 过的正常路径零变化——startTask 不再补行、不改行", () => {
  freshDb("normal");
  const db = getWaveDb();
  const waveId = "wave-normal";
  const now = Date.now();
  readyToRun("t-normal", waveId);
  const admitted = admitSession({ sessionId: "s-pre", taskId: "t-normal", limits: WIDE, now });
  assert.equal(admitted.ok, true);

  assert.equal(startTask("t-normal", { agent: "w1", now }).ok, true);
  const rows = sessionRows(db, "t-normal");
  assert.deepEqual(rows.map((r) => r.session_id), ["s-pre"], "正常路径的行保持原样");
  assert.equal(rows[0].closed_at, null);
  assert.equal(eventsOf(db, "t-normal", "session.budget_backfill").length, 0);
});

test("写侧：补出来的 task: 行随 settle 关闭（不漏成永久 live）；worker 自己持有的行不被误关", () => {
  freshDb("settle-pair");
  const db = getWaveDb();
  const waveId = "wave-settle-pair";
  const now = Date.now();
  readyToRun("t-pair", waveId);
  assert.equal(startTask("t-pair", { agent: "w1", now }).ok, true);
  const backfillId = sessionRows(db, "t-pair")[0].session_id;
  assert.match(backfillId, /^task:t-pair:/);

  // worker 持有的另一条会话行（非 task: 前缀）不该被 settle 误关
  openSessionRow(db, { sessionId: "s-worker-owned", taskId: "t-pair", openedAt: now });
  // 实际 run-backlog 每卡会话形态带 run 前缀：settle 必须关，否则漏到 stale_reap
  openSessionRow(db, { sessionId: "backlog-run:wave:task:t-pair:1000", taskId: "t-pair", openedAt: now });
  // 常驻段 worker 的会话（:segment:）归 worker 关，settle 不动
  openSessionRow(db, { sessionId: "backlog-run:wave:segment:implement:1:1000", taskId: "t-pair", openedAt: now });

  const settled = ledger.settleTask("t-pair", { agent: "w1", reason: "ok", now: now + 1_000 });
  assert.equal(settled.ok, true);
  assert.equal(settled.budgetClosed, 2);
  const row = db.prepare("SELECT closed_at, close_reason FROM session_budget WHERE session_id = ?").get(backfillId);
  assert.ok(row.closed_at > 0);
  assert.equal(row.close_reason, "settle");
  const prefixed = db.prepare("SELECT closed_at, close_reason FROM session_budget WHERE session_id = ?").get("backlog-run:wave:task:t-pair:1000");
  assert.ok(prefixed.closed_at > 0, "带 run 前缀的每卡会话必须随 settle 关闭");
  assert.equal(prefixed.close_reason, "settle");
  const workerOwned = db.prepare("SELECT closed_at FROM session_budget WHERE session_id = 's-worker-owned'").get();
  assert.equal(workerOwned.closed_at, null, "worker 会话归 worker 关，settle 不动它");
  const segmentWorker = db.prepare("SELECT closed_at FROM session_budget WHERE session_id = 'backlog-run:wave:segment:implement:1:1000'").get();
  assert.equal(segmentWorker.closed_at, null, "常驻段 worker 会话不被 settle 误关");
});

// ── ③ 回归：reap 四形态不变 ───────────────────────────────────────────────

test("回归：reap 四形态不变（terminal 即关 / running 永不 / 非 running 超窗关 / 无 taskId 不判）", () => {
  freshDb("reap-regression");
  const db = getWaveDb();
  const waveId = "wave-reap-regression";
  const now = Date.now();
  seedTask(db, { taskId: "t-done", waveId, status: "done" });
  openSessionRow(db, { sessionId: "s-done", taskId: "t-done", openedAt: now - 1_000 });
  seedTask(db, { taskId: "t-run", waveId, status: "running" });
  openSessionRow(db, { sessionId: "s-run", taskId: "t-run", openedAt: now - 60 * 60_000 });
  seedTask(db, { taskId: "t-ready-old", waveId, status: "ready" });
  openSessionRow(db, { sessionId: "s-ready-old", taskId: "t-ready-old", openedAt: now - 30 * 60_000 });
  seedTask(db, { taskId: "t-ready-young", waveId, status: "ready" });
  openSessionRow(db, { sessionId: "s-ready-young", taskId: "t-ready-young", openedAt: now - 1_000 });
  openSessionRow(db, { sessionId: "s-host", taskId: null, openedAt: now - 60 * 60_000 });

  const report = reapStaleBudgetSessions({ apply: true, now });
  assert.deepEqual(report.stale.map((s) => s.sessionId).sort(), ["s-done", "s-ready-old"]);
  const closed = (id) => db.prepare("SELECT closed_at, close_reason FROM session_budget WHERE session_id = ?").get(id);
  assert.equal(closed("s-done").close_reason, "stale_reap");
  assert.equal(closed("s-ready-old").close_reason, "stale_reap");
  assert.equal(closed("s-run").closed_at, null, "running 永不 reap");
  assert.equal(closed("s-ready-young").closed_at, null, "窗内不动");
  assert.equal(closed("s-host").closed_at, null, "无 taskId 不判");
});

test.after(() => {
  closeWaveDb();
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
});
