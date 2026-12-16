#!/usr/bin/env node
// ── tide-ci-reader: the unattended reader the closed loop was missing ────────
//
// WHY (2026-12-11, user via b5): "为什么是你来盯着 e2e，这不应该是 tide 自己
// 就能处理的工作吗". Every tide-regate / settle in this workspace had been run BY
// HAND after eyeballing `gh run list`. The probes existed (tide-regate,
// settle-collected, probe-role-dispatch-compliance) but nothing scheduled read
// them — the closed-loop constraint's exact debt shape.
//
// What it does, once per invocation (launchd every 20 min):
//   1. Find the newest public snapshot (`snapshot: paas gitee/main <sha>` in the
//      commit message) via the commits API — one call, no sleeping/polling.
//   2. Read ALL check-runs for that commit in one call. Terminal + every run
//      success → green; anything failing → red; still running → wait (exit 0).
//   3. Green and not yet processed (idempotent state file): re-judge every
//      `ready` ledger task through tide-regate --ci-snapshot, batch summary.
//      Red: write a `task.ci_red` event per blocked task (visible on the board)
//      and print a readable summary.
//
// Exit codes: 0 = nothing to do / processed fine, 1 = red carried but written,
// 2 = could not judge (no snapshot, gh failure) — never a silent green.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { decideRerun, rerunArgsFor } from "./lib/ci-rerun.mjs";
import { planJudgeFixes, renderJudgeFixFiles } from "./lib/judge-fix.mjs";
import { ciOnlyGatePendingOf, normalizeGateDetail } from "../server/tide-task-plan.js";

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const REPO_SLUG = "FindDataTechnology/platform";
const STATE = path.join(os.homedir(), ".facet", "ci-reader-state.json");
const DB = process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db");

const has = (n) => process.argv.includes(`--${n}`);
const dryRun = has("dry-run");
const asJson = has("json");

function gh(args, timeout = 60_000) {
  return execFileSync("gh", args, { encoding: "utf8", timeout, maxBuffer: 32 << 20 }).trim();
}

function newestSnapshot() {
  // Commit messages carry the gitee base: "snapshot: paas gitee/main <sha> — …"
  const out = gh(["api", `repos/${REPO_SLUG}/commits?per_page=20`, "--jq", '.[] | "\\(.sha)\\t\\(.commit.message | split("\\n")[0])"']);
  for (const line of out.split("\n")) {
    const [sha, msg] = line.split("\t");
    if (!sha) continue;
    // Two message formats exist: the mirror's own "snapshot: paas gitee/main
    // <sha> — …" and the release repo's "Platform v1.x.y — … (snapshot of
    // gitee/main <sha>)". The second shipped without this reader noticing
    // (2026-12-12: reader went blind, CI green never regated). Match either.
    const m = /^snapshot: paas gitee\/main ([0-9a-f]{7,40})/.exec(msg ?? "")
      ?? /\(snapshot of gitee\/main ([0-9a-f]{7,40})\)/.exec(msg ?? "");
    if (/^snapshot: paas gitee\/main /.test(msg ?? "") || m) {
      return { sha, giteeBase: m?.[1] ?? null, message: msg };
    }
  }
  return null;
}

function checkRunsOf(sha) {
  // ONE call for every workflow on this commit.
  // Also fetch details_url to extract workflow runId for rerun.
  const out = gh(["api", `repos/${REPO_SLUG}/commits/${sha}/check-runs`, "--jq", '{total: .total_count, runs: [.check_runs[] | {name, status, conclusion, details_url}]}']);
  const d = JSON.parse(out);
  const runs = (d.runs ?? []).map((r) => {
    // Extract workflow runId from details_url: https://github.com/owner/repo/actions/runs/<id>/...
    let runId = null;
    if (r.details_url) {
      const m = /\/actions\/runs\/(\d+)/.exec(r.details_url);
      if (m) runId = m[1];
    }
    return { name: r.name, status: r.status, conclusion: r.conclusion, runId };
  });
  const pending = runs.filter((r) => r.status !== "completed");
  // cancelled = superseded snapshot (routine lifecycle, 2026-12-11 snapshots
  // 12/13). Counting it as red would write task.ci_red for a snapshot that was
  // simply replaced faster than CI could run it.
  const failed = runs.filter((r) => r.status === "completed" && r.conclusion && !["success", "skipped", "neutral", "cancelled"].includes(r.conclusion));
  return { total: d.total ?? runs.length, runs, pending, failed, green: runs.length > 0 && pending.length === 0 && failed.length === 0 };
}

function readState() {
  try { return JSON.parse(readFileSync(STATE, "utf8")); } catch { return { processed: [] }; }
}
function writeState(s) {
  mkdirSync(path.dirname(STATE), { recursive: true });
  writeFileSync(STATE, JSON.stringify(s, null, 2));
}

