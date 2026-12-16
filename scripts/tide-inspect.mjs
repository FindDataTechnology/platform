#!/usr/bin/env node
// ── tide-inspect: periodic inspection of the RUNNING plane (user 12-12) ─────
//
// 用户原话：「这本质是个缺陷，就是没有一个机制定期的巡检现在执行的任务」
// Three times today the pool read "full" while it was empty: a runner died
// between settle and its exit hooks, leaving a `running` card row and an open
// session_budget row that maxLive counted forever. Nothing noticed until the
// operator asked "why are there only 4 lanes". This verb is that noticing.
//
// CHECKS (each one heals with an audit event, never silently):
//   1. orphan-runner: a `running` card older than the grace window whose
//      change has NO live runner process → close claim + session, card → ready,
//      event `task.orphan_reclaimed`.
//   2. budget-leak: an open session_budget row whose task is not running
//      (terminal/settled), or which is a SUPERSEDED older row for a task that
//      has a newer live session → close it, event `task.budget_leak_closed`.
//   3. legacy-card-supersede: a legacy whole-change card (task_id ==
//      `bl-<changeId>`, no `--N` suffix) whose change already has split-card
//      rows (`bl-<changeId>--*`) in the ledger → card → cancelled, event
//      `task.legacy_card_superseded` (payload names the sibling split cards).
//
// USAGE
//   tide inspect [--apply] [--json] [--grace-ms N] [--db path]
// Exit: 0 = clean or healed; 1 = issues found in report-only mode; 2 = usage.

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import os from "node:os";
import path from "node:path";
import { completeTask, configureWaveLedgerDb } from "../lib/wave-ledger.js";
import { TIDE_GATE_CHECKS } from "../server/tide-task-fields.js";
import { loadPolicy } from "../lib/dispatch-policy.js";
import { ESCALATE_VIA } from "../lib/no-deliverable-escalation.js";

// Story decl coverage imports (for the periodic scan of undeclared scenarios / drift)
import { checkScenarioCoverage, checkNarrativeDrift, readAcceptanceDecl } from "./lib/story-evidence-decl.js";
import { parseChangeStoryDeclaration } from "../lib/blueprint-rules.js";
import { loadBlueprints } from "./check-product-blueprint.mjs";

// --db must actually be parsed: the verifier copies the ledger to /tmp and runs
// --apply against the copy — a silently ignored flag made that copy a no-op and
// healed the PRODUCTION ledger instead (verify 2026-12-14 06:32, measured).
// Pure + exported so a test can pin the precedence without spawning the CLI.
export function resolveInspectDb(argv = [], env = process.env) {
  const eq = argv.find((a) => a.startsWith("--db="));
  const i = argv.indexOf("--db");
  const raw = eq ? eq.slice(5) : i >= 0 ? argv[i + 1] : null;
  const v = String(raw ?? "").trim();
  if (v) return path.resolve(v);
  const fromEnv = String(env.TIDE_DB ?? "").trim();
  if (fromEnv) return path.resolve(fromEnv);
  return path.join(os.homedir(), ".facet", "tide.db");
}

const DB = resolveInspectDb(process.argv.slice(2));
const argv = process.argv.slice(2);
const apply = argv.includes("--apply");
const asJson = argv.includes("--json");
const noStoryScan = argv.includes("--no-story-scan");
const graceArg = argv.find((a) => a.startsWith("--grace-ms="));
const gi = argv.indexOf("--grace-ms");
const graceMs = Number(graceArg ? graceArg.split("=")[1] : gi >= 0 ? argv[gi + 1] : "") || 120_000;

function sql(query) {
  const out = execFileSync("sqlite3", ["-cmd", ".timeout 5000", DB, query], { encoding: "utf8", maxBuffer: 16 << 20 }).trim();
  return out ? out.split("\n") : [];
}
// detail JSON contains `|`, so the ready+gate snapshot reads as one JSON array.
function sqlJson(query) {
  const out = execFileSync("sqlite3", ["-cmd", ".timeout 5000", "-json", DB, query], { encoding: "utf8", maxBuffer: 16 << 20 }).trim();
  return out ? JSON.parse(out) : [];
}
const runnerAliveFor = (changeId) => {
  if (!changeId) return true; // cannot judge → do not heal
  try {
    execFileSync("pgrep", ["-f", `tide-run-backlog\\.mjs --changes ${changeId}( |$)`], { stdio: "ignore" });
    return true;
  } catch { return false; }
};

// Node liveness by LEASE, not Ready (12-13: three "Ready lies" in one day —
// two edge nodes and a control-plane shard, up to 25h stale. condition.lastHeartbeatTime
// only moves on STATE CHANGE, so it says nothing about freshness; the kube-node-lease
// renewTime is the real heartbeat: leaseDuration 40s, renewed every ~10s).
// Verdict: renewTime older than maxAgeMs ⇒ the node's kubelet is dead even if
// Ready reads True. Report-only (healing a node is an ops action, not inspect's).
export function staleNodeLeases({ now = Date.now(), maxAgeMs = 40_000, getLeases = null } = {}) {
  const run = getLeases ?? (() => {
    const out = execFileSync("kubectl", ["get", "leases", "-n", "kube-node-lease", "-o", "json"], { encoding: "utf8", timeout: 20_000 });
    return JSON.parse(out).items.map((l) => ({ name: l.metadata.name, renewTime: l.spec?.renewTime ?? null }));
  });
  let leases;
  try { leases = run(); } catch { return { ok: null, reason: "lease read failed", stale: [] }; }
  const stale = [];
  for (const l of leases) {
    const t = Date.parse(l.renewTime ?? "");
    if (!Number.isFinite(t)) continue; // cannot judge → not stale
    if (now - t > maxAgeMs) stale.push({ name: l.name, ageMs: now - t });
  }
  return { ok: stale.length === 0, stale };
}

