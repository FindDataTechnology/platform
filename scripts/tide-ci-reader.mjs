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
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync, mkdirSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { decideRerun, filterSnapshotRuns, rerunArgsFor } from "./lib/ci-rerun.mjs";
import { failingFilesFromLog, planJudgeFixes, renderJudgeFixFiles } from "./lib/judge-fix.mjs";
import { configureWaveLedgerDb, getTask, listTaskEvents, recordTaskEvent } from "../lib/wave-ledger.js";
import { isPgBackend, pgSyncDb } from "../lib/tide-sync-db.js";

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const REPO_SLUG = "FindDataTechnology/platform";
const STATE = path.join(os.homedir(), ".facet", "ci-reader-state.json");
const DB = process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db");

/**
 * judgeTreeOf — pick the right tree for batch re-judge (tide-reader-judge-right-tree)
 *
 * Three mutually exclusive scenarios (per spec):
 * 1. Lane worktree reachable & delivery commit in lane HEAD ancestry → "worktree" mode
 * 2. Lane gone but delivery commit in main HEAD ancestry → "merged" mode (mergedSha = card's delivery commit)
 * 3. Both unreachable → "unknown" (MUST NOT block)
 *
 * Pure read-only: no writes, no process.exit. `repoRoot` is injectable for tests.
 */
export function lanePathOf(task) {
  // NOT task.repo: runCwd is a dispatch record (server/tide-task-card.js), and
  // env-round child cards record `runCwd: child.repo` — the BASE checkout. A
  // base checkout judged as "lane" runs acceptance on the shared tree (real
  // shape on 54 live cards, 2026-12-14). Lane = recorded runCwd only.
  return task?.runCwd ?? task?.card?.runCwd ?? task?.card?.source?.tide?.runCwd ?? null;
}

function sameDir(a, b) {
  if (!a || !b) return false;
  try { return realpathSync(a) === realpathSync(b); } catch { return false; }
}

/** The lane worktree for a card, or null when the recorded cwd is the card's
 * own base checkout (task.repo) — that is never a lane. */
function laneFor(task) {
  const p = lanePathOf(task);
  if (!p || !existsSync(p)) return null;
  if (sameDir(p, task?.repo)) return null;
  return p;
}

export function judgeTreeOf(task, deliverySha, { repoRoot = REPO } = {}) {
  if (!deliverySha) {
    return { mode: "unknown", reason: "no_delivery_sha" };
  }

  // 1. Main tree FIRST when it carries the delivery (2026-12-15, measured:
  // 127 judgeable cards, 8 minutes, only 3 settled — the lane-first order sent
  // every collected card to its live lane branch, whose HEAD has NO CI run, so
  // every rejudge answered ci=unknown forever while the green snapshot covered
  // the same delivery in main). Main-first is strictly better whenever both
  // have it: acceptance anchors at the delivery sha (stable), CI is real.
  //
  // Judge against gitee/main BEFORE local HEAD (2026-12-15 21:15 实测死锁):
  // resolveDeliverySha 的基线锚来自 `git log gitee/main`，而 reader 所在的
  // 检出 HEAD 是 integrate/tide（落后 gitee/main 数十提交）——对着 HEAD 判
  // ancestor 永远 false，整条 change 的卡全部 judge_tree_unreachable，
  // ci 面永远 unknown。快照由 gitee/main 生成，gitee/main 才是覆盖交付的那棵树。
  for (const ref of ["gitee/main", "HEAD"]) {
    try {
      execFileSync("git", ["-C", repoRoot, "merge-base", "--is-ancestor", deliverySha, ref], { stdio: "ignore", timeout: 10_000 });
      return { mode: "merged", mergedSha: deliverySha, reason: ref === "HEAD" ? "delivery_in_main_head" : "delivery_in_main_ref" };
    } catch {
      // deliverySha not in this ref's history — try the next one
    }
  }

  // 2. Lane worktree fallback: delivery exists only on the lane branch (pool
  // 1.5 semantics — judge the tree the work lives in, never the plan commit).
  const wtPath = laneFor(task);
  if (wtPath) {
    try {
      const wtHead = execFileSync("git", ["-C", wtPath, "rev-parse", "HEAD"], { encoding: "utf8", timeout: 10_000 }).trim();
      try {
        execFileSync("git", ["-C", wtPath, "merge-base", "--is-ancestor", deliverySha, wtHead], { stdio: "ignore", timeout: 10_000 });
        return { mode: "worktree", worktreePath: wtPath, reason: "delivery_in_lane_head" };
      } catch {
        // deliverySha not in worktree history, fall through
      }
    } catch {
      // worktree not accessible, fall through
    }
  }

  // 3. Neither reachable
  return { mode: "unknown", reason: "judge_tree_unreachable" };
}

