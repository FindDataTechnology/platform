#!/usr/bin/env node
// ── tide: query + manage tide fleets from the command line ──────────────────
//
// tide-run-backlog dispatches a backlog, but its ledger lives in a temp file no
// other process can find — so you can't ask "what's running? did it settle?"
// without re-reading the process. This is the missing COMMAND surface: one
// stable ledger (TIDE_DB or ~/.facet/tide.db) that dispatch writes and this
// tool reads/manages. Everything the conductor does is visible + steerable.
//
//   tide status [--json]                         # all waves + task counts + live?
//   tide budget status [--json]                  # global session budget + refusals
//   tide list [--wave <id>] [--json]             # tasks: id, change, status, gate
//   tide show <taskId> [--json]                  # one task + its event trail
//   tide events <taskId> [--json]                # raw task_events
//   tide dispatch --changes a,b --repo <r> --cwd <w>
//                                    [--runner facet|acp] [--facet-harness dsh|acp]
//                                    [--harness doubao|claude] [--model <m>]
//                                    [--pack <ref> [--agent <id>]]
//                                    (delegates to tide-run-backlog on the SAME db)
//   tide ask <taskId> "text" [--harness dsh|acp] [--model <m>] [--cwd <dir>]
//                                                #  (facet chat --resume <its sessionId>)
//                                                #  --cwd 只在任务无 runCwd 记录时需要
//   tide help | --help                           # usage, exit 0
//
// Read commands are pure ledger queries (no side effects). dispatch reuses the
// backlog driver. ask resumes the worker's own facet chat session IN the
// worktree the task recorded at dispatch time (`runCwd` on the card), so the
// operator no longer re-supplies --cwd (tide-chat-session-continuity). A task
// dispatched before that field existed has no recorded cwd: ask says so and
// asks for --cwd instead of silently starting a session in the tide repo.
//
// FACET_BIN (default `facet`) is the entry used wherever tide shells out to
// facet — no hardcoded `facet/cli/facet.js` repo path, so a machine with facet
// installed globally runs the same commands.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runCwdOf } from "../server/tide-task-card.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TIDE_COMMANDS = ["status", "budget", "list", "show", "events", "dispatch", "ask", "pair-repair", "env-round"];

/** Value of `--name`, or `fallback` when absent. Pure over argv. */
export function flagValue(argv, name, fallback = null) {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? fallback : argv[i + 1];
}

export function hasFlag(argv, name) {
  return argv.includes(`--${name}`);
}

export function usageText() {
  return [
    "用法: tide <command> [options] [--db path] [--json]",
    "",
    "  status                         列波次：id / fleet / status / 任务计数 / 是否在跑",
    "  budget status                  全局 session 预算：free / 每额度剩余 / 最近拒绝记录",
    "  list [--wave <id>]             列任务：id / change / status / gate",
    "  show <taskId>                  单个任务 + 事件轨迹",
    "  events <taskId>                原始 task_events",
    "  dispatch --changes a,b --repo <r> --cwd <w> [--runner facet|acp]",
    "           [--harness doubao|claude] [--model <m>] [--pack <ref> [--agent <id>]]",
    "           [--fleet <lane>] [--repos id:path[:branch],...]  # 不同 lane 可并行；--repos 开跨仓成对派发",
    "           [--note \"...\"]  # 操作员约束，原文注入 worker 提示词（跨仓时指明另一仓路径等）",
    "                                 派发一个 backlog（同一个 db）",
    "  ask <taskId> \"text\"            对跑过/跑完的 worker 续问（facet chat --resume）",
    "                                  落在任务派发时记录的 runCwd（无需 --cwd）；旧任务无该字段时用 --cwd",
    "  pair-repair <changeId>         补对 half-landed 跨仓 change：只派 missing 仓，landed 零重跑",
    "           [--wave <id>] [--dry-run] [--json] [--status]",
    "  env-round <taskId>             只补环境门尾巴（gate=env_gated_pending 的任务）",
    "           [--wave <id>] [--tails] [--dry-run] [--json]",
    "  help                           本用法",
    "",
    "读命令都支持 --json（结构化输出，供 AI/CI 消费）。",
    "facet 入口用 FACET_BIN 覆盖（默认 facet）；--facet-harness/--model 透传给 facet chat。",
  ].join("\n");
}