// ── pure planner (testable without a ledger) ────────────────────────────────
export function planInspection({ runningCards = [], budgetRows = [], staleOffered = [], staleEvidence = [], staleMerge = [], stalePass = [], now = Date.now(), graceMs = 120_000, liveSessions = 0, maxLive = Infinity } = {}) {
  const reclaim = [];
  for (const c of runningCards) {
    if (c.runnerAlive) continue;
    if (now - (c.updatedAt ?? 0) < graceMs) continue;
    reclaim.push({ taskId: c.taskId, changeId: c.changeId ?? null, ageMs: now - (c.updatedAt ?? 0) });
  }
  // A budget row is leaked only when it cannot belong to a live turn:
  //   · its task is TERMINAL (done/failed/cancelled/blocked) — the row should
  //     have been closed at settle; OR
  //   · its change has NO live runner process — nobody can be spending it.
  // A row whose runner is alive and whose task is merely offered/ready is a
  // dispatch-gap transient (runner between settle and next claim), not a leak.
  const TERMINAL = new Set(["done", "failed", "cancelled", "blocked"]);
  const closeBudget = [];
  for (const b of budgetRows) {
    const age = now - (b.openedAt ?? 0);
    if (age < graceMs) continue;
    if (!b.taskId) continue; // conductor/host sessions: not ours to judge
    const terminal = TERMINAL.has(b.taskStatus ?? "");
    // A SINGLE dead reading is not death (measured 12-13 07:53: a LIVE lane's
    // session was closed as a "leak" because pgrep missed it at that instant —
    // the card then ran 30 more minutes with no budget row). Leaks are
    // persistent; one sample is not. Require BOTH signals stale:
    //   · no runner process for the change, AND
    //   · the card's own heartbeat (updated_at, refreshed every ~20s while a
    //     turn is pending) frozen past the grace window.
    // A running lane refreshes updated_at continuously, so a live card can
    // never trip this even if one pgrep sample misses.
    const heartbeatStale = now - (b.taskUpdatedAt ?? 0) > graceMs;
    const dead = b.runnerAlive === false && heartbeatStale;
    if (!terminal && !dead) continue;
    closeBudget.push({ sessionId: b.sessionId, taskId: b.taskId, taskStatus: b.taskStatus ?? null, ageMs: age, why: terminal ? "terminal_task" : "no_runner" });
  }
  // tide-stale-offered-reclaim: offered cards stranded on a closed wave.
  // These were not reclaimed by closeWave (pre-fix or race); heal them here.
  const reclaimStaleOffered = staleOffered.map((t) => ({
    taskId: t.taskId, waveId: t.waveId, ageMs: now - (t.createdAt ?? 0),
  }));
  // 越限探测（调度岗 12-12 首轮巡检缺口 6）：两项既有检查只找死会话；
  // live > maxLive 是活会话太多，同样要报。只报不治——杀活会话不是 inspect 的权。
  const overCeiling = liveSessions > maxLive ? { liveSessions, maxLive, over: liveSessions - maxLive } : null;
  return { reclaim, closeBudget, reclaimStaleOffered, staleEvidence, staleMerge, stalePass, overCeiling };
}

// ── tide-legacy-card-supersede 1.1: legacy whole-change card retirement ─────
// tasks.yaml 分卡机制之前注册的「整 change 单卡」在 change 获得分卡后永不退役：
// 对每轮 pool 它永远「有活干」（change 永不 idle），guard 1.2 的 needs 过滤对它
// 也不触发（legacy 卡 needs=[]，实测 15 张卡把 change 钉死在 busy）。
// 判据取「台账存在兄弟分卡行」而不是「plan 文件存在」（design D2）：兄弟行在
// 台账出现才是分卡已生效的证据——plan 声明了卡但 first-dispatch 还没跑时，
// supersede 会让 change 在导入期意外失去唯一卡。`--merge` 占位卡不是分卡证据：
// 它是旧整 change 流程自己的卡，把它当兄弟会把唯一 implement 卡误退役。
// 兄弟行全部 done 之后 legacy 卡同样退役——它追的是旧交付形态，不是新事实。
// 终态卡不动：done 是历史，cancel 会伪造审计；running 有活 lane，由
// orphan-runner 链自然回收成 ready 后下一轮再退役。
const LEGACY_PENDING = new Set(["ready", "queued", "offered", "blocked"]);

export function planLegacySupersede({ rows = [], planChanges = null } = {}) {
  // rows: [{taskId, changeId, status?}] — status 只对 legacy 卡本身有意义
  // （待定状态才退役）；兄弟行任意状态都算证据。
  // planChanges (2026-12-14 second shape): Set of changeIds that HAVE a
  // tasks.yaml. The `--review`/`--verify` placeholder cards on such a change
  // are ghosts too — the plan's own judge rows carry those segments, and the
  // placeholders can never be dispatched (nothing references them), but nothing
  // retired them: 6 such cards sat queued for a day+ (measured: card-flow /
  // fix-ci-ci-20261213 / edge-entry). The whole-change card AND its pair of
  // placeholders retire together; `--merge` stays (it is the closing card).
  const hasPlan = planChanges instanceof Set ? planChanges : null;
  const byChange = new Map();
  for (const r of rows) {
    if (!r.changeId) continue;
    const legacyId = `bl-${r.changeId}`;
    if (!byChange.has(r.changeId)) byChange.set(r.changeId, { legacy: [], placeholders: [], siblingIds: new Set() });
    const g = byChange.get(r.changeId);
    const isPlaceholder = r.taskId === `${legacyId}--review` || r.taskId === `${legacyId}--verify`;
    if (r.taskId === legacyId) g.legacy.push(r);
    else if (isPlaceholder && hasPlan?.has(r.changeId)) g.placeholders.push(r);
    else if (r.taskId.startsWith(`${legacyId}--`) && r.taskId !== `${legacyId}--merge`
      && !isPlaceholder) {
      // Sibling evidence = PLAN-shaped ids (`--1.1`, `--2.1`…) only. The
      // legacy flow's OWN `--review`/`--verify` placeholders are not evidence
      // that split cards took over — counting them retired the real implement
      // card of every legacy change (dry-run 2026-12-14 caught all five
      // ignition-launched changes about to lose their only work card).
      g.siblingIds.add(r.taskId);
    }
  }
  const out = [];
  const seen = new Set();
  for (const [changeId, g] of byChange) {
    if (g.siblingIds.size === 0) continue;
    for (const r of [...g.legacy, ...g.placeholders]) {
      // callers may pass the same card from several views (cards + implementIds
      // + full ledger) — one card retires once, one audit event.
      if (seen.has(r.taskId) || !LEGACY_PENDING.has(r.status ?? "")) continue;
      seen.add(r.taskId);
      out.push({ taskId: r.taskId, changeId, status: r.status ?? "", siblings: [...g.siblingIds].sort() });
    }
  }
  return out;
}

