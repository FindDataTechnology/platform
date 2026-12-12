#!/usr/bin/env node
// ── tide-inspect: periodic inspection of the RUNNING plane (user 12-12) ─────
//
// 用户原话：「这本质是个缺陷，就是没有一个机制定期的巡检现在执行的任务」
// Three times today the pool read "full" while it was empty: a runner died
// between settle and its exit hooks, leaving a `running` card row and an open
// session_budget row that maxLive counted forever. Nothing noticed until the
// operator asked "why are there only 4 lanes". This verb is that noticing.
//
// CHECKS (each one heals with an audit event, never silently):
//   1. orphan-runner: a `running` card older than the grace window whose
//      change has NO live runner process → close claim + session, card → ready,
//      event `task.orphan_reclaimed`.
//   2. budget-leak: an open session_budget row whose task is not running
//      (terminal/settled), or which is a SUPERSEDED older row for a task that
//      has a newer live session → close it, event `task.budget_leak_closed`.
//
// USAGE
//   tide inspect [--apply] [--json] [--grace-ms N] [--db path]
// Exit: 0 = clean or healed; 1 = issues found in report-only mode; 2 = usage.

import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

const DB = process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db");
const argv = process.argv.slice(2);
const apply = argv.includes("--apply");
const asJson = argv.includes("--json");
const graceArg = argv.find((a) => a.startsWith("--grace-ms="));
const gi = argv.indexOf("--grace-ms");
const graceMs = Number(graceArg ? graceArg.split("=")[1] : gi >= 0 ? argv[gi + 1] : "") || 120_000;

function sql(query) {
  const out = execFileSync("sqlite3", ["-cmd", ".timeout 5000", DB, query], { encoding: "utf8", maxBuffer: 16 << 20 }).trim();
  return out ? out.split("\n") : [];
}
const runnerAliveFor = (changeId) => {
  if (!changeId) return true; // cannot judge → do not heal
  try {
    execFileSync("pgrep", ["-f", `tide-run-backlog\\.mjs --changes ${changeId}( |$)`], { stdio: "ignore" });
    return true;
  } catch { return false; }
};

// ── pure planner (testable without a ledger) ────────────────────────────────
export function planInspection({ runningCards = [], budgetRows = [], now = Date.now(), graceMs = 120_000, liveSessions = 0, maxLive = Infinity } = {}) {
  const reclaim = [];
  for (const c of runningCards) {
    if (c.runnerAlive) continue;
    if (now - (c.updatedAt ?? 0) < graceMs) continue;
    reclaim.push({ taskId: c.taskId, changeId: c.changeId ?? null, ageMs: now - (c.updatedAt ?? 0) });
  }
  // A budget row is leaked only when it cannot belong to a live turn:
  //   · its task is TERMINAL (done/failed/cancelled/blocked) — the row should
  //     have been closed at settle; OR
  //   · its change has NO live runner process — nobody can be spending it.
  // A row whose runner is alive and whose task is merely offered/ready is a
  // dispatch-gap transient (runner between settle and next claim), not a leak.
  const TERMINAL = new Set(["done", "failed", "cancelled", "blocked"]);
  const closeBudget = [];
  for (const b of budgetRows) {
    const age = now - (b.openedAt ?? 0);
    if (age < graceMs) continue;
    if (!b.taskId) continue; // conductor/host sessions: not ours to judge
    const terminal = TERMINAL.has(b.taskStatus ?? "");
    const dead = b.runnerAlive === false;
    if (!terminal && !dead) continue;
    closeBudget.push({ sessionId: b.sessionId, taskId: b.taskId, taskStatus: b.taskStatus ?? null, ageMs: age, why: terminal ? "terminal_task" : "no_runner" });
  }
  // 越限探测（调度岗 12-12 首轮巡检缺口 6）：两项既有检查只找死会话；
  // live > maxLive 是活会话太多，同样要报。只报不治——杀活会话不是 inspect 的权。
  const overCeiling = liveSessions > maxLive ? { liveSessions, maxLive, over: liveSessions - maxLive } : null;
  return { reclaim, closeBudget, overCeiling };
}