/**
 * verdictFromOutput — parse regate's `→ verdict <word>` line (Scenario 3: 真欠账照常红).
 *
 * The batch reader judges the verdict from regate's stdout; a red lane on the
 * right tree must surface as `block` with the failing assertion text intact —
 * never degrade to unknown because the verdict line was missed.
 */
export function verdictFromOutput(out, fallback = "?") {
  return /→ verdict (\w+)/.exec(out)?.[1] ?? fallback;
}

/**
 * resolveDeliverySha — the delivery commit for a ready card.
 *
 * The ledger has no producer for card.source.tide.deliverySha (checked 2026-12-14
 * across lib/ and scripts/), but lib/delivery-push.js records every pushed
 * deliverable as a `task.delivery_pushed` event ({branch, sha, remote} — 35 live
 * rows on 2026-12-15). Consume that record: without it, a lane-reclaimed card
 * that DID merge resolves to null and Scenario 2 (merged mode) can never fire
 * on real data. A live lane HEAD still wins — that is the tree to judge on.
 */
export function resolveDeliverySha(task, { readEvents = listTaskEvents } = {}) {
  const explicit = task?.card?.source?.tide?.deliverySha;
  if (explicit) return explicit;
  const id = task?.taskId ?? task?.task_id;
  // Ledger record first when it exists (a pushed-deliverable sha is the
  // collector's own anchor).
  if (id) {
    try {
      // 2026-12-16 09:00：git message 锚已在 gitee/main 时优先于 delivery_pushed。
      // 实测 bl-platform-data-migration-cheap5--review-verify：pushed sha
      // 9694803fe5 在 lane 分支（前滚失败），而 collect 提交 022e8b662 在 main
      // ——先读 pushed 让这张卡永久 waiting。交付的最终事实=它在 main，
      // 推送记录只是路径之一。
      const mainAnchor = (() => {
        try {
          // 两级 grep：精确 taskId → change 级（legacy 卡/合并卡的交付提交
          // 署名是 tide(bl-<change>) 或 tide(bl-<change>--<n>)，review/verify
          // 段卡自己没有提交）。2026-12-16 09:05 实测 edge-caddy 的 review 卡
          // 就是这种：交付提交 92249eb30 署的是 change 级名。
          const changeId = task?.changeId ?? task?.change_id ?? null;
          const greps = [`tide(${id})`, ...(changeId ? [`tide(bl-${changeId}`] : [])];
          for (const g of greps) {
            const out2 = execFileSync("git", ["-C", scriptRepo(), "log", "gitee/main", "--format=%H", "--grep", g, "-1"], { encoding: "utf8", timeout: 15_000 }).trim();
            if (!out2) continue;
            const first = out2.split("\n")[0];
            try { execFileSync("git", ["-C", scriptRepo(), "merge-base", "--is-ancestor", first, "gitee/main"], { stdio: "ignore", timeout: 10_000 }); return first; } catch { /* keep looking */ }
          }
          return null;
        } catch { return null; }
      })();
      if (mainAnchor) return mainAnchor;
      const pushed = readEvents(id).filter((e) => e.kind === "task.delivery_pushed" && e.detail?.sha);
      if (pushed.length) return pushed[pushed.length - 1].detail.sha;
    } catch {
      // ledger unreadable → fall through to git, never throw
    }
  }
  // Git-message anchor BEFORE the live lane HEAD (2026-12-15, measured: ACP
  // 2.1/3.1 + dashboard 1.1 delivered and collected on main, yet the reader
  // judged their LIVE lane branches — lane HEAD is usually AHEAD of the
  // delivery commit, CI never ran on it, so every rejudge answered ci=unknown
  // forever). Collectors commit as `tide(<taskId>)`; the commit it names is
  // the CI-covered anchor.
  if (id) {
    try {
      const out = execFileSync("git", ["-C", scriptRepo(), "log", "gitee/main", "--format=%H", "--grep", `tide(${id})`, "-1"], { encoding: "utf8", timeout: 15_000 }).trim();
      if (out) return out.split("\n")[0];
    } catch { /* no git reading → next fallback */ }
  }
  // 白名单文件锚（2026-12-16 18:00 六域卡死实测）：交付可能由「change 之外」
  // 的提交（人直接写的判据脚本/link/蓝图 bump，署名不带 tide(...)）落在 main，
  // lane 回合因无事可做空转退出 → 无 delivery_pushed、无 tide(...) 提交 →
  // 前四个锚全空、卡永久 no_delivery_sha。这类交付的事实是「main 上触及该
  // change 白名单文件的最新提交」。白名单为空（review/verify 卡）不适用——
  // 那类卡仍走 change 级锚。
  const files = (task?.card?.source?.tide?.fileWhitelist ?? task?.card?.source?.tide?.files ?? [])
    .filter((f) => typeof f === "string" && f.trim() && !f.endsWith("/"));
  if (files.length) {
    try {
      const out = execFileSync("git", ["-C", scriptRepo(), "log", "gitee/main", "--format=%H", "-1", "--", ...files], { encoding: "utf8", timeout: 20_000 }).trim();
      if (out) return out.split("\n")[0];
    } catch { /* fall through to null */ }
  }

  // Live lane HEAD: last resort for a working lane with no delivery record at
  // all (pre-collect). CI on a lane HEAD is rarely available — callers treat
  // that as unknown, honestly.
  const wtPath = laneFor(task);
  if (wtPath) {
    try {
      const head = execFileSync("git", ["-C", wtPath, "rev-parse", "HEAD"], { encoding: "utf8", timeout: 10_000 }).trim();
      if (head) return head;
    } catch {
      // lane unreadable → fall through
    }
  }
  // Change-level fallback for file-less verify/review cards (tasks.yaml files:
  // []): their evidence is the change's implement deliveries, not a commit of
  // their own. Anchor at any commit naming the change (collect commits carry
  // `tide(bl-<changeId>--<n>)`).
  const changeId = task?.changeId ?? task?.change_id ?? null;
  if (changeId) {
    try {
      const out = execFileSync("git", ["-C", scriptRepo(), "log", "gitee/main", "--format=%H", "--grep", `tide(bl-${changeId}`, "-1"], { encoding: "utf8", timeout: 15_000 }).trim();
      if (out) return out.split("\n")[0];
    } catch { /* still unknown — the caller records ci_reader_unknown honestly */ }
  }
  return null; // unknown, never block
}

