#!/usr/bin/env node
// ── Tide SQLite 快照 → PG 台账：缺行回填（幂等，按 change 或全量）───────────
//
// 用途（2026-12-25）：sqlite→PG 切换时个别 wave 的 wave_ledger / task_ledger /
// task_events / task_claims 没进 PG（例如 memory-bitemporal-links 在 PG 只剩
// 1 行 wave_reviews），蓝图判词因此 gate=unknown。本脚本把 sqlite 快照里 PG 缺的
// 行按 FK 顺序补进 PG：wave_ledger → task_ledger → task_events → task_claims。
//
// 用法：
//   node scripts/tide-pg-backfill.mjs --all [--apply] [--json]
//   node scripts/tide-pg-backfill.mjs --change <changeId> [--apply] [--json]
//     [--sqlite <path>]  默认 TIDE_DB 或 ~/.facet/tide.db（冻结快照，只读打开）
//     --apply            真写；缺省是 dry-run（BEGIN → 计划 → ROLLBACK，不落一行）
//     --json             输出机器可读报告
//
// 安全边界：
//   - 只 INSERT：主键已在 PG 的行整行跳过（不 UPDATE、不覆盖）；
//   - 只补 PG 缺的 wave 行，随后 wave 缺失的 task 才能插（否则 skipped wave_not_in_pg）；
//   - task_events 只搬「本次新插 task」的，id 由 PG 序列发（不沿用 sqlite 的 id）；
//   - task_claims 沿用 sqlite id（< 快照最大值 < PG 序列当前值），FK 依赖的 task 不在 PG → skipped；
//   - 幂等：第二次跑 *_toInsert=0 / 不写。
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
  TASK_CLAIM_COPY_COLUMNS,
  TASK_EVENT_COPY_COLUMNS,
  TASK_LEDGER_COPY_COLUMNS,
  WAVE_LEDGER_COPY_COLUMNS,
  planLedgerBackfill,
} from "../lib/tide-pg-backfill.js";

function usage() {
  return "usage: node scripts/tide-pg-backfill.mjs (--all | --change <changeId>) [--apply] [--json] [--sqlite <path>]";
}

