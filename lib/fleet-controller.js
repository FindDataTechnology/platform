// ── FACET Fleet controller loop (facet-fleet-controller/1) ───────────────────
//
// Reusable resident loop behind `facet fleet up` — and the kernel entry point
// cloud surfaces (万星) can call instead of writing a second Goal/Work
// scheduler: poll active goals from the Goal Loop store, run one drive pass
// per goal, isolate per-goal failures, then wait for the next poll.
//
// The loop owns no state machine semantics: all round transitions, work
// ledger leases and verification gates stay in driveGoal / the Goal Loop
// kernel. This module only decides *when* to call driveGoal for which active
// goal, and produces bounded JSON progress lines for operators.
//
// High availability (us-wxr-controller-ha): when `leadership` is supplied
// (see lib/fleet-leader-election.js — PG advisory-lock leader election), the
// loop is the *leader loop* only. Standby replicas poll for leadership and
// emit `fleet_controller_standby` lines without ever listing or driving goals;
// the leader re-checks `isLeader()` before every goal so a deposed replica
// cannot start a new round (in-flight work stays fenced by the work lease).

export const FLEET_CONTROLLER_SCHEMA = "facet-fleet-controller/1";

function errPayload(err) {
  return {
    code: typeof err?.code === "string" && err.code ? err.code : "FLEET_DRIVE_FAILED",
    message: String(err?.message ?? err),
  };
}

function lastActionOf(result) {
  return Array.isArray(result?.actions) && result.actions.length
    ? result.actions[result.actions.length - 1]
    : null;
}

function classifyResult(result, goal) {
  const last = lastActionOf(result);
  const status = result?.goalStatus ?? goal?.status ?? null;
  return {
    status,
    action: result?.action ?? last?.action ?? "drive",
    ...(last?.taskId ? { taskId: last.taskId } : {}),
    ...(last?.roundId ? { roundId: last.roundId } : {}),
    ...(last?.state ? { state: last.state } : {}),
    ...(result?.pauseReason ? { pauseReason: result.pauseReason } : {}),
  };
}

function boundedEvents(events, entry) {
  if (events.length < 200) events.push(entry);
}

/**
 * Run the fleet controller loop.
 *
 * @param {object} args
 * @param {() => Promise<Array<object>>} args.listActiveGoals  active goals to drive
 * @param {(goal: object, ctx: {cycle: number, at: number}) => Promise<object>} args.driveGoal  one drive pass
 * @param {number} [args.pollMs]               idle wait between cycles
 * @param {number} [args.maxCycles]            0 = unlimited
 * @param {number} [args.maxDurationMs]        0 = unlimited
 * @param {() => number} [args.now]
 * @param {(ms: number) => Promise<void>} [args.sleep]
 * @param {(line: string) => void} [args.log]  progress JSON lines (one per cycle)
 * @param {AbortSignal} [args.signal]          stop between/within cycles
 * @param {() => boolean} [args.shouldStop]    extra stop predicate (e.g. signal flag)
 * @param {object|null} [args.leadership]      leader elector ({poll, isLeader, snapshot}); null = single replica
 */