/** The public-snapshot repo this reader runs from (scripts/ lives at the root). */
function scriptRepo() {
  return new URL("..", import.meta.url).pathname;
}

/**
 * noteUnknown — spec: unknown MUST leave a `task.ci_reader_unknown` ledger event
 * (audit trail) and MUST NOT block. Best effort: an unreadable ledger must never
 * kill the reader.
 */
export function noteUnknown(taskId, tree, snapshot, { record = recordTaskEvent } = {}) {
  try {
    record(taskId, "task.ci_reader_unknown", { detail: { reason: tree.reason, snapshot }, now: Date.now() });
  } catch { /* best effort */ }
}

function defaultRegate(args) {
  return execFileSync(process.execPath, args, { encoding: "utf8", timeout: 180_000 });
}

/**
 * handleReadyCard — one re-judge step: pick the tree, then run regate on it.
 * Worktree mode: no --merged/--ci-snapshot (regate judges the lane's own HEAD;
 * --ci-snapshot without --merged is a hard error in tide-regate). Merged mode:
 * anchor acceptance at the card's delivery commit + the snapshot. A red run's
 * verdict line is surfaced verbatim (Scenario 3). I/O injectable for tests.
 */
export function handleReadyCard(task, snapshot, {
  db = DB,
  repoRoot = REPO,
  runRegate = defaultRegate,
  note = noteUnknown,
} = {}) {
  const id = task?.taskId ?? task?.task_id;
  const tree = judgeTreeOf(task, resolveDeliverySha(task), { repoRoot });
  if (tree.mode === "unknown") {
    note(id, tree, snapshot);
    return { tree, verdict: null, failed: false };
  }
  const regate = path.join(REPO, "scripts", "tide-regate.mjs");
  const args = tree.mode === "worktree"
    ? [regate, id, "--role", "verifier", "--db", db]
    : [regate, id, "--merged", tree.mergedSha, "--ci-snapshot", snapshot, "--role", "verifier", "--db", db];
  try {
    return { tree, verdict: verdictFromOutput(runRegate(args)), failed: false };
  } catch (err) {
    return { tree, verdict: verdictFromOutput(`${err?.stdout ?? ""}${err?.stderr ?? ""}`, `exit ${err?.status}`), failed: true };
  }
}

