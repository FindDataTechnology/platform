// tide-session-budget-reap 1.1 判据（bl-tide-session-budget-reap--1.1 → reap-tests-green）
//
// 每条判据都走真实台账（better-sqlite3 落盘 → admitSession/sessionBudgetStatus →
// 真 session_budget / task_ledger / task_events 行），不是构造 payload 断言对象：
//   ① planStaleBudgetSessions 纯逻辑：terminal 即刻 reap / 非 running 超窗 reap /
//      running 永不 reap / 无 taskId 不判 / 龄期内不碰；
//   ② 泄漏→可派发：live=13（3 条泄漏：task=ready、龄期 30min）+ maxLive=12，读侧自愈后
//      live=10、3 条落 closed_at + close_reason='stale_reap' + session.stale_reap 事件，
//      新卡 admitSession 可过；自愈前原始 live 计数确实是 13（负例先证闸会红）；
//   ③ running 卡会话永不 reap（龄期 60min 仍 open、仍计 live）；
//   ④ 终态任务（done/cancelled/failed）会话即使年轻也 reap；
//   ⑤ 正常关闭路径零变化（closeSession 行不被 reap，close_reason 为空）；
//   ⑥ CLI：node scripts/tide-session-reap.mjs --dry-run 只报不改、--apply 落账、
//      --json 可机读，退出码 0。
//
// Run: node --test scripts/test-tide-session-reap.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

delete process.env.TIDE_TASK_LEDGER_DISABLED;

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const scriptPath = path.join(here, "tide-session-reap.mjs");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-session-reap-"));

const ledger = await import("../lib/wave-ledger.js");
const {
  configureWaveLedgerDb,
  closeWaveDb,
  getWaveDb,
  createWave,
  admitSession,
  closeSession,
  sessionBudgetStatus,
  reapStaleBudgetSessions,
  planStaleBudgetSessions,
  sessionBudgetCloseReasonColumnPlan,
  sessionReapWindowMs,
  SESSION_REAP_DEFAULT_WINDOW_MS,
  SESSION_REAP_TERMINAL_STATUSES,
} = ledger;
const { parseReapArgs } = await import("./tide-session-reap.mjs");

const WIDE = Object.freeze({ maxLive: 99, maxNewPerHour: 999, maxChildrenPerSession: 99, windowMs: 60 * 60 * 1000 });

function freshDb(name) {
  closeWaveDb();
  const file = path.join(dir, `${name}.db`);
  configureWaveLedgerDb(file);
  createWave({ customId: `wave-${name}` });
  return file;
}

function seedTask(db, { taskId, waveId, status }) {
  const t = Date.now();
  db.prepare(`INSERT INTO task_ledger
    (task_id, wave_id, repo, base_sha, branch, acceptance, deliverable, kind, needs, status, priority, card, created_at, updated_at)
    VALUES (?, ?, 'repo', 'base', 'branch', '[]', 'required', 'implement', '[]', ?, 0, '{}', ?, ?)`)
    .run(taskId, waveId, status, t, t);
}

function openSessionRow(db, { sessionId, taskId, openedAt, agent = null, pack = null }) {
  db.prepare("INSERT INTO session_budget (session_id, task_id, parent_id, agent, pack, opened_at, closed_at) VALUES (?, ?, NULL, ?, ?, ?, NULL)")
    .run(sessionId, taskId, agent, pack, openedAt);
}

function sessionRow(db, sessionId) {
  return db.prepare("SELECT * FROM session_budget WHERE session_id = ?").get(sessionId);
}

