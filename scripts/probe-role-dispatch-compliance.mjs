#!/usr/bin/env node
// ── probe-role-dispatch-compliance: did the COORDINATOR verify by hand what a
//    verifier role should have produced? ──────────────────────────────────────
//
// WHY (2026-12-11, user): "为什么你不知道按这种模式工作，要提醒才这样——这是机制
// 问题." The coordinator (main session) repeatedly "verified" a batch by running
// `node --test` itself instead of dispatching the verifier role. Nothing
// MACHINE-CHECKED that, so the lazy path (do it myself) was always available and
// invisible. This probe makes it a computable red: a task that settled `done`
// whose acceptance was real-verification-worthy but whose evidence `byRole` is
// `coordinator` (not `verifier`) is a compliance violation — unless an explicit
// coordinator-override was recorded.
//
// VERDICT (four-state, exit 0/1/2):
//   pass    — every done task needing verification has verifier (or override) evidence
//   fail    — ≥1 done task verified-by-coordinator without override
//   unknown — ledger unreadable / missing（判不出不是通过）
//
// "needs verification" = the task's gate verdict is pass AND at least one check
// is a real-world judge (acceptance with a browser-steps item, or ci). A pure
// file-whitelist pass does not need a verifier.

import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

function arg(name, dflt) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : dflt;
}
const has = (name) => process.argv.includes(`--${name}`);
const dbPath = arg("db", process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db"));
const asJson = has("json");

function emit(verdict, extra) {
  const out = { probe: "role-dispatch-compliance", verdict, db: dbPath, ...extra };
  if (asJson) process.stdout.write(JSON.stringify(out, null, 2) + "\n");
  else {
    const tag = verdict === "pass" ? "✓" : verdict === "fail" ? "✗" : "⊘";
    console.log(`${tag} role-dispatch-compliance: ${verdict}` + (extra.reason ? ` — ${extra.reason}` : ""));
    for (const v of extra.violations ?? []) console.log(`   · ${v.taskId} (${v.changeId}) — ${v.reason}`);
  }
  process.exit(verdict === "pass" ? 0 : verdict === "fail" ? 1 : 2);
}

if (!existsSync(dbPath)) emit("unknown", { reason: `ledger not found: ${dbPath}（判不出不是通过）` });

let Database;
try {
  Database = require("better-sqlite3");
} catch (err) {
  emit("unknown", { reason: `better-sqlite3 unavailable: ${String(err?.message ?? err)}` });
}

let db;
try {
  db = new Database(dbPath, { readonly: true });
} catch (err) {
  emit("unknown", { reason: `cannot open ledger: ${String(err?.message ?? err)}` });
}

// Done tasks with their latest task.gate event detail.
let rows;
try {
  rows = db.prepare("SELECT task_id, change_id, status FROM task_ledger WHERE status = 'done'").all();
} catch (err) {
  emit("unknown", { reason: `cannot read task_ledger: ${String(err?.message ?? err)}` });
}

const violations = [];
let checked = 0;
for (const t of rows) {
  let detail = null;
  try {
    const ev = db
      .prepare("SELECT detail FROM task_events WHERE task_id = ? AND kind = 'task.gate' ORDER BY id DESC LIMIT 1")
      .get(t.task_id);
    if (ev?.detail) detail = JSON.parse(ev.detail);
  } catch { /* unparseable → can't judge this row, skip (not a false pass) */ }
  if (!detail) continue;

  // Does this task's acceptance need real verification? A pass verdict with a
  // real-world check (acceptance items that ran browser-steps, or ci) counts.
  const checks = Array.isArray(detail.checks) ? detail.checks : [];
  const hasRealCheck = checks.some((c) => {
    if (c.id === "ci") return c.status === "pass";
    if (c.id === "acceptance") {
      const items = c?.evidence?.items;
      return Array.isArray(items) && items.some((it) => it?.evidence?.browser || it?.kind === "browser-steps");
    }
    return false;
  });
  if (!hasRealCheck) continue; // pure whitelist/openspec — no verifier needed
  checked += 1;

  const byRole = detail.byRole ?? "unknown"; // pre-contract events have no byRole
  const override = detail.coordinatorOverride === true || detail.override === true;
  if (byRole === "verifier") continue; // compliant
  if (override) continue; // explicitly allowed, still recorded
  violations.push({
    taskId: t.task_id,
    changeId: t.change_id ?? null,
    reason: `done with real-check evidence produced by byRole=${byRole} (not verifier, no override)`,
  });
}

if (violations.length === 0) {
  emit("pass", { checked, note: checked === 0 ? "no done task needed real verification" : `${checked} real-check done task(s) all verifier/override` });
}
emit("fail", {
  checked,
  violations,
  reason: `${violations.length} done task(s) verified by the coordinator instead of the verifier role — dispatch --role verifier (or record coordinator-override)`,
});
