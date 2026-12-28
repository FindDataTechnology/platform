// Team usage-driven self-iteration runner (team-builder us-tb-self-iteration-usage).
//
// Reads the REAL usage ledger for a fleet — turn outcomes, tool calls,
// adopted/rejected owner decisions and cost — plans an evidence-backed
// optimization proposal (persona / skill / memory declaration / permission),
// and lands it in the owner's decision queue. Nothing here mutates team
// config: the proposed member-field change is stored on the proposal only and
// is applied by applyUsageIterationProposal() when the owner approves the
// decision. The next cycle reads the post-apply window and reports one of
// improved / no_improvement / insufficient_evidence.
//
// Degrade-honest:
//   · missing ledger or too few turns → "证据不足，不提案" (no decision item);
//   · post-apply evidence too thin → "证据不足", never claimed improved.

import {
  TEAM_USAGE_ITERATION_SCHEMA,
  USAGE_ITERATION_ITEM_TYPE,
  DEFAULT_USAGE_ITERATION_THRESHOLDS,
  INSUFFICIENT_EVIDENCE_REPORT,
  aggregateUsageLedger,
  buildUsageEvidence,
  planUsageIteration,
  verifyUsageIteration,
  configDiffForMembers,
} from "../lib/team-usage-iteration.js";
import { normalizeMemberMemory, checkMemberMemoryAgainstGrants } from "../lib/team-memory.js";
import { normalizePermissionLayer } from "../lib/team-rbac.js";
import { ACTIONS as TEAM_RBAC_ACTIONS } from "../lib/rbac-decision.js";

export const USAGE_ITERATION_CYCLE_MS = 7 * 86_400_000;
export const USAGE_ITERATION_SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000;

function parseJson(raw, fallback = null) {
  if (raw === null || raw === undefined) return fallback;
  if (typeof raw === "object") return raw;
  try {
    const parsed = JSON.parse(raw);
    return parsed === null || parsed === undefined ? fallback : parsed;
  } catch {
    return fallback;
  }
}

export function isoWeekKey(date = new Date()) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() - (day - 1));
  const week1Mon = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const w1day = week1Mon.getUTCDay() || 7;
  week1Mon.setUTCDate(week1Mon.getUTCDate() - (w1day - 1));
  const week = 1 + Math.round((d.getTime() - week1Mon.getTime()) / USAGE_ITERATION_CYCLE_MS);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

function turnCost(row) {
  const parts = [row.cost_input_usd, row.cost_output_usd, row.cost_cache_write_usd, row.cost_cache_read_usd];
  if (parts.every((v) => v === null || v === undefined)) return null;
  return parts.reduce((sum, v) => sum + (Number.isFinite(v) ? v : 0), 0);
}

/**
 * Read the real usage ledger for one fleet window. Any missing ledger table
 * (e.g. a pre-migration database) is reported as ledgerMissing — callers must
 * treat that as "证据不足，不提案", never as zero usage to invent from.
 */