// ── re-judge selection (tide-reader-env-gated-coverage) ───────────────────────
//
// The batch re-judge used to take every `ready` card and only act on the ci
// segment. A card the gate left `env_gated_pending` was re-judged too, but
// nothing in the selection SAID so — and a reader that keys off the gate's
// latest verdict must name that class explicitly, otherwise the next refactor
// silently drops it again. Three classes, in priority order:
//
//   1. env_gated_pending: codeable half verified, an environment tail is owed.
//      The reader MUST keep re-reading it against each green snapshot: the ci
//      segment may have flipped to pass, and the gate (not the reader) decides
//      whether the tail is still owed. Never wash it green here — the four
//      verdicts come from runTideGate, unchanged.
//   2. ci-missing (ciOnlyGatePendingOf): the legacy path, byte-identical.
//   3. every other ready card: unchanged, still re-judged as before.
//
// Pure: rows in, rows out. `gateDetailOf(taskId)` returns the latest
// `task.gate` detail or null; injected so unit tests need no ledger.
export function rejudgeSelectionOf(rows, gateDetailOf) {
  const list = Array.isArray(rows) ? rows : [];
  const readGate = typeof gateDetailOf === "function" ? gateDetailOf : () => null;
  return list
    .filter((row) => row && typeof row.task_id === "string" && row.task_id)
    .map((row) => {
      const raw = readGate(row.task_id);
      // Two writers persist `task.gate` with different shapes: the dispatcher
      // writes the verdict flat, `tide regate` wraps it as `{detail:{verdict}}`.
      // Read through the canonical unwrap — a raw `detail.verdict` is null for
      // every regate-written card, which would leave exactly the env-gated
      // class this predicate exists for permanently unselected.
      const parsed = typeof raw === "string" ? (() => { try { return JSON.parse(raw); } catch { return raw; } })() : raw;
      const detail = normalizeGateDetail(parsed);
      const verdict = typeof detail?.verdict === "string" ? detail.verdict : null;
      const ciPending = verdict === "unknown"
        ? ciOnlyGatePendingOf(row.task_id, { status: row.status ?? "ready", change_id: row.change_id }, detail)
        : { pending: false };
      return { row, verdict, ciPending: ciPending.pending === true, envGated: verdict === "env_gated_pending" };
    })
    .filter((entry) => entry.envGated || entry.ciPending)
    .map((entry) => ({ ...entry.row, rejudgeReason: entry.envGated ? "env_gated_pending" : "ci-missing" }));
}

function readyTasks() {
  if (!existsSync(DB)) return [];
  const Database = require("better-sqlite3");
  const db = new Database(DB, { readonly: true });
  try {
    const rows = db.prepare("SELECT task_id, change_id, status FROM task_ledger WHERE status = 'ready'").all();
    // Latest task.gate verdict per task — the gate lives in the event trail,
    // not on the row (tide.mjs::latestGateEvent is the canonical shape).
    const gateDetailOf = (taskId) => {
      const e = db.prepare("SELECT detail FROM task_events WHERE task_id = ? AND kind = 'task.gate' ORDER BY id DESC LIMIT 1").get(taskId);
      if (!e?.detail) return null;
      try { return JSON.parse(e.detail); } catch { return null; }
    };
    // Keep the legacy "all ready cards" behaviour: rejudgeSelectionOf is the
    // covered subset, the rest stay in the batch unchanged (class 3).
    const selected = rejudgeSelectionOf(rows, gateDetailOf);
    const byId = new Map(selected.map((s) => [s.task_id, s]));
    return rows.map((r) => byId.get(r.task_id) ?? r);
  } finally { db.close(); }
}

function recordCiRed(tasks, snapshot) {
  if (!existsSync(DB) || tasks.length === 0) return;
  const Database = require("better-sqlite3");
  const db = new Database(DB);
  try {
    const now = Date.now();
    const ins = db.prepare("INSERT INTO task_events(task_id, kind, detail, at) VALUES(?, 'task.ci_red', ?, ?)");
    for (const t of tasks) {
      ins.run(t.task_id, JSON.stringify({ snapshot: snapshot.sha, failed: snapshot.failed.map((f) => `${f.name}:${f.conclusion}`) }), now);
    }
  } finally { db.close(); }
}

