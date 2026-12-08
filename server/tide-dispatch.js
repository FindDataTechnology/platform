// Tide task dispatch (tide-v2-task-lease-acp-workers ②④⑤).
//
// Dispatch unit = task card, never a post/role slot. This module owns:
//   · planOffers: WIP admission (capacity × multiplier) on the task ledger
//   · dispatchTask: claim -> start -> heartbeat -> runner -> settle
//   · slot injection: an optional withSlot(label, fn) so the caller can run
//     inside the worker pool's FIFO/watchdog instead of a second scheduler.
import {
  getWaveLedger,
  listTaskLedger,
  listTaskOffers,
  createTask,
  offerTask,
  claimTask,
  startTask,
  heartbeatTask,
  settleTask,
  reapStaleTasks,
  assignTask,
  recordTaskEvent,
} from "../lib/wave-ledger.js";
import { HEARTBEAT_MS } from "../lib/turn-claim.js";
import { buildTidePrompt, buildTideContinuePrompt, readTideTaskCard } from "./tide-task-card.js";
import { TASK_FIELDS, TASK_ID_FIELD } from "./tide-task-fields.js";
import {
  classifyConvergence,
  probeDeliverable,
  convergenceRoundsFromEnv,
  declarationOf,
  settleReasonLabel,
  DEFAULT_CONVERGENCE_ROUNDS,
  MAX_CONVERGENCE_ROUNDS,
} from "./tide-convergence.js";

const DISPATCH_FORBIDDEN = ["role", "post", "persona", "agentId", "preset"];
const IN_FLIGHT = ["offered", "leased", "running"];

function assertTaskOnly(opts) {
  const hit = DISPATCH_FORBIDDEN.find((k) => k in opts);
  if (hit) throw new Error(`TIDE_DISPATCH_TAKES_TASKS_ONLY: dispatch is by task card, refusing '${hit}'`);
}

/**
 * Admit up to WIP headroom to `offered`, highest priority first. Everything
 * left behind carries an explicit reason (never silently dropped).
 */
export function planOffers({ waveId, capacity = null, wipMultiplier = 2, now = Date.now() } = {}) {
  const wave = getWaveLedger(waveId);
  if (!wave) throw new Error(`TIDE_WAVE_UNKNOWN: ${waveId}`);
  const wipLimit = capacity ? Number(capacity) * Number(wipMultiplier) : Number(wave.wipLimit);
  const tasks = listTaskLedger(waveId);
  const usage = tasks.filter((t) => IN_FLIGHT.includes(t.status)).length;
  const headroom = Math.max(0, wipLimit - usage);
  const candidates = tasks
    .filter((t) => t.status === "queued" || t.status === "ready")
    .sort((a, b) => b.priority - a.priority || a.createdAt - b.createdAt || a.taskId.localeCompare(b.taskId));

  const offered = [];
  const left = [];
  for (const task of candidates) {
    if (offered.length >= headroom) {
      left.push({ taskId: task.taskId, status: task.status, reason: "wip_full", wipLimit, usage });
      continue;
    }
    const r = offerTask(task.taskId, { now });
    if (r.ok) offered.push({ taskId: task.taskId, priority: r.task.priority, assignTo: r.task.assignTo ?? null });
    else left.push({ taskId: task.taskId, status: task.status, reason: r.code });
  }
  return { ok: true, waveId, wipLimit, usage, headroom, offered, left, now };
}

/** Turn one task card into a ledger row (unique per task id, no defaults). */
export function registerTideCard(card, { waveId = null, clusterId = null, priority = 0, now = Date.now() } = {}) {
  const t = readTideTaskCard(card);
  // The card→ledger hand-off reads through the shared field vocabulary, so a
  // renamed field cannot be copied out here under an old spelling.
  return createTask({
    [TASK_ID_FIELD]: t.id,
    [TASK_FIELDS.waveId]: waveId ?? t[TASK_FIELDS.waveId],
    [TASK_FIELDS.clusterId]: clusterId ?? t[TASK_FIELDS.clusterId],
    [TASK_FIELDS.changeId]: t[TASK_FIELDS.changeId],
    [TASK_FIELDS.repo]: t[TASK_FIELDS.repo],
    [TASK_FIELDS.baseSha]: t[TASK_FIELDS.baseSha],
    [TASK_FIELDS.branch]: t[TASK_FIELDS.branch],
    [TASK_FIELDS.fileWhitelist]: t[TASK_FIELDS.fileWhitelist],
    [TASK_FIELDS.acceptance]: t[TASK_FIELDS.acceptance],
    [TASK_FIELDS.deliverable]: t[TASK_FIELDS.deliverable],
    priority,
    card,
    now,
  });
}

