#!/usr/bin/env node
// ── Tide SQLite 快照 → PG 台账：单 change 缺行回填（幂等）────────────────────
//
// 用途（2026-12-25）：sqlite→PG 切换时个别 wave 的 task_ledger / task_events
// 没进 PG（PG 里只剩 wave_ledger + wave_reviews），蓝图判词因此 gate=unknown。
// 本脚本把 sqlite 快照里该 change 缺的 task 行 + 对应 task_events 补进 PG。
//
// 用法：
//   node scripts/tide-pg-backfill.mjs --change <changeId> [--apply] [--json]
//     [--sqlite <path>]  默认 TIDE_DB 或 ~/.facet/tide.db（冻结快照，只读打开）
//     --apply            真写；缺省是 dry-run（BEGIN → 计划 → ROLLBACK，不落一行）
//     --json             输出机器可读报告
//
// 安全边界：
//   - 只 INSERT：task_id 已在 PG 的 task 整行跳过（不更新、不覆盖）；
//   - 目标 wave 不在 PG wave_ledger → 该 task 跳过（reason=wave_not_in_pg，不造 wave）；
//   - task_events 只搬「本次新插 task」的；id 由 PG 序列发（不沿用 sqlite id）；
//   - 幂等：第二次跑 missing=0 / 不写。
//
// PG 连接：lib/tide-pg-url.js 的 pgUrl()（TIDE_PG_* 或 ~/.facet/tide-pg.env）。
// 退出码：0 成功（含 nothing to do） / 1 出错 / 2 用法错或无 PG 目标。

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import pg from "pg";
import { pgUrl } from "../lib/tide-pg-url.js";
import {
  TASK_EVENT_COPY_COLUMNS,
  TASK_LEDGER_COPY_COLUMNS,
  planChangeBackfill,
} from "../lib/tide-pg-backfill.js";

function usage() {
  return "usage: node scripts/tide-pg-backfill.mjs --change <changeId> [--apply] [--json] [--sqlite <path>]";
}

function parseArgs(argv) {
  const out = { change: null, apply: false, json: false, sqlite: null, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--change" || a === "--sqlite") {
      const v = argv[i + 1];
      if (!v || v.startsWith("--")) throw new Error(`${a} needs a value`);
      out[a.slice(2)] = v;
      i += 1;
    } else if (a === "--apply") out.apply = true;
    else if (a === "--json") out.json = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  return out;
}