// ── tide-regate-block-transition 1.2: stock heal for stale block verdicts ────
// tide-regate now transitions ready→blocked (1.1), but cards regated BEFORE the
// fix are still `ready` with a latest `task.gate` verdict of block. The rework
// round only collects `status=blocked`, so those cards loop forever (measured
// 19x, 2026-12-14). Criterion is the same source as 1.1: verdict block/fail +
// ready + non-merge; the executor re-checks the last two through the ledger
// (isMergeAdmissionCard / completeTask) so ledger truth, not the SQL snapshot,
// decides.
export function planRegateBlockHeal({ readyCards = [] } = {}) {
  return readyCards
    .filter((c) => (c.latestGateVerdict === "block" || c.latestGateVerdict === "fail") && !c.isMerge)
    .map((c) => ({
      taskId: c.taskId,
      verdict: c.latestGateVerdict,
      ...(c.checks ? { checks: c.checks } : {}),
      ...(c.missing ? { missing: c.missing } : {}),
    }));
}

export async function healRegateBlockCards({ db = DB, candidates = [], dryRun = false } = {}) {
  if (candidates.length === 0) return { healed: [], skipped: [] };
  // Loaded lazily: the ledger pulls better-sqlite3, which report-only runs
  // (most inspections) never need.
  const ledger = await import("../lib/wave-ledger.js");
  ledger.configureWaveLedgerDb(db);
  const healed = [];
  const skipped = [];
  for (const c of candidates) {
    const task = ledger.getTask(c.taskId);
    if (!task || task.status !== "ready") { skipped.push({ taskId: c.taskId, why: "not_ready" }); continue; }
    if (ledger.isMergeAdmissionCard(task)) { skipped.push({ taskId: c.taskId, why: "merge_admission" }); continue; }
    // completeTask refuses checks that do not name every required check; the
    // report-only run (default mode) must skip with the same code instead of
    // promising a heal that apply then refuses.
    const named = new Set((c.checks ?? []).map((x) => (typeof x?.id === "string" ? x.id : "")));
    if ((c.checks ?? []).length === 0 || TIDE_GATE_CHECKS.some((id) => !named.has(id))) {
      skipped.push({ taskId: c.taskId, why: "COMPLETE_TASK_EVIDENCE_INCOMPLETE" });
      continue;
    }
    if (dryRun) { healed.push({ taskId: c.taskId, verdict: c.verdict, to: "blocked" }); continue; }
    // Same transition as 1.1: completeTask's fail branch. Missing/incomplete
    // gate evidence is refused by completeTask — skip and report, never fabricate.
    const result = ledger.completeTask(c.taskId, {
      gate: { verdict: c.verdict, checks: c.checks ?? [], missing: c.missing ?? [] },
    });
    if (!result.ok) { skipped.push({ taskId: c.taskId, why: result.code ?? "transition_failed" }); continue; }
    healed.push({ taskId: c.taskId, verdict: c.verdict, to: result.target });
  }
  return { healed, skipped };
}

// ── route hit counts (tide-card-harness-routing 1.4 read face) ──────────────
// 「为什么这张卡跑在 X」变成一行计数：对最近 N 次 task.claimed 重放**同一个**
// 解析器（resolveCardHarness，派发/记账共用的那一处），按 ruleId 汇总。
// 规则表里一条都没命中的规则显示 ×0——永远不命中的规则是配置欠账，不是「没这回事」。
export function tallyRouteHits({ claims = [], ruleIds = [] } = {}) {
  const counts = new Map();
  for (const id of [...ruleIds, ESCALATE_VIA]) if (!counts.has(id)) counts.set(id, 0);
  let unrouted = 0;
  for (const c of claims) {
    if (typeof c?.ruleId === "string" && c.ruleId) counts.set(c.ruleId, (counts.get(c.ruleId) ?? 0) + 1);
    else unrouted += 1;
  }
  const rows = [...counts].map(([ruleId, n]) => ({ ruleId, n }));
  if (unrouted > 0) rows.push({ ruleId: "unrouted", n: unrouted });
  return { counts: rows, total: claims.length };
}

const ROUTE_CLAIM_WINDOW = Math.max(1, Math.floor(Number(process.env.TIDE_INSPECT_ROUTE_CLAIMS || 100)));

