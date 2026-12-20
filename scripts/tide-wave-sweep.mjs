// tide-wave-sweep — 一次性清扫泄漏的 open 波次（fix-wave-open-leak 1.2）
//
// 背景：wave_ledger 里长期残留 status='open' 但卡早已全终态的僵尸波，
// 它们占着「同 fleet 一支 open 波」的互斥位，把后续派发整个锁死。
//
// 用法：
//   node scripts/tide-wave-sweep.mjs [--db <path>] [--apply] [--json]
//
// 默认 dry-run：只读打开台账，逐波点名卡状态作证据，不写任何一行。
// --apply：对每支僵尸波（open 且没有任何非终态卡）走 closeWave(force:false)
//   关闭，并留一条 `wave.auto_closed_stale` wave_events 事件；
//   带任何活卡（queued/offered/leased/running/ready/blocked）的波绝不动。
// 台账路径与 tide CLI 同口径：--db > TIDE_DB > ~/.facet/tide.db。

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { TASK_ACTIVE_STATES, TASK_STATES } from "../lib/wave-ledger.js";
import { isPgBackend, pgSyncDb } from "../lib/tide-sync-db.js";

const ACTIVE_SET = new Set(TASK_ACTIVE_STATES);
// 只有明确属于「非活跃终态」的卡才算死；未知状态一律当活卡保守处理。
const TERMINAL_SET = new Set(TASK_STATES.filter((s) => !ACTIVE_SET.has(s)));

/** 单波判定（纯函数）：无任何非终态卡 → zombie。 */
export function classifyWave(wave, tasks, { activeStates = TASK_ACTIVE_STATES } = {}) {
  const active = new Set(activeStates);
  const byStatus = {};
  const activeTasks = [];
  let allTerminal = true;
  for (const t of tasks) {
    byStatus[t.status] = (byStatus[t.status] ?? 0) + 1;
    const isActive = active.has(t.status);
    const isKnownTerminal = !ACTIVE_SET.has(t.status) && TERMINAL_SET.has(t.status);
    if (isActive || !isKnownTerminal) {
      // 活卡或未知状态：不认它死，保守留波。
      allTerminal = false;
      activeTasks.push({ taskId: t.taskId, status: t.status });
    }
  }
  return {
    waveId: wave.waveId,
    fleetId: wave.fleetId ?? null,
    cardCount: tasks.length,
    byStatus,
    activeTasks,
    zombie: allTerminal,
  };
}

/** 扫台账：把所有 open 波分成 zombie / kept（可传只读或读写连接）。 */
export function planSweep(db, { activeStates = TASK_ACTIVE_STATES } = {}) {
  const waves = db.prepare(
    "SELECT wave_id, fleet_id, status, created_at FROM wave_ledger WHERE status = 'open' ORDER BY created_at, wave_id",
  ).all();
  const hasTaskTable = Boolean(db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'task_ledger'",
  ).get());
  const taskStmt = hasTaskTable
    ? db.prepare("SELECT task_id, status FROM task_ledger WHERE wave_id = ? ORDER BY task_id")
    : null;
  const classified = waves.map((w) => {
    const tasks = taskStmt
      ? taskStmt.all(w.wave_id).map((r) => ({ taskId: r.task_id, status: r.status }))
      : [];
    return classifyWave({ waveId: w.wave_id, fleetId: w.fleet_id }, tasks, { activeStates });
  });
  return {
    scanned: classified.length,
    zombies: classified.filter((w) => w.zombie),
    kept: classified.filter((w) => !w.zombie),
  };
}

function statusTally(byStatus) {
  const entries = Object.entries(byStatus).sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) return "no-cards";
  return entries.map(([s, n]) => `${s}=${n}`).join(",");
}

export function formatWaveLine(w, label) {
  return `${label} ${w.waveId} fleet=${w.fleetId ?? "-"} cards=${w.cardCount} (${statusTally(w.byStatus)})`;
}

function parseArgs(argv) {
  const opts = { apply: false, json: false, help: false, db: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--apply") opts.apply = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--help" || a === "-h") opts.help = true;
    else if (a === "--db") opts.db = argv[++i] ?? null;
    else if (a.startsWith("--db=")) opts.db = a.slice("--db=".length);
    else throw new Error(`unknown argument: ${a}`);
  }
  if (!opts.db) opts.db = process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db");
  opts.db = path.resolve(opts.db);
  return opts;
}