test("纯判据 planStaleBudgetSessions：terminal 即刻 reap / 非 running 超窗 reap / running 永不 reap", () => {
  const now = 10_000_000_000;
  const win = SESSION_REAP_DEFAULT_WINDOW_MS;
  const rows = [
    { sessionId: "s-done", taskId: "t-done", openedAt: now - 1_000, taskStatus: "done" },         // terminal，年轻也 reap
    { sessionId: "s-cancel", taskId: "t-cancel", openedAt: now - 1_000, taskStatus: "cancelled" }, // terminal
    { sessionId: "s-failed", taskId: "t-failed", openedAt: now - 1_000, taskStatus: "failed" },    // terminal
    { sessionId: "s-ready-old", taskId: "t-ready", openedAt: now - 30 * 60_000, taskStatus: "ready" }, // 非 running + 超窗
    { sessionId: "s-ready-young", taskId: "t-young", openedAt: now - 5 * 60_000, taskStatus: "ready" }, // 龄期内 → 不碰
    { sessionId: "s-running-old", taskId: "t-run", openedAt: now - 60 * 60_000, taskStatus: "running" }, // running 永不 reap
    { sessionId: "s-host", taskId: null, openedAt: now - 60 * 60_000, taskStatus: null },          // 无 taskId → 不判
    { sessionId: "s-missing-task", taskId: "t-gone", openedAt: now - 30 * 60_000, taskStatus: null }, // 无 task 行：非 running + 超窗
  ];
  const stale = planStaleBudgetSessions({ rows, now, reapWindowMs: win });
  assert.deepEqual(stale.map((s) => s.sessionId).sort(), ["s-cancel", "s-done", "s-failed", "s-missing-task", "s-ready-old"]);
  assert.equal(stale.find((s) => s.sessionId === "s-done").why, "terminal_task");
  assert.equal(stale.find((s) => s.sessionId === "s-ready-old").why, "aged_non_running");
  assert.deepEqual([...SESSION_REAP_TERMINAL_STATUSES].sort(), ["cancelled", "done", "failed"]);
  assert.equal(sessionReapWindowMs({ TIDE_SESSION_REAP_WINDOW_MS: "0" }), 0);
  assert.equal(sessionReapWindowMs({}), SESSION_REAP_DEFAULT_WINDOW_MS);
  // 负例：running + 龄期极大 → 空（判据不是「够老就关」）
  const runningOnly = planStaleBudgetSessions({
    rows: [{ sessionId: "r", taskId: "t", openedAt: 0, taskStatus: "running" }],
    now: 10_000_000_000, reapWindowMs: 1,
  });
  assert.equal(runningOnly.length, 0);
});

test("泄漏→可派发：live=13（泄漏 3 条 ready 30min）+ maxLive=12，读侧自愈后 live=10 并具名落账", () => {
  const file = freshDb("leak-heal");
  const db = getWaveDb();
  const waveId = "wave-leak-heal";
  const now = Date.now();

  // 10 条真活会话：task=running，龄期 20min（超窗但 running 永不 reap）
  for (let i = 0; i < 10; i++) {
    seedTask(db, { taskId: `live-${i}`, waveId, status: "running" });
    openSessionRow(db, { sessionId: `s-live-${i}`, taskId: `live-${i}`, openedAt: now - 20 * 60_000, agent: "doubao" });
  }
  // 3 条泄漏会话：task=ready，龄期 30min
  for (let i = 0; i < 3; i++) {
    seedTask(db, { taskId: `leak-${i}`, waveId, status: "ready" });
    openSessionRow(db, { sessionId: `s-leak-${i}`, taskId: `leak-${i}`, openedAt: now - 30 * 60_000, agent: "doubao" });
  }

  // 负例先证闸会红：不启用自愈的原始读面 live=13 > maxLive=12 → free=0，
  // 且此时假满载下 admit 会被拒（证明泄漏确实能把派发卡死）。
  const poisoned = sessionBudgetStatus({ now, applyReap: false, limits: { ...WIDE, maxLive: 12 } });
  assert.equal(poisoned.live, 13);
  assert.equal(poisoned.free, 0);
  assert.equal(sessionRow(db, "s-leak-0").closed_at, null);

  // 读侧自愈：sessionBudgetStatus 默认按「terminal 或非 running 且龄期>10min」关泄漏行
  const healed = sessionBudgetStatus({ now, limits: { ...WIDE, maxLive: 12 } });
  assert.equal(healed.live, 10, "3 条泄漏不得再计 live");
  assert.equal(healed.free, 2);

  // 具名落账：行 closed_at + close_reason='stale_reap'，且每条有 session.stale_reap 事件
  const closedRows = db.prepare("SELECT session_id, closed_at, close_reason FROM session_budget WHERE closed_at IS NOT NULL ORDER BY session_id").all();
  assert.equal(closedRows.length, 3);
  for (const r of closedRows) {
    assert.equal(r.close_reason, "stale_reap");
    assert.ok(r.closed_at > 0);
  }
  const events = db.prepare("SELECT task_id, detail FROM task_events WHERE kind = 'session.stale_reap' ORDER BY task_id").all();
  assert.deepEqual(events.map((e) => e.task_id), ["leak-0", "leak-1", "leak-2"]);
  assert.equal(JSON.parse(events[0].detail).reason, "stale_reap");

  // running 卡会话仍 open 且仍计 live
  for (let i = 0; i < 10; i++) {
    assert.equal(sessionRow(db, `s-live-${i}`).closed_at, null, `running 卡会话 s-live-${i} 不得被 reap`);
  }

  // 泄漏清掉后可派发：新卡 admit 通过（此前 free=0 会被拒）
  const admitted = admitSession({
    sessionId: "s-new", taskId: "new-1", limits: { ...WIDE, maxLive: 12 }, now,
  });
  assert.equal(admitted.ok, true, "自愈后余量 2，新派发必须可过");
  assert.equal(admitted.live, 11);
  assert.ok(fs.existsSync(file));
});