/** 近 N 次派发的命中计数。解析器不可用 / 单卡解析失败 → unrouted（可见，不静默丢）。 */
async function routeHitsReport({ limit = ROUTE_CLAIM_WINDOW } = {}) {
  const claims = sql(
    `SELECT e.id, e.task_id, e.attempt, COALESCE(t.kind,'implement'), COALESCE(t.card,'{}')
       FROM task_events e JOIN task_ledger t ON t.task_id = e.task_id
      WHERE e.kind = 'task.claimed' ORDER BY e.id DESC LIMIT ${Math.floor(limit)}`,
  ).map((line) => {
    const i = line.indexOf("|");
    const j = line.indexOf("|", i + 1);
    const k = line.indexOf("|", j + 1);
    const l = line.indexOf("|", k + 1);
    return {
      eventId: Number(line.slice(0, i)),
      taskId: line.slice(i + 1, j),
      attempt: Number(line.slice(j + 1, k)) || 0,
      kind: line.slice(k + 1, l) || "implement",
      cardJson: line.slice(l + 1),
    };
  });
  // 换人判定读的是该卡当时已有的 convergence/settled 证据：按 claim 事件 id 截断，
  // 不拿「后来才发生的空转」回头改写旧派的归因。
  const eventsByTask = new Map();
  const ids = [...new Set(claims.map((c) => c.taskId))];
  if (ids.length > 0) {
    for (const line of sql(
      `SELECT id, task_id, COALESCE(attempt,0), kind, COALESCE(detail,'{}')
         FROM task_events WHERE kind IN ('task.convergence','task.settled')
          AND task_id IN (${ids.map((id) => `'${id.replace(/'/g, "''")}'`).join(",")}) ORDER BY id`,
    )) {
      const i = line.indexOf("|");
      const j = line.indexOf("|", i + 1);
      const k = line.indexOf("|", j + 1);
      const l = line.indexOf("|", k + 1);
      let detail = {};
      try { detail = JSON.parse(line.slice(l + 1)); } catch { /* unreadable = no evidence */ }
      const ev = { id: Number(line.slice(0, i)), attempt: Number(line.slice(j + 1, k)) || null, kind: line.slice(k + 1, l), detail };
      const list = eventsByTask.get(line.slice(i + 1, j)) ?? [];
      list.push(ev);
      eventsByTask.set(line.slice(i + 1, j), list);
    }
  }
  let resolveCardHarness = null;
  let harnessConfig = null;
  try {
    ({ resolveCardHarness } = await import("./tide-run-backlog.mjs"));
    const { loadHarnessConfig } = await import("../facet/cli/harness-config.mjs");
    harnessConfig = loadHarnessConfig();
  } catch { /* resolver unavailable → every claim counts as unrouted (visible) */ }
  let ruleIds = [];
  try {
    const policyPath = process.env.TIDE_DISPATCH_POLICY || path.join(os.homedir(), ".facet", "dispatch-policy.json");
    let raw = null;
    try { raw = JSON.parse(readFileSync(policyPath, "utf8")); } catch { /* absent = builtin default */ }
    ruleIds = loadPolicy(raw).rules.map((r) => r.id);
  } catch { /* unreadable policy: buckets come only from what actually hit */ }
  const routed = claims.map((c) => {
    if (!resolveCardHarness) return { taskId: c.taskId, ruleId: null };
    try {
      // claimTask records the POST-claim attempt (next = attempt + 1); dispatch
      // resolved with the pre-claim one.
      const out = resolveCardHarness(
        { taskId: c.taskId, card: JSON.parse(c.cardJson), kind: c.kind, attempt: Math.max(0, c.attempt - 1) },
        { harnessConfig, listEvents: () => (eventsByTask.get(c.taskId) ?? []).filter((e) => e.id < c.eventId) },
      );
      return { taskId: c.taskId, ruleId: out?.ruleId ?? null };
    } catch { return { taskId: c.taskId, ruleId: null }; }
  });
  return { window: claims.length, ...tallyRouteHits({ claims: routed, ruleIds }) };
}

// ── scheduled reader for the human-board probe (add-human-tide-board 2.2) ───
// Review BLOCK 4: scripts/probe-human-board.mjs was a probe nobody read on a
// timer — a broken read face (DB moved, driver missing, posture flipped) would
// wake no one. This inspection is already the timer (drive runs it --apply
// every 15s; the dispatcher reads --json hourly), so the probe hangs here,
// throttled by PROBE_EVERY_MS, its last verdict persisted so a failed run is
// re-printed on every inspection until it heals — not only inside one window.
const PROBE_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "probe-human-board.mjs");
const PROBE_STATE = process.env.TIDE_BOARD_PROBE_STATE || path.join(os.homedir(), ".facet", "tide-board-probe.state.json");
const PROBE_EVERY_MS = Number(process.env.TIDE_BOARD_PROBE_EVERY_MS || 30 * 60_000);
const PROBE_TIMEOUT_MS = Number(process.env.TIDE_BOARD_PROBE_TIMEOUT_MS || 120_000);

export function shouldRunProbe({ lastAt = null, now = Date.now(), everyMs = PROBE_EVERY_MS } = {}) {
  return !Number.isFinite(lastAt) || now - lastAt >= everyMs;
}

export function runBoardProbe({ db = DB, now = Date.now(), everyMs = PROBE_EVERY_MS, stateFile = PROBE_STATE, script = PROBE_SCRIPT } = {}) {
  let state = null;
  try { state = JSON.parse(readFileSync(stateFile, "utf8")); } catch { /* first run */ }
  if (!shouldRunProbe({ lastAt: state?.lastAt ?? null, now, everyMs })) return state;
  let rc = -1;
  let summary = null;
  let error = null;
  try {
    const out = execFileSync(process.execPath, [script, "--db", db, "--json"], {
      encoding: "utf8",
      timeout: PROBE_TIMEOUT_MS,
      maxBuffer: 32 << 20,
    });
    rc = 0;
    try { summary = JSON.parse(out); } catch { error = "probe_output_unparseable"; }
  } catch (err) {
    rc = typeof err?.status === "number" ? err.status : -1;
    error = String(err?.stderr || err?.message || err).trim().split("\n").pop()?.slice(0, 300) ?? "probe_failed";
    try { summary = JSON.parse(err?.stdout ?? "null"); } catch { /* rc already says it */ }
  }
  const next = {
    lastAt: now,
    rc,
    ok: rc === 0,
    error,
    failedFaces: summary ? ["attention", "stories", "activity"].filter((f) => summary?.[f]?.ok === false) : [],
  };
  try { writeFileSync(stateFile, JSON.stringify(next, null, 2)); } catch { /* best-effort */ }
  return next;
}

