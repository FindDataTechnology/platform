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
// not `verifier` is a compliance violation — unless an explicit
// coordinator-override WITH A REASON was recorded.
//
// CONTRACT (openspec/changes/role-dispatch-by-default, capability
// role-dispatch-contract):
//   1. every task.gate event carries `byRole` ∈ implementer|verifier|coordinator;
//   2. a done task whose acceptance touched real CI / a real device / an
//      acceptance probe MUST show byRole=verifier, or a coordinator-override
//      carrying a reason. An unreasoned override is NOT an override.
//
// VERDICT (three-state, exit 0/1/2):
//   pass    — every done task needing verification has verifier (or reasoned override) evidence
//   fail    — ≥1 done task verified outside the verifier role without a reasoned override
//   unknown — ledger unreadable / missing, or --change named a change with nothing judgeable
//             （判不出不是通过）
//
// "needs verification" = at least one check is a real-world judge (ci pass, or
// acceptance whose evidence ran browser-steps). A pure file-whitelist pass does
// not need a verifier.
//
// USE AT BATCH CLOSE (task 3.1 hand-off): `--change <id>[,<id2>]` judges only the
// changes the batch just settled. A named change with no done real-check task
// returns `unknown` — a batch tail must never read "nothing to judge" as green.

import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

// ── pure judge (no fs/db; exported for unit tests) ──────────────────────────

/**
 * Does this gate detail's acceptance need a REAL verifier?
 * `ci` passing or `acceptance` evidence that ran browser-steps = the real world
 * answered; a local `node --test` never produces either.
 */
export function needsVerification(detail) {
  const checks = Array.isArray(detail?.checks) ? detail.checks : [];
  return checks.some((c) => {
    if (c?.id === "ci") return c.status === "pass";
    if (c?.id === "acceptance") {
      const items = c?.evidence?.items;
      return Array.isArray(items) && items.some((it) => it?.evidence?.browser || it?.kind === "browser-steps");
    }
    return false;
  });
}

/**
 * The reason of a coordinator-override, or null.
 * Accepted shapes (all end up in the ledger's task.gate detail):
 *   coordinatorOverride: "why I did it myself"
 *   coordinatorOverride: { reason: "..." }
 *   override: "..." | { reason: "..." }
 *   coordinatorOverride: true + overrideReason: "..."
 * A bare `true` is an assertion, not a record: it carries no reason and MUST
 * NOT excuse the coordinator (spec: 带理由的显式记录).
 */
export function overrideReasonOf(detail) {
  const raw = detail?.coordinatorOverride ?? detail?.override;
  let reason = null;
  if (typeof raw === "string") reason = raw;
  else if (raw && typeof raw === "object") reason = raw.reason ?? null;
  if (!reason && typeof detail?.overrideReason === "string") reason = detail.overrideReason;
  const trimmed = typeof reason === "string" ? reason.trim() : "";
  return trimmed ? trimmed : null;
}

/** Was an override asserted at all? (so a failing one can say why it failed) */
function overrideAsserted(detail) {
  const raw = detail?.coordinatorOverride ?? detail?.override;
  return raw !== undefined || typeof detail?.overrideReason === "string";
}

/**
 * Judge one done task's latest gate event. Pure: returns what the caller should
 * record — { checked:false } when no verifier was ever needed.
 */
export function judgeTask({ taskId, changeId = null, detail }) {
  if (!needsVerification(detail)) return { checked: false };
  const byRole = typeof detail?.byRole === "string" && detail.byRole ? detail.byRole : "unknown";
  const overrideReason = overrideReasonOf(detail);
  if (byRole === "verifier") return { checked: true, ok: true, byRole };
  if (overrideReason) {
    // Explicitly allowed — and still recorded, so the bypass is legible later.
    return { checked: true, ok: true, byRole, override: { taskId, changeId, byRole, reason: overrideReason } };
  }
  const reason = overrideAsserted(detail)
    ? `done with real-check evidence by byRole=${byRole}; override asserted WITHOUT a reason — an unreasoned override is not an override`
    : byRole === "unknown"
      ? "done with real-check evidence but the gate event carries no byRole (pre-contract evidence cannot prove a verifier)"
      : `done with real-check evidence produced by byRole=${byRole} (not verifier, no override)`;
  return { checked: true, ok: false, byRole, violation: { taskId, changeId, byRole, reason } };
}

