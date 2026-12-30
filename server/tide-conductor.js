// ── Tide conductor (tide-v2 派发通电 + 会话预算) ───────────────────────────
//
// The dispatch layer (server/tide-dispatch.js) turned each task card into a
// claim → start → run → settle cycle, but nothing drove it: dispatchOffered had
// no production caller. This is that driver, plus the one policy the operator
// declared out loud: a ceiling on agent sessions.
//
// Topology is supervisor, not pipeline: one long-lived manager session talks to
// the agent (doubao). The manager is handed a batch of ready tasks and returns
// which to run now (≤ child cap) and why; each chosen task opens exactly one
// sub-session, budgeted. There is no six-post relay — the manager session and
// the per-task sessions are the only runtime turns.
//
// The budget lives in the same fleets.db as the claims, and admitSession checks
// and inserts in one IMMEDIATE transaction, so two conductors cannot both spend
// the last slot.

import {
  listTaskOffers,
  admitSession,
  closeSession,
  sessionBudgetLimits,
} from "../lib/wave-ledger.js";
import { dispatchTask } from "../server/tide-dispatch.js";
import { TASK_FIELDS } from "./tide-task-fields.js";

const MANAGER_PLAN_INSTRUCTION = `You are the tide conductor. Below is a JSON array of READY task cards
(the only tasks you may schedule this round). Choose which to run NOW.

Hard limits for this round: at most {{MAX}} tasks. Prefer the highest-priority
and lowest-risk cards; never pick a card whose file_whitelist overlaps a card
you already picked this round (same-cluster tasks are serial). Not choosing a
card is NOT failure — it stays ready for the next round.

Reply with ONLY a JSON object:
{"chosen": [<taskId>, ...], "reason": "<one sentence>"}`;

function parseConductorPlan(text) {
  if (!text || typeof text !== "string") return null;
  const s = text.indexOf("{");
  const e = text.lastIndexOf("}");
  if (s < 0 || e <= s) return null;
  try {
    const obj = JSON.parse(text.slice(s, e + 1));
    if (!Array.isArray(obj.chosen)) return null;
    return { chosen: obj.chosen.map(String), reason: String(obj.reason ?? "") };
  } catch {
    return null;
  }
}

/**
 * One conductor round: ask the manager which ready tasks to run, then dispatch
 * the chosen ones, each under a budgeted sub-session.
 *
 * managerRunner: a runner talking to the ONE manager session (e.g. an
 *   AcpTaskRunner over a single long-lived session, or any object with
 *   runTask(task,{attempt,prompt}) — the same shape dispatchTask accepts).
 * workerRunner:  the per-task runner used by dispatchTask.
 *
 * A task the manager picks but the budget refuses is reported in budgetRefusals
 * and left ready — never silently dropped.
 */
export async function runConductorRound({
  waveId,
  managerRunner,
  workerRunner,
  managerSessionId = "tide-manager",
  managerPrompt = null,
  limit = null,
  cwd = null,
  withSlot = null,
  heartbeatMs = undefined,
  limits = sessionBudgetLimits(),
  now = Date.now(),
  // Which harness the worker lane runs (drives the per-harness ceiling). Null =
  // read the config's first priority harness, else leave caps off.
  harness = null,
} = {}) {
  if (!managerRunner) throw new Error("TIDE_CONDUCTOR_MANAGER_REQUIRED");
  if (!workerRunner) throw new Error("TIDE_CONDUCTOR_WORKER_REQUIRED");

  const ready = listTaskOffers(waveId);
  const cap = limit ?? limits.maxChildrenPerSession;
  if (ready.length === 0) {
    return { ok: true, waveId, round: "idle", ready: 0, dispatched: 0, results: [] };
  }

  const instruction = (managerPrompt || MANAGER_PLAN_INSTRUCTION).replace("{{MAX}}", String(cap));
  const cards = ready.map((t) => ({
    taskId: t.taskId,
    priority: t.priority,
    changeId: t.changeId,
    repo: t.repo,
    // Prompt-facing key stays `file_whitelist` (the manager instruction quotes
    // it); the value is read through the one task-field vocabulary.
    file_whitelist: t[TASK_FIELDS.fileWhitelist],
    acceptance: t[TASK_FIELDS.acceptance],
  }));
  const planText = await managerRunner.runTask(
    { taskId: managerSessionId },
    { attempt: 1, cwd, prompt: `${instruction}\n\nTASKS:\n${JSON.stringify(cards, null, 2)}` },
  );
  const plan = parseConductorPlan(planText?.text ?? planText);
  if (!plan) {
    // Unparseable plan is a conductor failure, not a code failure of any task.
    return { ok: false, waveId, round: "unparseable-plan", ready: ready.length, raw: String(planText?.text ?? planText).slice(0, 500), results: [] };
  }

  const offered = new Set(ready.map((t) => t.taskId));
  // The budget is the single arbiter of the child cap — do not silently slice
  // here, or a refused task would read as "manager didn't pick it" instead of
  // "budget said no". `limit`, when passed, is an explicit caller-side cap.
  const chosen = plan.chosen.filter((id) => offered.has(id)).slice(0, limit ?? Infinity);
  const unknown = plan.chosen.filter((id) => !offered.has(id));

  // Per-harness + total ceilings from the ACP preference plane (user 2026-12-10:
  // doubao ≤ 7, claude ≤ 5, total ≤ 11). Absent config = Infinity (old behaviour).
  // The lane name doubles as the budget row's `agent` so per-harness counting
  // works: every worker of a doubao lane is counted under "doubao".
  let harnessCaps = { perHarness: Infinity, total: Infinity, perHarnessPerHour: null };
  let lane = null;
  try {
    const { loadHarnessConfig, harnessLimitFor } = await import("../facet/cli/harness-config.mjs");
    const cfg = loadHarnessConfig();
    lane = harness ?? cfg.priority?.[0] ?? null;
    if (lane) {
      const h = harnessLimitFor({ name: lane, config: cfg });
      harnessCaps = { perHarness: h.perHarness, total: h.total, perHarnessPerHour: h.perHarnessPerHour ?? null };
    }
  } catch { /* bundle without config: no caps */ }
  const results = [];
  const budgetRefusals = [];
  for (const taskId of chosen) {
    const sessionId = `${managerSessionId}:task:${taskId}:${now}`;
    const admit = admitSession({
      sessionId, taskId, parentId: managerSessionId, agent: lane ?? "tide-worker", limits, now,
      perHarness: harnessCaps.perHarness, perHourForHarness: harnessCaps.perHarnessPerHour ?? null, total: harnessCaps.total,
    });
    if (!admit.ok) {
      budgetRefusals.push({ taskId, reason: admit.reason, live: admit.live, openedInWindow: admit.openedInWindow });
      continue;
    }
    try {
      results.push(await dispatchTask({
        taskId, agent: "tide-worker", runner: workerRunner, cwd, withSlot, heartbeatMs,
      }));
    } finally {
      closeSession({ sessionId });
    }
  }

  return {
    ok: true,
    waveId,
    round: "dispatched",
    ready: ready.length,
    plannedByManager: plan.chosen.length,
    reason: plan.reason,
    unknown,
    dispatched: results.filter((r) => r.ok).length,
    budgetRefusals,
    results,
  };
}

export { parseConductorPlan };