function parseArgs(argv) {
  const out = { all: false, change: null, apply: false, json: false, sqlite: null, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--change" || a === "--sqlite") {
      const v = argv[i + 1];
      if (!v || v.startsWith("--")) throw new Error(`${a} needs a value`);
      out[a.slice(2)] = v;
      i += 1;
    } else if (a === "--all") out.all = true;
    else if (a === "--apply") out.apply = true;
    else if (a === "--json") out.json = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  if (out.all && out.change) throw new Error("--all and --change are mutually exclusive");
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

function placeholders(n, offset = 0) {
  return Array.from({ length: n }, (_, i) => `$${i + 1 + offset}`).join(", ");
}

async function insertRows(client, table, columns, rows) {
  if (!rows.length) return 0;
  const sql = `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${placeholders(columns.length)})`;
  for (const row of rows) await client.query(sql, columns.map((c) => row[c]));
  return rows.length;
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
  if (!args.all && !(args.change && String(args.change).trim())) {
    console.error(`tide-pg-backfill: --all or --change <id> is required\n${usage()}`);
    process.exitCode = 2;
    return;
  }
  const changeId = args.all ? null : String(args.change).trim();
  const scope = args.all ? "all" : "change";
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
  const client = new pg.Client({ connectionString: url });
  let plan;
  let applied = false;
  try {
    let sqliteWaves;
    let sqliteTasks;
    let sqliteClaims;
    if (scope === "change") {
      sqliteTasks = sq.prepare(`SELECT ${TASK_LEDGER_COPY_COLUMNS.join(", ")} FROM task_ledger WHERE change_id = ? ORDER BY task_id`).all(changeId);
      const waveIds = [...new Set(sqliteTasks.map((t) => t.wave_id).filter(Boolean))];
      sqliteWaves = waveIds.length
        ? sq.prepare(`SELECT ${WAVE_LEDGER_COPY_COLUMNS.join(", ")} FROM wave_ledger WHERE wave_id IN (${waveIds.map(() => "?").join(", ")})`).all(...waveIds)
        : [];
      sqliteClaims = sq
        .prepare(`SELECT ${TASK_CLAIM_COPY_COLUMNS.join(", ")} FROM task_claims WHERE task_id IN (SELECT task_id FROM task_ledger WHERE change_id = ?) ORDER BY id`)
        .all(changeId);
    } else {
      sqliteWaves = sq.prepare(`SELECT ${WAVE_LEDGER_COPY_COLUMNS.join(", ")} FROM wave_ledger`).all();
      sqliteTasks = sq.prepare(`SELECT ${TASK_LEDGER_COPY_COLUMNS.join(", ")} FROM task_ledger ORDER BY task_id`).all();
      sqliteClaims = sq.prepare(`SELECT ${TASK_CLAIM_COPY_COLUMNS.join(", ")} FROM task_claims ORDER BY id`).all();
    }

    await client.connect();
    await client.query("BEGIN");
    const pgWaveIds = (await client.query("SELECT wave_id FROM wave_ledger")).rows.map((r) => r.wave_id);
    const pgTaskIds = (await client.query("SELECT task_id FROM task_ledger")).rows.map((r) => r.task_id);
    const pgClaimIds = (await client.query("SELECT id FROM task_claims")).rows.map((r) => String(r.id));

    // Events are only needed for tasks missing in PG (loaded lazily: the whole
    // 90k-row event table carries ~130MB of detail and would be pointless to read).
    let sqliteEvents;
    if (scope === "change") {
      sqliteEvents = sq
        .prepare(`SELECT id, ${TASK_EVENT_COPY_COLUMNS.join(", ")} FROM task_events WHERE task_id IN (SELECT task_id FROM task_ledger WHERE change_id = ?) ORDER BY at, id`)
        .all(changeId);
    } else {
      const pgTaskSet = new Set(pgTaskIds);
      const missingIds = sqliteTasks.map((t) => t.task_id).filter((id) => !pgTaskSet.has(id));
      sqliteEvents = [];
      const stmt = sq.prepare(`SELECT id, ${TASK_EVENT_COPY_COLUMNS.join(", ")} FROM task_events WHERE task_id = ? ORDER BY at, id`);
      for (const taskId of missingIds) sqliteEvents.push(...stmt.all(taskId));
    }

    plan = planLedgerBackfill({
      scope,
      changeId,
      sqliteWaves,
      sqliteTasks,
      sqliteEvents,
      sqliteClaims,
      pgWaveIds,
      pgTaskIds,
      pgClaimIds,
    });
    const toInsert = plan.waves.length + plan.tasks.length + plan.events.length + plan.claims.length;
    if (args.apply && toInsert > 0) {
      await insertRows(client, "wave_ledger", WAVE_LEDGER_COPY_COLUMNS, plan.waves);
      await insertRows(client, "task_ledger", TASK_LEDGER_COPY_COLUMNS, plan.tasks);
      await insertRows(client, "task_events", TASK_EVENT_COPY_COLUMNS, plan.events);
      await insertRows(client, "task_claims", TASK_CLAIM_COPY_COLUMNS, plan.claims);
      await client.query("COMMIT");
      applied = true;
    } else {
      await client.query("ROLLBACK");
    }
  } catch (err) {
    try { await client.query("ROLLBACK"); } catch { /* ignore */ }
    try { await client.end(); } catch { /* ignore */ }
    throw err;
  } finally {
    sq.close();
  }

  let pgAfter = null;
  if (applied) {
    if (scope === "change") {
      const t = await client.query("SELECT count(*)::int AS n FROM task_ledger WHERE change_id = $1", [changeId]);
      const e = await client.query(
        "SELECT count(*)::int AS n, count(*) FILTER (WHERE kind LIKE 'task.gate%' AND detail->>'verdict' = 'pass')::int AS gate_pass FROM task_events WHERE task_id IN (SELECT task_id FROM task_ledger WHERE change_id = $1)",
        [changeId],
      );
      const w = await client.query("SELECT count(*)::int AS n FROM wave_ledger WHERE wave_id = ANY($1::text[])", [[...new Set(plan.tasks.map((x) => x.wave_id))]]);
      const c = await client.query("SELECT count(*)::int AS n FROM task_claims WHERE task_id IN (SELECT task_id FROM task_ledger WHERE change_id = $1)", [changeId]);
      pgAfter = { taskLedger: t.rows[0].n, taskEvents: e.rows[0].n, gatePassEvents: e.rows[0].gate_pass, waves: w.rows[0].n, taskClaims: c.rows[0].n };
    } else {
      const counts = await client.query(
        "SELECT (SELECT count(*)::int FROM wave_ledger) AS waves, (SELECT count(*)::int FROM task_ledger) AS tasks, (SELECT count(*)::int FROM task_events) AS events, (SELECT count(*)::int FROM task_claims) AS claims",
      );
      pgAfter = counts.rows[0];
    }
  }
  await client.end();

  const report = {
    scope,
    changeId,
    applied,
    mode: args.apply ? "apply" : "dry-run",
    sqlite: sqlitePath,
    pg: pgTargetLabel(url),
    counts: plan.counts,
    waves: plan.waves.map((w) => w.wave_id),
    tasks: plan.tasks.map((t) => t.task_id),
    eventsByKind: plan.events.reduce((acc, ev) => { acc[ev.kind] = (acc[ev.kind] ?? 0) + 1; return acc; }, {}),
    claimIds: plan.claims.map((c) => c.id),
    skipped: plan.skipped,
    pgAfter,
  };
  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const c = report.counts;
    console.log(`tide-pg-backfill[${report.mode}] scope=${scope}${changeId ? ` change=${changeId}` : ""} pg=${report.pg}`);
    console.log(`  waves: sqlite=${c.sqliteWaves} alreadyInPg=${c.wavesAlreadyInPg} toInsert=${c.wavesToInsert}`);
    console.log(`  tasks: sqlite=${c.sqliteTasks} alreadyInPg=${c.tasksAlreadyInPg} toInsert=${c.tasksToInsert} eventsToInsert=${c.eventsToInsert} eventsForExistingTasks=${c.eventsForExistingTasks}`);
    console.log(`  claims: sqlite=${c.sqliteClaims} alreadyInPg=${c.claimsAlreadyInPg} toInsert=${c.claimsToInsert}`);
    console.log(`  skipped=${c.skipped}${report.skipped.length ? `: ${JSON.stringify(report.skipped.slice(0, 10))}` : ""}`);
    if (pgAfter) console.log(`  pgAfter: ${JSON.stringify(pgAfter)}`);
    else console.log("  dry-run: nothing written (pass --apply to insert)");
  }
}

main().catch((err) => {
  console.error(`tide-pg-backfill: ${err?.message ?? err}`);
  process.exitCode = 1;
});