function reasonOf(err) {
  if (!err) return "failed";
  if (err.name === "AbortError" || err.code === "ABORT_ERR") return "cancelled";
  if (err.code === "TIDE_SLOT_TIMEOUT") return "interrupted";
  if (String(err.code ?? "").startsWith("INTERRUPTED") || err.interrupted === true) return "interrupted";
  return "failed";
}

/** Round cap: env default, clamped, 0 = the documented rollback switch. */
function normalizeRounds(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_CONVERGENCE_ROUNDS;
  return Math.min(MAX_CONVERGENCE_ROUNDS, Math.floor(n));
}

/** A probe failure is an observation we do not have — never a task failure. */
async function observe(ctx, probe) {
  try {
    const obs = await probe(ctx);
    return obs && typeof obs === "object" ? obs : { observed: null, reason: "probe_returned_nothing" };
  } catch (err) {
    return { observed: null, reason: "probe_error", error: String(err?.message ?? err) };
  }
}

function deliverableEvidence(obs) {
  if (!obs || typeof obs !== "object") return null;
  return {
    observed: typeof obs.observed === "boolean" ? obs.observed : null,
    reason: obs.reason ?? null,
    files: Array.isArray(obs.files) ? obs.files.slice(0, 20) : [],
    commits: obs.commits ?? null,
    anyFiles: Array.isArray(obs.anyFiles) ? obs.anyFiles.slice(0, 20) : [],
    baseReadable: obs.baseReadable ?? null,
  };
}

/**
 * Dispatch one offered task: one claim, one start, heartbeats until the
 * runner settles, then one terminal close. Duplicate dispatch loses at the
 * partial unique index; it never runs the body twice.
 *
 * Convergence (tide-turn-convergence 2.1/2.2): a turn that ends without a
 * deliverable is NOT done. Before settling, the dispatcher classifies each
 * round on (stopReason, worktree observation, task declaration). A
 * `not_converged` round continues the SAME attempt with a continuation prompt
 * (up to `convergenceRounds`, default 3); rounds exhausted still unconverged
 * settles `incomplete`. `probe` is injectable so tests can decide the
 * observation without touching a real worktree.
 */
