#!/usr/bin/env node
// ── tide-rework: route a blocked task back to the role that can actually fix it ──
//
// WHY (2026-12-11, user): "验证岗发现了问题，要怎么处理，是你接手？协调岗接手，
// 还是实施岗接手？" The ledger had no answer: a verifier fail settles a task to
// `blocked` (a terminal-looking state), the `blocked → ready` edge exists in the
// state machine but NO script ever walked it — blocked tasks sat forever until a
// human remembered them. The routing decision lived in the coordinator's head,
// which is exactly the "机制问题不是记得" failure this workspace keeps hitting.
//
// THE CLASSIFICATION IS MECHANICAL — every gate check already names its id and
// status, and the id says who can fix it:
//
//   acceptance fail            → IMPLEMENTER rework: the code/test itself is wrong.
//                                → task goes back to `ready` for re-dispatch.
//   file-whitelist fail/unknown → IMPLEMENTER rework: scope discipline (too many
//                                files touched means the change went sideways).
//   ci fail/unknown            → COORDINATOR: cut a fresh snapshot / regate with a
//                                pinned one. The implementer cannot fix CI state.
//   openspec fail/unknown      → COORDINATOR: fix tasks/spec deltas or the probe.
//
// A task routes to the implementer ONLY when every failing check is
// implementer-owned; ANY coordinator-owned failure routes to the coordinator
// (one coordinator round may clear several checks, and re-dispatching an
// implementer against a red CI would burn a lane for nothing).
//
// USAGE
//   node scripts/tide-rework.mjs [--apply] [--json] [--db path]
//
// Report mode (default) writes nothing; --apply performs the transitions:
//   route=implementer → blocked → ready (+ task.rework event naming the checks)
//   route=coordinator → stays blocked, but gets a task.rework event recording
//                       the routing + what the coordinator must do (so the next
//                       coordinator round can list exactly what is owed).

import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import * as ledgerLib from "../lib/wave-ledger.js";
import { isPgBackend, pgSyncDb } from "../lib/tide-sync-db.js";

const require = createRequire(import.meta.url);
const Database = require("better-sqlite3");

const flags = process.argv.slice(2);
const arg = (n, d) => {
  const i = flags.indexOf(`--${n}`);
  return i >= 0 ? flags[i + 1] : d;
};
const has = (n) => flags.includes(`--${n}`);

const IMPLEMENTER_CHECKS = new Set(["acceptance", "file-whitelist"]);

/** Pure: one task's latest gate → routing decision. Exported for tests. */
export function routeOf(taskId, gateDetail) {
  const checks = Array.isArray(gateDetail?.checks) ? gateDetail.checks : [];
  const failing = checks.filter((c) => c.status === "fail" || c.status === "unknown");
  if (failing.length === 0) {
    return { taskId, route: "none", reason: "no failing/unknown check in the latest gate", failing: [] };
  }
  const ids = failing.map((c) => c.id);
  const implementer = ids.every((id) => IMPLEMENTER_CHECKS.has(id));
  return {
    taskId,
    route: implementer ? "implementer" : "coordinator",
    failing: failing.map((c) => ({ id: c.id, status: c.status, reason: c.reason ?? null })),
    reason: implementer
      ? "every failing check is implementer-owned (acceptance/file-whitelist) — re-dispatch"
      : "at least one failing check is coordinator-owned (ci/openspec) — re-dispatching an implementer cannot fix it",
  };
}

function main() {
  // Guards live HERE, not at module top: `node --test` imports this file, and
  // an import-time process.exit(2) on a missing ledger killed the whole test
  // file in CI (no ~/.facet/tide.db there; shard 1 red on ff4b4d3a,
  // 2026-12-11).
  const apply = has("apply");
  const asJson = has("json");
  const dbPath = arg("db", process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db"));
  if (!isPgBackend() && !existsSync(dbPath)) {
    console.error(`ledger not found: ${dbPath}`);
    process.exit(2);
  }
  // PG 优先（2026-12-19 直连面迁移）：PgSyncDatabase 与 better-sqlite3 同接口。
  const db = isPgBackend() ? pgSyncDb() : new Database(dbPath, { readonly: !apply });
  const blocked = db.prepare("SELECT task_id, change_id FROM task_ledger WHERE status = 'blocked'").all();
  const rows = [];
  for (const t of blocked) {
    const ev = db
      .prepare("SELECT detail FROM task_events WHERE task_id = ? AND kind = 'task.gate' ORDER BY id DESC LIMIT 1")
      .get(t.task_id);
    let detail = null;
    try {
      detail = ev?.detail ? JSON.parse(ev.detail) : null;
    } catch { /* unparseable → route unknown below */ }
    const routing = routeOf(t.task_id, detail);
    rows.push({ ...routing, changeId: t.change_id ?? null });
  }

  if (apply) {
    // Ledger writes must land in the SAME database the report just read (--db),
    // not the module's default ~/.facet path.
    ledgerLib.configureWaveLedgerDb(dbPath);
    const ledger = ledgerLib;
    for (const r of rows) {
      if (r.route === "implementer") {
        ledger.taskTransitionById(r.taskId, "ready", {
          reason: "rework_routed",
          detail: { route: r.route, failing: r.failing.map((f) => f.id) },
        });
        r.applied = "blocked → ready (implementer re-dispatch)";
      } else {
        ledger.taskEventById(r.taskId, "task.rework", {
          detail: { route: r.route, failing: r.failing },
        });
        r.applied = "stays blocked; coordinator round owed (task.rework recorded)";
      }
    }
  }

  if (asJson) {
    process.stdout.write(JSON.stringify({ apply, blocked: rows.length, rows }, null, 2) + "\n");
  } else {
    console.log(`tide rework ${apply ? "(apply)" : "(report)"} — ${rows.length} blocked task(s)`);
    for (const r of rows) {
      console.log(`  · ${r.taskId} (${r.changeId ?? "-"}): route=${r.route}${apply ? ` → ${r.applied}` : ""}`);
      for (const f of r.failing) console.log(`      ${f.id}: ${f.status}${f.reason ? ` — ${f.reason}` : ""}`);
    }
    if (!apply && rows.some((r) => r.route === "implementer")) {
      console.log("\nrun with --apply to send implementer-routed tasks back to ready");
    }
  }
  db.close();
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (invokedDirectly) main();
