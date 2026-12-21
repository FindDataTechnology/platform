// ── tide-slot-runner: event-driven slot runner for the task pool ────────────────
//
// WHAT THIS IS (design.md §D3): a long-running process that owns N slots.
// It reads tasks from the task queue (built by tide-drive from the card pool),
// starts them as agent sessions, and immediately refills freed slots.
// This replaces the old "drive every 15s scans changes → starts lanes" model.
//
// USAGE
//   node scripts/tide-slot-runner.mjs --db /path/to/tide.db --slots 3 \
//        [--harness doubao] [--fleet tide-slot-runner] [--repo /path/to/repo]
//   TIDE_TASK_BATCH_RULES='{"implement":{"maxCards":2}}' node ...
//
// Exit: 0 = graceful shutdown (SIGTERM); 1 = fatal error; runs until killed.

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isPgBackend } from "../lib/tide-sync-db.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  getBatchRules,
  projectCardPool,
  buildTasksFromPool,
  TaskQueue,
  SlotRunner,
} from "../lib/task-pool.mjs";

import {
  configureWaveLedgerDb,
  listWaves,
  getWaveLedger,
  listTaskLedger,
  listTaskEvents,
  getTask,
  offerTask,
  admitSession,
  closeSession,
  recordTaskEvent,
  settleTask,
} from "../lib/wave-ledger.js";

import { buildTideTaskCard } from "../server/tide-task-card.js";
import { registerTideCard } from "../server/tide-dispatch.js";
import { facetChatArgs, latestGateEvent } from "./tide.mjs";
import { primaryHarness, DEFAULT_LADDER } from "../lib/harness-ladder.js";

// multi-harness（2026-12-19）：缺省 harness 从配置 priority 派生（阶梯主力），不写死 doubao。
function defaultHarness() {
  try {
    const cfgPath = process.env.FACET_HARNESS_CONFIG || path.join(process.env.FACET_HOME || homedir(), ".facet", "harness.json");
    const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
    if (Array.isArray(cfg?.priority) && cfg.priority.length) return primaryHarness({ priority: cfg.priority }) || "doubao";
  } catch { /* no config → default ladder */ }
  return primaryHarness(DEFAULT_LADDER) || "doubao";
}
import { makeNeedsSatisfied } from "./tide-run-backlog.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const argv = process.argv.slice(2);
const val = (n, d = null) => {
  const i = argv.indexOf(`--${n}`);
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--")) return argv[i + 1];
  const kv = argv.find((a) => a.startsWith(`--${n}=`));
  return kv ? kv.slice(n.length + 3) : d;
};

const dbPath = val("db", process.env.TIDE_DB || path.join(homedir(), ".facet", "tide.db"));
const slots = Math.max(1, Number(val("slots", process.env.TIDE_SESSION_MAX_LIVE || "10")));
const harnessName = val("harness", null) ?? defaultHarness();
const fleetName = val("fleet", "tide-slot-runner");
const repoRoot = val("repo", REPO_ROOT);
const shadowMode = val("shadow", process.env.TIDE_TASK_POOL || "off"); // off|shadow|on


// ── LEDGER READERS (injected into pure pool functions) ──────────────────────────

const needsSatisfied = makeNeedsSatisfied({ getTask, listTaskEvents, latestGateEvent });

async function getCardPool() {
  // Read the newest open wave (or the only wave if shadow mode)
  const waves = listWaves({});
  let targetWaveId = null;
  for (const wid of waves) {
    const w = getWaveLedger(wid);
    if (w && w.status === "open") {
      targetWaveId = wid;
      break;
    }
  }
  if (!targetWaveId && waves.length > 0) targetWaveId = waves[0];
  if (!targetWaveId) return { wave: null, tasks: [] };

  const wave = getWaveLedger(targetWaveId);
  const tasks = listTaskLedger(targetWaveId);
  return { wave, tasks };
}

// ── BUILD TASK POOL FROM LEDGER ─────────────────────────────────────────────────

// In-flight cards are already executing (this runner or another): re-projecting
// them on the 30s refresh re-enqueues a running card and it is dispatched twice.
const IN_FLIGHT_STATES = new Set(["offered", "leased", "running"]);