test("admitSession 写事务内先自愈：即使调用方没先读 status，也不会被泄漏行拒 max-live-sessions", () => {
  freshDb("admit-self-heal");
  const db = getWaveDb();
  const waveId = "wave-admit-self-heal";
  const now = Date.now();
  for (let i = 0; i < 11; i++) {
    seedTask(db, { taskId: `ok-${i}`, waveId, status: "running" });
    openSessionRow(db, { sessionId: `s-ok-${i}`, taskId: `ok-${i}`, openedAt: now - 60_000 });
  }
  for (let i = 0; i < 3; i++) {
    seedTask(db, { taskId: `leak-${i}`, waveId, status: "ready" });
    openSessionRow(db, { sessionId: `s-leak-${i}`, taskId: `leak-${i}`, openedAt: now - 30 * 60_000 });
  }
  const r = admitSession({ sessionId: "s-new", taskId: "t-new", limits: { ...WIDE, maxLive: 12 }, now });
  assert.equal(r.ok, true, "泄漏 3 行先被具名 reap，live 11 < 12 必须放行");
  assert.equal(r.live, 12);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM session_budget WHERE closed_at IS NULL").get().n, 12);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM session_budget WHERE close_reason = 'stale_reap'").get().n, 3);
});

test("终态任务（done/cancelled/failed）会话即使年轻也 reap；正常关闭路径零变化", () => {
  freshDb("terminal");
  const db = getWaveDb();
  const waveId = "wave-terminal";
  const now = Date.now();
  for (const status of ["done", "cancelled", "failed"]) {
    seedTask(db, { taskId: `t-${status}`, waveId, status });
    openSessionRow(db, { sessionId: `s-${status}`, taskId: `t-${status}`, openedAt: now - 1_000 });
  }
  const report = reapStaleBudgetSessions({ apply: true, now });
  assert.equal(report.count, 3);
  assert.deepEqual(report.stale.map((s) => s.taskId).sort(), ["t-cancelled", "t-done", "t-failed"]);
  for (const status of ["done", "cancelled", "failed"]) {
    const row = sessionRow(db, `s-${status}`);
    assert.equal(row.close_reason, "stale_reap");
    assert.ok(row.closed_at > 0);
  }

  // 正常关闭的会话（closeSession 路径）：close_reason 保持 NULL，不被改写
  seedTask(db, { taskId: "t-normal", waveId, status: "done" });
  const normal = admitSession({ sessionId: "s-normal", taskId: "t-normal", limits: WIDE, now });
  assert.equal(normal.ok, true);
  closeSession({ sessionId: "s-normal", now: now - 500 });
  const closedAtBefore = sessionRow(db, "s-normal").closed_at;

  // 再跑一轮 reap：已正常关闭的行不在 open 扫描面，时间戳与名都不变
  const second = reapStaleBudgetSessions({ apply: true, now: now + 1_000 });
  assert.equal(second.count, 0);
  const normalRow = sessionRow(db, "s-normal");
  assert.equal(normalRow.closed_at, closedAtBefore, "正常关闭时间戳不得被 reap 改写");
  assert.equal(normalRow.close_reason, null, "正常关闭不留 stale_reap 名");
});

