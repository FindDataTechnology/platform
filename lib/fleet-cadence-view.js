// Fleet cadence & latest-round read face (us-yz-fleet-cadence-visible).
//
// The team list already receives every post's read face (`memberView`); this
// module folds those per-post faces into one team-level answer so 「队在不在岗」
// is readable at a glance without opening the cockpit:
//
//   · nextTriggerAt — earliest upcoming trigger among an active team's cadence
//     posts, straight from the materialized cron task (`evidence.nextRunAt` /
//     `task.nextRun`). Paused/archived teams and disabled posts answer null —
//     never a made-up timestamp.
//   · lastRound — newest round across the team: `success` / `failed` /
//     `running`（进行中）, with `interrupted` / `skipped` kept honest instead
//     of collapsed into one of the three. `running` comes from a member's
//     materialized task actually executing (`state === "running"` /
//     `taskState` working|produced), never inferred from a missing row.
//   · failureStreak / failing / lastFailureReason — consecutive failed rounds
//     downgrade the team row the same way `deriveMemberStatus` downgrades a
//     post: >= threshold (PLATFORM_FLEET_FAILING_STREAK, default 3) sets
//     `failing: true` and carries the latest failure reason so the list marks
//     the team red instead of reading normal. `fleetStreak` (optional) is the
//     team-wide walk over turn events — it catches consecutive failures spread
//     across different posts of the same team; the worst member streak is the
//     fallback when only member views are available.
//
// Pure: no DB, no clock side effects. Callers pass the member views plus the
// cron task rows already loaded for the request.

export const FLEET_FAILING_STREAK_DEFAULT = 3;

export function fleetFailingThreshold(env = process.env) {
  const raw = Number(env?.PLATFORM_FLEET_FAILING_STREAK);
  return Number.isFinite(raw) && raw > 0 ? raw : FLEET_FAILING_STREAK_DEFAULT;
}