const has = (n) => process.argv.includes(`--${n}`);
const dryRun = has("dry-run");
const asJson = has("json");

function gh(args, timeout = 60_000) {
  return execFileSync("gh", args, { encoding: "utf8", timeout, maxBuffer: 32 << 20 }).trim();
}

/** The snapshots, newest first, that this reader may judge with (cap 6). */
function recentSnapshots(max = 6) {
  const out = gh(["api", `repos/${REPO_SLUG}/commits?per_page=20`, "--jq", '.[] | "\\(.sha)\\t\\(.commit.message | split("\\n")[0])"']);
  const snaps = [];
  for (const line of out.split("\n")) {
    const [sha, msg] = line.split("\t");
    if (!sha) continue;
    const m = /^snapshot: paas gitee\/main ([0-9a-f]{7,40})/.exec(msg ?? "")
      ?? /\(snapshot of gitee\/main ([0-9a-f]{7,40})\)/.exec(msg ?? "");
    if (/^snapshot: paas gitee\/main /.test(msg ?? "") || m) {
      snaps.push({ sha, giteeBase: m?.[1] ?? null, message: msg });
      if (snaps.length >= max) break;
    }
  }
  return snaps;
}

/**
 * Pick the judge snapshot: the newest FULLY GREEN snapshot among the recent
 * ones, else the newest snapshot (so red handling / rerun guard still runs on
 * it). 2026-12-15 实测（用户「还是太慢了」）：只认最新快照时，一个 40 分钟
 * 的 iOS 模拟器 lane（product-tier、与大多数交付文件面不相交）会把全部
 * 判词冻结一整轮；而上一轮的绿快照在 gitee 基线里就覆盖了这些交付——
 * 「它的 CI 绿」对基线以下的每个 collection sha 都成立（regate 的
 * --ci-snapshot 语义原文）。取最近绿快照是同一判据的更早锚点，不是放松。
 */
export function chooseJudgeSnapshot(snaps) {
  if (!snaps.length) return { snap: null, greenIdx: -1, probed: [] };
  const probed = [];
  for (let i = 0; i < snaps.length; i++) {
    const checks = checkRunsOf(snaps[i].sha);
    probed.push({ ...snaps[i], checks });
    if (checks.green) return { snap: probed[i], greenIdx: i, probed };
  }
  return { snap: probed[0], greenIdx: -1, probed };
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
  // No check-runs registered yet for this commit (snapshot too new).
  // Wait for the next reader round instead of judging "not green" and
  // writing empty task.ci_red events for all ready cards.
  if (judged.length === 0) {
    return { total: 0, runs: [], excluded: triggered, pending: [], failed: [], green: false, notReady: true };
  }
  const pending = judged.filter((r) => r.status !== "completed");
  // cancelled = superseded snapshot (routine lifecycle, 2026-12-11 snapshots
  // 12/13). Counting it as red would write task.ci_red for a snapshot that was
  // simply replaced faster than CI could run it.
  const failed = judged.filter((r) => r.status === "completed" && r.conclusion && !["success", "skipped", "neutral", "cancelled"].includes(r.conclusion));
  const excluded = triggered.filter((r) => !judged.includes(r));
  return { total: judged.length, runs: judged, excluded, pending, failed, green: pending.length === 0 && failed.length === 0 };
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
    // PG 侧 detail 是 JSONB（->> 取值）；SQLite 侧是 JSON 文本（json_extract）。
    const missingOf = isPgBackend()
      ? "(e.detail ->> 'missing')"
      : "json_extract(e.detail, '$.missing')";
    const ciOnlyBlocked = db.prepare(`
      SELECT t.task_id, t.change_id FROM task_ledger t
      JOIN task_events e ON e.id = (
        SELECT MAX(e2.id) FROM task_events e2 WHERE e2.task_id = t.task_id AND e2.kind = 'task.gate'
      )
      WHERE t.status = 'blocked' AND ${missingOf} = '["ci"]'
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
      WHERE t.status = 'queued' AND ${missingOf} = '["ci"]'
    `).all();
    // STALE-VERDICT blocked rows join with a cap (2026-12-15, measured: 2 of 3
    // sampled blocked cards with "acceptance" in missing re-judged to PASS on
    // the spot — their block verdicts were frozen old judgements, and the
    // exact-match ci face never revisits them; downstream needs chains stay
    // queued behind these zombies). Age past 30min + newest-first, capped at
    // 10 per pass: a bounded self-heal, not a re-judge storm.
    const staleBlocked = db.prepare(`
      SELECT t.task_id, t.change_id FROM task_ledger t
      JOIN task_events e ON e.id = (
        SELECT MAX(e2.id) FROM task_events e2 WHERE e2.task_id = t.task_id AND e2.kind = 'task.gate'
      )
      WHERE t.status = 'blocked'
        AND ${missingOf} != '["ci"]'
        AND e.at < ?
      ORDER BY e.at ASC LIMIT 10
    `).all(Date.now() - 30 * 60 * 1000);
    return [...db.prepare("SELECT task_id, change_id FROM task_ledger WHERE status = 'ready'").all(), ...ciOnlyBlocked, ...ciWaitQueued, ...staleBlocked];
}