export function readUsageLedger(db, { fleetId, from, to }) {
  const raw = db?.db ?? db;
  if (!raw || typeof raw.prepare !== "function") {
    return {
      ledgerMissing: true,
      missingLedger: "database",
      error: "database handle unavailable",
      turns: [],
      traces: [],
      decisions: [],
      rbacDecisions: [],
    };
  }
  const missing = (table, err) => ({
    ledgerMissing: true,
    missingLedger: table,
    error: err?.message ?? String(err),
    turns: [],
    traces: [],
    decisions: [],
    rbacDecisions: [],
  });

  let turnRows;
  try {
    turnRows = raw
      .prepare(
        `SELECT id, turn_id, member_id, status, started_at, ended_at, pricing_at,
                cost_input_usd, cost_output_usd, cost_cache_write_usd, cost_cache_read_usd
         FROM member_turn_events
         WHERE fleet_id = ? AND started_at >= ? AND started_at <= ?
         ORDER BY started_at ASC, id ASC`,
      )
      .all(fleetId, from, to);
  } catch (err) {
    return missing("member_turn_events", err);
  }

  let traceRows;
  try {
    traceRows = raw
      .prepare(
        `SELECT id, member_id, verdict, started_at, ended_at, record
         FROM fleet_interaction_traces
         WHERE fleet_id = ? AND started_at >= ? AND started_at <= ?
         ORDER BY started_at ASC, id ASC`,
      )
      .all(fleetId, from, to);
  } catch (err) {
    return missing("fleet_interaction_traces", err);
  }

  let decisionRows;
  try {
    decisionRows = raw
      .prepare(
        `SELECT id, member_id, state, resolution, resolved_at
         FROM decision_items
         WHERE fleet_id = ? AND state IN ('approved','rejected')
           AND resolved_at IS NOT NULL AND resolved_at >= ? AND resolved_at <= ?
         ORDER BY resolved_at ASC, id ASC`,
      )
      .all(fleetId, from, to);
  } catch (err) {
    return missing("decision_items", err);
  }

  let rbacRows;
  try {
    rbacRows = raw
      .prepare(
        `SELECT id, member_id, action, resource, verdict, decision, created_at
         FROM fleet_rbac_decisions
         WHERE fleet_id = ? AND created_at >= ? AND created_at <= ?
         ORDER BY created_at ASC, id ASC`,
      )
      .all(fleetId, from, to);
  } catch (err) {
    return missing("fleet_rbac_decisions", err);
  }

  const turns = turnRows.map((row) => ({
    id: row.id,
    turnId: row.turn_id ?? null,
    memberId: row.member_id ?? null,
    status: row.status,
    cost: turnCost(row),
    startedAt: row.started_at ?? null,
    endedAt: row.ended_at ?? null,
  }));

  const traces = traceRows.map((row) => {
    const record = parseJson(row.record, {}) ?? {};
    const list = Array.isArray(record.tool_calls)
      ? record.tool_calls
      : Array.isArray(record.toolCalls)
        ? record.toolCalls
        : [];
    const count = Number.isFinite(record.tool_calls_count)
      ? Math.max(0, Math.round(record.tool_calls_count))
      : list.length;
    return {
      id: row.id,
      memberId: row.member_id ?? null,
      verdict: row.verdict ?? null,
      toolCallCount: count,
    };
  });

  const decisions = decisionRows.map((row) => ({
    id: row.id,
    memberId: row.member_id ?? null,
    state: row.state,
    resolution: parseJson(row.resolution, null),
    resolvedAt: row.resolved_at ?? null,
  }));

  // Only denials that could become a valid team-rbac permission declaration
  // feed the permission signal: the action vocabulary (read/create/update/
  // delete/call) and the resource pattern rules are the same ones
  // normalizePermissionLayer enforces at approval time — a proposal must be
  // applicable, never a dead-end sheet.
  const declarable = (row) => {
    const action = row.action ?? null;
    const resource = typeof row.resource === "string" ? row.resource : "";
    if (!TEAM_RBAC_ACTIONS.includes(action)) return false;
    if (!resource || resource.length > 256 || /\s/.test(resource)) return false;
    const star = resource.indexOf("*");
    return star < 0 || (star === resource.length - 1 && resource.indexOf("*", star + 1) < 0);
  };

  const rbacDecisions = rbacRows.filter(declarable).map((row) => ({
    id: row.id,
    memberId: row.member_id ?? null,
    action: row.action ?? null,
    resource: row.resource ?? null,
    verdict: row.verdict ?? null,
    decision: row.decision === null || row.decision === undefined ? null : row.decision === 1 || row.decision === true,
    createdAt: row.created_at ?? null,
  }));

  return { ledgerMissing: false, turns, traces, decisions, rbacDecisions };
}

function readAggregatedUsage(db, { fleetId, from, to, thresholds }) {
  const ledger = readUsageLedger(db, { fleetId, from, to });
  const usage = aggregateUsageLedger(
    { ...ledger, windowStart: from, windowEnd: to },
    { maxRefs: thresholds.maxEvidenceRefs },
  );
  return { ledger, usage };
}

