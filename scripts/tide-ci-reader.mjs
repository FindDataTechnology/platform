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
import { fileURLToPath } from "node:url";
import { decideRerun, filterSnapshotRuns } from "./lib/ci-rerun.mjs";
import { planJudgeFixes, renderJudgeFixFiles } from "./lib/judge-fix.mjs";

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
  // JUDGE DOMAIN (2026-12-14, second incident of the too-wide-domain family):
  // a commit carries check-runs from EVERY workflow that touched it — including
  // NIGHTLY ones (app-build's iOS simulator lane runs on a cron, restarted
  // daily). A nightly red is not a verdict about the snapshot's code; counting
  // it froze 52 ci-wait cards all evening while the real push-triggered suite
  // (CI/lint/e2e/image) was green. Only runs whose workflow was triggered by
  // the snapshot PUSH itself judge the snapshot. Runs whose event we cannot
  // resolve default to included (fail-closed: never silently narrow the judge).
  const eventByRun = new Map();
  const eventOf = (runId) => {
    if (eventByRun.has(runId)) return eventByRun.get(runId);
    let ev = null;
    try { ev = JSON.parse(gh(["api", `repos/${REPO_SLUG}/actions/runs/${runId}`, "--jq", '{event: .event}']))?.event ?? null; }
    catch { ev = null; }
    eventByRun.set(runId, ev);
    return ev;
  };
  const triggered = runs.map((r) => ({ ...r, event: r.runId ? eventOf(r.runId) : null }));
  const judged = filterSnapshotRuns(triggered);
  const pending = judged.filter((r) => r.status !== "completed");
  // cancelled = superseded snapshot (routine lifecycle, 2026-12-11 snapshots
  // 12/13). Counting it as red would write task.ci_red for a snapshot that was
  // simply replaced faster than CI could run it.
  const failed = judged.filter((r) => r.status === "completed" && r.conclusion && !["success", "skipped", "neutral", "cancelled"].includes(r.conclusion));
  const excluded = triggered.filter((r) => !judged.includes(r));
  return { total: judged.length, runs: judged, excluded, pending, failed, green: judged.length > 0 && pending.length === 0 && failed.length === 0 };
}

function readState() {
  try { return JSON.parse(readFileSync(STATE, "utf8")); } catch { return { processed: [] }; }
}
function writeState(s) {
  mkdirSync(path.dirname(STATE), { recursive: true });
  writeFileSync(STATE, JSON.stringify(s, null, 2));
}

// Exported so the heal tests exercise THIS query, never a re-typed copy —
// the re-typed-copy trap is exactly how the queued black hole stayed invisible
// (the old test asserted the blocked-only SQL verbatim and could not see the
// queued face at all).
export function judgeableTaskIds(db) {
    // ready cards are the main face. BLOCKED cards whose ONLY unsatisfied check
    // is `ci` join them (2026-12-14, measured 13 cards): ci is an EXTERNAL fact
    // that heals on its own once a green snapshot covers the commit — a block
    // from a red/flaky/superseded run is not a code verdict and must not need
    // an operator's requeue to lift (the self-heal gap finddata-39 flagged).
    // Cards missing anything besides ci stay out: those need rework, not a
    // re-judge.
    const ciOnlyBlocked = db.prepare(`
      SELECT t.task_id, t.change_id FROM task_ledger t
      JOIN task_events e ON e.id = (
        SELECT MAX(e2.id) FROM task_events e2 WHERE e2.task_id = t.task_id AND e2.kind = 'task.gate'
      )
      WHERE t.status = 'blocked' AND json_extract(e.detail, '$.missing') = '["ci"]'
    `).all();
    // QUEUED rows whose latest trail is task.skip_ci_pending join the scan
    // (2026-12-14, finddata-39 22:05 实证 6 张): a lane skip leaves the row in
    // its OLD wave; the runner offers queued cards wave-scoped only, and a
    // closed wave is never run again — so a queued row with a ci-only wait is
    // a permanent black hole no reader ever visits. Their wait is the same
    // external fact a green snapshot supplies; re-judging settles them done.
    // A queued row whose LATEST GATE says ci-only-unknown is a ci-wait no matter
    // what other events followed: measured 2026-12-14 22:53 (escalation 1.1) —
    // skip_ci_pending at 22:52 was followed by merge_admission writes, so
    // "latest event = skip_ci_pending" missed it and the black hole reopened in
    // a new shape. The gate is the judge; the trail order is noise.
    const ciWaitQueued = db.prepare(`
      SELECT t.task_id, t.change_id FROM task_ledger t
      JOIN task_events e ON e.id = (
        SELECT MAX(e2.id) FROM task_events e2 WHERE e2.task_id = t.task_id AND e2.kind IN ('task.gate', 'task.gate_unknown')
      )
      WHERE t.status = 'queued' AND json_extract(e.detail, '$.missing') = '["ci"]'
    `).all();
    return [...db.prepare("SELECT task_id, change_id FROM task_ledger WHERE status = 'ready'").all(), ...ciOnlyBlocked, ...ciWaitQueued];
}