export async function dispatchTask({
  taskId,
  agent = "tide-worker",
  runner,
  cwd = null,
  workbenchRef = null,
  workbenchHolder = null,
  turnRef = null,
  withSlot = null,
  heartbeatMs = HEARTBEAT_MS,
  convergenceRounds = convergenceRoundsFromEnv(),
  probe = probeDeliverable,
  now = Date.now(),
  ...opts
} = {}) {
  assertTaskOnly(opts);
  if (!taskId) throw new Error("TIDE_DISPATCH_TASK_ID_REQUIRED");
  if (!runner || typeof runner.runTask !== "function") throw new Error("TIDE_DISPATCH_RUNNER_REQUIRED");

  const claimed = claimTask(taskId, { agent, workbenchRef, workbenchHolder, turnRef, now });
  if (!claimed.ok) return { ok: false, stage: "claim", ...claimed };
  const attempt = claimed.claim.attempt;
  const started = startTask(taskId, { agent, now: Date.now() });
  if (!started.ok) {
    // leased -> ready is the only legal recovery edge; failure to start is
    // not a code failure and must not enter the failure denominator.
    settleTask(taskId, { agent, reason: "interrupted", evidenceRef: { stage: "start", status: started.status }, now: Date.now() });
    return { ok: false, stage: "start", ...started, attempt };
  }

  const task = started.task;
  const prompt = buildTidePrompt(task.card);
  const declaration = declarationOf(task);
  const roundsCap = normalizeRounds(convergenceRounds);
  const rounds = [];
  let priorText = null;
  let lastVerdict = null;
  let lastDeliverable = null;
  let result = null;
  let heartbeatTimer = null;
  let heartbeatCount = 0;
  try {
    if (heartbeatMs > 0) {
      heartbeatTimer = setInterval(() => {
        const beat = heartbeatTask(taskId, { agent, claimId: claimed.claim.claimId, now: Date.now() });
        if (beat.ok) heartbeatCount += 1;
      }, heartbeatMs);
      heartbeatTimer.unref?.();
    }
    // 0 rounds = the rollback switch: one run, no convergence judgement.
    const maxRounds = Math.max(1, roundsCap);
    for (let round = 1; round <= maxRounds; round += 1) {
      const roundPrompt = round === 1
        ? prompt
        : buildTideContinuePrompt(task.card, { round, verdict: lastVerdict, priorText });
      const label = `tide:${taskId}:r${round}`;
      const body = () => runner.runTask(task, { attempt, round, cwd, prompt: roundPrompt });
      result = withSlot ? await withSlot(label, body) : await body();

      if (result?.cancelled) {
        const settled = settleTask(taskId, {
          agent,
          reason: "cancelled",
          evidenceRef: { runner: runner.name ?? "acp", attempt, rounds, cancelled: true },
          now: Date.now(),
        });
        return { ok: settled.ok, status: settled.task?.status ?? "ready", attempt, reason: "cancelled", rounds, settled };
      }

      lastDeliverable = roundsCap === 0 ? null : await observe({ cwd, attempt, round, task }, probe);
      lastVerdict = roundsCap === 0
        ? null
        : classifyConvergence({
          stopReason: result?.stopReason ?? null,
          deliverable: lastDeliverable,
          declaration,
        });

      const roundRecord = {
        round,
        verdict: lastVerdict?.verdict ?? null,
        reason: lastVerdict?.reason ?? "convergence_disabled",
        stopReason: lastVerdict?.stopReason ?? result?.stopReason ?? null,
        declaration: declaration.deliverable,
        deliverable: deliverableEvidence(lastDeliverable),
        promptKind: round === 1 ? "task" : "continue",
      };
      rounds.push(roundRecord);
      recordTaskEvent(taskId, "task.convergence", {
        attempt,
        detail: roundRecord,
        now: Date.now(),
      });

      if (!lastVerdict || lastVerdict.verdict !== "not_converged") break;
      priorText = typeof result?.text === "string" ? result.text : null;
    }

    const evidenceBase = {
      runner: runner.name ?? "acp",
      attempt,
      rounds,
      convergence: lastVerdict ? {
        verdict: lastVerdict.verdict,
        reason: lastVerdict.reason,
        stopReason: lastVerdict.stopReason,
        declaration: lastVerdict.declaration,
      } : null,
      deliverable: deliverableEvidence(lastDeliverable),
      stopReason: result?.stopReason ?? null,
      text: typeof result?.text === "string" ? result.text.slice(0, 1000) : null,
      usage: result?.usage ?? null,
      cwd,
    };

    if (lastVerdict?.verdict === "not_converged") {
      // Rounds exhausted without a deliverable: closed, re-runnable, and
      // explicitly NOT a quality failure — that stays the gate's call.
      const label = settleReasonLabel("incomplete");
      const settled = settleTask(taskId, {
        agent,
        reason: "incomplete",
        evidenceRef: { ...evidenceBase, label },
        now: Date.now(),
      });
      return {
        ok: false,
        stage: "convergence",
        reason: "incomplete",
        label,
        status: settled.task?.status ?? "ready",
        attempt,
        result,
        rounds,
        convergence: lastVerdict,
        settled,
        heartbeats: heartbeatCount,
      };
    }

    const settled = settleTask(taskId, {
      agent,
      reason: "ok",
      evidenceRef: evidenceBase,
      now: Date.now(),
    });
    return {
      ok: settled.ok,
      status: settled.task?.status ?? null,
      attempt,
      result,
      settled,
      rounds,
      convergence: lastVerdict,
      heartbeats: heartbeatCount,
    };
  } catch (err) {
    const reason = reasonOf(err);
    const settled = settleTask(taskId, {
      agent,
      reason,
      evidenceRef: { runner: runner.name ?? "acp", attempt, error: String(err?.message ?? err), code: err?.code ?? null, rounds },
      now: Date.now(),
    });
    return { ok: false, stage: "run", attempt, reason, error: String(err?.message ?? err), rounds, settled };
  } finally {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
  }
}

/**
 * Dispatch offered tasks in card order. `limit` bounds this turn (the pool's
 * cap usually supplies it); each task gets its own session/claim/attempt.
 */
export async function dispatchOffered({
  waveId,
  agent = "tide-worker",
  runner,
  limit = 1,
  cwdForTask = null,
  withSlot = null,
  heartbeatMs = HEARTBEAT_MS,
  convergenceRounds = convergenceRoundsFromEnv(),
  probe = probeDeliverable,
} = {}) {
  const offers = listTaskOffers(waveId).slice(0, Math.max(0, limit));
  const results = [];
  for (const task of offers) {
    const cwd = typeof cwdForTask === "function" ? cwdForTask(task) : null;
    results.push(await dispatchTask({
      taskId: task.taskId,
      agent,
      runner,
      cwd,
      workbenchRef: task.repo,
      workbenchHolder: agent,
      withSlot,
      heartbeatMs,
      convergenceRounds,
      probe,
    }));
  }
  return { ok: true, waveId, dispatched: results.length, results };
}

/** Close expired attempts and return them to `ready` (attempt unchanged; next claim +1). */
export function reapWave(waveId, { now = Date.now() } = {}) {
  const reaped = reapStaleTasks({ now });
  return { ...reaped, waveId, tasks: reaped.closed.map((c) => c.taskId) };
}

/** Explicit assignment is the only exception to task-only dispatch. */
export function assignWaveTask(taskId, { agent, reason } = {}) {
  return assignTask(taskId, { agent, reason });
}