/**
 * Run one iteration cycle for a fleet:
 *   1. re-verify any previously approved-and-applied proposal against the
 *      post-apply window (A2);
 *   2. read the current cycle window's real usage and either land an
 *      evidence-backed proposal in the owner's decision queue (A1) or record
 *      an honest "证据不足，不提案" report (A3).
 */
export function runUsageIterationCycle({
  db,
  fleet,
  now = Date.now(),
  windowMs = USAGE_ITERATION_CYCLE_MS,
  thresholds: thresholdOverrides = {},
  cycleKey = null,
  actor = null,
} = {}) {
  if (!db || !fleet?.id) return { status: "error", error: "db and fleet are required" };
  const thresholds = { ...DEFAULT_USAGE_ITERATION_THRESHOLDS, ...(thresholdOverrides ?? {}) };
  const resolvedCycleKey = cycleKey ?? isoWeekKey(new Date(now));
  const verifications = [];

  // 1) Re-verify applied proposals from the previous cycle.
  const previous = (() => {
    try {
      return db.listUsageIterations(fleet.id, { limit: 20 }) ?? [];
    } catch {
      return [];
    }
  })();
  for (const it of previous) {
    if (it.state !== "applied" || it.verification || !it.proposal) continue;
    const appliedAt = it.appliedAt ?? it.updatedAt ?? it.createdAt ?? now;
    const post = readAggregatedUsage(db, {
      fleetId: fleet.id,
      from: appliedAt,
      to: now,
      thresholds,
    });
    const verification = verifyUsageIteration({
      proposal: it.proposal,
      baseline: it.baseline,
      postUsage: post.usage,
      now,
      thresholds,
    });
    const updated = db.updateUsageIteration(it.id, {
      state: "verified",
      verification,
      verifiedAt: now,
    });
    verifications.push({
      iterationId: it.id,
      decisionId: it.decisionId ?? null,
      memberId: it.memberId ?? null,
      kind: it.kind ?? null,
      ...verification,
      iteration: updated ?? it,
    });
  }

  // 2) Current cycle window: read real usage → plan → queue or report honestly.
  const from = now - windowMs;
  const { usage } = readAggregatedUsage(db, { fleetId: fleet.id, from, to: now, thresholds });
  const members = db.listMembers(fleet.id) ?? [];
  const plan = planUsageIteration({ fleet, members, usage, now, thresholds });

  if (!plan.ok) {
    let row = null;
    try {
      row = db.appendUsageIteration({
        fleetId: fleet.id,
        cycleKey: resolvedCycleKey,
        state: "insufficient_evidence",
        summary: plan.message,
        evidence: plan.evidence,
        proposal: null,
        baseline: null,
        createdAt: now,
        updatedAt: now,
      });
    } catch {
      row = null;
    }
    return {
      status: "insufficient_evidence",
      proposed: false,
      message: INSUFFICIENT_EVIDENCE_REPORT,
      reason: plan.reason ?? "insufficient_evidence",
      evidence: plan.evidence,
      proposal: null,
      decision: null,
      iteration: row,
      configDiff: [],
      verifications,
      actor,
    };
  }

  const proposal = plan.proposal;
  const topicKey = `usage-iteration:${fleet.id}:${proposal.kind}:${proposal.memberId}`;
  const open = (() => {
    try {
      return db.listDecisions({ fleetId: fleet.id, state: "open" }) ?? [];
    } catch {
      return [];
    }
  })();
  const existing = open.find(
    (d) =>
      d.itemType === USAGE_ITERATION_ITEM_TYPE &&
      (d.topicKey === topicKey || d.detail?.topicKey === topicKey),
  );
  if (existing) {
    return {
      status: "deduped",
      proposed: false,
      message: "同主题建议单已在拍板队列中",
      proposal,
      decision: existing,
      iteration: null,
      configDiff: [],
      verifications,
      actor,
    };
  }

  const seed = `${now}_${Math.random().toString(36).slice(2, 8)}`;
  const iterationId = `uit_${seed}`;
  const decisionId = `d_usage_${seed}`;
  const row = db.appendUsageIteration({
    id: iterationId,
    fleetId: fleet.id,
    cycleKey: resolvedCycleKey,
    state: "proposed",
    decisionId,
    memberId: proposal.memberId,
    kind: proposal.kind,
    summary: proposal.summary,
    evidence: proposal.evidence,
    proposal,
    baseline: {
      metric: proposal.metric,
      value: proposal.baselineValue,
      rounds: usage.rounds,
      window: usage.window,
    },
    createdAt: now,
    updatedAt: now,
  });
  const decision = db.appendDecision({
    id: decisionId,
    fleetId: fleet.id,
    memberId: proposal.memberId,
    question: proposal.summary,
    options: [
      { value: "approve", label: "批准落地" },
      { value: "reject", label: "驳回" },
    ],
    severity: "normal",
    recommendation: "approve",
    itemType: USAGE_ITERATION_ITEM_TYPE,
    route: "owner",
    category: "team-iteration",
    topicKey,
    detail: {
      proposedBy: "platform:team-usage-iteration",
      schema: TEAM_USAGE_ITERATION_SCHEMA,
      proposalId: iterationId,
      kind: proposal.kind,
      memberId: proposal.memberId,
      summary: proposal.summary,
      metric: proposal.metric,
      baselineValue: proposal.baselineValue,
      changes: proposal.changes,
      evidence: proposal.evidence,
      topicKey,
    },
    submittedAt: now,
  });

  // Config diff is empty by construction: the proposal is ONLY queued above.
  let configDiff = [];
  try {
    const afterMembers = db.listMembers(fleet.id) ?? [];
    configDiff = configDiffForMembers(members, afterMembers);
  } catch {
    configDiff = [];
  }

  return {
    status: "proposed",
    proposed: true,
    message: proposal.summary,
    proposal,
    evidence: proposal.evidence,
    decision,
    iteration: row,
    configDiff,
    verifications,
    actor,
  };
}