async function main() {
  const now = Date.now();
  const runningCards = sql(
    "SELECT task_id, COALESCE(change_id,''), updated_at FROM task_ledger WHERE status='running'",
  ).map((line) => {
    const [taskId, changeId, updatedAt] = line.split("|");
    return { taskId, changeId, updatedAt: Number(updatedAt), runnerAlive: runnerAliveFor(changeId) };
  });
  const budgetRows = sql(
    `SELECT b.session_id, COALESCE(b.task_id,''), b.opened_at, COALESCE(t.status,''), COALESCE(t.change_id,''), COALESCE(t.updated_at,0)
       FROM session_budget b LEFT JOIN task_ledger t ON t.task_id = b.task_id
      WHERE b.closed_at IS NULL ORDER BY b.opened_at DESC`,
  ).map((line) => {
    const [sessionId, taskId, openedAt, taskStatus, changeId, taskUpdatedAt] = line.split("|");
    return { sessionId, taskId, openedAt: Number(openedAt), taskStatus, changeId, taskUpdatedAt: Number(taskUpdatedAt), runnerAlive: runnerAliveFor(changeId) };
  });
  const staleOffered = sql(
    `SELECT t.task_id, t.wave_id, t.created_at FROM task_ledger t
       JOIN wave_ledger w ON w.wave_id = t.wave_id
      WHERE t.status = 'offered' AND w.status = 'closed'
        AND t.task_id NOT IN (SELECT task_id FROM task_claims WHERE status = 'active')
      ORDER BY t.created_at`,
  ).map((line) => {
    const [taskId, waveId, createdAt] = line.split("|");
    return { taskId, waveId, createdAt: Number(createdAt) };
  });
  // Stock ready cards whose latest task.gate verdict is block/fail — the
  // pre-1.1 regate wrote the verdict event without the ready→blocked transition.
  const readyGateCards = sqlJson(
    `SELECT t.task_id AS taskId, COALESCE(t.kind,'') AS kind,
            (SELECT e.detail FROM task_events e
              WHERE e.task_id = t.task_id AND e.kind = 'task.gate'
              ORDER BY e.at DESC, e.id DESC LIMIT 1) AS latestGate
       FROM task_ledger t WHERE t.status = 'ready'`,
  ).map((row) => {
    let gateDetail = {};
    try { gateDetail = JSON.parse(row.latestGate ?? "{}"); } catch { gateDetail = {}; }
    return {
      taskId: row.taskId,
      kind: row.kind,
      isMerge: row.kind === "merge",
      latestGateVerdict: gateDetail.verdict,
      checks: Array.isArray(gateDetail.checks) ? gateDetail.checks : [],
      missing: Array.isArray(gateDetail.missing) ? gateDetail.missing : [],
    };
  });

  // tide-legacy-card-supersede: sibling evidence comes from ALL rows of the
  // candidate changes (done siblings still count), so one query per candidate
  // change is the exact, LIKE-wildcard-free read.
  const legacyChangeIds = [...new Set(sql(
    `SELECT DISTINCT change_id FROM task_ledger
      WHERE status IN ('ready','queued','offered','blocked')
        AND change_id IS NOT NULL AND task_id = 'bl-' || change_id`,
  ))];
  // Placeholder ghosts live on changes whose WHOLE-change card may already be
  // terminal (done/cancelled) — the legacyChangeIds scan above only finds live
  // whole cards, so widen the candidate set to every change carrying a
  // `--review`/`--verify` placeholder in a pending state.
  const placeholderChangeIds = [...new Set(sql(
    `SELECT DISTINCT change_id FROM task_ledger
      WHERE status IN ('ready','queued','offered','blocked') AND change_id IS NOT NULL
        AND (task_id = 'bl-' || change_id || '--review' OR task_id = 'bl-' || change_id || '--verify')`,
  ))];
  const scanIds = [...new Set([...legacyChangeIds, ...placeholderChangeIds])];
  let legacySupersede = [];
  if (scanIds.length > 0) {
    const planChanges = new Set((() => {
      try {
        const dir = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), "openspec", "changes");
        return readdirSync(dir, { withFileTypes: true })
          .filter((d) => d.isDirectory() && d.name !== "archive")
          .filter((d) => existsSync(path.join(dir, d.name, "tasks.yaml")))
          .map((d) => d.name);
      } catch { return []; }
    })());
    const rows = [];
    for (const cid of scanIds) {
      for (const line of sql(`SELECT task_id, status FROM task_ledger WHERE change_id='${cid.replace(/'/g, "''")}'`)) {
        const [taskId, status] = line.split("|");
        rows.push({ taskId, changeId: cid, status });
      }
    }
    legacySupersede = planLegacySupersede({ rows, planChanges });
  }

  const staleEvidence = sql(
    `SELECT t.task_id, e.detail FROM task_ledger t
       JOIN task_events e ON e.id = (SELECT MAX(e2.id) FROM task_events e2
         WHERE e2.task_id = t.task_id AND e2.kind = 'task.gate')
      WHERE t.evidence_ref IS NOT NULL
        AND json_extract(t.evidence_ref,'$.gateVerdict') IS NOT NULL
        AND json_extract(t.evidence_ref,'$.missing') IS NULL`,
  ).map((line) => {
    const i = line.indexOf("|");
    const taskId = line.slice(0, i);
    let d = {};
    try { d = JSON.parse(line.slice(i + 1)); } catch { /* unreadable = skip the row */ }
    return { taskId, missing: Array.isArray(d.missing) ? d.missing : [], checks: Array.isArray(d.checks) ? d.checks : [] };
  }).filter((e) => e.missing.length > 0);

  // stale-blocked merge cards: blocked merge whose change admission NOW passes.
  const staleMerge = [];
  {
    const rows = sql(
      `SELECT task_id, change_id FROM task_ledger WHERE status IN ('blocked','queued') AND task_id LIKE '%--merge' AND change_id IS NOT NULL`,
    );
    for (const line of rows) {
      const i = line.indexOf("|");
      const taskId = line.slice(0, i);
      const changeId = line.slice(i + 1);
      try {
        const out = execFileSync("node", [path.join(path.dirname(fileURLToPath(import.meta.url)), "tide.mjs"), "admit", "--change", changeId, "--db", DB], { encoding: "utf8", timeout: 60_000 });
        if (out.includes("— 可合")) staleMerge.push({ taskId, changeId });
      } catch { /* not passing: leave blocked */ }
    }
  }
  // stale-pass blocked cards: the LATEST gate event verdict=pass with missing=[]
  // proves the four checks passed; a later `unknown` event (e.g. a worktree-regate
  // after the lane worktree was deleted) is not a judgement and MUST NOT retract
  // a recorded pass. Measured 2026-12-15 (2 cards): pass filed twice, row stayed
  // blocked, change never terminal → archive/admit blind. Heal: walk the legal
  // blocked→ready edge, then completeTask with the recorded pass checks.
  const stalePass = [];
  {
    for (const line of sql(
      `SELECT t.task_id FROM task_ledger t
        WHERE t.status='blocked' AND EXISTS (
          SELECT 1 FROM task_events e WHERE e.task_id=t.task_id AND e.kind='task.gate'
            AND json_extract(e.detail,'$.verdict')='pass' AND json_extract(e.detail,'$.missing')='[]')
          AND (SELECT json_extract(e.detail,'$.verdict') FROM task_events e WHERE e.task_id=t.task_id AND e.kind='task.gate' ORDER BY e.id DESC LIMIT 1)='pass'`,
    )) {
      const taskId = String(line).trim();
      if (taskId) stalePass.push({ taskId });
    }
  }
  const maxLive = Number(process.env.TIDE_SESSION_MAX_LIVE || 10);
  const plan = planInspection({ runningCards, budgetRows, staleOffered, staleEvidence, staleMerge, stalePass, now, graceMs, liveSessions: budgetRows.length, maxLive });
  const blockCandidates = planRegateBlockHeal({ readyCards: readyGateCards });
  // Classified through the ledger (same source as 1.1) in BOTH modes — a merge
  // card is recognised by isMergeAdmissionCard, not by its id spelling. Loads
  // the ledger only when candidates exist; dryRun skips the write.
  const blockHeal = blockCandidates.length > 0
    ? await healRegateBlockCards({ db: DB, candidates: blockCandidates, dryRun: !apply })
    : { healed: [], skipped: [] };
  // The probe is read-side only (a broken read face is what it detects), so it
  // runs on every inspection path, throttle permitting.
  const probe = runBoardProbe({ db: DB, now });
  const nodeLeases = staleNodeLeases({ now });
  let routeHits = null;
  try { routeHits = await routeHitsReport(); } catch (err) { routeHits = { error: String(err?.message ?? err) }; }

  // ── story declaration coverage scan (warn-level, report-only) ────────────
  // Scans all non-archived openspec changes for: scenarios declared in blueprint
  // but absent from acceptance.yaml (coverage gap), and proposal stories absent
  // from acceptance.yaml (narrative drift). warn-level only — never blocks.
  // Skipped when --no-story-scan flag is passed (used by tests to avoid huge output).
  const storyDeclCoverage = [];
  if (!noStoryScan) {
    const repoRoot = path.resolve(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
    const openspecChangesDir = path.join(repoRoot, "openspec", "changes");
    if (existsSync(openspecChangesDir)) {
      try {
        const blueprints = loadBlueprints(repoRoot).map((b) => ({ product: b.product ?? b.rel, doc: b.doc }));
        for (const entry of readdirSync(openspecChangesDir, { withFileTypes: true })) {
          if (!entry.isDirectory() || entry.name === "archive") continue;
          const changeId = entry.name;
          const changeDir = path.join(openspecChangesDir, changeId);
          // Read proposal.md stories
          let proposalText = "";
          try { proposalText = readFileSync(path.join(changeDir, "proposal.md"), "utf8"); } catch { /* no proposal */ }
          const declParse = parseChangeStoryDeclaration(proposalText);
          const proposalStories = declParse.stories ?? [];
          const storyNone = declParse.storyNone ?? false;
          if (proposalStories.length === 0) continue;
          // Read acceptance.yaml
          const decl = readAcceptanceDecl(changeDir);
          if (!decl.ok) continue;
          // Coverage
          const cov = checkScenarioCoverage({ changeId, proposalStories, acceptanceDecl: decl, blueprints });
          // Drift
          const drift = checkNarrativeDrift({ changeId, proposalStories, acceptanceDecl: decl, storyNone });
          if (cov.warnings.length > 0 || drift.warnings.length > 0) {
            storyDeclCoverage.push({ changeId, coverageWarnings: cov.warnings, driftWarnings: drift.warnings });
          }
        }
      } catch (err) {
        // Scan is report-only; a read failure is not an inspection failure.
        storyDeclCoverage.push({ error: String(err?.message ?? err) });
      }
    }
  }

  if (!apply) {
    if (asJson) {
      console.log(JSON.stringify({ db: DB, graceMs, apply, runningCards: runningCards.length, openSessions: budgetRows.length, ...plan, legacySupersede, regateBlockHeal: blockHeal.healed, regateBlockSkipped: blockHeal.skipped, boardProbe: probe, nodeLeases, routeHits, storyDeclCoverage }, null, 2));
    } else {
      console.log(`tide inspect${plan.reclaim.length || plan.closeBudget.length || plan.reclaimStaleOffered.length || legacySupersede.length || plan.overCeiling || blockHeal.healed.length ? "" : " (clean)"}: running=${runningCards.length} sessions=${budgetRows.length} reclaim=${plan.reclaim.length} budget-leak=${plan.closeBudget.length} legacy-supersede=${legacySupersede.length} over-ceiling=${plan.overCeiling ? plan.overCeiling.over : 0} stale-block=${blockHeal.healed.length}${plan.reclaim.length || plan.closeBudget.length || plan.reclaimStaleOffered.length || legacySupersede.length || plan.overCeiling || blockHeal.healed.length ? " [report-only; --apply to heal]" : ""}`);
      if (routeHits) {
        console.log(routeHits.error
          ? `  路由命中: 读面失败 — ${routeHits.error}`
          : `  路由命中（近 ${routeHits.total} 次派发）: ${routeHits.counts.map((c) => `${c.ruleId}×${c.n}`).join(" ")}`);
      }
      for (const r of plan.reclaim) console.log(`  ✗ orphan-runner ${r.taskId}（${Math.round(r.ageMs / 1000)}s 无 runner）`);
      for (const b of plan.closeBudget) console.log(`  ✗ budget-leak ${b.sessionId}（task=${b.taskId || "?"} status=${b.taskStatus || "?"}）`);
      for (const s of legacySupersede) console.log(`  ✗ legacy-card ${s.taskId}（change 已有分卡 ${s.siblings.length} 张：${s.siblings.join(",")}）`);
      for (const s of plan.reclaimStaleOffered) console.log(`  ✗ stale-offered ${s.taskId}（波次 ${s.waveId} 已关闭，悬空 ${Math.round(s.ageMs / 1000)}s）`);
      for (const h of blockHeal.healed) console.log(`  ✗ stale-block ${h.taskId}（最新判词 ${h.verdict}，ready 未转 blocked）`);
      for (const s of blockHeal.skipped) console.log(`  · stale-block ${s.taskId} 跳过（${s.why}）`);
      for (const e of plan.staleEvidence ?? []) console.log(`  ✗ evidence_ref 缺 missing：${e.taskId}（将从最新 gate 事件回填）`);
      if (plan.overCeiling) console.log(`  ✗ over-ceiling live=${plan.overCeiling.liveSessions} > maxLive=${plan.overCeiling.maxLive}（活会话越限，只报不治）`);
      for (const n of nodeLeases.stale) console.log(`  ✗ node-lease ${n.name} 心跳龄期 ${Math.round(n.ageMs / 1000)}s（kubelet 可能已死而 Ready 仍 True）`);
      if (probe && !probe.ok) console.log(`  ✗ board-probe rc=${probe.rc}${probe.failedFaces.length ? ` faces=${probe.failedFaces.join(",")}` : ""}${probe.error ? ` — ${probe.error}` : ""}（人看板读面探针失败）`);
      for (const gap of storyDeclCoverage) {
        if (gap.error) { console.log(`  ✗ story-decl-scan error: ${gap.error}`); continue; }
        for (const w of gap.coverageWarnings) console.log(`  ✗ story-coverage ${gap.changeId}: ${w.message}`);
        for (const w of gap.driftWarnings) console.log(`  ✗ story-drift ${gap.changeId}: ${w.message}`);
      }
    }
    return plan.reclaim.length || plan.closeBudget.length || plan.reclaimStaleOffered.length || (plan.staleEvidence ?? []).length || legacySupersede.length || plan.overCeiling || blockHeal.healed.length || nodeLeases.stale.length || (probe && !probe.ok) ? 1 : 0;
  }

  configureWaveLedgerDb(DB);
  let healed = 0;
  for (const r of plan.reclaim) {
    try {
      const tid = r.taskId.replace(/'/g, "''");
      const cid = (r.changeId ?? "").replace(/'/g, "''");
      sql(`UPDATE task_claims SET status='closed', closed_at=${now}, close_reason='orphaned_runner' WHERE task_id='${tid}' AND status='active';
           UPDATE session_budget SET closed_at=${now} WHERE task_id='${tid}' AND closed_at IS NULL;
           UPDATE task_ledger SET status='ready', lease_owner=NULL, lease_expires_at=NULL, updated_at=${now} WHERE task_id='${tid}' AND status='running';
           INSERT INTO task_events (task_id, kind, detail, at) VALUES ('${tid}','task.orphan_reclaimed','{"via":"tide inspect","changeId":"${cid}","ageMs":${r.ageMs}}',${now});`);
      healed += 1;
    } catch { /* leave visible; next round retries */ }
  }
  for (const b of plan.closeBudget) {
    try {
      const sid = b.sessionId.replace(/'/g, "''");
      sql(`UPDATE session_budget SET closed_at=${now} WHERE session_id='${sid}' AND closed_at IS NULL;` +
        (b.taskId ? ` INSERT INTO task_events (task_id, kind, detail, at) VALUES ('${b.taskId.replace(/'/g, "''")}','task.budget_leak_closed','{"via":"tide inspect","sessionId":"${sid.replace(/"/g, '\\"')}","ageMs":${b.ageMs}}',${now});` : ""));
      healed += 1;
    } catch { /* leave visible */ }
  }
  for (const m of plan.staleMerge ?? []) {
    // merge 卡 blocked **或 queued** ∧ admit 可合 = 状态没跟上事实。两个面：
    // blocked 是旧准入摘要残留；queued 是 needs 已在别处满足但波次已关、没人
    // offer 它（offerQueuedCards 只跑当前 dispatch 波）。steward 只收
    // ready/offered，两类都会永远等。2026-12-14 二次普查：blocked 10 张 +
    // queued 4 张同形态。转 ready 让下一拍 steward 确定性 regate 收口。
    try {
      const tid = m.taskId.replace(/'/g, "''");
      sql(`UPDATE task_ledger SET status='ready', updated_at=${now} WHERE task_id='${tid}' AND status IN ('blocked','queued');
           INSERT INTO task_events (task_id, kind, detail, at) VALUES ('${tid}','task.stale_merge_unblocked','{"via":"tide inspect","reason":"admit passing, stale blocked summary"}',${now});`);
      healed += 1;
    } catch { /* leave visible; next round retries */ }
  }
  for (const p of plan.stalePass ?? []) {
    // 最新 gate 判词是 pass/missing=[] 的 blocked 卡：判词有效、状态没跟上。
    // 之后出现的 unknown 事件（lane worktree 已删后的 worktree 面 regate）
    // 不是判词，不能撤销已记录的 pass。走合法边 blocked→ready，再用**已记录
    // 的 pass checks** 调 completeTask 收口（确定性，不重判、不再探测）。
    try {
      const tid = p.taskId.replace(/'/g, "''");
      const raw = sql(`SELECT detail FROM task_events WHERE task_id='${tid}' AND kind='task.gate' AND json_extract(detail,'$.verdict')='pass' AND json_extract(detail,'$.missing')='[]' ORDER BY id DESC LIMIT 1`)[0];
      const gate = raw ? JSON.parse(raw) : null;
      if (!gate || !Array.isArray(gate.checks)) continue;
      sql(`UPDATE task_ledger SET status='ready', updated_at=${now} WHERE task_id='${tid}' AND status='blocked';
           INSERT INTO task_events (task_id, kind, detail, at) VALUES ('${tid}','task.stale_pass_unblocked','{"via":"tide inspect","reason":"latest gate verdict=pass, status lagging"}',${now});`);
      const done = completeTask(p.taskId, { gate: { verdict: "pass", checks: gate.checks } });
      if (done?.ok === false) console.error(`  ! stale-pass ${p.taskId}: completeTask ${done.code ?? "failed"}`);
      healed += 1;
    } catch (e) { console.error(`  ! stale-pass ${p.taskId}: ${e.message}`); }
  }
  for (const e of plan.staleEvidence ?? []) {
    // evidence_ref written by the pre-2026-12-14 refreshEvidenceGate lacked
    // `missing`/`checks` — the ci-wait skip's dual read sees an empty missing
    // and fails open, so the card keeps whole-round re-running. Backfill from
    // the latest gate event (the authoritative trail).
    try {
      const tid = e.taskId.replace(/'/g, "''");
      sql(`UPDATE task_ledger SET evidence_ref = json_set(evidence_ref,
             '$.missing', json('${JSON.stringify(e.missing).replace(/'/g, "''")}'),
             '$.checks', json('${JSON.stringify(e.checks).replace(/'/g, "''")}'))
           WHERE task_id='${tid}' AND json_extract(evidence_ref,'$.missing') IS NULL;
           INSERT INTO task_events (task_id, kind, detail, at) VALUES ('${tid}','task.evidence_ref_backfilled','{"via":"tide inspect"}',${now});`);
      healed += 1;
    } catch { /* leave visible; next round retries */ }
  }
  for (const s of plan.reclaimStaleOffered) {
    try {
      const tid = s.taskId.replace(/'/g, "''");
      sql(`UPDATE task_ledger SET status='queued', updated_at=${now} WHERE task_id='${tid}' AND status='offered';
           INSERT INTO task_events (task_id, kind, detail, at) VALUES ('${tid}','task.stale_offered_reclaimed','{"via":"tide inspect","waveId":"${s.waveId}","ageMs":${s.ageMs}}',${now});`);
      healed += 1;
    } catch { /* leave visible; next round retries */ }
  }
  // Stock heal for stale block verdicts (1.2) already ran above via blockHeal
  // (dryRun=false in apply mode): same transition as 1.1 — completeTask's fail
  // branch, ledger-authoritative merge/status re-check.
  healed += blockHeal.healed.length;
  for (const s of legacySupersede) {
    try {
      const tid = s.taskId.replace(/'/g, "''");
      // Audit trail, not a delete (design D1): the event names the split cards
      // that took over, so the next investigation does not start from scratch.
      const detail = JSON.stringify({ via: "tide inspect", changeId: s.changeId, siblings: s.siblings }).replace(/'/g, "''");
      sql(`UPDATE task_ledger SET status='cancelled', lease_owner=NULL, lease_expires_at=NULL, updated_at=${now}
             WHERE task_id='${tid}' AND status IN ('ready','queued','offered','blocked');
           INSERT INTO task_events (task_id, kind, detail, at) VALUES ('${tid}','task.legacy_card_superseded','${detail}',${now});`);
      healed += 1;
    } catch { /* leave visible; next round retries */ }
  }

  if (asJson) {
    console.log(JSON.stringify({ db: DB, graceMs, apply, healed, ...plan, legacySupersede, regateBlockHeal: blockHeal.healed, regateBlockSkipped: blockHeal.skipped, boardProbe: probe, nodeLeases, routeHits }, null, 2));
  } else {
    console.log(`tide inspect --apply: healed=${healed} reclaim=${plan.reclaim.length} budget-leak=${plan.closeBudget.length} legacy-supersede=${legacySupersede.length} stale-block=${blockHeal.healed.length}${healed === 0 ? " (clean)" : ""}`);
    for (const r of plan.reclaim) console.log(`  ✓ reclaimed ${r.taskId}`);
    for (const b of plan.closeBudget) console.log(`  ✓ closed session ${b.sessionId}`);
    for (const s of plan.reclaimStaleOffered) console.log(`  ✓ reclaimed stale-offered ${s.taskId}（波次 ${s.waveId}）`);
    for (const h of blockHeal.healed) console.log(`  ✓ stale-block ${h.taskId} → ${h.to}（判词 ${h.verdict}）`);
    for (const s of blockHeal.skipped) console.log(`  · stale-block ${s.taskId} 跳过（${s.why}）`);
    for (const s of legacySupersede) console.log(`  ✓ superseded legacy-card ${s.taskId}（分卡 ${s.siblings.length} 张）`);
    if (probe && !probe.ok) console.log(`  ✗ board-probe rc=${probe.rc}${probe.failedFaces.length ? ` faces=${probe.failedFaces.join(",")}` : ""}${probe.error ? ` — ${probe.error}` : ""}（人看板读面探针失败）`);
  }
  return probe && !probe.ok ? 1 : 0;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  main().then((code) => process.exit(code)).catch((err) => {
    console.error(`tide-inspect: ${err?.stack ?? err}`);
    process.exit(2);
  });
}
