#!/usr/bin/env node
// ── tide-session-reap: named reclaim of leaked session_budget rows ──────────
// (tide-session-budget-reap 1.1)
//
// A task attempt that died without running its close hook (SIGKILL / reboot /
// dead parent) leaves its `session_budget` row open forever; `live` then reads
// higher than reality and every dispatch is refused `max-live-sessions`
// (measured 2026-12-17: live=14 vs 9 real lanes). Same judgment as the read
// side in lib/wave-ledger.js — this verb is the write-side fallback:
//   · task terminal (done/failed/cancelled) → leaked regardless of age;
//   · task not running and session age > window (default 10min) → leaked;
//   · task running → never reaped, however old;
//   · no task_id (conductor/host session) → not ours to judge.
// Every closure is named: closed_at + close_reason='stale_reap' on the row,
// plus a `session.stale_reap` task event when the task row exists.
//
// USAGE
//   node scripts/tide-session-reap.mjs [--dry-run] [--apply] [--json]
//                                     [--window-ms N] [--db path]
// Without --apply the verb is a dry run (reports, changes nothing).
// Exit: 0 = ok (dry run or applied); 1 = usage/error.

import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  configureWaveLedgerDb,
  closeWaveDb,
  reapStaleBudgetSessions,
  sessionReapWindowMs,
} from "../lib/wave-ledger.js";

/** Pure: CLI args → options. --dry-run wins over --apply when both given.
 *  Value flags fail closed: a missing/empty --db or a non-numeric/negative
 *  --window-ms throws instead of silently falling back to the live ledger. */
export function parseReapArgs(argv = []) {
  let apply = false;
  let dryRun = false;
  let json = false;
  let db = null;
  let windowMs = null;
  const valueFor = (flag, i, inline) => {
    const v = inline !== undefined ? inline : argv[i];
    if (v === undefined || String(v) === "") throw new Error(`${flag} requires a value`);
    return String(v);
  };
  for (let i = 0; i < argv.length; i++) {
    const a = String(argv[i]);
    if (a === "--apply") apply = true;
    else if (a === "--dry-run") dryRun = true;
    else if (a === "--json") json = true;
    else if (a === "--db" || a.startsWith("--db=")) {
      db = a === "--db" ? valueFor("--db", ++i) : valueFor("--db", i, a.slice("--db=".length));
    } else if (a === "--window-ms" || a.startsWith("--window-ms=")) {
      const raw = a === "--window-ms"
        ? valueFor("--window-ms", ++i)
        : valueFor("--window-ms", i, a.slice("--window-ms=".length));
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0) throw new Error(`--window-ms requires a non-negative number, got: ${raw}`);
      windowMs = n;
    } else throw new Error(`unknown argument: ${a}`);
  }
  if (dryRun) apply = false;
  return {
    apply,
    dryRun: !apply,
    json,
    db,
    windowMs,
  };
}

export function resolveReapDb({ db = null, env = process.env } = {}) {
  return db || env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db");
}

/** Run one reap pass against the configured ledger file; returns the report. */
export function runSessionReap({ argv = [], env = process.env } = {}) {
  const args = parseReapArgs(argv);
  const dbFile = resolveReapDb({ db: args.db, env });
  const reapWindowMs = args.windowMs ?? sessionReapWindowMs(env);
  configureWaveLedgerDb(dbFile);
  try {
    const result = reapStaleBudgetSessions({ apply: args.apply, reapWindowMs });
    return { ...result, db: dbFile, mode: args.apply ? "apply" : "dry-run" };
  } finally {
    closeWaveDb();
  }
}

/** Human-readable report lines for one reap pass. */
export function formatReapReport(report) {
  const lines = [];
  const head = `tide session reap (${report.mode}): db=${report.db} open=${report.liveBefore} stale=${report.count} ${report.apply ? `reaped=${report.reaped} live=${report.liveAfter}` : `projected_live=${report.liveAfter}`}`;
  lines.push(head);
  for (const s of report.stale ?? []) {
    lines.push(`  - ${s.sessionId} task=${s.taskId} taskStatus=${s.taskStatus ?? "?"} age=${(s.ageMs / 60000).toFixed(1)}m why=${s.why} reason=stale_reap`);
  }
  return lines.join("\n");
}

export function main(argv = process.argv.slice(2), { env = process.env, log = console.log, error = console.error } = {}) {
  try {
    const report = runSessionReap({ argv, env });
    if (argv.includes("--json")) log(JSON.stringify(report, null, 2));
    else log(formatReapReport(report));
    return 0;
  } catch (e) {
    error(`tide-session-reap: ${e?.message ?? e}`);
    return 1;
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) process.exitCode = main();