function pgTargetLabel(url) {
  try {
    const u = new URL(url);
    return `${u.hostname}:${u.port || "5432"}/${u.pathname.replace(/^\//, "")}`;
  } catch {
    return "(unparseable url)";
  }
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`tide-pg-backfill: ${err.message}\n${usage()}`);
    process.exitCode = 2;
    return;
  }
  if (args.help) { console.log(usage()); return; }
  if (!args.change || !String(args.change).trim()) {
    console.error(`tide-pg-backfill: --change is required\n${usage()}`);
    process.exitCode = 2;
    return;
  }
  const changeId = String(args.change).trim();
  const sqlitePath = path.resolve(args.sqlite || process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db"));
  if (!fs.existsSync(sqlitePath)) {
    console.error(`tide-pg-backfill: sqlite snapshot not found: ${sqlitePath}`);
    process.exitCode = 2;
    return;
  }
  const url = pgUrl(process.env);
  if (!url) {
    console.error("tide-pg-backfill: no PG target configured (TIDE_PG_* env or ~/.facet/tide-pg.env)");
    process.exitCode = 2;
    return;
  }

  const sq = new Database(sqlitePath, { readonly: true, fileMustExist: true });
  let sqliteTasks;
  let sqliteEvents;
  try {
    sqliteTasks = sq.prepare(`SELECT ${TASK_LEDGER_COPY_COLUMNS.join(", ")} FROM task_ledger WHERE change_id = ? ORDER BY task_id`).all(changeId);
    sqliteEvents = sq
      .prepare(`SELECT id, ${TASK_EVENT_COPY_COLUMNS.join(", ")} FROM task_events WHERE task_id IN (SELECT task_id FROM task_ledger WHERE change_id = ?) ORDER BY at, id`)
      .all(changeId);
  } finally {
    sq.close();
  }

  const client = new pg.Client({ connectionString: url });
  await client.connect();
  let plan;
  let applied = false;
  try {
    await client.query("BEGIN");
    const taskIds = sqliteTasks.map((t) => t.task_id).filter(Boolean);
    const waveIds = [...new Set(sqliteTasks.map((t) => t.wave_id).filter(Boolean))];
    const pgTaskRows = taskIds.length
      ? (await client.query("SELECT task_id FROM task_ledger WHERE task_id = ANY($1::text[])", [taskIds])).rows
      : [];
    const pgWaveRows = waveIds.length
      ? (await client.query("SELECT wave_id FROM wave_ledger WHERE wave_id = ANY($1::text[])", [waveIds])).rows
      : [];
    plan = planChangeBackfill({
      changeId,
      sqliteTasks,
      sqliteEvents,
      pgTaskIds: pgTaskRows.map((r) => r.task_id),
      pgWaveIds: pgWaveRows.map((r) => r.wave_id),
    });
    if (args.apply && plan.tasks.length) {
      const tCols = TASK_LEDGER_COPY_COLUMNS;
      const tSql = `INSERT INTO task_ledger (${tCols.join(", ")}) VALUES (${tCols.map((_, i) => `$${i + 1}`).join(", ")})`;
      for (const row of plan.tasks) {
        await client.query(tSql, tCols.map((c) => row[c]));
      }
      const eCols = TASK_EVENT_COPY_COLUMNS;
      const eSql = `INSERT INTO task_events (${eCols.join(", ")}) VALUES (${eCols.map((_, i) => `$${i + 1}`).join(", ")})`;
      for (const ev of plan.events) {
        await client.query(eSql, eCols.map((c) => ev[c]));
      }
      await client.query("COMMIT");
      applied = true;
    } else {
      await client.query("ROLLBACK");
    }
  } catch (err) {
    try { await client.query("ROLLBACK"); } catch { /* ignore */ }
    await client.end();
    throw err;
  }

  let pgAfter = null;
  if (applied) {
    const t = await client.query("SELECT count(*)::int AS n FROM task_ledger WHERE change_id = $1", [changeId]);
    const e = await client.query(
      "SELECT count(*)::int AS n, count(*) FILTER (WHERE kind LIKE 'task.gate%' AND detail->>'verdict' = 'pass')::int AS gate_pass FROM task_events WHERE task_id IN (SELECT task_id FROM task_ledger WHERE change_id = $1)",
      [changeId],
    );
    pgAfter = { taskLedger: t.rows[0].n, taskEvents: e.rows[0].n, gatePassEvents: e.rows[0].gate_pass };
  }
  await client.end();

  const report = {
    changeId,
    applied,
    mode: args.apply ? "apply" : "dry-run",
    sqlite: sqlitePath,
    pg: pgTargetLabel(url),
    counts: plan.counts,
    tasks: plan.tasks.map((t) => t.task_id),
    eventsByKind: plan.events.reduce((acc, ev) => { acc[ev.kind] = (acc[ev.kind] ?? 0) + 1; return acc; }, {}),
    skipped: plan.skipped,
    pgAfter,
  };
  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const c = report.counts;
    console.log(`tide-pg-backfill[${report.mode}] change=${changeId} pg=${report.pg}`);
    console.log(`  sqliteTasks=${c.sqliteTasks} alreadyInPg=${c.alreadyInPg} toInsertTasks=${c.toInsertTasks} toInsertEvents=${c.toInsertEvents} skipped=${c.skipped}`);
    if (report.tasks.length) console.log(`  tasks: ${report.tasks.join(", ")}`);
    if (report.skipped.length) console.log(`  skipped: ${JSON.stringify(report.skipped)}`);
    if (pgAfter) console.log(`  pgAfter: taskLedger=${pgAfter.taskLedger} taskEvents=${pgAfter.taskEvents} gatePassEvents=${pgAfter.gatePassEvents}`);
    else console.log("  dry-run: nothing written (pass --apply to insert)");
  }
}

main().catch((err) => {
  console.error(`tide-pg-backfill: ${err?.message ?? err}`);
  process.exitCode = 1;
});