/**
 * How to launch facet: FACET_BIN may be an executable on PATH (`facet`, `npx`)
 * or the packaged entry (`…/facet.js`) — a script path needs this node.
 */
export function facetLaunch(bin = process.env.FACET_BIN || "facet") {
  const value = String(bin ?? "").trim() || "facet";
  return /\.(?:c|m)?js$/i.test(value)
    ? { command: process.execPath, prefix: [value] }
    : { command: value, prefix: [] };
}

/**
 * Argument vector for `facet chat`. One builder for every tide→facet call site,
 * so the two seams cannot drift apart (and a test can assert the shape).
 */
export function facetChatArgs({
  prompt,
  work = null,
  harness = "acp",
  model = null,
  resume = null,
  json = false,
  bin = null,
  packRef = null,
  agentId = null,
} = {}) {
  const launch = facetLaunch(bin ?? undefined);
  const args = [...launch.prefix, "chat", "--harness", harness];
  if (json) args.push("--json");
  if (work) args.push("--work", work);
  if (resume) args.push("--resume", resume);
  if (model) args.push("--model", model);
  if (packRef) args.push("--pack", packRef);
  if (agentId) args.push("--agent", agentId);
  args.push("--prompt", String(prompt ?? ""));
  return { command: launch.command, args };
}

/**
 * Where a follow-up turn must run (tide-chat-session-continuity D2).
 *
 * Order: an explicit `--cwd` always wins (operator override); otherwise the
 * `runCwd` the dispatcher recorded on the task's card. A task with neither —
 * anything dispatched before the field existed — has NO answer: returning the
 * tide repo would start a fresh session in the wrong directory and silently
 * answer a different conversation. So it returns an error the caller must
 * print and refuse on.
 */
export function resolveAskWork({ task = null, explicitCwd = null } = {}) {
  if (typeof explicitCwd === "string" && explicitCwd.trim()) {
    return { work: path.resolve(explicitCwd), source: "flag", error: null, message: null };
  }
  const runCwd = runCwdOf(task);
  if (!runCwd) {
    return {
      work: null,
      source: null,
      error: "TASK_RUN_CWD_MISSING",
      message: "该任务无 runCwd 记录（升级前派发），不猜目录——用 --cwd <worker 的 worktree> 指定后重试。",
    };
  }
  return { work: path.resolve(runCwd), source: "task", error: null, message: null };
}

/** One stable ledger unless the caller points elsewhere. */
function dbPathOf(argv) {
  const p = flagValue(argv, "db", process.env.TIDE_DB || path.join(homedir(), ".facet", "tide.db"));
  mkdirSync(path.dirname(p), { recursive: true });
  return path.resolve(p);
}

const STATUS_MARK = { done: "✓", blocked: "✗", failed: "✗", ready: "·", running: "⟳", offered: "○", claimed: "◐", leased: "◑" };

function taskCounts(tasks) {
  const by = {};
  for (const t of tasks) by[t.status] = (by[t.status] || 0) + 1;
  return by;
}

const isLive = (tasks) => tasks.some((t) => ["running", "claimed", "leased"].includes(t.status));

/** One structured wave row — shared by `status` and `status --json`. */
export function waveSummary(ledger, waveId, { queueHealth = null, fleetSummary = null, budgetRefusals = null } = {}) {
  const w = ledger.getWaveLedger(waveId) ?? {};
  const tasks = (() => { try { return ledger.listTaskLedger(waveId); } catch { return []; } })();
  const row = {
    waveId,
    fleetId: w.fleetId ?? null,
    status: w.status ?? null,
    capacity: w.capacity ?? null,
    tasks: tasks.length,
    counts: taskCounts(tasks),
    live: isLive(tasks),
  };
  if (queueHealth !== null) row.queueHealth = queueHealth;
  if (fleetSummary !== null) row.fleetSummary = fleetSummary;
  if (budgetRefusals !== null) row.budgetRefusals = budgetRefusals;
  return row;
}

