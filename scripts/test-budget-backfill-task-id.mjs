// tide-budget-backfill-task-id 判据（2026-12-19 巡检 #6/#10 实测的槽泄漏）
//
// A1 camelCase 卡对象（只有 taskId）回填 → session_budget.task_id = taskId、
//    session_id = task:<taskId>:<now>（无 undefined），task_events 落一条
//    session.budget_backfill（不再 NOT NULL constraint failed: task_events.task_id）；
// A2 卡 id 缺失 → ensureBudgetRowOn 在写任何行之前抛错，session_budget 行数不变；
// A3 预置 task:undefined:<ts> / task_id NULL 的开行 → plan 报 1 条可回收，
//    reap apply 后 closed_at 非空 + close_reason='stale_reap'；有 task_id 的
//    running 行保持 open；dry-run 只报告不落库；龄期内孤儿不回收（负向对照）。
//
// 用临时 SQLite 文件搭夹具，不写真实 ~/.facet/tide.db。
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "budget-backfill-task-id-"));
const wl = await import("../lib/wave-ledger.js");
wl.configureWaveLedgerDb(path.join(dir, "fleets.db"));
const {
  ensureBudgetRowOn, getWaveDb, createWave, createTask, offerTask, claimTask, startTask, listTaskEvents,
  planStaleBudgetSessions, reapStaleBudgetSessions,
} = wl;

function makeCard(changeId, taskId) {
  const w = createWave({ capacity: 1 });
  createTask({
    taskId, waveId: w.waveId, changeId, repo: "/tmp/repo", baseSha: "deadbeef",
    branch: `tide/${changeId}`, acceptance: [{ id: "a", text: "done" }],
  });
  offerTask(taskId);
  claimTask(taskId, { agent: "backlog-doubao", role: "tide-implementer" });
  return w.waveId;
}

test("A1 camelCase 卡对象（只有 taskId）回填 → task_id/session_id 正确、事件落库", () => {
  const conn = getWaveDb();
  const now = 1_800_000_000_000;
  const taskId = "bl-leak-a1--1.1";
  makeCard("leak-a1", taskId);

  // 只传 camelCase（模拟 scripts/tide-run-backlog.mjs 的调用点）
  const sid = ensureBudgetRowOn(conn, { taskId }, now, "doubao");
  assert.equal(sid, `task:${taskId}:${now}`, "session_id 必须是 task:<taskId>:<now>，不能带 undefined");
  const row = conn.prepare("SELECT task_id, session_id, agent, closed_at FROM session_budget WHERE session_id = ?").get(sid);
  assert.ok(row, "回填必须留下一行");
  assert.equal(row.task_id, taskId);
  assert.ok(!row.session_id.includes("undefined"));
  assert.equal(row.closed_at, null);
  assert.equal(row.agent, "doubao");

  const ev = listTaskEvents(taskId).filter((e) => e.kind === "session.budget_backfill").pop();
  assert.ok(ev, "task_events 必须落 session.budget_backfill（此前撞 NOT NULL 被 catch）");

  // 幂等：已有开行 → 返回 null，不重复落
  assert.equal(ensureBudgetRowOn(conn, { taskId }, now + 5, "doubao"), null);
  // snake_case 入参同一语义（归一两种拼写）
  assert.equal(ensureBudgetRowOn(conn, { task_id: taskId }, now + 9, "doubao"), null);
});

test("A2 缺 task id：写任何行之前抛错，session_budget 行数不变", () => {
  const conn = getWaveDb();
  const before = conn.prepare("SELECT COUNT(*) AS n FROM session_budget").get().n;
  for (const bad of [{}, { taskId: "" }, { taskId: "   " }, { task_id: null, taskId: undefined }, null, undefined]) {
    assert.throws(() => ensureBudgetRowOn(conn, bad, Date.now(), "doubao"), /缺 task id/);
  }
  const after = conn.prepare("SELECT COUNT(*) AS n FROM session_budget").get().n;
  assert.equal(after, before, "缺 id 不得落任何 session_budget 行");
  const undefinedRows = conn.prepare("SELECT COUNT(*) AS n FROM session_budget WHERE session_id LIKE 'task:undefined:%'").get().n;
  assert.equal(undefinedRows, 0);
});

test("A3 task:undefined 孤儿开行被具名回收；有 task_id 的 running 行保持 open", () => {
  const conn = getWaveDb();
  const now = 1_800_000_100_000;
  const old = now - 3_600_000;

  // 预置孤儿（正是 bug 的写入签名：session_id=task:undefined:<ts>、task_id NULL）
  conn.prepare(`INSERT INTO session_budget (session_id, task_id, parent_id, agent, pack, opened_at, closed_at)
    VALUES (?, NULL, NULL, NULL, NULL, ?, NULL)`).run(`task:undefined:${old}`, old);

  // 真 running 卡 + 它的开行（startTask 回填的合法行，task_id 非空）
  const taskId = "bl-leak-a3--1.1";
  makeCard("leak-a3", taskId);
  assert.equal(startTask(taskId, { agent: "backlog-doubao" }).ok, true);
  const aliveBefore = conn.prepare("SELECT COUNT(*) AS n FROM session_budget WHERE task_id = ? AND closed_at IS NULL").get(taskId).n;
  assert.equal(aliveBefore, 1, "running 卡应有 1 条 open 行");

  const rows = conn.prepare(`
    SELECT b.session_id, b.task_id, b.opened_at, t.status AS task_status
      FROM session_budget b LEFT JOIN task_ledger t ON t.task_id = b.task_id
     WHERE b.closed_at IS NULL`).all();
  const plan = planStaleBudgetSessions({ rows, now, reapWindowMs: 600_000 });
  const hit = plan.filter((s) => s.sessionId === `task:undefined:${old}`);
  assert.equal(hit.length, 1, "孤儿行必须进 plan");
  assert.equal(hit[0].taskId, null);
  assert.equal(hit[0].why, "task_undefined_orphan");
  assert.ok(!plan.some((s) => s.taskId === taskId), "有 task_id 的 running 行永不回收");

  // 负向对照：龄期内（< reapWindowMs）的孤儿不回收
  const young = planStaleBudgetSessions({
    rows: [{ sessionId: `task:undefined:${now}`, taskId: null, openedAt: now - 1_000, taskStatus: null }],
    now, reapWindowMs: 600_000,
  });
  assert.equal(young.length, 0);

  // dry-run 只报告、不落库
  const dry = reapStaleBudgetSessions({ now, apply: false, reapWindowMs: 600_000 });
  assert.ok(dry.stale.some((s) => s.sessionId === `task:undefined:${old}`));
  assert.equal(conn.prepare("SELECT closed_at FROM session_budget WHERE session_id = ?").get(`task:undefined:${old}`).closed_at, null, "dry-run 不得写库");

  // apply：孤儿被 close_reason='stale_reap' 关掉；running 行保持 open
  const res = reapStaleBudgetSessions({ now, apply: true, reapWindowMs: 600_000 });
  assert.ok(res.reaped >= 1);
  const orphan = conn.prepare("SELECT closed_at, close_reason FROM session_budget WHERE session_id = ?").get(`task:undefined:${old}`);
  assert.equal(orphan.closed_at, now);
  assert.equal(orphan.close_reason, "stale_reap");
  assert.equal(conn.prepare("SELECT COUNT(*) AS n FROM session_budget WHERE task_id = ? AND closed_at IS NULL").get(taskId).n, 1, "running 行不得被回收");
});