/**
 * Known change ids from openspec/changes (+ archive `<date>-<id>` suffix form).
 * Ghost/fixture ready cards (e.g. change_id=demo / op-claim rows whose change
 * dir does not exist) must never eat the reader's batch budget: measured
 * 2026-12-20, 111 of 177 ready cards were `demo` fixtures.
 */
export function knownChangeIds(changesDir = path.join(REPO, "openspec", "changes")) {
  const known = new Set();
  try {
    for (const d of readdirSync(changesDir, { withFileTypes: true })) {
      if (d.isDirectory() && d.name !== "archive") known.add(d.name);
    }
  } catch { return known; }
  try {
    for (const d of readdirSync(path.join(changesDir, "archive"), { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      known.add(d.name.replace(/^\d{4}-\d{2}-\d{2}-/, ""));
      known.add(d.name);
    }
  } catch { /* no archive yet */ }
  return known;
}

export function filterKnownChanges(tasks, known = knownChangeIds()) {
  return (tasks ?? []).filter((t) => known.has(t.change_id));
}

/**
 * Pick the next unjudged batch for this snapshot. Previously `ready.slice(0,
 * batchCap)` re-judged the SAME first 40 every 180s tick whenever ready.length
 * > batchCap (measured 2026-12-20: two ticks both 40/177, 1 pass 39 other), so
 * the rest never got judged and the snapshot could never reach `:done`.
 */
export function selectReaderBatch(ready, progress, batchCap = 40) {
  const judged = new Set(progress?.judged ?? []);
  const unjudged = (ready ?? []).filter((t) => !judged.has(t.task_id));
  const cap = Math.max(1, Number(batchCap) || 40);
  return { round: unjudged.slice(0, cap), remaining: unjudged.length };
}

function readyTasks() {
  // PG 优先（2026-12-19 直连面迁移）：PgSyncDatabase 与 better-sqlite3 同接口。
  if (isPgBackend()) return judgeableTaskIds(pgSyncDb());
  if (!existsSync(DB)) return [];
  const Database = require("better-sqlite3");
  const db = new Database(DB, { readonly: true });
  try {
    return judgeableTaskIds(db);
  } finally { db.close(); }
}

function recordCiRed(tasks, snapshot) {
  if (tasks.length === 0) return;
  const pg = isPgBackend();
  if (!pg && !existsSync(DB)) return;
  const Database = pg ? null : require("better-sqlite3");
  const db = pg ? pgSyncDb() : new Database(DB);
  try {
    const now = Date.now();
    const ins = db.prepare("INSERT INTO task_events(task_id, kind, detail, at) VALUES(?, 'task.ci_red', ?, ?)");
    for (const t of tasks) {
      ins.run(t.task_id, JSON.stringify({ snapshot: snapshot.sha, failed: snapshot.failed.map((f) => `${f.name}:${f.conclusion}`) }), now);
    }
  } finally { if (!pg) db.close(); }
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
  // 12-16：立案证据从「哪个 workflow 红了」下钻到「哪些测试文件红了」。修复卡
  // 此前只有粗面白名单，实施者第一回合全靠探索（实测一晚 4 个红文件、3 张
  // fix-ci 卡 verify blocked 无一命中）。日志在 completed 的 job 上，best-effort：
  // 拉不到就退回原行为，绝不让提取失败挡住立案。
  for (const entry of byRun.values()) {
    if (!entry.runId) continue;
    const files = new Set();
    let jobsMeta = [];
    try {
      jobsMeta = JSON.parse(gh(["api", `repos/${REPO_SLUG}/actions/runs/${entry.runId}/jobs?per_page=40`, "--jq",
        '[.jobs[] | select(.conclusion=="failure") | {id: .databaseId, name: .name}]']));
    } catch { /* jobs list unavailable — fall back to coarse */ }
    for (const job of Array.isArray(jobsMeta) ? jobsMeta : []) {
      try {
        const log = execFileSync("gh", ["api", `repos/${REPO_SLUG}/actions/jobs/${job.id}/logs`], {
          encoding: "utf8", timeout: 120_000, maxBuffer: 64 << 20,
        });
        for (const f of failingFilesFromLog(log)) files.add(f);
      } catch { /* one job's log unavailable — keep what we have */ }
    }
    if (files.size) entry.failingFiles = [...files].sort();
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
  const snaps = recentSnapshots();
  if (!snaps.length) {
    console.error("tide-ci-reader: no snapshot commit found on the public mirror — cannot judge");
    return 2;
  }
  const picked = chooseJudgeSnapshot(snaps);
  const snap = picked.snap;
  const checks = picked.snap.checks;
  if (picked.greenIdx > 0) {
    // Visible on purpose: judging an older green snapshot while newer ones are
    // red/pending is the acceleration — the green one still covers every
    // delivery in its gitee base (regate --ci-snapshot semantics).
    console.log(`judge snapshot ${snap.sha.slice(0, 9)} is ${picked.greenIdx} position(s) behind the newest — newer snapshots are red/pending, their verdicts don't cover these cards`);
  }
  if (asJson) {
    process.stdout.write(JSON.stringify({ snapshot: snap, checks: { total: checks.total, pending: checks.pending.length, failed: checks.failed.length, green: checks.green } }, null, 2) + "\n");
  } else {
    console.log(`snapshot ${snap.sha.slice(0, 9)} (gitee ${snap.giteeBase?.slice(0, 9) ?? "?"}): ${checks.total} check-runs, ${checks.pending.length} pending, ${checks.failed.length} failed`);
  }
  if (checks.pending.length > 0) return 0; // still running: nothing to judge yet
  if (checks.notReady) return 0; // no check-runs registered yet; wait for next round
  const state = readState();
  const allReady = readyTasks();
  const ready = filterKnownChanges(allReady);
  if (!has("json") && ready.length < allReady.length) {
    console.log(`  · skip ${allReady.length - ready.length} ghost/fixture ready card(s) (change dir missing)`);
  }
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
  // 2026-12-16 08:05 修：processed 曾是「快照 sha 已判」——一轮只轮到 17 张就把
  // 整个快照标记完成，剩 74 张 ready 卡永久停在 ["ci"]。判据改为「快照 sha 已
  // 完整判过」：只有当 processed 里带 `<sha>:done` 才跳过。
  // 2026-12-20：仅靠 coveredAll 不够——`ready.slice(0, batchCap)` 在 ready > cap
  // 时每拍都回头重判同一批前 40 张（实测两拍均 40/177、同卡重复 block，后 137
  // 张永不到达、快照永不到 done）。现在按快照记录已判 task_id 集合，游标式续判。
  const batchCap = Math.max(1, Number(process.env.TIDE_READER_BATCH || 40));
  const judgedAll = state.processed.includes(`${snap.sha}:done`);
  if (judgedAll) {
    if (!has("json")) console.log("✓ snapshot green (already fully judged) — nothing to do");
    return 0;
  }
  const progress = state.progress && state.progress.sha === snap.sha
    ? { sha: snap.sha, judged: [...new Set(Array.isArray(state.progress.judged) ? state.progress.judged : [])] }
    : { sha: snap.sha, judged: [] };
  if (ready.length === 0) {
    if (!dryRun) {
      state.processed.push(`${snap.sha}:done`);
      state.processed.push(snap.sha);
      state.processed = state.processed.slice(-100);
      state.progress = null;
      state.lastProcessed = { sha: snap.sha, at: Date.now(), conclusion: "green-noready" };
      writeState(state);
    }
    if (!has("json")) console.log("✓ snapshot green; no ready cards — marked processed");
    return 0;
  }
  const batch = selectReaderBatch(ready, progress, batchCap);
  if (dryRun) {
    console.log(`(dry-run) would re-judge ${batch.round.length}/${ready.length} ready card(s) (remaining ${batch.remaining}) with --ci-snapshot ${snap.sha.slice(0, 9)}`);
    return 0;
  }
  // Configure wave ledger DB to use getTask
  configureWaveLedgerDb(DB);
  // Snapshot per card: the newest green snapshot whose gitee base contains the
  // card's delivery anchor. An older green snapshot does NOT cover a delivery
  // made after its base — that card keeps waiting for a newer green (the
  // honest side of the acceleration; only base-covered cards ride the older
  // green). Fallback to the picked snapshot when the anchor is not a local
  // commit (regate re-resolves and fails loudly, same as before).
  // 判词钉在已验绿的 snap 上（pickJudgeSnapshot 从新到旧的第一把全绿）：
  // 比它新的刀都是红/在跑，不能拿去判词（曾经的回退是拿「最新」当「绿」，
  // 100+ 张卡被判 unknown("CI: queued")）。
  const baseContains = (_snap, anchor) => {
    if (!snap?.giteeBase || !anchor) return false;
    try {
      execFileSync("git", ["-C", scriptRepo(), "merge-base", "--is-ancestor", anchor, snap.giteeBase], { stdio: "ignore", timeout: 10_000 });
      return true;
    } catch { return false; }
  };
  // 2026-12-16 08:50：锚点不在 main 的祖先链≠交付没进 main。87 张 ready 里
  // 33 张的交付文件其实已通过别的路径进了 main（反复重派/别的会话收编），
  // 但 delivery_pushed 记的那个 sha 永远进不了 main → 永久 waiting。判据：
  // 锚点不在绿快照基线时，再看该卡 files 白名单是否全部已在 gitee/main；
  // 全在 → 用该快照判（文件是事实，sha 只是路径）；有缺 → 才 waiting。
  const filesAllInMain = (task) => {
    const files = (task?.card?.source?.tide?.files ?? []).filter((f) => typeof f === "string" && f.trim());
    if (files.length === 0) return false; // 无白名单：不能拿文件面做证据
    for (const f of files) {
      try { execFileSync("git", ["-C", scriptRepo(), "cat-file", "-e", `gitee/main:${f}`], { stdio: "ignore", timeout: 10_000 }); }
      catch { return false; }
    }
    return true;
  };
  // The anchor being IN gitee/main at all is the real fact — it does not need to
  // belong to a particular green snapshot's BASE. Measured 2026-12-16 08:55:
  // 87 ready cards with 0 anchors covered by the (only) green base, while many
  // anchors were collect commits already on gitee/main (e.g.
  // 022e8b662 tide(bl-platform-data-migration-cheap5--review-verify)); those
  // were waiting forever because the collect commit is NEWER than the green
  // snapshot's base by construction. gitee/main HEAD is what the mirror will
  // snapshot next; a green snapshot's CI covers the tree the collect commit
  // delivered into (gate re-resolves acceptance on the merged tree anyway).
  const inGiteeMain = (sha) => {
    if (!sha) return false;
    try { execFileSync("git", ["-C", scriptRepo(), "merge-base", "--is-ancestor", sha, "gitee/main"], { stdio: "ignore", timeout: 10_000 }); return true; }
    catch { return false; }
  };
  const snapshotForCard = (task) => {
    const anchor = resolveDeliverySha(task);
    // 2026-12-16 15:00 实测：原先回退用 greenSnaps[0]（= 最新快照），最新的刀
    // 往往还在跑 CI，于是 100+ 张卡全判 unknown("CI: queued")。判词必须钉在
    // 被验证过全绿的 snap 上。
    if (baseContains(snap, anchor)) return snap.sha;
    if (inGiteeMain(anchor) || filesAllInMain(task)) return snap.sha;
    return null;
  };
  let pass = 0; let other = 0;
  const round = batch.round;
  for (const t of round) {
    try {
      // Get full task with card to access deliverySha and worktree info
      const task = getTask(t.task_id);
      if (!task) {
        if (!has("json")) console.log(`  · ${t.task_id}: skip (task not found)`);
        other += 1;
        continue;
      }
      // Tree choice + regate dispatch (tide-reader-judge-right-tree): delivery
      // commit via card field / live lane HEAD / task.delivery_pushed ledger event.
      const cardSnap = snapshotForCard(task);
      if (cardSnap === null) {
        if (!has("json")) console.log(`  · ${t.task_id}: waiting — delivery is newer than every green snapshot base`);
        other += 1;
        continue;
      }
      const { tree, verdict: v, failed } = handleReadyCard(task, cardSnap);
      if (!has("json")) console.log(`  · ${t.task_id}: tree=${tree.mode} (${tree.reason})`);
      if (v === null) {
        // Per spec: MUST NOT block when judge tree unreachable
        if (!has("json")) console.log(`  · ${t.task_id}: unknown(${tree.reason}) — not blocking`);
        other += 1;
        continue;
      }
      if (!has("json")) console.log(`  · ${t.task_id}: ${v}`);
      if (v === "pass" && !failed) pass += 1; else other += 1;
    } finally {
      // 本轮尝试过的卡都记账（含 waiting/unknown）→ 下一拍不会回头重判同一张。
      // 每张卡后立即落盘：一批 40 卡在慢机上要跑十几分钟，进程中途被重启
      // （launchd 重排 / 手工 kill）时已判的不用重来。
      progress.judged.push(t.task_id);
      state.progress = { sha: snap.sha, judged: [...new Set(progress.judged)] };
      try { writeState(state); } catch { /* best effort */ }
    }
  }
  // 已判集合覆盖当前 ready 全部才打 :done；否则保存游标，下一拍续判剩余。
  const judgedSet = new Set(progress.judged);
  const coveredAll = ready.every((t) => judgedSet.has(t.task_id));
  if (coveredAll) {
    state.processed.push(`${snap.sha}:done`);
    state.progress = null;
  } else {
    state.progress = { sha: snap.sha, judged: [...judgedSet] };
  }
  state.processed.push(snap.sha); // 保留旧标记兼容（旧进程/旧 state 文件）
  state.processed = state.processed.slice(-100); // bounded
  state.lastProcessed = { sha: snap.sha, at: Date.now(), conclusion: "green-settled", pass, other, coveredAll, batch: round.length, total: ready.length, judged: judgedSet.size };
  writeState(state);
  if (!has("json")) console.log(`✓ re-judged ${round.length}/${ready.length} ready card(s): ${pass} pass, ${other} other${coveredAll ? "" : ` — next round continues with the rest (batch cap ${batchCap}, ${ready.length - judgedSet.size} left)`}`);
  return 0;
}

// 主模块守卫（2026-12-15，测试作者纪律：模块顶层禁止副作用）：测试 import
// judgeableTaskIds 时，裸 `process.exitCode = main()` 会真跑 reader 主体——
// CI 上 gh 无 GH_TOKEN 直接炸（snapshot 223d538a5 shard 7 实证），本地有登录态
// 所以恒绿。同族第三例（前两例：configure/connect 惰性化）。
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  // 单实例锁（2026-12-16 实测 8 个 reader 叠跑）：launchd 每 180s 触发，而一轮
  // 判 40 张卡要 5+ 分钟——上一轮没完下一轮又起，两轮同时 readState/writeState
  // 会互相覆盖 processed（同批卡重复判、done 标记丢失）。用 mkdir 原子占锁；
  // 持锁进程 pid 死了（崩溃）或龄期超 30 分钟视为陈旧，可抢占。
  const LOCK = path.join(path.dirname(STATE), "ci-reader.lock");
  const stale = (() => {
    try {
      const pid = Number(readFileSync(path.join(LOCK, "pid"), "utf8").trim());
      if (!pid) return true;
      process.kill(pid, 0); // throws when gone
      const age = Date.now() - statSync(LOCK).mtimeMs;
      return age > 30 * 60_000;
    } catch { return true; }
  })();
  if (stale) { try { rmSync(LOCK, { recursive: true, force: true }); } catch { /* best effort */ } }
  try {
    mkdirSync(LOCK);
    writeFileSync(path.join(LOCK, "pid"), String(process.pid));
  } catch {
    console.log("tide-ci-reader: another round is running — this tick skips");
    process.exit(0);
  }
  try {
    process.exitCode = main();
  } finally {
    try { rmSync(LOCK, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}