// ── CLI ───────────────────────────────────────────────────────────────────

const require = createRequire(import.meta.url);

function main(argv) {
  const arg = (name, dflt) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : dflt;
  };
  const has = (name) => argv.includes(`--${name}`);
  const dbPath = arg("db", process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db"));
  const asJson = has("json");
  const filter = String(arg("change", "") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  function emit(verdict, extra) {
    const out = { probe: "role-dispatch-compliance", verdict, db: dbPath, ...extra };
    if (asJson) process.stdout.write(JSON.stringify(out, null, 2) + "\n");
    else {
      const tag = verdict === "pass" ? "✓" : verdict === "fail" ? "✗" : "⊘";
      console.log(`${tag} role-dispatch-compliance: ${verdict}` + (extra.reason ? ` — ${extra.reason}` : ""));
      for (const v of extra.violations ?? []) console.log(`   · ${v.taskId} (${v.changeId ?? "-"}) — ${v.reason}`);
      if (extra.changes?.length) console.log(`   → change(s): ${extra.changes.join(", ")}`);
      for (const o of extra.overrides ?? []) console.log(`   · override recorded: ${o.taskId} (${o.changeId ?? "-"}) — reason: ${o.reason}`);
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

  let rows;
  try {
    rows = db.prepare("SELECT task_id, change_id, status FROM task_ledger WHERE status = 'done'").all();
  } catch (err) {
    emit("unknown", { reason: `cannot read task_ledger: ${String(err?.message ?? err)}` });
  }

  const violations = [];
  const overrides = [];
  const judgedChanges = new Set();
  let checked = 0;
  for (const t of rows) {
    if (filter.length && !filter.includes(t.change_id ?? "")) continue;
    let detail = null;
    try {
      const ev = db
        .prepare("SELECT detail FROM task_events WHERE task_id = ? AND kind = 'task.gate' ORDER BY id DESC LIMIT 1")
        .get(t.task_id);
      if (ev?.detail) detail = JSON.parse(ev.detail);
    } catch { /* unparseable → cannot judge this row, skip (never a false pass) */ }
    if (!detail) continue;

    const j = judgeTask({ taskId: t.task_id, changeId: t.change_id ?? null, detail });
    if (!j.checked) continue; // pure whitelist/openspec — no verifier needed
    checked += 1;
    if (t.change_id) judgedChanges.add(t.change_id);
    if (j.override) overrides.push(j.override);
    if (j.violation) violations.push(j.violation);
  }

  // A named change with nothing judgeable is `unknown`, never a green: a batch
  // tail that just settled `X` must not read "no rows" as "X is verified".
  const unjudgeable = filter.filter((c) => !judgedChanges.has(c));
  if (unjudgeable.length > 0) {
    emit("unknown", {
      checked,
      changes: [...judgedChanges].sort(),
      overrides,
      reason: `nothing to judge for change(s): ${unjudgeable.join(", ")}（无 done 且含真验证 checks 的 task）`,
    });
  }

  const changes = [...new Set(violations.map((v) => v.changeId).filter(Boolean))].sort();
  if (violations.length === 0) {
    emit("pass", {
      checked,
      changes: [...judgedChanges].sort(),
      overrides,
      note: checked === 0 ? "no done task needed real verification" : `${checked} real-check done task(s) all verifier/reasoned-override`,
    });
  }
  emit("fail", {
    checked,
    changes,
    violations,
    overrides,
    reason: `${violations.length} done task(s) verified outside the verifier role — dispatch --role verifier (or record coordinator-override with a reason)`,
  });
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) main(process.argv.slice(2));
