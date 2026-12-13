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
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { decideRerun } from "./lib/ci-rerun.mjs";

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

function readyTasks() {
  if (!existsSync(DB)) return [];
  const Database = require("better-sqlite3");
  const db = new Database(DB, { readonly: true });
  try {
    return db.prepare("SELECT task_id, change_id FROM task_ledger WHERE status = 'ready'").all();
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
        for (const runId of rerunDecision.rerun) console.log(`  · would rerun workflow run ${runId} (--failed)`);
      }
      if (!dryRun) {
        for (const runId of rerunDecision.rerun) {
          // -R is mandatory: launchd runs this from $HOME, where gh cannot infer
          // the repo and the uncaught throw kills the reader before it records
          // state (12-13: 442 crash loops, red snapshots never judged).
          gh(["run", "rerun", runId, "--failed", "-R", REPO_SLUG]);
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
    if (!dryRun) {
      recordCiRed(ready, snap);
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
      if (!has("json")) console.log(`  · ${t.task_id}: ${v}`);
      if (v === "pass") pass += 1; else other += 1;
    } catch (err) {
      const out = `${err?.stdout ?? ""}${err?.stderr ?? ""}`;
      const v = /→ verdict (\w+)/.exec(out)?.[1] ?? `exit ${err?.status}`;
      if (!has("json")) console.log(`  · ${t.task_id}: ${v}`);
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

process.exitCode = main();