/** The nine queueHealth keys the observability spec exposes, with honest zeros. */
export function queueHealthView(q = {}) {
  return {
    queued: q?.queued ?? 0,
    running: q?.running ?? 0,
    oldestQueuedMs: q?.oldestQueuedMs ?? null,
    overBudget: q?.overBudget ?? 0,
    degraded: q?.degraded === true,
    queuedExempt: q?.queuedExempt ?? 0,
    superseded: q?.superseded ?? 0,
    droppedStale: q?.droppedStale ?? 0,
    stalledIgnitions: q?.stalledIgnitions ?? 0,
  };
}

/** Per-lane rollup from already-summarised waves; same fleetId = one lane. */
export function fleetSummaries(waveRows) {
  const byFleet = new Map();
  for (const row of waveRows) {
    const fleetId = row.fleetId ?? null;
    let lane = byFleet.get(fleetId);
    if (!lane) {
      lane = { fleetId, capacity: null, liveCount: 0, waveIds: [] };
      byFleet.set(fleetId, lane);
    }
    if (Number.isFinite(row.capacity)) {
      lane.capacity = lane.capacity === null ? row.capacity : Math.max(lane.capacity, row.capacity);
    }
    if (row.live === true) lane.liveCount += 1;
    lane.waveIds.push(row.waveId);
  }
  return [...byFleet.values()];
}

/** Budget CLI view: the four decision numbers plus the durable refusal window. */
export function budgetStatusView(status = {}, refusals = []) {
  status = status ?? {};
  return {
    free: status.free ?? 0,
    perHourRemaining: status.perHourRemaining ?? 0,
    childrenRemaining: status.childrenRemaining ?? 0,
    limits: status.limits ?? {},
    refusals: (refusals ?? []).map((r) => ({
      taskId: r.taskId ?? null,
      reason: r.reason ?? null,
      live: r.live ?? null,
      openedInWindow: r.openedInWindow ?? null,
      children: r.children ?? null,
      at: r.at ?? null,
    })),
  };
}

/** Read the in-cell task engine from a separate CLI process (no drain boot). */
async function cliQueueHealth() {
  try {
    const engine = await import("../task-engine.js");
    // The CLI has no booted engine; load the persisted records once, silently,
    // so `status --json` reports the same queue the cell's /api/ready sees.
    if ((engine.allRecords?.() ?? []).length === 0) engine.loadTasks?.({ quiet: true });
    const health = engine.queueHealth({ budgetOf: engine.resolveBudgetFor });
    return queueHealthView(health);
  } catch {
    return queueHealthView(null);
  }
}

/** Compute cross-repo pairing info for a wave from its tasks. */
export async function computeWavePairing(ledger, waveId) {
  const { evaluateCrossRepoPairing } = await import("../server/tide-gate.js");
  const tasks = (() => { try { return ledger.listTaskLedger(waveId); } catch { return []; } })();
  const groups = new Map();
  for (const task of tasks) {
    const pairId = task.card?.source?.tide?.pairId;
    const changeId = task.changeId;
    if (pairId && changeId) {
      const key = `${pairId}|${changeId}`;
      if (!groups.has(key)) {
        const repos = task.card?.source?.tide?.repos ?? [];
        groups.set(key, { pairId, changeId, repos, children: [] });
      }
      // Ledger stores task.repo as the repo PATH; pairing keys by id.
      const byPath = new Map(groups.get(key).repos.map((r) => [r.path, r.id]));
      groups.get(key).children.push({
        taskId: task.taskId,
        repoId: byPath.get(task.repo) ?? task.repo,
        status: task.status,
      });
    }
  }
  const pairing = [];
  for (const [, g] of groups) {
    const landed = g.children.filter(c => c.status === "done").map(c => c.repoId);
    const repoIds = g.repos.map(r => r.id);
    const missing = repoIds.filter(id => !landed.includes(id));
    const pairingResult = evaluateCrossRepoPairing({ repos: g.repos.map(r => ({ id: r.id })), landed: landed.reduce((acc, id) => ({ ...acc, [id]: true }), {}) });
    pairing.push({
      pairId: g.pairId,
      changeId: g.changeId,
      repos: g.repos.map(r => r.id),
      landed,
      missing,
      verdict: pairingResult.verdict,
      reason: pairingResult.reason,
      ok: pairingResult.ok,
      children: g.children,
    });
  }
  return pairing;
}

