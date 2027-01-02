// ── Goal Loop controller (goal-loop/1) ──────────────────────────────────────
//
// Durable orchestration around the pure state machine in lib/goal-loop.js:
// load one goal + its rounds, decide the deterministic next action, persist
// round creation / goal transitions / round events through the PG store.
//
// The controller does not execute LLM work itself: Tide (or any future pack)
// is the executor that reports local_green / ci_red / ci_green events. This is
// what keeps the loop Facet-generic and makes every transition auditable.

import {
  GOAL_LOOP_DECISION_SCHEMA,
  GoalLoopError,
  openRoundsOf,
  applyRoundEvent,
  computeGoalStats,
  createGoalRecord,
  createRound,
  decideNextAction,
  makeDecisionPacket,
  normalizeCandidate,
  openRoundOf,
} from "./goal-loop.js";
import { loadArtifactGate, summarizeArtifactGate } from "./goal-loop-artifacts.js";

function nonEmptyString(v) {
  return typeof v === "string" && v.trim().length > 0;
}

function msOf(now) {
  return typeof now === "function" ? now() : Number(now);
}

async function loadGoalOrThrow(store, goalId) {
  const id = nonEmptyString(goalId) ? goalId.trim() : "";
  if (!id) throw new GoalLoopError("GOAL_ID_REQUIRED", "goalId 必填");
  const goal = await store.getGoal(id);
  if (!goal) throw new GoalLoopError("GOAL_NOT_FOUND", `goal 不存在：${id}`, { goalId: id });
  return goal;
}

async function loadGateForGoal({ goal, artifactStore = null, artifactTenant = "default", baseDir = null, probe = null, now = Date.now }) {
  if (!Array.isArray(goal?.contract?.artifacts) || goal.contract.artifacts.length === 0) return null;
  return loadArtifactGate({
    goal,
    artifactStore,
    tenantId: artifactTenant,
    baseDir,
    ...(probe ? { probe } : {}),
    now,
  });
}

export async function getGoalView({
  store,
  goalId,
  now = Date.now,
  artifactStore = null,
  artifactTenant = "default",
  baseDir = null,
  probe = null,
}) {
  const goal = await loadGoalOrThrow(store, goalId);
  const rounds = await store.listRounds(goal.goalId);
  const stats = computeGoalStats({ goal, rounds });
  const artifactGate = await loadGateForGoal({ goal, artifactStore, artifactTenant, baseDir, probe, now });
  const nextAction = decideNextAction({ goal, rounds, now, artifactGate });
  return { goal, rounds, stats, nextAction, ...(artifactGate ? { artifactGate } : {}) };
}

export async function listGoalSummaries({
  store,
  space = null,
  status = null,
  artifactStore = null,
  artifactTenant = "default",
  baseDir = null,
  includeArchived = false,
} = {}) {
  // Archived goals are retired evidence, not live work: hide them from the
  // default listing so the ledger reads as "what is still being pursued".
  const goals = await store.listGoals({ space, status, includeArchived });
  const summaries = [];
  for (const goal of goals) {
    const rounds = await store.listRounds(goal.goalId);
    const stats = computeGoalStats({ goal, rounds });
    const open = openRoundOf(rounds);
    const declaredArtifacts = Array.isArray(goal.contract?.artifacts) ? goal.contract.artifacts.length : 0;
    let artifactGate = null;
    if (artifactStore && declaredArtifacts > 0) {
      const gate = await loadArtifactGate({ goal, artifactStore, tenantId: artifactTenant, baseDir });
      artifactGate = summarizeArtifactGate(gate);
    }
    summaries.push({
      goalId: goal.goalId,
      space: goal.space,
      status: goal.status,
      title: goal.contract?.title ?? null,
      objective: goal.contract?.objective ?? null,
      pauseReason: goal.pauseReason ?? null,
      declaredArtifacts,
      ...(artifactGate ? { artifactGate } : {}),
      updatedAt: goal.updatedAt,
      completedAt: goal.completedAt ?? null,
      stats,
      openRound: open
        ? {
            roundId: open.roundId,
            roundNumber: open.roundNumber,
            candidateId: open.candidateId,
            status: open.status,
            execution: open.execution ?? {},
          }
        : null,
    });
  }
  return summaries;
}

export async function declareGoal({
  store,
  contract,
  now = Date.now,
  artifactStore = null,
  artifactTenant = "default",
  baseDir = null,
  probe = null,
}) {
  const ms = msOf(now);
  const goal = createGoalRecord(contract, { now: ms });
  const saved = await store.insertGoal(goal);
  return getGoalView({ store, goalId: saved.goalId, now: ms, artifactStore, artifactTenant, baseDir, probe });
}