export function buildPoolFromTasks(tasks) {
  // Build needsStatus from done cards so needs-gated cards with satisfied needs can enter the pool.
  const needsStatus = {};
  for (const t of tasks) {
    if (t.status === "done") needsStatus[t.taskId] = "done";
  }
  const cardPool = projectCardPool(
    tasks.filter((t) => !IN_FLIGHT_STATES.has(t.status)),
    { needsStatus },
  );
  const builtTasks = buildTasksFromPool(cardPool, { batchRules: getBatchRules() });
  return { cardPool, builtTasks };
}

// ── REFRESH MERGE ───────────────────────────────────────────────────────────────
// The 30s refresh only ADDS tasks the runner has not seen; the runner's queue
// stays authoritative so runtime controls (pause/pin/promote) survive a refresh
// and a running task is never re-enqueued by a stale ledger copy.
export async function mergeFreshTasks({ runner, tasks }) {
  const known = new Set(runner.queue.all().map((t) => t.taskId));
  for (const slot of runner.slots.values()) known.add(slot.task.taskId);
  for (const task of tasks) {
    if (known.has(task.taskId)) continue;
    known.add(task.taskId);
    await runner.onTaskEnqueued(task);
  }
}

async function buildPool() {
  const { wave, tasks } = await getCardPool();
  if (!wave) return { wave: null, cardPool: [], queue: null, runner: null };

  // Project card pool: only dispatchable (queued/ready, not blocked, needs satisfied).
  const { cardPool, builtTasks } = buildPoolFromTasks(tasks);

  // Create queue
  const queue = new TaskQueue(builtTasks, {
    pausedChanges: new Set(), // Could be loaded from a "paused_changes" table in future
    pinnedTasks: new Map(),
  });

  // Create runner (ref breaks the callback↔runner cycle: the start callback needs
  // the runner to hand the child's exit back to it)
  const runnerRef = { current: null };
  const runner = new SlotRunner({
    slots,
    queue,
    onTaskStart: async (task, slotId) => await startTask(task, slotId, wave, runnerRef.current),
    onTaskEnd: async (task, { success, reason }) => await endTask(task, { success, reason }, wave),
  });
  runnerRef.current = runner;

  return { wave, cardPool, queue, runner };
}

// ── CHILD LIFECYCLE → RUNNER EVENTS ─────────────────────────────────────────────
// The spawned facet process IS the task's lifetime: exit frees the slot and the
// runner takes the next task in the same tick; a spawn failure recycles the task.
// One settle per child — a failed spawn emits 'error' and may also emit a late
// 'exit'; the first event wins, so the slot is never released twice.

export function watchTaskChild(child, { slotId, runner, log = console.log }) {
  const note = (r) => { try { notePoolIdle(runner, r, { slotId, log }); } catch { /* notice must never break refill */ } };
  let settled = false;
  child.once("error", (err) => {
    if (settled) return;
    settled = true;
    Promise.resolve(runner.onTaskStartFailed(slotId, { reason: String(err?.message ?? err) }))
      .then(note)
      .catch((e) => console.error(`tide-slot-runner: slot ${slotId} refill after spawn failure: ${e.message}`));
  });
  child.once("exit", (code, signal) => {
    if (settled) return;
    settled = true;
    const info = code === 0 ? { success: true } : { success: false, reason: `exit ${code}${signal ? ` (${signal})` : ""}` };
    Promise.resolve(runner.onTaskComplete(slotId, info))
      .then(note)
      .catch((e) => console.error(`tide-slot-runner: slot ${slotId} refill after exit: ${e.message}`));
  });
  return child;
}

// ── POOL-EMPTY NOTICE (spec: 池空不许静默) ──────────────────────────────────────
// SlotRunner keeps pool_empty only in its in-memory events[] — silent in the
// long-running process. Surface it once per idle streak from the real refill
// result (no polling); the next successful start re-arms it.
const poolEmptyNoticed = new WeakSet();
export function notePoolIdle(runner, result, { slotId = null, log = console.log } = {}) {
  const key = runner !== null && typeof runner === "object" ? runner : null;
  if (result?.started) {
    if (key) poolEmptyNoticed.delete(key);
    return false;
  }
  if (!result?.ok || result.reason !== "no_startable_task") return false;
  if (key && poolEmptyNoticed.has(key)) return false;
  if (key) poolEmptyNoticed.add(key);
  log(`tide-slot-runner: pool empty — no startable task, slot ${slotId ?? "?"} idle (slots stay free until the queue refills)`);
  return true;
}

/** Deterministic session id: startTask admits it, endTask closes it. */
export function slotSessionId(waveId, taskId) {
  return `${waveId}:slot:${taskId}`;
}