async function main(argv) {
  const cmd = argv[0] ?? null;
  const ledger = await import("../lib/wave-ledger.js");
  ledger.configureWaveLedgerDb(dbPathOf(argv));

  const waves = () => {
    try { return ledger.listWaves({}); } catch { return []; }
  };
  const tasksOf = (waveId) => {
    try { return ledger.listTaskLedger(waveId); } catch { return []; }
  };
  const json = hasFlag(argv, "json");

  if (cmd === null || cmd === "help" || cmd === "--help" || cmd === "-h") {
    // An explicit help request is not a usage error: print and exit 0. Bare
    // `tide` has always done that; `help` used to fall through to exit 2.
    console.log(usageText());
    return 0;
  }

  if (cmd === "budget") {
    if (argv[1] !== "status") {
      console.error("tide budget 只支持 status：tide budget status [--json] [--db path]");
      return 2;
    }
    const view = budgetStatusView(
      ledger.sessionBudgetStatus(),
      ledger.listBudgetRefusals({ limit: 20 }),
    );
    if (json) {
      console.log(JSON.stringify({ db: dbPathOf(argv), ...view }, null, 2));
      return 0;
    }
    const { limits, refusals } = view;
    console.log(`tide budget: free=${view.free} perHourRemaining=${view.perHourRemaining} childrenRemaining=${view.childrenRemaining}`);
    console.log(`limits: maxLive=${limits.maxLive} maxNewPerHour=${limits.maxNewPerHour} maxChildrenPerSession=${limits.maxChildrenPerSession}`);
    if (!refusals.length) console.log("refusals: (none)");
    else for (const r of refusals) console.log(`  ${r.taskId ?? "-"}  ${r.reason}  live=${r.live} openedInWindow=${r.openedInWindow} children=${r.children}`);
    return 0;
  }

  if (cmd === "status") {
    const ids = waves();
    if (json) {
      // env_gated_pending tails survive wave closure (tide-env-gated-round 2.2):
      // a wave that ended at exit 4 leaves "which tails are still owed" here, so
      // `tide env-round` can pick them up without re-deriving from logs.
      let envGatedTails = [];
      try {
        const { queryEnvGatedTails, envTailsStorePath } = await import("./tide-env-round.mjs");
        envGatedTails = queryEnvGatedTails({ storePath: envTailsStorePath(dbPathOf(argv)) });
      } catch {
        // no store / old db: an empty list, never a fabricated tail
      }
      // Cross-repo pairing info (tide-cross-repo-partial-repair): compute per wave
      const base = ids.map((id) => waveSummary(ledger, id));
      const lanes = fleetSummaries(base);
      const queue = await cliQueueHealth();
      const refusals = ledger.listBudgetRefusals({ limit: 20 });
      const wavesWithPairing = await Promise.all(base.map(async (s, i) => ({
        ...s,
        queueHealth: queue,
        fleetSummary: lanes.find((lane) => (lane.fleetId ?? null) === (s.fleetId ?? null)) ?? null,
        budgetRefusals: refusals,
        pairing: await computeWavePairing(ledger, ids[i]),
      })));
      console.log(JSON.stringify({ db: dbPathOf(argv), waves: wavesWithPairing, envGatedTails }, null, 2));
      return 0;
    }
    if (ids.length === 0) {
      console.log(`tide: 无波次（db ${dbPathOf(argv)}）。用 dispatch 起一个。`);
      return 0;
    }
    for (const waveId of ids) {
      const s = waveSummary(ledger, waveId);
      const parts = Object.entries(s.counts).map(([k, n]) => `${k}=${n}`).join(" ");
      console.log(`${s.waveId}  fleet=${s.fleetId ?? "-"}  status=${s.status ?? "?"}  tasks=${s.tasks}  ${parts}${s.live ? " [LIVE]" : ""}`);
    }
    return 0;
  }

  if (cmd === "list") {
    const waveId = flagValue(argv, "wave");
    const ids = waveId ? [waveId] : waves();
    if (json) {
      const rows = ids.map((wid) => ({ waveId: wid, tasks: tasksOf(wid) }));
      console.log(JSON.stringify({ db: dbPathOf(argv), waves: rows }, null, 2));
      return 0;
    }
    for (const wid of ids) {
      const ts = tasksOf(wid);
      if (!ts.length) continue;
      console.log(`\n# ${wid}`);
      for (const t of ts) {
        const mark = STATUS_MARK[t.status] || "?";
        const gate = t.gate ? ` gate=${t.gate.verdict ?? t.gate}` : "";
        console.log(`  ${mark} ${t.taskId}  ${t.changeId ?? ""}  [${t.status}]${gate}`);
      }
    }
    return 0;
  }

  if (cmd === "show") {
    const taskId = argv[1];
    const t = ledger.getTask(taskId);
    if (!t) { console.error(`tide: no task ${taskId}（tide list 看任务 id）`); return 1; }
    const events = ledger.listTaskEvents(taskId);
    // runCwd is the dispatch-recorded worktree (tide-chat-session-continuity):
    // shown so `tide ask`'s landing spot is discoverable before running it.
    const runCwd = runCwdOf(t);
    if (json) {
      console.log(JSON.stringify({
        task: { taskId: t.taskId, changeId: t.changeId, status: t.status, attempt: t.attempt, gate: t.gate, deliverable: t.deliverable, runCwd },
        events,
      }, null, 2));
      return 0;
    }
    console.log(JSON.stringify({ taskId: t.taskId, changeId: t.changeId, status: t.status, attempt: t.attempt, gate: t.gate, deliverable: t.deliverable, runCwd }, null, 2));
    if (!runCwd) console.log("runCwd: (无记录——升级前派发的任务；tide ask 需要 --cwd)");
    if (events.length) {
      console.log(`\n事件 (${events.length}):`);
      for (const e of events) console.log(`  ${e.at ? new Date(e.at).toISOString().slice(11, 19) : ""} ${e.kind ?? e.type ?? ""} ${JSON.stringify(e.evidence ?? e.detail ?? "").slice(0, 100)}`);
    }
    return 0;
  }

  if (cmd === "events") {
    const taskId = argv[1];
    const events = ledger.listTaskEvents(taskId);
    // Spec: `events --json` is the event ARRAY itself (not wrapped), so a caller
    // can pipe it straight into jq.
    if (json) console.log(JSON.stringify(events));
    else for (const e of events) console.log(JSON.stringify(e));
    return 0;
  }

  if (cmd === "dispatch") {
    const changes = flagValue(argv, "changes");
    if (!changes) { console.error("tide dispatch 需要 --changes a,b,c --repo <r> --cwd <w>"); return 2; }
    const args = ["scripts/tide-run-backlog.mjs", "--changes", changes, "--repo", path.resolve(flagValue(argv, "repo", REPO)), "--cwd", path.resolve(flagValue(argv, "cwd", REPO)), "--db", dbPathOf(argv)];
    for (const k of ["runner", "facet-harness", "harness", "model", "limit", "turn-deadline-ms", "pack", "agent", "fleet", "repos", "note"]) {
      const v = flagValue(argv, k);
      if (v !== null) args.push(`--${k}`, v);
    }
    if (hasFlag(argv, "dry-run")) args.push("--dry-run");
    if (hasFlag(argv, "allow-in-flight")) args.push("--allow-in-flight");
    execFileSync(process.execPath, args, { cwd: REPO, stdio: "inherit" });
    return 0;
  }

  if (cmd === "ask") {
    const taskId = argv[1];
    const text = argv.slice(2).filter((a, i, all) => !a.startsWith("--") && !(all[i - 1] ?? "").startsWith("--")).join(" ");
    if (!taskId || !text) { console.error('tide ask <taskId> "text"'); return 2; }
    const t = ledger.getTask(taskId);
    if (!t) { console.error(`tide: no task ${taskId}（tide list 看任务 id）`); return 1; }
    // The worker's facet chat / ACP session id is recorded by dispatchTask as a
    // `task.session` event (facet runner returns facetSessionId). Resume THAT
    // session so the follow-up lands in the SAME worker conversation. Fall back
    // to explicit --session only when there is no recorded one.
    const sid = (ledger.listTaskEvents(taskId).find((e) => e.kind === "task.session")?.detail?.facetSessionId)
      ?? t.gate?.facetSessionId ?? t.facetSessionId ?? flagValue(argv, "session");
    // Land in the worktree the task was dispatched into (runCwd on its card),
    // never in the tide repo: the ACP transcript is cwd-scoped, so a wrong cwd
    // silently starts a different conversation. Old tasks have no runCwd and are
    // told to pass --cwd instead of being guessed at.
    const resolved = resolveAskWork({ task: t, explicitCwd: flagValue(argv, "cwd", null) });
    if (resolved.error) {
      console.error(`tide: ${resolved.message}`);
      return 1;
    }
    const work = resolved.work;
    if (!existsSync(work)) {
      console.error(`tide: 会话目录不存在：${work}（worktree 可能已删）——用 --cwd 指定实际目录。`);
      return 1;
    }
    if (!sid) {
      console.log("tide: 该任务无记录 sessionId（可能是 acp runner 非 facet，或 turn 未产会话）。");
      console.log(`      可显式: tide ask <id> "..." --session <sid>；会话目录 ${work}（${resolved.source === "task" ? "任务 runCwd" : "--cwd"}）。`);
    }
    const harness = flagValue(argv, "harness", process.env.FACET_HARNESS || "acp");
    const launch = facetChatArgs({ prompt: text, work, harness, model: flagValue(argv, "model"), resume: sid });
    execFileSync(launch.command, launch.args, { cwd: work, stdio: "inherit" });
    return 0;
  }

  if (cmd === "pair-repair") {
    // Delegate to the pair-repair script (same pattern as dispatch)
    // Supports: tide pair-repair <changeId> [options] OR tide pair-repair --status <changeId> [options]
    const isStatus = hasFlag(argv, "status");
    const nonFlagArgs = argv.slice(1).filter(a => !a.startsWith("--"));
    const changeId = isStatus ? nonFlagArgs[0] : argv[1];
    if (!changeId || changeId.startsWith("--")) {
      console.error("tide pair-repair 需要 <changeId> [--wave <id>] [--dry-run] [--json] [--status]");
      return 2;
    }
    const args = ["scripts/tide-pair-repair.mjs", changeId, "--repo", path.resolve(flagValue(argv, "repo", REPO)), "--cwd", path.resolve(flagValue(argv, "cwd", REPO)), "--db", dbPathOf(argv)];
    for (const k of ["wave", "harness", "model", "turn-deadline-ms"]) {
      const v = flagValue(argv, k);
      if (v !== null) args.push(`--${k}`, v);
    }
    if (hasFlag(argv, "dry-run")) args.push("--dry-run");
    if (hasFlag(argv, "json")) args.push("--json");
    if (isStatus) args.push("--status");
    execFileSync(process.execPath, args, { cwd: REPO, stdio: "inherit" });
    return 0;
  }

  if (cmd === "env-round") {
    // Delegate to the env-round script
    const args = ["scripts/tide-env-round.mjs", ...argv.slice(1)];
    execFileSync(process.execPath, args, { cwd: REPO, stdio: "inherit" });
    return 0;
  }

  console.error(`tide: 未知子命令「${cmd}」——tide help 看用法`);
  return 2;
}

// Run main when invoked directly OR through a bin symlink (node_modules/.bin/tide
// → this file). A bare path.resolve(argv[1]) !== fileURLToPath(import.meta.url)
// under a symlink → silent no-op; resolve symlinks on both sides.
const realOrSelf = (p) => { try { return realpathSync(p); } catch { return p; } };
// Bundled into facet's dist/facet.js, import.meta.url ALSO equals argv[1] —
// without the entry-name check, importing this module would self-run
// main(["tide","status"]) (facet already strips its own "tide" arg). Only a
// main whose own file is literally tide.mjs (or the `tide` bin) self-executes.
const selfEntry = fileURLToPath(import.meta.url);
const isTideEntry = /[\\/]tide(\.mjs)?$/.test(selfEntry);
const isMain = isTideEntry && process.argv[1] && realOrSelf(path.resolve(process.argv[1])) === realOrSelf(selfEntry);
if (isMain) {
  const code = await main(process.argv.slice(2));
  if (code) process.exit(code);
}

export { TIDE_COMMANDS, main };