export async function addGoalCandidates({
  store,
  goalId,
  candidates,
  now = Date.now,
  artifactStore = null,
  artifactTenant = "default",
  baseDir = null,
  probe = null,
}) {
  const ms = msOf(now);
  const goal = await loadGoalOrThrow(store, goalId);
  const rawList = Array.isArray(candidates) ? candidates : [candidates];
  if (rawList.length === 0) throw new GoalLoopError("GOAL_CANDIDATE_REQUIRED", "至少提供一个 candidate");
  const existingIds = new Set((goal.contract?.candidates ?? []).map((c) => c.id));
  const normalized = rawList.map((raw, i) => normalizeCandidate(raw, { index: i }));
  const seen = new Set();
  for (const c of normalized) {
    if (existingIds.has(c.id) || seen.has(c.id)) {
      throw new GoalLoopError("GOAL_CANDIDATE_DUPLICATE", `candidate id 已存在或重复：${c.id}`, { candidateId: c.id });
    }
    seen.add(c.id);
  }
  const nextContract = {
    ...goal.contract,
    candidates: [...(goal.contract?.candidates ?? []), ...normalized],
  };
  const reopened = goal.status === "completed";
  const nextGoal = {
    ...goal,
    contract: nextContract,
    status: reopened ? "active" : goal.status,
    pauseReason: reopened ? null : goal.pauseReason ?? null,
    decision: reopened ? null : goal.decision ?? null,
    completedAt: reopened ? null : goal.completedAt ?? null,
    updatedAt: ms,
  };
  const saved = await store.saveGoal(nextGoal);
  return getGoalView({ store, goalId: saved.goalId, now: ms, artifactStore, artifactTenant, baseDir, probe });
}

export async function tickGoal({
  store,
  goalId,
  now = Date.now,
  artifactStore = null,
  artifactTenant = "default",
  baseDir = null,
  probe = null,
}) {
  const ms = msOf(now);
  const goal = await loadGoalOrThrow(store, goalId);
  let rounds = await store.listRounds(goal.goalId);
  const artifactGate = await loadGateForGoal({ goal, artifactStore, artifactTenant, baseDir, probe, now: ms });
  const decision = decideNextAction({ goal, rounds, now: ms, artifactGate });
  const gateField = artifactGate ? { artifactGate } : {};

  if (
    decision.action === "idle" ||
    decision.action === "wait_round" ||
    decision.action === "awaiting_candidates" ||
    decision.action === "wait_artifacts" ||
    decision.action === "artifact_gaps"
  ) {
    return {
      action: decision.action,
      goal,
      ...(decision.round ? { round: decision.round } : {}),
      ...(decision.gaps ? { gaps: decision.gaps } : {}),
      stats: decision.stats,
      decision: decision.decision ?? null,
      ...(decision.reason ? { reason: decision.reason } : {}),
      ...(Array.isArray(decision.scopeBlocked) && decision.scopeBlocked.length > 0 ? { scopeBlocked: decision.scopeBlocked } : {}),
      ...gateField,
    };
  }

  if (decision.action === "pause" || decision.action === "complete") {
    const paused = decision.action === "pause";
    const nextGoal = {
      ...goal,
      status: paused ? "paused" : "completed",
      pauseReason: decision.reason,
      decision: decision.decision,
      completedAt: paused ? goal.completedAt ?? null : ms,
      updatedAt: ms,
    };
    const saved = await store.saveGoal(nextGoal);
    return {
      action: decision.action,
      goal: saved,
      stats: decision.stats,
      decision: decision.decision,
      ...gateField,
    };
  }

  if (decision.action === "start_round") {
    const round = createRound({ goal, candidate: decision.candidate, roundNumber: decision.roundNumber, now: ms });
    try {
      const inserted = await store.insertRound(round);
      const stats = computeGoalStats({ goal, rounds: [...rounds, inserted] });
      return { action: "start_round", goal, round: inserted, score: decision.score, stats, decision: null, ...(Array.isArray(decision.scopeBlocked) && decision.scopeBlocked.length > 0 ? { scopeBlocked: decision.scopeBlocked } : {}), ...gateField };
    } catch (err) {
      if (err?.code === "GOAL_ROUND_OPEN_CONFLICT") {
        rounds = await store.listRounds(goal.goalId);
        const open = openRoundOf(rounds);
        return {
          action: "wait_round",
          goal,
          ...(open ? { round: open } : {}),
          stats: computeGoalStats({ goal, rounds }),
          decision: null,
          ...gateField,
        };
      }
      throw err;
    }
  }

  throw new GoalLoopError("GOAL_ACTION_UNKNOWN", `未知 goal next action：${decision.action}`);
}