/** settleTask accepts terminal reasons only; a turn end is "ok" (→ready), a
 * died session is "incomplete" (→ready, re-runnable) — never "done": only a
 * gate pass produces done. */
export function settleReasonFor(success) {
  return success ? "ok" : "incomplete";
}

// ── TASK EXECUTION ──────────────────────────────────────────────────────────────

async function startTask(task, slotId, wave, runner) {
  // Pick the first card in the batch as the "lead" for dispatch context
  const leadCard = task.cards[0];
  if (!leadCard) throw new Error(`Task ${task.taskId} has no cards`);

  const taskId = leadCard.taskId; // Use the card's taskId for dispatch (cards keep their own IDs)
  const changeId = leadCard.changeId;
  const role = leadCard.card?.source?.tide?.role ?? "tide-implementer";

  // Register the task in the ledger if not already present
  const existing = getTask(taskId);
  if (!existing) {
    // Build a card for this task (could be a batch — we dispatch one card per task batch)
    // For now, dispatch the lead card; the batch concept is internal to the pool
    const card = buildTideTaskCard({
      taskId,
      title: changeId,
      prompt: leadCard.card?.input?.prompt ?? "",
      waveId: wave.waveId,
      changeId,
      repo: repoRoot,
      baseSha: leadCard.card?.source?.tide?.baseSha ?? "",
      branch: leadCard.card?.source?.tide?.branch ?? "",
      fileWhitelist: leadCard.card?.source?.tide?.files ?? ["./"],
      acceptance: leadCard.card?.acceptance ?? [],
      deliverable: leadCard.card?.source?.tide?.deliverable ?? "required",
      deadlineSeconds: 1800,
      taskClass: { codeable: [taskId] },
      runCwd: repoRoot,
    });
    // Carry batch metadata
    card.source.tide.batch = {
      taskId: task.taskId,
      cardIds: task.cardIds,
      roleFamily: task.roleFamily,
    };
    registerTideCard(card);
    offerTask(taskId, { needsSatisfied });
  }

  // Admit session (respects the ledger budget). closeSession keys on sessionId,
  // so the session must be admitted under the deterministic id endTask reuses.
  const sessionId = slotSessionId(wave.waveId, taskId);
  // facet-slot-classes 2.1: steward 卡是合并回合，走 merge 类透支额度——
  // 它的杠杆是「一张卡清掉整条 change」，不该排在普通实现卡后面饿死。
  const slotClass = role === "tide-steward" ? "merge" : "normal";
  const admitted = admitSession({ sessionId, taskId, agent: harnessName, slotClass });
  if (!admitted.ok) {
    throw new Error(`Session admit refused: ${admitted.reason}`);
  }

  // Dispatch the task (launches facet chat)
  // Build facet args for this task's role
  const cardForDispatch = getTask(taskId);
  const facetArgs = facetChatArgs({
    taskId,
    waveId: wave.waveId,
    harness: harnessName,
    dbPath,
    repoRoot,
    cwd: repoRoot,
    role: role.replace("tide-", ""), // e.g., "implementer", "reviewer"
    pack: cardForDispatch?.source?.tide?.pack,
    agent: cardForDispatch?.source?.tide?.agent,
    model: cardForDispatch?.source?.tide?.model,
  });

  // Spawn the agent as a detached process
  const logPath = `/tmp/slot-${slotId}-${taskId.replace(/[^a-z0-9]/g, "-")}.log`;
  const facetBin = process.env.FACET_BIN || "facet";
  const child = spawn(facetBin, facetArgs, {
    cwd: repoRoot,
    detached: true,
    stdio: ["ignore", logPath, logPath],
    env: {
      ...process.env,
      TIDE_SESSION_MAX_LIVE: String(slots),
      TIDE_SESSION_MAX_PER_HOUR: process.env.TIDE_SESSION_MAX_PER_HOUR || "40",
    },
  });
  child.unref();

  // The child's exit IS the task end: free the slot and take the next task same tick.
  watchTaskChild(child, { slotId, runner });

  // Record the claim
  recordTaskEvent(taskId, "task.started", { detail: { slotId, pid: child.pid, log: logPath, sessionId } });

  return { pid: child.pid, log: logPath };
}