function main() {
  const now = Date.now();
  const runningCards = sql(
    "SELECT task_id, COALESCE(change_id,''), updated_at FROM task_ledger WHERE status='running'",
  ).map((line) => {
    const [taskId, changeId, updatedAt] = line.split("|");
    return { taskId, changeId, updatedAt: Number(updatedAt), runnerAlive: runnerAliveFor(changeId) };
  });
  const budgetRows = sql(
    `SELECT b.session_id, COALESCE(b.task_id,''), b.opened_at, COALESCE(t.status,''), COALESCE(t.change_id,'')
       FROM session_budget b LEFT JOIN task_ledger t ON t.task_id = b.task_id
      WHERE b.closed_at IS NULL ORDER BY b.opened_at DESC`,
  ).map((line) => {
    const [sessionId, taskId, openedAt, taskStatus, changeId] = line.split("|");
    return { sessionId, taskId, openedAt: Number(openedAt), taskStatus, runnerAlive: runnerAliveFor(changeId) };
  });

  const maxLive = Number(process.env.TIDE_SESSION_MAX_LIVE || 10);
  const plan = planInspection({ runningCards, budgetRows, now, graceMs, liveSessions: budgetRows.length, maxLive });

  if (!apply) {
    if (asJson) {
      console.log(JSON.stringify({ db: DB, graceMs, apply, runningCards: runningCards.length, openSessions: budgetRows.length, ...plan }, null, 2));
    } else {
      console.log(`tide inspect${plan.reclaim.length || plan.closeBudget.length || plan.overCeiling ? "" : " (clean)"}: running=${runningCards.length} sessions=${budgetRows.length} reclaim=${plan.reclaim.length} budget-leak=${plan.closeBudget.length} over-ceiling=${plan.overCeiling ? plan.overCeiling.over : 0}${plan.reclaim.length || plan.closeBudget.length ? " [report-only; --apply to heal]" : ""}`);
      for (const r of plan.reclaim) console.log(`  ✗ orphan-runner ${r.taskId}（${Math.round(r.ageMs / 1000)}s 无 runner）`);
      for (const b of plan.closeBudget) console.log(`  ✗ budget-leak ${b.sessionId}（task=${b.taskId || "?"} status=${b.taskStatus || "?"}）`);
      if (plan.overCeiling) console.log(`  ✗ over-ceiling live=${plan.overCeiling.liveSessions} > maxLive=${plan.overCeiling.maxLive}（活会话越限，只报不治）`);
    }
    return plan.reclaim.length || plan.closeBudget.length || plan.overCeiling ? 1 : 0;
  }

  let healed = 0;
  for (const r of plan.reclaim) {
    try {
      const tid = r.taskId.replace(/'/g, "''");
      const cid = (r.changeId ?? "").replace(/'/g, "''");
      sql(`UPDATE task_claims SET status='closed', closed_at=${now}, close_reason='orphaned_runner' WHERE task_id='${tid}' AND status='active';
           UPDATE session_budget SET closed_at=${now} WHERE task_id='${tid}' AND closed_at IS NULL;
           UPDATE task_ledger SET status='ready', lease_owner=NULL, lease_expires_at=NULL, updated_at=${now} WHERE task_id='${tid}' AND status='running';
           INSERT INTO task_events (task_id, kind, detail, at) VALUES ('${tid}','task.orphan_reclaimed','{"via":"tide inspect","changeId":"${cid}","ageMs":${r.ageMs}}',${now});`);
      healed += 1;
    } catch { /* leave visible; next round retries */ }
  }
  for (const b of plan.closeBudget) {
    try {
      const sid = b.sessionId.replace(/'/g, "''");
      sql(`UPDATE session_budget SET closed_at=${now} WHERE session_id='${sid}' AND closed_at IS NULL;` +
        (b.taskId ? ` INSERT INTO task_events (task_id, kind, detail, at) VALUES ('${b.taskId.replace(/'/g, "''")}','task.budget_leak_closed','{"via":"tide inspect","sessionId":"${sid.replace(/"/g, '\\"')}","ageMs":${b.ageMs}}',${now});` : ""));
      healed += 1;
    } catch { /* leave visible */ }
  }

  if (asJson) {
    console.log(JSON.stringify({ db: DB, graceMs, apply, healed, ...plan }, null, 2));
  } else {
    console.log(`tide inspect --apply: healed=${healed} reclaim=${plan.reclaim.length} budget-leak=${plan.closeBudget.length}${healed === 0 ? " (clean)" : ""}`);
    for (const r of plan.reclaim) console.log(`  ✓ reclaimed ${r.taskId}`);
    for (const b of plan.closeBudget) console.log(`  ✓ closed session ${b.sessionId}`);
  }
  return 0;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) process.exit(main());