export async function recordGoalEvent({
  store,
  goalId,
  event,
  roundId = null,
  now = Date.now,
  artifactStore = null,
  artifactTenant = "default",
  baseDir = null,
  probe = null,
}) {
  const ms = msOf(now);
  const goal = await loadGoalOrThrow(store, goalId);
  const rounds = await store.listRounds(goal.goalId);
  // Parallel goals have several open rounds; an event must land on the round the
  // caller is driving, not blindly on the oldest one.
  const open = roundId
    ? rounds.find((r) => r.roundId === roundId) ?? null
    : openRoundOf(rounds);
  if (!open) {
    throw new GoalLoopError(
      roundId ? "GOAL_ROUND_NOT_FOUND" : "GOAL_NO_OPEN_ROUND",
      roundId ? `goal ${goal.goalId} 没有 round ${roundId}` : `goal ${goal.goalId} 当前没有进行中的 round`,
    );
  }
  const artifactGate = await loadGateForGoal({ goal, artifactStore, artifactTenant, baseDir, probe, now: ms });
  const result = applyRoundEvent({ goal, round: open, rounds, event, now: ms, artifactGate });
  const savedRound = await store.saveRound(result.round, { expectedStatus: open.status });
  const savedGoal = await store.saveGoal(result.goal);
  const updatedRounds = rounds.map((r) => (r.roundId === savedRound.roundId ? savedRound : r));
  const stats = computeGoalStats({ goal: savedGoal, rounds: updatedRounds });
  return {
    action: "event",
    eventType: event?.type ?? null,
    goal: savedGoal,
    round: savedRound,
    decision: result.decision,
    stats,
    ...(artifactGate ? { artifactGate } : {}),
  };
}

export async function pauseGoal({ store, goalId, note = null, reason = null, now = Date.now }) {
  const ms = msOf(now);
  const goal = await loadGoalOrThrow(store, goalId);
  if (goal.status === "completed") {
    throw new GoalLoopError("GOAL_ALREADY_COMPLETED", `goal ${goal.goalId} 已完成，不能暂停`);
  }
  const rounds = await store.listRounds(goal.goalId);
  // A parallel goal can have several rounds in flight; pausing must stop all of
  // them, not just the oldest, or the others keep consuming machine time.
  const openList = openRoundsOf(rounds);
  if (openList.length > 0) {
    let currentGoal = goal;
    let currentRounds = rounds;
    let savedRound = null;
    let decision = null;
    let stats = null;
    for (const open of openList) {
      const result = applyRoundEvent({
        goal: currentGoal,
        round: open,
        rounds: currentRounds,
        event: { type: "pause", reason: reason ?? note ?? "operator_paused", note },
        now: ms,
      });
      savedRound = await store.saveRound(result.round, { expectedStatus: open.status });
      currentGoal = await store.saveGoal(result.goal);
      currentRounds = currentRounds.map((r) => (r.roundId === savedRound.roundId ? savedRound : r));
      decision = result.decision;
      stats = result.stats;
    }
    return { action: "pause", goal: currentGoal, round: savedRound, pausedRounds: openList.length, decision, stats };
  }
  const stats = computeGoalStats({ goal, rounds });
  const decision = makeDecisionPacket({ goal, reason: "operator_paused", stats, now: ms, note });
  const savedGoal = await store.saveGoal({
    ...goal,
    status: "paused",
    pauseReason: "operator_paused",
    decision,
    updatedAt: ms,
  });
  return { action: "pause", goal: savedGoal, decision, stats };
}