function proposalOfDecision(db, fleetId, decision) {
  const detail = parseJson(decision?.detail, decision?.detail ?? null) ?? {};
  const proposalId = detail?.proposalId ?? decision?.detail?.proposalId ?? null;
  if (proposalId) {
    const row = db.getUsageIteration?.(proposalId) ?? null;
    if (row && (!fleetId || row.fleetId === fleetId)) return row;
  }
  const rows = db.listUsageIterations?.(fleetId, { limit: 50 }) ?? [];
  return rows.find((r) => r.decisionId === decision?.id) ?? null;
}

/**
 * Apply an approved usage-iteration proposal to the member config. This is the
 * ONLY place a self-iteration proposal can change team configuration, and it
 * runs only from the owner decision approval callback.
 */
export function applyUsageIterationProposal({ db, fleet, decision, actor = null, now = Date.now() } = {}) {
  if (!db || !fleet?.id || !decision) return { ok: false, error: "db, fleet and decision are required" };
  const it = proposalOfDecision(db, fleet.id, decision);
  if (!it) return { ok: false, error: "usage-iteration proposal not found" };
  if (it.state === "applied" || it.state === "verified") {
    return { ok: true, alreadyApplied: true, iteration: it, configDiff: [], actor };
  }
  if (it.state !== "proposed") {
    return { ok: false, error: `proposal is '${it.state}' — only a proposed sheet can be applied` };
  }
  const proposal = it.proposal;
  const changes = proposal?.changes ?? null;
  const memberId = proposal?.memberId ?? it.memberId;
  const beforeMember = db.getMember(memberId);
  if (!beforeMember || beforeMember.fleetId !== fleet.id) {
    return { ok: false, error: "target member not found in fleet" };
  }

  let updates = null;
  if (changes?.field === "memory") {
    const checked = normalizeMemberMemory(changes.after, "memory");
    if (!checked.ok) return { ok: false, error: checked.error };
    const exceeds = checkMemberMemoryAgainstGrants(checked.memory, fleet?.memoryGrants ?? null, {
      memberRef: beforeMember.title ?? beforeMember.ref ?? beforeMember.id,
    });
    if (!exceeds.ok) return { ok: false, error: exceeds.error, exceeding: exceeds.exceeding ?? null };
    updates = { memory: checked.memory };
  } else if (changes?.field === "rbac") {
    const list = Array.isArray(changes.after?.permissions) ? changes.after.permissions : null;
    if (!list) return { ok: false, error: "rbac proposal missing permissions array" };
    const checked = normalizePermissionLayer(list, "rbac.permissions");
    if (!checked.ok) return { ok: false, error: checked.error };
    updates = {
      rbac: {
        ...(changes.after && typeof changes.after === "object" ? changes.after : {}),
        permissions: checked.items ?? [],
      },
    };
  } else {
    return { ok: false, error: `unsupported usage-iteration field '${String(changes?.field ?? "")}'` };
  }

  const updatedMember = db.updateMember(memberId, updates);
  if (!updatedMember) return { ok: false, error: "member update failed" };
  const configDiff = configDiffForMembers([beforeMember], [updatedMember]);
  const updated = db.updateUsageIteration(it.id, {
    state: "applied",
    appliedAt: now,
    verification: null,
    verifiedAt: null,
  });
  return {
    ok: true,
    alreadyApplied: false,
    actor,
    iteration: updated ?? it,
    member: updatedMember,
    configDiff,
  };
}