test("running 卡会话永不 reap：龄期 60min 的 running 行 reapStaleBudgetSessions 不动它", () => {
  freshDb("running-never");
  const db = getWaveDb();
  const waveId = "wave-running-never";
  const now = Date.now();
  seedTask(db, { taskId: "t-run", waveId, status: "running" });
  openSessionRow(db, { sessionId: "s-run", taskId: "t-run", openedAt: now - 60 * 60_000 });
  const report = reapStaleBudgetSessions({ apply: true, now });
  assert.equal(report.count, 0);
  assert.equal(sessionRow(db, "s-run").closed_at, null);
  assert.equal(report.liveAfter, 1);
});

test("迁移列：旧台账 session_budget 无 close_reason 时幂等补列", () => {
  assert.deepEqual(sessionBudgetCloseReasonColumnPlan([]), ["ALTER TABLE session_budget ADD COLUMN close_reason TEXT"]);
  assert.deepEqual(sessionBudgetCloseReasonColumnPlan(["session_id", "close_reason"]), []);
});

test("CLI：--dry-run 只报不改且退出 0；--apply 落账；--json 可机读；参数解析", () => {
  const file = freshDb("cli");
  const db = getWaveDb();
  const waveId = "wave-cli";
  const now = Date.now();
  seedTask(db, { taskId: "t-leak", waveId, status: "ready" });
  openSessionRow(db, { sessionId: "s-cli-leak", taskId: "t-leak", openedAt: now - 30 * 60_000 });
  seedTask(db, { taskId: "t-live", waveId, status: "running" });
  openSessionRow(db, { sessionId: "s-cli-live", taskId: "t-live", openedAt: now - 30 * 60_000 });
  closeWaveDb();

  const dryOut = execFileSync(process.execPath, [scriptPath, "--dry-run", "--db", file, "--json"], { encoding: "utf8" });
  const dry = JSON.parse(dryOut);
  assert.equal(dry.mode, "dry-run");
  assert.equal(dry.apply, false);
  assert.equal(dry.count, 1);
  assert.equal(dry.stale[0].sessionId, "s-cli-leak");
  assert.equal(dry.liveBefore, 2);
  assert.equal(dry.liveAfter, 1);

  // dry-run 不改账：重新打开验证行仍 open
  configureWaveLedgerDb(file);
  assert.equal(sessionRow(getWaveDb(), "s-cli-leak").closed_at, null);
  closeWaveDb();

  const applyOut = execFileSync(process.execPath, [scriptPath, "--apply", "--db", file, "--json"], { encoding: "utf8" });
  const applied = JSON.parse(applyOut);
  assert.equal(applied.mode, "apply");
  assert.equal(applied.reaped, 1);
  assert.equal(applied.liveAfter, 1);

  configureWaveLedgerDb(file);
  const row = sessionRow(getWaveDb(), "s-cli-leak");
  assert.equal(row.close_reason, "stale_reap");
  assert.ok(row.closed_at > 0);
  assert.equal(sessionRow(getWaveDb(), "s-cli-live").closed_at, null);

  // 人类可读输出也退出 0
  const human = execFileSync(process.execPath, [scriptPath, "--dry-run", "--db", file], { encoding: "utf8" });
  assert.match(human, /tide session reap \(dry-run\)/);
  assert.equal(human.includes("tide-session-reap:"), false);

  // 参数解析
  assert.deepEqual(parseReapArgs(["--dry-run", "--json", "--db", "/x.db", "--window-ms=60000"]), {
    apply: false, dryRun: true, json: true, db: "/x.db", windowMs: 60000,
  });
  assert.equal(parseReapArgs(["--apply", "--dry-run"]).apply, false, "--dry-run 优先于 --apply");
  assert.equal(parseReapArgs(["--apply"]).apply, true);
  assert.equal(parseReapArgs(["--window-ms=0"]).windowMs, 0);
  assert.throws(() => parseReapArgs(["--bogus"]), /unknown argument/);
  // 值参数失败即关门：缺值/空值/坏数字都抛，不静默回落到默认账本或默认窗。
  assert.throws(() => parseReapArgs(["--db"]), /--db requires a value/);
  assert.throws(() => parseReapArgs(["--db="]), /--db requires a value/);
  assert.throws(() => parseReapArgs(["--window-ms"]), /--window-ms requires a value/);
  assert.throws(() => parseReapArgs(["--window-ms", "abc"]), /--window-ms requires a non-negative number/);
  assert.throws(() => parseReapArgs(["--window-ms=-1"]), /--window-ms requires a non-negative number/);
});

test.after(() => {
  closeWaveDb();
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
});