function msOf(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

/** Turn-event / task status → the three-state idiom the list promises (plus the honest extras). */
export function roundOutcomeOf(status) {
  switch (status) {
    case "ok":
    case "success":
      return "success";
    case "failed":
    case "failure":
      return "failed";
    case "running":
    case "in_progress":
      return "running";
    case "interrupted":
      return "interrupted";
    case "skipped":
      return "skipped";
    default:
      return status ? String(status) : null;
  }
}

function taskFor(tasks, memberId) {
  if (!tasks || !memberId) return null;
  if (tasks instanceof Map) return tasks.get(memberId) ?? null;
  return tasks[memberId] ?? null;
}

export function taskIsRunning(task) {
  if (!task) return false;
  return (
    task.state === "running" ||
    task.state === "working" ||
    task.state === "produced" ||
    task.taskState === "running" ||
    task.taskState === "working" ||
    task.taskState === "produced"
  );
}

export function buildFleetCadenceView({
  fleet = null,
  members = [],
  tasks = null,
  fleetStreak = null,
  failingThreshold = fleetFailingThreshold(),
} = {}) {
  const list = Array.isArray(members) ? members : [];
  const active = !fleet || fleet.state === "active";

  // Next trigger: earliest upcoming member trigger among the team's cadence
  // posts. A paused/archived team has no upcoming trigger (null, not stale).
  let nextTrigger = null;
  for (const m of list) {
    if (!m?.cadence || m.cadence.enabled === false) continue;
    if (!active) continue;
    const task = taskFor(tasks, m.id);
    if (task?.paused === true) continue;
    const raw = m.evidence?.nextRunAt ?? task?.nextRun ?? null;
    const ms = msOf(raw);
    if (ms == null) continue;
    if (!nextTrigger || ms < nextTrigger.ms) {
      nextTrigger = {
        ms,
        iso: new Date(ms).toISOString(),
        memberId: m.id ?? null,
        memberTitle: m.title ?? null,
      };
    }
  }

  // In-progress round: a member's materialized task is executing right now.
  let running = null;
  for (const m of list) {
    const task = taskFor(tasks, m.id);
    const ltRunning = m?.lastTurn?.status === "running";
    if (!taskIsRunning(task) && !ltRunning) continue;
    const startedAt =
      msOf(task?.lastRun ?? task?.startedAt ?? null) ??
      msOf(m?.lastTurn?.startedAt ?? m?.lastTurn?.endedAt ?? null);
    if (!running || (startedAt ?? 0) > (running.startedAt ?? -1)) {
      running = {
        outcome: "running",
        status: "running",
        at: startedAt,
        startedAt,
        endedAt: null,
        memberId: m.id ?? null,
        memberTitle: m.title ?? null,
        errorKind: null,
        error: null,
      };
    }
  }

  // Newest finished round across the team.
  let latestTurn = null;
  let latestTurnMember = null;
  for (const m of list) {
    const lt = m?.lastTurn;
    if (!lt) continue;
    const at = msOf(lt.endedAt) ?? msOf(lt.startedAt) ?? 0;
    if (!latestTurn || at > latestTurn.at) {
      latestTurn = { ...lt, at };
      latestTurnMember = m;
    }
  }

  const lastRound = running
    ? running
    : latestTurn
      ? {
          outcome: roundOutcomeOf(latestTurn.status),
          status: latestTurn.status ?? null,
          at: latestTurn.at || null,
          startedAt: msOf(latestTurn.startedAt),
          endedAt: msOf(latestTurn.endedAt),
          memberId: latestTurnMember?.id ?? null,
          memberTitle: latestTurnMember?.title ?? null,
          errorKind: latestTurn.errorKind ?? null,
          error: latestTurn.error ?? latestTurnMember?.diagnosis?.verdict ?? null,
        }
      : null;

  // Worst member streak drives the team's failure mark; the optional team-wide
  // streak (consecutive failed rounds across posts) wins when larger. Skipped
  // rounds are already excluded by the callers' streak reads.
  let failureStreak = 0;
  let failingSince = null;
  let failingMember = null;
  for (const m of list) {
    const streak = Number.isFinite(m?.failureStreak)
      ? m.failureStreak
      : Number.isFinite(m?.consecutiveFailures)
        ? m.consecutiveFailures
        : 0;
    if (streak > failureStreak) {
      failureStreak = streak;
      failingSince = msOf(m?.failingSince ?? null);
      failingMember = m;
    }
  }
  const teamStreak = Number.isFinite(fleetStreak?.streak) ? fleetStreak.streak : 0;
  if (teamStreak > failureStreak) {
    failureStreak = teamStreak;
    failingSince = msOf(fleetStreak?.since) ?? failingSince;
    const latestMemberId = fleetStreak?.latest?.memberId ?? null;
    const latestMember = latestMemberId ? list.find((m) => m?.id === latestMemberId) ?? null : null;
    if (latestMember) failingMember = latestMember;
  }

  // Latest failure reason: newest failed lastTurn across the team (or the
  // team-wide streak's newest failed row); fall back to the failing member's
  // lastErrorKind when no failed turn row is readable.
  let latestFailure = null;
  for (const m of list) {
    const lt = m?.lastTurn;
    if (!lt || lt.status !== "failed") continue;
    const at = msOf(lt.endedAt) ?? msOf(lt.startedAt) ?? 0;
    if (!latestFailure || at > latestFailure.at) latestFailure = { m, lt, at };
  }
  let lastFailureAt = latestFailure?.at ?? null;
  let lastFailureKind = latestFailure?.lt.errorKind ?? null;
  let lastFailureError =
    latestFailure?.lt.error ??
    (latestFailure?.m?.diagnosis?.verdict && !latestFailure.lt.error ? latestFailure.m.diagnosis.verdict : null) ??
    null;
  let lastFailureReason = latestFailure
    ? latestFailure.m?.diagnosis?.verdict ||
      latestFailure.lt.error ||
      latestFailure.lt.errorKind ||
      null
    : null;

  const teamLatest = fleetStreak?.latest ?? null;
  const teamLatestAt = msOf(teamLatest?.endedAt) ?? msOf(teamLatest?.startedAt);
  if (teamLatest && teamLatestAt != null && (latestFailure == null || teamLatestAt > latestFailure.at)) {
    lastFailureAt = teamLatestAt;
    lastFailureKind = teamLatest.errorKind ?? lastFailureKind;
    lastFailureError = teamLatest.error ?? lastFailureError;
    const fm = teamLatest.memberId ? list.find((m) => m?.id === teamLatest.memberId) ?? null : null;
    const verdict =
      fm?.diagnosis?.verdict && fm?.lastTurn?.status === "failed" ? fm.diagnosis.verdict : null;
    lastFailureReason = verdict || teamLatest.error || teamLatest.errorKind || lastFailureReason;
  }
  if (!lastFailureReason) {
    lastFailureReason = failingMember?.lastErrorKind ?? lastFailureKind ?? null;
  }
  if (!lastFailureKind) {
    lastFailureKind = failingMember?.lastErrorKind ?? null;
  }

  return {
    nextTriggerAt: nextTrigger?.iso ?? null,
    nextTriggerAtMs: nextTrigger?.ms ?? null,
    nextTriggerMemberId: nextTrigger?.memberId ?? null,
    nextTriggerMemberTitle: nextTrigger?.memberTitle ?? null,
    lastRound,
    failureStreak,
    failing: failureStreak >= failingThreshold,
    failingThreshold,
    failingSince,
    failingMemberId: failingMember?.id ?? null,
    failingMemberTitle: failingMember?.title ?? null,
    lastFailureAt,
    lastFailureKind,
    lastFailureReason,
    lastFailureError,
  };
}