#!/usr/bin/env node
// ── probe-idle-with-backlog: the "coordinator is idling while work waits" gate ─
//
// WHY THIS EXISTS (2026-12-11): the night coordinator repeatedly reported
// "stable, nothing to do" for many rounds while the tide ledger held 19 ready
// tasks. The user's standing instruction is "keep enough ACP lanes running" —
// but nothing MACHINE-CHECKED that, so the wrong claim went uncaught. This is
// the reader that turns "coordinators must dispatch when work exists" from a
// discipline I can silently violate into a RED anyone can compute.
//
// VERDICT (four-state, per the workspace chain-probe contract):
//   pass  — no dispatchable work (ready==0), OR a claim happened within the window
//   fail  — ready>0 AND no task.claimed event within --window (idle while work waits)
//   unknown — ledger unreadable / no ledger (「判不出不是通过」)
//
// Exit: 0 pass · 1 fail · 2 unknown.
//
// This probe judges DISPATCH LIVENESS, not task correctness. It is deliberately
// independent of whether the coordinator "feels" busy: the ledger's ready set
// and claim timestamps are the only inputs.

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

const WINDOW_MIN = Number(arg("window", "45")); // idle threshold
const dbPath = arg("db", process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db"));
const asJson = has("json");

function emit(verdict, extra) {
  const out = { probe: "idle-with-backlog", verdict, windowMin: WINDOW_MIN, db: dbPath, ...extra };
  if (asJson) process.stdout.write(JSON.stringify(out, null, 2) + "\n");
  else {
    const tag = verdict === "pass" ? "✓" : verdict === "fail" ? "✗" : "⊘";
    console.log(`${tag} idle-with-backlog: ${verdict}` + (extra.reason ? ` — ${extra.reason}` : ""));
    if (extra.ready != null) console.log(`   ready=${extra.ready} lastClaim=${extra.lastClaimAgoMin ?? "?"}min ago`);
  }
  process.exit(verdict === "pass" ? 0 : verdict === "fail" ? 1 : 2);
}

if (!existsSync(dbPath)) {
  emit("unknown", { reason: `ledger not found: ${dbPath}（判不出不是通过）` });
}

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

let readyCount;
try {
  // `ready` = runnable now; `offered` = handed to a lane but not yet claimed —
  // both are work a coordinator should be moving. Count both.
  // "Dispatchable" excludes env-gated tails: a task that ended
  // `env_gated_pending` is DELIBERATELY left ready (codeable done, device/GPU
  // tail owed) and must NOT be dispatched — counting it would turn "correctly
  // waiting for hardware" into a false "coordinator idle" red (b5 audit
  // 2026-12-11 ①). A task is env-gated if its most-recent task.env_gated_pending
  // event is newer than any subsequent task.transition back to a claimable
  // state; the simple, sound proxy: it has an env_gated_pending event whose id
  // is the latest gate-class event for that task.
  readyCount = db
    .prepare(
      `SELECT COUNT(*) c FROM task_ledger t
        WHERE t.status IN ('ready','offered')
          AND NOT EXISTS (
            SELECT 1 FROM task_events e
             WHERE e.task_id = t.task_id
               AND e.kind = 'task.env_gated_pending'
               AND e.id = (
                 SELECT MAX(e2.id) FROM task_events e2
                  WHERE e2.task_id = t.task_id
                    AND e2.kind IN ('task.env_gated_pending','task.gate','task.settled')
               )
          )`,
    )
    .get().c;
} catch (err) {
  emit("unknown", { reason: `cannot read task_ledger: ${String(err?.message ?? err)}` });
}

if (readyCount === 0) {
  emit("pass", { ready: 0, reason: "no dispatchable work" });
}

// Breakdown for the coordinator (informational, does NOT change the verdict):
// "fresh" = never claimed (clearly needs a first dispatch); "rework" = claimed
// before and back to ready (failed/needs-recheck). Both are dispatchable; the
// split just tells a coordinator where to look first instead of guessing.
let breakdown = null;
try {
  const fresh = db
    .prepare(
      `SELECT COUNT(*) c FROM task_ledger t
        WHERE t.status IN ('ready','offered')
          AND NOT EXISTS (SELECT 1 FROM task_events e WHERE e.task_id = t.task_id AND e.kind = 'task.claimed')
          AND NOT EXISTS (
            SELECT 1 FROM task_events e WHERE e.task_id = t.task_id AND e.kind = 'task.env_gated_pending'
              AND e.id = (SELECT MAX(e2.id) FROM task_events e2 WHERE e2.task_id = t.task_id AND e2.kind IN ('task.env_gated_pending','task.gate','task.settled'))
          )`,
    )
    .get().c;
  breakdown = { fresh, rework: readyCount - fresh };
} catch { /* breakdown is best-effort */ }

let lastClaimAt = null;
try {
  const row = db
    .prepare("SELECT MAX(at) at FROM task_events WHERE kind = 'task.claimed'")
    .get();
  lastClaimAt = row?.at ?? null;
} catch (err) {
  emit("unknown", { reason: `cannot read task_events: ${String(err?.message ?? err)}`, ready: readyCount });
}

const now = Date.now();
const ageMin = lastClaimAt ? Math.floor((now - lastClaimAt) / 60000) : Infinity;
const lastClaimAgoMin = Number.isFinite(ageMin) ? ageMin : null;

if (ageMin <= WINDOW_MIN) {
  emit("pass", { ready: readyCount, lastClaimAgoMin, breakdown });
}

emit("fail", {
  ready: readyCount,
  lastClaimAgoMin,
  breakdown,
  reason:
    `${readyCount} dispatchable task(s) but no task.claimed in ${WINDOW_MIN}min — ` +
    `coordinator idle while work waits (dispatch a lane)`,
});