// The judge must not be an orphan work item (user 2026-12-13: 「CI/CD 可见，所以
// 一直卡住也没人管… 有些情况最好是 ai 自动处理的」). When the newest snapshot is
// red AND its first rerun budget is spent, file one `fix-ci-<workflow>-<date>`
// change per failing workflow. The pump's first-dispatch ignites them like any
// other change; the fix ships through the same implement→review→verify pipeline
// whose `ci` predicate this repair restores.
function fileJudgeFixes(checks, snap) {
  const changesDir = path.join(REPO, "openspec", "changes");
  let existingChangeIds = [];
  let archivedChangeIds = [];
  try {
    existingChangeIds = require("node:fs").readdirSync(changesDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name !== "archive").map((d) => d.name);
  } catch { return []; }
  try {
    archivedChangeIds = require("node:fs").readdirSync(path.join(changesDir, "archive"), { withFileTypes: true })
      .filter((d) => d.isDirectory()).map((d) => d.name);
  } catch { /* no archive yet */ }

  // One entry per failing WORKFLOW. Check-run names can be JOB-level ("unit
  // (shard 3/8)"), so collapse by runId and resolve the real workflow name+path
  // from the run object — slugging a job name would file fix-ci-unit-shard-3-8.
  const byRun = new Map();
  for (const f of checks.failed) {
    const key = f.runId ?? f.name;
    const prev = byRun.get(key);
    if (prev) { if (f.name) prev.jobs.push(f.name); }
    else byRun.set(key, { workflow: f.name ?? "unknown", path: null, runId: f.runId ?? null, jobs: f.name ? [f.name] : [] });
  }
  for (const entry of byRun.values()) {
    if (!entry.runId) continue;
    try {
      const meta = JSON.parse(gh(["api", `repos/${REPO_SLUG}/actions/runs/${entry.runId}`, "--jq", '{name: .name, path: .path}']));
      if (meta?.name) entry.workflow = meta.name;
      if (meta?.path) entry.path = meta.path.replace(/^\.github\/workflows\//, "");
      entry.jobs = []; // job-level names no longer meaningful once the workflow is known
    } catch { /* fall back to the check-run name */ }
  }
  const planned = planJudgeFixes([...byRun.values()], { existingChangeIds, archivedChangeIds });
  const filed = [];
  for (const fix of planned) {
    if (dryRun) { filed.push({ ...fix, dryRun: true }); continue; }
    const dir = path.join(changesDir, fix.changeId);
    try {
      require("node:fs").mkdirSync(dir, { recursive: true });
      const files = renderJudgeFixFiles(fix, { snapshotSha: snap.sha });
      for (const [name, body] of Object.entries(files)) {
        require("node:fs").writeFileSync(path.join(dir, name), body);
      }
      filed.push(fix);
    } catch (e) {
      console.error(`tide-ci-reader: could not file ${fix.changeId}: ${e?.message ?? e}`);
    }
  }
  return filed;
}

function main() {
  const snap = newestSnapshot();
  if (!snap) {
    console.error("tide-ci-reader: no snapshot commit found on the public mirror — cannot judge");
    return 2;
  }
  const checks = checkRunsOf(snap.sha);
  if (asJson) {
    process.stdout.write(JSON.stringify({ snapshot: snap, checks: { total: checks.total, pending: checks.pending.length, failed: checks.failed.length, green: checks.green } }, null, 2) + "\n");
  } else {
    console.log(`snapshot ${snap.sha.slice(0, 9)} (gitee ${snap.giteeBase?.slice(0, 9) ?? "?"}): ${checks.total} check-runs, ${checks.pending.length} pending, ${checks.failed.length} failed`);
  }
  if (checks.pending.length > 0) return 0; // still running: nothing to judge yet
  const state = readState();
  const ready = readyTasks();
  if (!checks.green) {
    // Rerun guard: before judging red, check if any failing run qualifies for a first-attempt rerun.
    const rerunDecision = decideRerun({ runs: checks.runs, seen: state.processed });
    if (rerunDecision.rerun.length > 0) {
      if (!has("json")) {
        console.log(`🔁 rerun guard triggered: ${rerunDecision.reason}`);
        for (const runId of rerunDecision.rerun) console.log(`  · would rerun workflow run ${runId} (${rerunDecision.full?.includes(String(runId)) ? "full" : "--failed"})`);
      }
      if (!dryRun) {
        for (const runId of rerunDecision.rerun) {
          // -R is mandatory: launchd runs this from $HOME, where gh cannot infer
          // the repo and the uncaught throw kills the reader before it records
          // state (12-13: 442 crash loops, red snapshots never judged).
          // Aggregate-gate reds need a FULL rerun: --failed re-runs only the
          // aggregator over the same shard artifacts (必同判, 12-16 实锤).
          gh(rerunArgsFor(rerunDecision, runId, REPO_SLUG));
          state.processed.push(`rerun:${runId}`);
        }
        state.processed = state.processed.slice(-100);
        state.lastProcessed = { sha: snap.sha, at: Date.now(), conclusion: "rerun-triggered", rerun: rerunDecision.rerun };
        writeState(state);
      }
      return 0; // snapshot is waiting for rerun; do not judge red this round
    }

    if (state.processed.includes(`red:${snap.sha}`)) {
      if (!has("json")) console.log("✗ snapshot red (already reported) — not writing again");
      return 1;
    }
    if (!has("json")) {
      console.error(`✗ snapshot red — ${checks.failed.length} failing workflow(s):`);
      for (const f of checks.failed) console.error(`  · ${f.name}: ${f.conclusion}`);
      console.error("  (recorded as task.ci_red on every ready card; the next green snapshot will re-judge them)");
    }
    // The judge's own repair is a work item (12-13): rerun budget is spent and
    // the snapshot still stands red → file fix-ci-<workflow>-<date> changes.
    const filedFixes = fileJudgeFixes(checks, snap);
    if (filedFixes.length && !has("json")) {
      for (const fx of filedFixes) console.log(`  🛠 filed ${fx.changeId}${fx.dryRun ? " (dry-run)" : ""} — the pump will ignite it`);
    }
    if (!dryRun) {
      // failed lives on CHECKS, not the snapshot object (12-13: passing `snap`
      // made every red tick die here before writing any ci_red — 0 events ever).
      recordCiRed(ready, { sha: snap.sha, failed: checks.failed });
      state.processed.push(`red:${snap.sha}`);
      state.processed = state.processed.slice(-100);
      state.lastProcessed = { sha: snap.sha, at: Date.now(), conclusion: "red-reported" };
      writeState(state);
    }
    return 1;
  }
  if (state.processed.includes(snap.sha)) {
    if (!has("json")) console.log("✓ snapshot green (already processed) — nothing to do");
    return 0;
  }
  if (ready.length === 0) {
    if (!dryRun) { state.processed.push(snap.sha); state.lastProcessed = { sha: snap.sha, at: Date.now(), conclusion: "green-noready" }; writeState(state); }
    if (!has("json")) console.log("✓ snapshot green; no ready cards — marked processed");
    return 0;
  }
  if (dryRun) {
    console.log(`(dry-run) would re-judge ${ready.length} ready card(s) with --ci-snapshot ${snap.sha.slice(0, 9)}`);
    return 0;
  }
  let pass = 0; let other = 0;
  for (const t of ready) {
    // --ci-snapshot only exists in merged mode (the flag refuses elsewhere —
    // 2026-12-11). A ready card's work was collected at the last commit that
    // touched its change dir; judge THAT against the green snapshot.
    let mergedSha = null;
    if (t.change_id) {
      try {
        mergedSha = execFileSync("git", ["-C", REPO, "log", "--format=%H", "-1", "HEAD", "--", `openspec/changes/${t.change_id}/`], { encoding: "utf8", timeout: 20_000 }).trim();
      } catch { /* no collection path: judge in worktree mode */ }
      if (!/^[0-9a-f]{40}$/.test(mergedSha ?? "")) mergedSha = null;
    }
    if (!mergedSha) {
      if (!has("json")) console.log(`  · ${t.task_id}: skip (no collection commit for ${t.change_id ?? "?"})`);
      other += 1;
      continue;
    }
    try {
      const out = execFileSync(process.execPath, [path.join(REPO, "scripts", "tide-regate.mjs"), t.task_id, "--merged", mergedSha, "--ci-snapshot", snap.sha, "--role", "verifier", "--db", DB], { encoding: "utf8", timeout: 180_000 });
      const v = /→ verdict (\w+)/.exec(out)?.[1] ?? "?";
      const reason = t.rejudgeReason ? ` (${t.rejudgeReason})` : "";
      if (!has("json")) console.log(`  · ${t.task_id}: ${v}${reason}`);
      if (v === "pass") pass += 1; else other += 1;
    } catch (err) {
      const out = `${err?.stdout ?? ""}${err?.stderr ?? ""}`;
      const v = /→ verdict (\w+)/.exec(out)?.[1] ?? `exit ${err?.status}`;
      const reason = t.rejudgeReason ? ` (${t.rejudgeReason})` : "";
      if (!has("json")) console.log(`  · ${t.task_id}: ${v}${reason}`);
      other += 1;
    }
  }
  state.processed.push(snap.sha);
  state.processed = state.processed.slice(-50); // bounded
  state.lastProcessed = { sha: snap.sha, at: Date.now(), conclusion: "green-settled", pass, other };
  writeState(state);
  if (!has("json")) console.log(`✓ re-judged ${ready.length} ready card(s): ${pass} pass, ${other} other`);
  return 0;
}

// Importing this file (the coverage unit tests do) must not run the reader —
// that would hit gh, write state, and make a unit test a network side effect.
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  process.exitCode = main();
}