function readyTasks() {
  if (!existsSync(DB)) return [];
  const Database = require("better-sqlite3");
  const db = new Database(DB, { readonly: true });
  try {
    return judgeableTaskIds(db);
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
      // Keep the FULL repo-relative path: the plan template uses it as the
      // implement card's file whitelist, and a stripped "ci.yml" can never
      // match ".github/workflows/ci.yml" in a delivery diff — every fix-ci
      // implementer round was judged outside_whitelist and starved (measured
      // 2026-12-14: fix-ci-ci-20261214 filed with files:["ci.yml"]).
      if (meta?.path) entry.path = meta.path;
      entry.jobs = []; // job-level names no longer meaningful once the workflow is known
    } catch { /* fall back to the check-run name */ }
  }
  // Each open twin's recorded runId (its proposal's "- run: <id>" line) lets
  // the planner tell "same red, twin owns it" from "new red, twin is stale".
  const openTwinRunIds = new Map();
  for (const cid of existingChangeIds) {
    if (!/^fix-ci-/.test(cid)) continue;
    try {
      const proposal = require("node:fs").readFileSync(path.join(changesDir, cid, "proposal.md"), "utf8");
      const m = /^- run: (\d+)/m.exec(proposal);
      if (m) openTwinRunIds.set(cid, m[1]);
    } catch { /* no proposal: twin keeps blocking (fail-closed) */ }
  }
  const planned = planJudgeFixes([...byRun.values()], { existingChangeIds, archivedChangeIds, openTwinRunIds });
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
      // The skeleton must be COMMITTED: lanes read the repo, and an uncommitted
      // change dir made the openspec gate answer "change directory incomplete:
      // lacks proposal.md/specs/tasks" for the whole card (measured 2026-12-14:
      // fix-ci-ci-20261214 --1.1 blocked on openspec after a clean implement).
      try {
        execFileSync("git", ["-C", REPO, "add", "--", `openspec/changes/${fix.changeId}/`], { stdio: "ignore", timeout: 30_000 });
        execFileSync("git", ["-C", REPO, "-c", "user.name=tide-ci-reader", "-c", "user.email=tide-ci-reader@local", "-c", "commit.gpgsign=false",
          "commit", "-q", "--no-verify", "-m", `change: ${fix.changeId} — CI 判官红自动立案（reader）`, "--", `openspec/changes/${fix.changeId}/`], { stdio: "ignore", timeout: 60_000 });
      } catch (e) {
        console.error(`tide-ci-reader: filed ${fix.changeId} but commit failed (lanes won't see it): ${e?.message ?? e}`);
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

// 主模块守卫（2026-12-15，测试作者纪律：模块顶层禁止副作用）：测试 import
// judgeableTaskIds 时，裸 `process.exitCode = main()` 会真跑 reader 主体——
// CI 上 gh 无 GH_TOKEN 直接炸（snapshot 223d538a5 shard 7 实证），本地有登录态
// 所以恒绿。同族第三例（前两例：configure/connect 惰性化）。
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = main();
}