function usage() {
  return [
    "usage: node scripts/tide-wave-sweep.mjs [--db <path>] [--apply] [--json]",
    "  default: dry-run (read-only) — lists zombie open waves with card-status evidence",
    "  --apply: close each zombie wave (all cards terminal) + record wave.auto_closed_stale",
    "  waves carrying any active card are never touched",
  ].join("\n");
}

export async function applySweep(dbPath, plan) {
  const { configureWaveLedgerDb, closeWave, recordWaveEvent } = await import("../lib/wave-ledger.js");
  configureWaveLedgerDb(dbPath);
  const closed = [];
  const skipped = [];
  for (const w of plan.zombies) {
    try {
      const r = closeWave(w.waveId, {
        force: false,
        operator: "tide-wave-sweep",
        reason: "stale_all_cards_terminal",
      });
      if (!r.noop) {
        recordWaveEvent(w.waveId, "wave.auto_closed_stale", {
          via: "tide-wave-sweep",
          fleetId: w.fleetId,
          cardCount: w.cardCount,
          cardStatuses: w.byStatus,
          reason: "all_cards_terminal",
        });
      }
      closed.push({ waveId: w.waveId, noop: Boolean(r.noop) });
    } catch (e) {
      skipped.push({ waveId: w.waveId, error: String(e?.message ?? e).split("\n")[0] });
    }
  }
  return { closed, skipped };
}

export async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  if (opts.help) {
    console.log(usage());
    return 0;
  }
  if (!isPgBackend() && !fs.existsSync(opts.db)) {
    console.error(`tide-wave-sweep: db not found: ${opts.db}`);
    return 2;
  }

  // Dry-run 只读打开：宁可读失败，也不写台账一格。
  // PG 优先（2026-12-19 直连面迁移）：PgSyncDatabase 与 better-sqlite3 同接口。
  const db = isPgBackend()
    ? pgSyncDb()
    : new Database(opts.db, { readonly: !opts.apply, fileMustExist: true });
  let plan;
  try {
    db.pragma("busy_timeout = 10000");
    plan = planSweep(db);
  } finally {
    db.close();
  }

  if (!opts.apply) {
    if (opts.json) {
      console.log(JSON.stringify({
        db: opts.db,
        mode: "dry-run",
        scanned: plan.scanned,
        zombieCount: plan.zombies.length,
        keptCount: plan.kept.length,
        zombies: plan.zombies,
        kept: plan.kept,
      }, null, 2));
    } else {
      console.log(`tide-wave-sweep: DRY-RUN (read-only) db=${opts.db}`);
      console.log(`open waves: ${plan.scanned} | zombie: ${plan.zombies.length} | active(kept): ${plan.kept.length}`);
      for (const w of plan.zombies) console.log(formatWaveLine(w, "ZOMBIE"));
      for (const w of plan.kept) console.log(formatWaveLine(w, "KEPT  "));
      console.log(`summary: ${plan.zombies.length} zombie wave(s) would be closed (re-run with --apply to close)`);
    }
    return 0;
  }

  const { closed, skipped } = await applySweep(opts.db, plan);
  if (opts.json) {
    console.log(JSON.stringify({
      db: opts.db,
      mode: "apply",
      scanned: plan.scanned,
      zombieCount: plan.zombies.length,
      keptCount: plan.kept.length,
      closed,
      skipped,
      kept: plan.kept,
    }, null, 2));
  } else {
    console.log(`tide-wave-sweep: APPLY db=${opts.db}`);
    console.log(`open waves: ${plan.scanned} | zombie: ${plan.zombies.length} | active(kept): ${plan.kept.length}`);
    for (const w of plan.zombies) {
      const skip = skipped.find((s) => s.waveId === w.waveId);
      console.log(formatWaveLine(w, skip ? "SKIP  " : "CLOSE "));
      if (skip) console.log(`  error: ${skip.error}`);
    }
    for (const w of plan.kept) console.log(formatWaveLine(w, "KEPT  "));
    console.log(`summary: closed=${closed.filter((c) => !c.noop).length} noop=${closed.filter((c) => c.noop).length} skipped=${skipped.length} kept=${plan.kept.length}`);
  }
  return skipped.length > 0 ? 1 : 0;
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirect) {
  main().then((code) => { process.exitCode = code; }).catch((e) => {
    console.error(`tide-wave-sweep: ${e?.message ?? e}`);
    process.exitCode = 1;
  });
}