export async function runFleetController({
  listActiveGoals,
  driveGoal,
  pollMs = 15_000,
  maxCycles = 0,
  maxDurationMs = 0,
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log = null,
  signal = null,
  shouldStop = null,
  leadership = null,
} = {}) {
  if (typeof listActiveGoals !== "function") {
    throw Object.assign(new Error("runFleetController requires listActiveGoals()"), { code: "FLEET_CONTROLLER_INVALID" });
  }
  if (typeof driveGoal !== "function") {
    throw Object.assign(new Error("runFleetController requires driveGoal()"), { code: "FLEET_CONTROLLER_INVALID" });
  }
  if (leadership && (typeof leadership.poll !== "function" || typeof leadership.isLeader !== "function")) {
    throw Object.assign(new Error("leadership must expose poll() and isLeader()"), {
      code: "FLEET_CONTROLLER_INVALID",
    });
  }
  const poll = Number(pollMs);
  if (!Number.isFinite(poll) || poll < 10 || poll > 3_600_000) {
    throw Object.assign(new Error("pollMs must be 10..3600000"), { code: "FLEET_CONTROLLER_INVALID", details: { pollMs } });
  }
  const cycleLimit = Number(maxCycles ?? 0);
  if (!Number.isFinite(cycleLimit) || cycleLimit < 0) {
    throw Object.assign(new Error("maxCycles must be >= 0"), { code: "FLEET_CONTROLLER_INVALID", details: { maxCycles } });
  }
  const durationLimit = Number(maxDurationMs ?? 0);
  if (!Number.isFinite(durationLimit) || durationLimit < 0) {
    throw Object.assign(new Error("maxDurationMs must be >= 0"), { code: "FLEET_CONTROLLER_INVALID", details: { maxDurationMs } });
  }

  const startedAt = now();
  const events = [];
  const totals = {
    cycles: 0,
    goalsSeen: 0,
    driven: 0,
    completed: 0,
    paused: 0,
    waiting: 0,
    errors: 0,
  };
  let cycles = 0;
  let stopReason = null;
  let lastActiveGoals = 0;
  let standbyPolls = 0;
  let leadershipLosses = 0;
  let leaderTransitions = 0;
  let wasLeader = false;

  const stopped = () => Boolean(signal?.aborted) || Boolean(shouldStop?.());
  const stopLabel = () => (signal?.aborted ? "aborted" : "stopped");
  const leadershipSnapshot = () => {
    if (!leadership || typeof leadership.snapshot !== "function") return null;
    try {
      return leadership.snapshot();
    } catch {
      return null;
    }
  };

  for (;;) {
    if (stopped()) {
      stopReason = stopLabel();
      break;
    }
    if (cycleLimit > 0 && cycles >= cycleLimit) {
      stopReason = "max_cycles";
      break;
    }
    if (durationLimit > 0 && now() - startedAt >= durationLimit) {
      stopReason = "max_duration";
      break;
    }

    // ── leader gate: standby replicas never list or drive goals ────────────
    if (leadership) {
      let pollError = null;
      try {
        await leadership.poll();
      } catch (err) {
        pollError = errPayload(err);
      }
      if (!leadership.isLeader()) {
        wasLeader = false;
        standbyPolls += 1;
        const standbyAt = now();
        const snap = leadershipSnapshot();
        if (typeof log === "function") {
          log(
            JSON.stringify({
              ok: true,
              schema: FLEET_CONTROLLER_SCHEMA,
              event: "fleet_controller_standby",
              role: "standby",
              standbyPolls,
              at: new Date(standbyAt).toISOString(),
              ...(snap?.instanceId ? { instanceId: snap.instanceId } : {}),
              ...(snap?.lockKey ? { lockKey: snap.lockKey } : {}),
              ...(pollError ? { error: pollError } : {}),
              ...(snap?.lastError ? { lastError: snap.lastError } : {}),
            }),
          );
        }
        let standbyDelay = poll;
        if (durationLimit > 0) {
          const left = durationLimit - (now() - startedAt);
          if (left <= 0) {
            stopReason = "max_duration";
            break;
          }
          standbyDelay = Math.min(standbyDelay, left);
        }
        if (standbyDelay > 0) await sleep(standbyDelay);
        continue;
      }
      if (!wasLeader) {
        wasLeader = true;
        leaderTransitions += 1;
        const becameAt = now();
        const elected = leadershipSnapshot();
        if (typeof log === "function") {
          log(
            JSON.stringify({
              ok: true,
              schema: FLEET_CONTROLLER_SCHEMA,
              event: "fleet_controller_leader",
              role: "leader",
              at: new Date(becameAt).toISOString(),
              ...(elected?.instanceId ? { instanceId: elected.instanceId } : {}),
              ...(elected?.lockKey ? { lockKey: elected.lockKey } : {}),
              ...(elected?.acquiredAt ? { acquiredAt: elected.acquiredAt } : {}),
            }),
          );
        }
      }
    }

    cycles += 1;
    totals.cycles = cycles;
    const cycleAt = now();
    const cycleEvents = [];
    const leaderSnap = leadershipSnapshot();
    let goals = [];
    let listError = null;
    try {
      const listed = await listActiveGoals({ cycle: cycles });
      goals = Array.isArray(listed) ? listed : [];
    } catch (err) {
      listError = errPayload(err);
      totals.errors += 1;
      const entry = {
        cycle: cycles,
        at: new Date(cycleAt).toISOString(),
        goalId: null,
        action: "error",
        stage: "list_active_goals",
        error: listError,
      };
      cycleEvents.push(entry);
      boundedEvents(events, entry);
    }

    lastActiveGoals = goals.length;
    totals.goalsSeen += goals.length;

    let lostLeadershipInCycle = false;
    for (const goal of goals) {
      if (stopped()) break;
      if (leadership && !leadership.isLeader()) {
        // Deposed mid-cycle: never start another round from a stale leader.
        lostLeadershipInCycle = true;
        wasLeader = false;
        leadershipLosses += 1;
        break;
      }
      const goalId = goal?.goalId ?? goal?.id ?? null;
      const entry = {
        cycle: cycles,
        at: new Date(cycleAt).toISOString(),
        goalId,
      };
      let result = null;
      try {
        result = await driveGoal(goal, { cycle: cycles, at: cycleAt });
        totals.driven += 1;
        const summary = classifyResult(result, goal);
        Object.assign(entry, summary);
        if (summary.status === "completed") totals.completed += 1;
        else if (summary.status === "paused") totals.paused += 1;
        else if (["waiting_work", "waiting_harness", "waiting_node_parked", "waiting_all_hosts_parked", "waiting_node_offline", "waiting_all_hosts_offline", "awaiting_task", "awaiting_verification", "awaiting_ci"].includes(summary.action)) {
          totals.waiting += 1;
        }
      } catch (err) {
        totals.errors += 1;
        Object.assign(entry, {
          action: "error",
          stage: "drive_goal",
          status: goal?.status ?? null,
          error: errPayload(err),
        });
      }
      cycleEvents.push(entry);
      boundedEvents(events, entry);
    }

    const progress = {
      ok: true,
      schema: FLEET_CONTROLLER_SCHEMA,
      event: "fleet_controller_tick",
      cycle: cycles,
      at: new Date(cycleAt).toISOString(),
      ...(leadership
        ? {
            role: lostLeadershipInCycle ? "standby" : "leader",
            ...(leaderSnap?.instanceId ? { instanceId: leaderSnap.instanceId } : {}),
            ...(leaderSnap?.lockKey ? { lockKey: leaderSnap.lockKey } : {}),
            ...(lostLeadershipInCycle ? { leadershipLost: true } : {}),
          }
        : {}),
      activeGoals: goals.length,
      driven: cycleEvents.filter((event) => event.action !== "error").length,
      errors: cycleEvents.filter((event) => event.action === "error").length,
      ...(listError ? { listError } : {}),
      events: cycleEvents,
      totals: { ...totals },
    };
    if (typeof log === "function") log(JSON.stringify(progress));

    if (cycleLimit > 0 && cycles >= cycleLimit) {
      stopReason = "max_cycles";
      break;
    }
    if (durationLimit > 0 && now() - startedAt >= durationLimit) {
      stopReason = "max_duration";
      break;
    }
    let delay = poll;
    if (durationLimit > 0) {
      const left = durationLimit - (now() - startedAt);
      if (left <= 0) {
        stopReason = "max_duration";
        break;
      }
      delay = Math.min(delay, left);
    }
    if (delay > 0) await sleep(delay);
  }

  const finalLeadership = leadershipSnapshot();
  return {
    schema: FLEET_CONTROLLER_SCHEMA,
    action: "fleet_controller",
    cycles,
    pollMs: poll,
    stopped: Boolean(stopReason),
    stopReason,
    activeGoals: lastActiveGoals,
    ...totals,
    ...(leadership
      ? { standbyPolls, leadershipLosses, leaderTransitions, leadership: finalLeadership }
      : {}),
    events,
  };
}