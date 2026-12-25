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
  GoalLoopError,
  applyRoundEvent,
  computeGoalStats,
  createGoalRecord,
  createRound,
  decideNextAction,
  makeDecisionPacket,
  normalizeCandidate,
  openRoundOf,
} from "./goal-loop.js";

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

export async function getGoalView({ store, goalId, now = Date.now }) {
  const goal = await loadGoalOrThrow(store, goalId);
  const rounds = await store.listRounds(goal.goalId);
  const stats = computeGoalStats({ goal, rounds });
  const nextAction = decideNextAction({ goal, rounds, now });
  return { goal, rounds, stats, nextAction };
}

export async function listGoalSummaries({ store, space = null, status = null } = {}) {
  const goals = await store.listGoals({ space, status });
  const summaries = [];
  for (const goal of goals) {
    const rounds = await store.listRounds(goal.goalId);
    const stats = computeGoalStats({ goal, rounds });
    const open = openRoundOf(rounds);
    summaries.push({
      goalId: goal.goalId,
      space: goal.space,
      status: goal.status,
      title: goal.contract?.title ?? null,
      objective: goal.contract?.objective ?? null,
      pauseReason: goal.pauseReason ?? null,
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

export async function declareGoal({ store, contract, now = Date.now }) {
  const ms = msOf(now);
  const goal = createGoalRecord(contract, { now: ms });
  const saved = await store.insertGoal(goal);
  const rounds = [];
  const stats = computeGoalStats({ goal: saved, rounds });
  return { goal: saved, rounds, stats, nextAction: decideNextAction({ goal: saved, rounds, now: ms }) };
}

export async function addGoalCandidates({ store, goalId, candidates, now = Date.now }) {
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
  return getGoalView({ store, goalId: saved.goalId, now: ms });
}

export async function tickGoal({ store, goalId, now = Date.now }) {
  const ms = msOf(now);
  const goal = await loadGoalOrThrow(store, goalId);
  let rounds = await store.listRounds(goal.goalId);
  const decision = decideNextAction({ goal, rounds, now: ms });

  if (decision.action === "idle" || decision.action === "wait_round" || decision.action === "awaiting_candidates") {
    return {
      action: decision.action,
      goal,
      ...(decision.round ? { round: decision.round } : {}),
      stats: decision.stats,
      decision: decision.decision ?? null,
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
    };
  }

  if (decision.action === "start_round") {
    const round = createRound({ goal, candidate: decision.candidate, roundNumber: decision.roundNumber, now: ms });
    try {
      const inserted = await store.insertRound(round);
      const stats = computeGoalStats({ goal, rounds: [...rounds, inserted] });
      return { action: "start_round", goal, round: inserted, score: decision.score, stats, decision: null };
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
        };
      }
      throw err;
    }
  }

  throw new GoalLoopError("GOAL_ACTION_UNKNOWN", `未知 goal next action：${decision.action}`);
}

export async function recordGoalEvent({ store, goalId, event, now = Date.now }) {
  const ms = msOf(now);
  const goal = await loadGoalOrThrow(store, goalId);
  const rounds = await store.listRounds(goal.goalId);
  const open = openRoundOf(rounds);
  if (!open) throw new GoalLoopError("GOAL_NO_OPEN_ROUND", `goal ${goal.goalId} 当前没有进行中的 round`);
  const result = applyRoundEvent({ goal, round: open, rounds, event, now: ms });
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
  };
}

export async function pauseGoal({ store, goalId, note = null, reason = null, now = Date.now }) {
  const ms = msOf(now);
  const goal = await loadGoalOrThrow(store, goalId);
  if (goal.status === "completed") {
    throw new GoalLoopError("GOAL_ALREADY_COMPLETED", `goal ${goal.goalId} 已完成，不能暂停`);
  }
  const rounds = await store.listRounds(goal.goalId);
  const open = openRoundOf(rounds);
  if (open) {
    const result = applyRoundEvent({
      goal,
      round: open,
      rounds,
      event: { type: "pause", reason: reason ?? note ?? "operator_paused", note },
      now: ms,
    });
    const savedRound = await store.saveRound(result.round, { expectedStatus: open.status });
    const savedGoal = await store.saveGoal(result.goal);
    return { action: "pause", goal: savedGoal, round: savedRound, decision: result.decision, stats: result.stats };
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

export async function resumeGoal({ store, goalId, now = Date.now }) {
  const ms = msOf(now);
  const goal = await loadGoalOrThrow(store, goalId);
  if (goal.status !== "paused") {
    throw new GoalLoopError("GOAL_NOT_PAUSED", `goal ${goal.goalId} 状态为 ${goal.status}，只有 paused 才能 resume`);
  }
  const rounds = await store.listRounds(goal.goalId);
  const paused = rounds.find((r) => r.status === "paused");
  if (paused) {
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
  return getGoalView({ store, goalId: savedGoal.goalId, now: ms });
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

export async function deleteGoal({ store, goalId }) {
  const removed = await store.deleteGoal(goalId);
  if (!removed) throw new GoalLoopError("GOAL_NOT_FOUND", `goal 不存在：${goalId}`, { goalId });
  return { goalId, deleted: true };
}