/** Mark a rejected proposal terminal so it is never re-verified or re-applied. */
export function rejectUsageIterationProposal({ db, fleet, decision, actor = null } = {}) {
  if (!db || !fleet?.id || !decision) return { ok: false, error: "db, fleet and decision are required" };
  const it = proposalOfDecision(db, fleet.id, decision);
  if (!it) return { ok: false, error: "usage-iteration proposal not found" };
  if (it.state !== "proposed") return { ok: true, alreadyResolved: true, iteration: it, actor };
  const updated = db.updateUsageIteration(it.id, { state: "rejected" });
  return { ok: true, alreadyResolved: false, iteration: updated ?? it, actor };
}

/**
 * Weekly cadence sweep: once per ISO week per active fleet, run a cycle. Next
 * week's cycle picks up applied proposals for re-verification. Degrade open —
 * a failing fleet never affects other fleets or the platform boot.
 */
export function attachUsageIterationSweep({
  fleetsDb,
  intervalMs = USAGE_ITERATION_SWEEP_INTERVAL_MS,
  windowMs = USAGE_ITERATION_CYCLE_MS,
  thresholds = {},
  now = () => Date.now(),
  log = console,
} = {}) {
  const sweep = () => {
    const results = [];
    try {
      const nowMs = now();
      const cycleKey = isoWeekKey(new Date(nowMs));
      const fleets = fleetsDb.listFleets() ?? [];
      for (const fleet of fleets) {
        if (fleet.state && fleet.state !== "active") continue;
        try {
          const latest = fleetsDb.listUsageIterations?.(fleet.id, { limit: 1 })?.[0] ?? null;
          if (latest?.cycleKey === cycleKey) continue;
          results.push(
            runUsageIterationCycle({
              db: fleetsDb,
              fleet,
              now: nowMs,
              windowMs,
              thresholds,
              cycleKey,
              actor: "platform:usage-iteration-sweep",
            }),
          );
        } catch (e) {
          log.warn?.(`[usage-iteration] fleet ${fleet.id} cycle failed (degrade open): ${e?.message || e}`);
        }
      }
    } catch (e) {
      log.warn?.(`[usage-iteration] sweep failed (degrade open): ${e?.message || e}`);
    }
    return results;
  };
  const first = sweep();
  const timer = setInterval(sweep, intervalMs);
  timer.unref?.();
  return { sweep, timer, first };
}

export { USAGE_ITERATION_ITEM_TYPE, buildUsageEvidence };