export async function endTask(task, { success, reason }, wave) {
  const leadCard = task.cards[0];
  if (!leadCard) return;

  const taskId = leadCard.taskId;

  // Close the session admitted by startTask (idempotent; a missing row is fine).
  try {
    closeSession({ sessionId: slotSessionId(wave.waveId, taskId) });
  } catch (e) {
    console.error(`tide-slot-runner: closeSession failed for ${taskId}: ${e.message}`);
  }

  // Close the attempt. Without an active claim this is a ledger-side no-op
  // (claim_not_active) — which is the honest state here: the turn ended, the
  // gate (not this runner) decides done.
  try {
    settleTask(taskId, { reason: settleReasonFor(success) });
  } catch (e) {
    console.error(`tide-slot-runner: settleTask failed for ${taskId}: ${e.message}`);
  }

  // Record event
  recordTaskEvent(taskId, "task.slot_runner_ended", {
    detail: { success, reason: reason ?? "ok", taskBatchId: task.taskId },
  });
}

// ── MAIN LOOP ───────────────────────────────────────────────────────────────────

async function main() {
  if (!isPgBackend() && !existsSync(dbPath)) {
    console.error(`tide-slot-runner: ledger not found at ${dbPath}`);
    return 1;
  }

  configureWaveLedgerDb(dbPath);

  console.log(`tide-slot-runner: starting with ${slots} slots, harness=${harnessName}, fleet=${fleetName}, shadow=${shadowMode}`);

  // Build initial pool
  let { wave, queue, runner } = await buildPool();
  if (!wave) {
    console.log("tide-slot-runner: no open wave, waiting for work...");
  } else {
    console.log(`tide-slot-runner: wave ${wave.waveId} (capacity=${wave.capacity}, wipLimit=${wave.wipLimit})`);
    // Fill all free slots initially. A budget refusal must not kill the runner:
    // fetchSlot already requeued the task, the next refresh retries it.
    try {
      const fills = await runner.fillAllFree();
      for (const [i, r] of (fills ?? []).entries()) notePoolIdle(runner, r, { slotId: i + 1 });
    } catch (e) {
      console.error(`tide-slot-runner: initial fill: ${e.message}`);
    }
    console.log(`tide-slot-runner: initial fill — busy=${runner.busyCount}, free=${runner.freeCount}`);
  }

  // Periodic pool refresh (every 30s) to pick up new cards
  const refreshInterval = setInterval(async () => {
    try {
      const fresh = await buildPool();
      if (fresh.wave && fresh.wave.waveId !== wave?.waveId) {
        console.log(`tide-slot-runner: wave changed to ${fresh.wave.waveId}`);
        wave = fresh.wave;
        queue = fresh.queue;
        runner = fresh.runner;
        await runner.fillAllFree();
      } else if (fresh.queue) {
        // Merge into the runner's live queue — never swap it out: the swap
        // dropped pause/pin state and desynced the status line's queue.
        await mergeFreshTasks({ runner, tasks: fresh.queue.all() });
      }
    } catch (e) {
      console.error(`tide-slot-runner: pool refresh failed: ${e.message}`);
    }
  }, 30_000);

  // Status reporting (every 60s)
  const statusInterval = setInterval(() => {
    if (wave) {
      const statuses = runner.getAllSlotsStatus();
      const running = statuses.filter((s) => s.status === "running" || s.status === "starting");
      console.log(`tide-slot-runner: wave=${wave.waveId} slots=${slots} busy=${running.length} free=${runner.freeCount} queue=${queue.all().length}`);
    }
  }, 60_000);

  // Graceful shutdown
  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`tide-slot-runner: ${signal} received, draining...`);
    clearInterval(refreshInterval);
    clearInterval(statusInterval);

    // Wait for running tasks to complete (max 5 min)
    const startWait = Date.now();
    while (runner.busyCount > 0 && Date.now() - startWait < 300_000) {
      await new Promise((r) => setTimeout(r, 5_000));
    }

    console.log(`tide-slot-runner: shutdown complete (busy=${runner.busyCount})`);
    process.exit(0);
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  // Keep running
  await new Promise(() => {}); // Never resolves; shutdown via signal
}

// Import-safe: only start the long-running loop when executed as a script
// (the test imports buildPoolFromTasks from this module).
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    // main() signals a fatal setup failure with a return code — propagate it,
    // or a missing ledger exits 0 (silent failure).
    (rc) => { if (rc) process.exitCode = rc; },
    (e) => {
      console.error("tide-slot-runner: fatal error:", e);
      process.exit(1);
    },
  );
}