export async function resumeGoal({
  store,
  goalId,
  now = Date.now,
  artifactStore = null,
  artifactTenant = "default",
  baseDir = null,
  probe = null,
}) {
  const ms = msOf(now);
  const goal = await loadGoalOrThrow(store, goalId);
  if (goal.status !== "paused") {
    throw new GoalLoopError("GOAL_NOT_PAUSED", `goal ${goal.goalId} 状态为 ${goal.status}，只有 paused 才能 resume`);
  }
  const rounds = await store.listRounds(goal.goalId);
  // Resume cancels every paused round (a parallel goal may have parked several).
  const pausedRounds = rounds.filter((r) => r.status === "paused");
  for (const paused of pausedRounds) {
    if (paused.pauseReason === "deployment_failed") {
      // A failed staging/canary deploy is a delivery problem, not a code
      // problem: resume re-opens the same round in deploy_pending so the next
      // drive retries only deployment. The local/CI work is not redone.
      const execution = { ...(paused.execution ?? {}) };
      delete execution.deploymentVerify;
      const retried = {
        ...paused,
        status: "deploy_pending",
        pauseReason: null,
        finishedAt: null,
        updatedAt: ms,
        execution,
        events: [
          ...(paused.events ?? []),
          {
            seq: (paused.events?.length ?? 0) + 1,
            type: "deployment_retry",
            from: "paused",
            to: "deploy_pending",
            at: new Date(ms).toISOString(),
          },
        ],
      };
      await store.saveRound(retried, { expectedStatus: "paused" });
      continue;
    }
    const cancelled = {
      ...paused,
      status: "cancelled",
      pauseReason: "resumed",
      finishedAt: ms,
      updatedAt: ms,
      events: [
        ...(paused.events ?? []),
        {
          seq: (paused.events?.length ?? 0) + 1,
          type: "cancelled_on_resume",
          from: "paused",
          to: "cancelled",
          at: new Date(ms).toISOString(),
        },
      ],
    };
    await store.saveRound(cancelled, { expectedStatus: "paused" });
  }
  const savedGoal = await store.saveGoal({
    ...goal,
    status: "active",
    pauseReason: null,
    decision: null,
    completedAt: null,
    updatedAt: ms,
  });
  return getGoalView({ store, goalId: savedGoal.goalId, now: ms, artifactStore, artifactTenant, baseDir, probe });
}

export async function patchRoundExecution({ store, goalId, roundId = null, execution = {}, now = Date.now }) {
  const ms = msOf(now);
  const goal = await loadGoalOrThrow(store, goalId);
  const rounds = await store.listRounds(goal.goalId);
  const target = roundId
    ? rounds.find((r) => r.roundId === roundId)
    : openRoundOf(rounds) ?? rounds[rounds.length - 1];
  if (!target) {
    throw new GoalLoopError("GOAL_ROUND_NOT_FOUND", `goal ${goal.goalId} 没有可更新的 round`, { goalId: goal.goalId, roundId });
  }
  const nextRound = {
    ...target,
    execution: {
      ...(target.execution ?? {}),
      ...(execution && typeof execution === "object" && !Array.isArray(execution) ? execution : {}),
    },
    updatedAt: ms,
  };
  const saved = await store.saveRound(nextRound, { expectedStatus: target.status });
  return { round: saved };
}

/**
 * Retire a goal without destroying its evidence. Obsolete goals (the machine
 * they pinned is gone, an operator dead end, a smoke goal) otherwise sit in the
 * ledger as `paused` forever and keep getting scanned by `goal continue --all`.
 * Archive keeps every round and event readable but takes the goal out of the
 * live ledger; it is idempotent and refuses an `active` goal (pause it first so
 * its open rounds are parked deliberately).
 */
export async function archiveGoal({ store, goalId, note = null, reason = "archived", now = Date.now }) {
  const ms = msOf(now);
  const goal = await loadGoalOrThrow(store, goalId);
  if (goal.status === "archived") {
    return { action: "archive", goal, alreadyArchived: true, archivedAt: goal.completedAt ?? null };
  }
  if (goal.status === "active") {
    throw new GoalLoopError("GOAL_ARCHIVE_ACTIVE", `goal ${goal.goalId} 仍为 active，请先 pause 再 archive`, { goalId: goal.goalId });
  }
  const rounds = await store.listRounds(goal.goalId);
  const stats = computeGoalStats({ goal, rounds });
  const saved = await store.saveGoal({
    ...goal,
    status: "archived",
    decision: {
      schema: GOAL_LOOP_DECISION_SCHEMA,
      goalId: goal.goalId,
      action: "archived",
      reason: note ? `${reason}: ${note}` : reason,
      fromStatus: goal.status,
      fromPauseReason: goal.pauseReason ?? null,
      stats,
      at: new Date(ms).toISOString(),
    },
    completedAt: goal.completedAt ?? ms,
    updatedAt: ms,
  });
  return { action: "archive", goal: saved, alreadyArchived: false, archivedAt: saved.completedAt };
}

export async function deleteGoal({ store, goalId }) {
  const removed = await store.deleteGoal(goalId);
  if (!removed) throw new GoalLoopError("GOAL_NOT_FOUND", `goal 不存在：${goalId}`, { goalId });
  return { goalId, deleted: true };
}