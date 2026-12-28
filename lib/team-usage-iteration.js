// Team usage-driven self-iteration (team-builder us-tb-self-iteration-usage).
//
// Pure planning / verification layer. It never mutates config: the caller
// (server/team-usage-iteration.js) reads the real usage ledger (turn outcomes,
// tool calls, adopted/rejected decisions, cost), asks this module for a
// proposal carrying evidence (rounds / metrics / evidence refs), and lands it
// in the human decision queue. Only AFTER the owner approves does the server
// apply the proposed member-field change. The next cycle re-verifies against
// the post-apply usage window and reports one of three states:
//   improved / no_improvement / insufficient_evidence.
//
// Honesty discipline (acceptance A3/A2):
//   · insufficient or missing ledger → "证据不足，不提案", never a padded sheet;
//   · insufficient post-apply evidence → "证据不足", never claimed improved.
//
// Zero imports on purpose: this module is pure data → data and can be unit
// tested without a database or runtime wiring.

export const TEAM_USAGE_ITERATION_SCHEMA = "team-usage-iteration/v1";
export const USAGE_ITERATION_ITEM_TYPE = "usage-iteration";

export const USAGE_ITERATION_KINDS = Object.freeze(["persona", "skill", "memory", "permission"]);

export const INSUFFICIENT_EVIDENCE_REPORT = "证据不足，不提案";
export const INSUFFICIENT_EVIDENCE_VERIFY = "证据不足，不宣称改善";

export const VERIFICATION_VERDICTS = Object.freeze({
  improved: "改善",
  no_improvement: "未见改善",
  insufficient_evidence: "证据不足",
});

export const DEFAULT_USAGE_ITERATION_THRESHOLDS = Object.freeze({
  // Minimum number of completed turns in the cycle window before proposing.
  minTurns: 4,
  // Minimum post-apply turns needed before claiming a verdict other than
  // insufficient evidence.
  minPostApplyTurns: 2,
  // Failure-driven signal: a seat with at least this many failed turns AND
  // this fail ratio is a real gap, not noise.
  failFloor: 2,
  failRateFloor: 0.5,
  // Permission-denial-driven signal within the window.
  permissionDenialFloor: 2,
  // Rejected-owner-decision signal within the window.
  rejectedFloor: 2,
  // Post metric must improve by at least this relative amount to count as
  // "改善" (all compared metrics are lower-is-better).
  minRelativeImprovement: 0.2,
  // Cap on evidence reference ids kept per kind in the stored evidence.
  maxEvidenceRefs: 40,
});

const CONFIG_DIFF_FIELDS = Object.freeze([
  "title",
  "parentId",
  "targetKind",
  "targetId",
  "model",
  "fallbackModel",
  "effort",
  "contextBudget",
  "carrier",
  "harness",
  "inputPolicy",
  "packId",
  "cadence",
  "concurrency",
  "workbench",
  "knowledge",
  "memory",
  "rbac",
]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function round6(n) {
  return Number.isFinite(n) ? Math.round(n * 1e6) / 1e6 : null;
}

function clampRefs(list, max) {
  const out = [];
  for (const id of list) {
    if (typeof id !== "string" || !id) continue;
    if (out.includes(id)) continue;
    out.push(id);
    if (out.length >= max) break;
  }
  return out;
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function toolCallsOf(trace) {
  if (Number.isFinite(trace?.toolCallCount)) return Math.max(0, Math.round(trace.toolCallCount));
  const list = Array.isArray(trace?.toolCalls)
    ? trace.toolCalls
    : Array.isArray(trace?.tool_calls)
      ? trace.tool_calls
      : Array.isArray(trace?.record?.tool_calls)
        ? trace.record.tool_calls
        : [];
  return list.length;
}

/**
 * Aggregate raw ledger rows into the metrics / refs shape the planner and
 * verifier consume. Rows are plain camelCase objects (the server maps DB rows
 * into this shape; tests may pass fixtures directly):
 *   turns:         { id?, turnId?, memberId?, status, cost?, startedAt? }
 *   traces:        { id?, memberId?, verdict?, toolCallCount? | toolCalls[] }
 *   decisions:     { id?, memberId?, state?, resolution? }
 *   rbacDecisions: { id?, memberId?, action?, resource?, verdict?, decision? }
 */
export function aggregateUsageLedger(input = {}, { maxRefs = DEFAULT_USAGE_ITERATION_THRESHOLDS.maxEvidenceRefs } = {}) {
  const turns = Array.isArray(input.turns) ? input.turns : [];
  const traces = Array.isArray(input.traces) ? input.traces : [];
  const decisions = Array.isArray(input.decisions) ? input.decisions : [];
  const rbacDecisions = Array.isArray(input.rbacDecisions) ? input.rbacDecisions : [];

  const perMember = {};
  const ensureMember = (memberId) => {
    const key = memberId || "unknown";
    if (!perMember[key]) {
      perMember[key] = {
        rounds: 0,
        ok: 0,
        failed: 0,
        skipped: 0,
        pricedTurns: 0,
        costUsd: null,
        toolCalls: 0,
        toolCallTurns: 0,
        failedTraces: 0,
        permissionDenials: 0,
        failRate: null,
      };
    }
    return perMember[key];
  };

  const refs = { turns: [], traces: [], decisions: [], rbacDecisions: [] };
  let ok = 0;
  let failed = 0;
  let skipped = 0;
  let pricedTurns = 0;
  let costSum = 0;

  for (const t of turns) {
    const m = ensureMember(t?.memberId);
    m.rounds += 1;
    if (t?.status === "ok") {
      ok += 1;
      m.ok += 1;
    } else if (t?.status === "failed" || t?.status === "interrupted") {
      failed += 1;
      m.failed += 1;
    } else {
      skipped += 1;
      m.skipped += 1;
    }
    const cost = Number.isFinite(t?.cost) ? t.cost : Number.isFinite(t?.costUsd) ? t.costUsd : null;
    if (cost !== null) {
      pricedTurns += 1;
      costSum += cost;
      m.pricedTurns += 1;
      m.costUsd = round6((m.costUsd ?? 0) + cost);
    }
    const ref = t?.turnId ?? t?.id ?? null;
    if (ref) refs.turns.push(String(ref));
  }

  let toolCalls = 0;
  let toolCallTurns = 0;
  let failedTraces = 0;
  for (const t of traces) {
    const m = ensureMember(t?.memberId);
    const count = toolCallsOf(t);
    toolCalls += count;
    m.toolCalls += count;
    if (count > 0) {
      toolCallTurns += 1;
      m.toolCallTurns += 1;
    }
    if (t?.verdict === "failed" || t?.verdict === "error") {
      failedTraces += 1;
      m.failedTraces += 1;
    }
    if (t?.id) refs.traces.push(String(t.id));
  }

  let adopted = 0;
  let rejected = 0;
  for (const d of decisions) {
    const kind = d?.resolution?.kind ?? d?.state ?? null;
    if (kind === "approve" || kind === "approved") adopted += 1;
    else if (kind === "reject" || kind === "rejected") rejected += 1;
    if (d?.id) refs.decisions.push(String(d.id));
  }

  const denials = [];
  for (const d of rbacDecisions) {
    const denied = d?.decision === false || d?.decision === 0 || d?.verdict === "default-deny" || d?.verdict === "denied";
    if (!denied) continue;
    const memberId = d?.memberId ?? null;
    const m = ensureMember(memberId);
    m.permissionDenials += 1;
    denials.push({
      id: d?.id ?? null,
      memberId,
      action: d?.action ?? null,
      resource: d?.resource ?? null,
    });
    if (d?.id) refs.rbacDecisions.push(String(d.id));
  }

  const rounds = turns.length;
  for (const m of Object.values(perMember)) {
    m.failRate = m.rounds > 0 ? round6(m.failed / m.rounds) : null;
  }

  return {
    ledgerMissing: input.ledgerMissing === true,
    missingLedger: input.missingLedger ?? null,
    window: {
      start: Number.isFinite(input.windowStart) ? input.windowStart : null,
      end: Number.isFinite(input.windowEnd) ? input.windowEnd : null,
    },
    ledger: {
      turns: turns.length,
      traces: traces.length,
      decisions: decisions.length,
      rbacDecisions: rbacDecisions.length,
    },
    rounds,
    ok,
    failed,
    skipped,
    failRate: rounds > 0 ? round6(failed / rounds) : null,
    costUsd: pricedTurns > 0 ? round6(costSum) : null,
    pricedTurns,
    toolCalls,
    toolCallTurns,
    failedTraces,
    adopted,
    rejected,
    permissionDenials: denials.length,
    denials,
    perMember,
    refs: {
      turns: clampRefs(refs.turns, maxRefs),
      traces: clampRefs(refs.traces, maxRefs),
      decisions: clampRefs(refs.decisions, maxRefs),
      rbacDecisions: clampRefs(refs.rbacDecisions, maxRefs),
    },
    refCounts: {
      turns: refs.turns.length,
      traces: refs.traces.length,
      decisions: refs.decisions.length,
      rbacDecisions: refs.rbacDecisions.length,
    },
  };
}

/** Compact, storable evidence block: rounds / metrics / evidence refs. */
export function buildUsageEvidence(usage) {
  if (!usage) {
    return {
      schema: TEAM_USAGE_ITERATION_SCHEMA,
      window: null,
      rounds: 0,
      metrics: null,
      evidenceRefs: { turns: [], traces: [], decisions: [], rbacDecisions: [] },
      evidenceCounts: { turns: 0, traces: 0, decisions: 0, rbacDecisions: 0 },
      ledgerMissing: false,
    };
  }
  return {
    schema: TEAM_USAGE_ITERATION_SCHEMA,
    window: usage.window ?? null,
    rounds: usage.rounds ?? 0,
    metrics: {
      ok: usage.ok ?? 0,
      failed: usage.failed ?? 0,
      skipped: usage.skipped ?? 0,
      failRate: usage.failRate ?? null,
      costUsd: usage.costUsd ?? null,
      pricedTurns: usage.pricedTurns ?? 0,
      toolCalls: usage.toolCalls ?? 0,
      toolCallTurns: usage.toolCallTurns ?? 0,
      failedTraces: usage.failedTraces ?? 0,
      adopted: usage.adopted ?? 0,
      rejected: usage.rejected ?? 0,
      permissionDenials: usage.permissionDenials ?? 0,
      perMember: usage.perMember ?? {},
    },
    evidenceRefs: usage.refs ?? { turns: [], traces: [], decisions: [], rbacDecisions: [] },
    evidenceCounts: usage.refCounts ?? null,
    ledgerMissing: usage.ledgerMissing === true,
  };
}

function appendGuidance(existing, note) {
  const base = typeof existing === "string" ? existing.trim() : "";
  const addition = String(note ?? "").trim().slice(0, 240);
  if (!base) return addition;
  const combined = `${base}\n${addition}`;
  if (combined.length <= 600) return combined;
  const room = Math.max(0, 600 - addition.length - 1);
  return `${base.slice(0, room).trimEnd()}\n${addition}`.slice(0, 600);
}

function memberTitle(member) {
  return member?.title ?? member?.id ?? "岗位";
}

function buildMemoryProposal({
  kind,
  member,
  evidence,
  note,
  summary,
  metric,
  baselineValue,
  now,
}) {
  const before = isPlainObject(member?.memory) ? member.memory : null;
  const nextGuidance = appendGuidance(before?.guidance ?? null, note);
  const after = { ...(before ?? {}), guidance: nextGuidance };
  return {
    schema: TEAM_USAGE_ITERATION_SCHEMA,
    kind,
    memberId: member.id,
    memberTitle: member.title ?? null,
    field: "memory",
    summary,
    metric,
    baselineValue,
    changes: {
      kind,
      memberId: member.id,
      field: "memory",
      before,
      after,
    },
    evidence,
    proposedBy: "platform:team-usage-iteration",
    createdAt: now,
  };
}

/**
 * Pure planner. Reads the aggregated usage and returns either:
 *   { ok:false, status:"insufficient_evidence", message:"证据不足，不提案", ... }
 * or
 *   { ok:true, status:"proposed", proposal:{ ..., evidence:{ rounds, metrics, evidenceRefs } } }
 * The proposal only DESCRIBES a change; nothing is written here.
 */
export function planUsageIteration({
  members = [],
  usage = null,
  now = Date.now(),
  thresholds: thresholdOverrides = {},
} = {}) {
  const thresholds = { ...DEFAULT_USAGE_ITERATION_THRESHOLDS, ...(thresholdOverrides ?? {}) };
  const evidence = buildUsageEvidence(usage);

  if (!usage || usage.ledgerMissing || !Number.isFinite(usage.rounds) || usage.rounds < thresholds.minTurns) {
    return {
      ok: false,
      status: "insufficient_evidence",
      message: INSUFFICIENT_EVIDENCE_REPORT,
      reason: !usage || usage.ledgerMissing ? "ledger_missing" : "insufficient_rounds",
      evidence,
      proposal: null,
    };
  }

  const memberById = new Map((members ?? []).filter((m) => m?.id).map((m) => [m.id, m]));
  const entries = Object.entries(usage.perMember ?? {})
    .map(([memberId, stats]) => ({ memberId, stats }))
    .filter(({ memberId }) => memberId !== "unknown");

  // 1) Repeated failed turns on a seat → update that seat's memory charter
  //    (guidance) with a concrete operating hint. Evidence: failed/rounds.
  const failing = entries
    .map(({ memberId, stats }) => ({
      memberId,
      stats,
      failRate: stats.rounds > 0 ? stats.failed / stats.rounds : 0,
    }))
    .filter(
      ({ memberId, stats, failRate }) =>
        memberById.has(memberId) &&
        stats.failed >= thresholds.failFloor &&
        failRate >= thresholds.failRateFloor,
    )
    .sort(
      (a, b) =>
        b.stats.failed - a.stats.failed ||
        b.failRate - a.failRate ||
        a.memberId.localeCompare(b.memberId),
    );

  if (failing.length) {
    const { memberId, stats, failRate } = failing[0];
    const member = memberById.get(memberId);
    const title = memberTitle(member);
    const roundCount = stats.rounds;
    const pct = `${(failRate * 100).toFixed(0)}%`;
    const note =
      `近 ${roundCount} 轮中失败 ${stats.failed} 轮（失败率 ${pct}）：` +
      "开工前先核对输入与工具结果，失败时记录原因并做一次有针对性的重试。";
    const proposal = buildMemoryProposal({
      kind: "memory",
      member,
      usage,
      evidence,
      note,
      summary: `优化《${title}》的记忆章程：近 ${roundCount} 轮失败 ${stats.failed} 轮（失败率 ${pct}），补充失败复盘与核对指令`,
      metric: "failRate",
      baselineValue: failRate,
      now,
    });
    return { ok: true, status: "proposed", message: proposal.summary, proposal, evidence };
  }

  // 2) Repeated RBAC denials → propose adding the denied permission to the
  //    seat's declaration (still only a proposal; owner approval applies it).
  if (usage.permissionDenials >= thresholds.permissionDenialFloor) {
    const byMember = new Map();
    for (const d of usage.denials ?? []) {
      if (!d?.memberId || !d?.action || !d?.resource) continue;
      if (!memberById.has(d.memberId)) continue;
      const rec = byMember.get(d.memberId) ?? { memberId: d.memberId, count: 0, pairs: new Map() };
      rec.count += 1;
      const key = `${d.action}\u0000${d.resource}`;
      const pair = rec.pairs.get(key) ?? { action: d.action, resource: d.resource, count: 0 };
      pair.count += 1;
      rec.pairs.set(key, pair);
      byMember.set(d.memberId, rec);
    }
    const ranked = [...byMember.values()].sort(
      (a, b) => b.count - a.count || a.memberId.localeCompare(b.memberId),
    );
    for (const rec of ranked) {
      const member = memberById.get(rec.memberId);
      const top = [...rec.pairs.values()].sort(
        (a, b) => b.count - a.count || `${a.action} ${a.resource}`.localeCompare(`${b.action} ${b.resource}`),
      )[0];
      if (!top) continue;
      const before = isPlainObject(member.rbac) ? member.rbac : null;
      const permissionsBefore = Array.isArray(before?.permissions) ? before.permissions : [];
      const exists = permissionsBefore.some((p) => p?.action === top.action && p?.resource === top.resource);
      if (exists) continue;
      const after = {
        ...(before ?? {}),
        permissions: [...permissionsBefore, { action: top.action, resource: top.resource, effect: "allow" }],
      };
      const proposal = {
        schema: TEAM_USAGE_ITERATION_SCHEMA,
        kind: "permission",
        memberId: member.id,
        memberTitle: member.title ?? null,
        field: "rbac",
        summary: `为《${memberTitle(member)}》补充权限 ${top.action} ${top.resource}：近 ${usage.rounds} 轮中被拒 ${rec.count} 次`,
        metric: "permissionDenials",
        baselineValue: rec.count,
        changes: {
          kind: "permission",
          memberId: member.id,
          field: "rbac",
          before,
          after,
        },
        evidence,
        proposedBy: "platform:team-usage-iteration",
        createdAt: now,
      };
      return { ok: true, status: "proposed", message: proposal.summary, proposal, evidence };
    }
  }

  // 3) Owner repeatedly rejected proposals → tune the seat's persona guidance
  //    to check the owner's preferences before proposing.
  if (usage.rejected >= thresholds.rejectedFloor && usage.rejected > usage.adopted) {
    const firstId = members?.find((m) => m?.id)?.id;
    const member = firstId ? memberById.get(firstId) : null;
    if (member) {
      const note =
        `近 ${usage.rounds} 轮拍板中驳回 ${usage.rejected} 条、采纳 ${usage.adopted} 条：` +
        "提出建议前先核对主人已定下的偏好与边界，避免重复被驳回的方向。";
      const proposal = buildMemoryProposal({
        kind: "persona",
        member,
        usage,
        evidence,
        note,
        summary: `优化《${memberTitle(member)}》的 persona 指引：近期拍板驳回 ${usage.rejected} 条（采纳 ${usage.adopted} 条）`,
        metric: "rejected",
        baselineValue: usage.rejected,
        now,
      });
      return { ok: true, status: "proposed", message: proposal.summary, proposal, evidence };
    }
  }

  // 4) Cost / tool-usage signal → an evidence-backed persona/memory tightening
  //    proposal for the highest-cost (or first) seat.
  let target = null;
  if (Number.isFinite(usage.costUsd) && usage.costUsd > 0) {
    target = entries
      .filter(({ memberId }) => memberById.has(memberId))
      .sort((a, b) => (b.stats.costUsd ?? 0) - (a.stats.costUsd ?? 0) || a.memberId.localeCompare(b.memberId))[0];
  }
  const fallbackMember = target ? memberById.get(target.memberId) : memberById.get(members?.find((m) => m?.id)?.id);
  if (!fallbackMember) {
    return {
      ok: false,
      status: "insufficient_evidence",
      message: INSUFFICIENT_EVIDENCE_REPORT,
      reason: "no_target_member",
      evidence,
      proposal: null,
    };
  }
  const title = memberTitle(fallbackMember);
  let note;
  let summary;
  let metric;
  let baselineValue;
  if (Number.isFinite(usage.costUsd) && usage.costUsd > 0) {
    note =
      `近 ${usage.rounds} 轮成本约 $${usage.costUsd.toFixed(2)}（${usage.pricedTurns} 轮有计价）：` +
      "优先复用已有工具结果与上下文，避免重复调用和冗长输出。";
    summary = `优化《${title}》的 persona 成本指引：近 ${usage.rounds} 轮成本 $${usage.costUsd.toFixed(2)}`;
    metric = "costUsd";
    baselineValue = usage.costUsd;
  } else if (usage.toolCalls === 0) {
    note =
      `近 ${usage.rounds} 轮未记录任何工具调用：` +
      "先确认可用工具与输入，再决定是否直接作答，并记录工具调用以便复盘。";
    summary = `优化《${title}》的 persona 工具使用指引：近 ${usage.rounds} 轮工具调用为 0`;
    metric = "failRate";
    baselineValue = usage.failRate ?? 0;
  } else {
    note =
      `近 ${usage.rounds} 轮运行平稳（失败 ${usage.failed} / ${usage.rounds}，工具调用 ${usage.toolCalls} 次）：` +
      "保持当前交付节奏，并继续记录每轮结果便于下个周期复盘。";
    summary = `优化《${title}》的 persona 复盘指引：依据近 ${usage.rounds} 轮使用数据`;
    metric = "failRate";
    baselineValue = usage.failRate ?? 0;
  }
  const proposal = buildMemoryProposal({
    kind: "persona",
    member: fallbackMember,
    usage,
    evidence,
    note,
    summary,
    metric,
    baselineValue,
    now,
  });
  return { ok: true, status: "proposed", message: proposal.summary, proposal, evidence };
}

/**
 * Member config diff (used to prove "未批准前配置零变化" and to report what
 * an approved proposal changed). Only config-relevant fields are compared;
 * updatedAt/createdAt are bookkeeping and ignored.
 */
export function configDiffForMembers(beforeMembers = [], afterMembers = []) {
  const beforeById = new Map((beforeMembers ?? []).filter((m) => m?.id).map((m) => [m.id, m]));
  const afterById = new Map((afterMembers ?? []).filter((m) => m?.id).map((m) => [m.id, m]));
  const ids = [...new Set([...beforeById.keys(), ...afterById.keys()])].sort();
  const diffs = [];
  for (const id of ids) {
    const a = beforeById.get(id) ?? null;
    const b = afterById.get(id) ?? null;
    if (!a || !b) {
      diffs.push({ memberId: id, field: "$member", before: a, after: b });
      continue;
    }
    for (const field of CONFIG_DIFF_FIELDS) {
      if (canonical(a[field] ?? null) !== canonical(b[field] ?? null)) {
        diffs.push({
          memberId: id,
          field,
          before: a[field] ?? null,
          after: b[field] ?? null,
        });
      }
    }
  }
  return diffs;
}

function metricValueOf(usage, proposal) {
  const memberId = proposal?.memberId ?? null;
  const stats = memberId ? usage.perMember?.[memberId] : null;
  switch (proposal?.metric) {
    case "failRate": {
      if (stats) {
        if (Number.isFinite(stats.failRate)) return stats.failRate;
        return stats.rounds > 0 ? stats.failed / stats.rounds : null;
      }
      return Number.isFinite(usage.failRate) ? usage.failRate : null;
    }
    case "permissionDenials":
      return stats ? stats.permissionDenials ?? 0 : usage.permissionDenials ?? 0;
    case "rejected":
      return usage.rejected ?? 0;
    case "costUsd":
      return stats ? stats.costUsd ?? null : usage.costUsd ?? null;
    default:
      return null;
  }
}

/**
 * Post-apply re-verification. Returns one of three verdicts:
 *   improved / no_improvement / insufficient_evidence.
 * Insufficient post-apply evidence NEVER yields improved (claimImproved=false).
 */
export function verifyUsageIteration({
  proposal = null,
  baseline = null,
  postUsage = null,
  now = Date.now(),
  thresholds: thresholdOverrides = {},
} = {}) {
  const thresholds = { ...DEFAULT_USAGE_ITERATION_THRESHOLDS, ...(thresholdOverrides ?? {}) };
  const evidence = buildUsageEvidence(postUsage);
  const metric = proposal?.metric ?? null;
  const baselineValue = Number.isFinite(baseline?.value)
    ? baseline.value
    : Number.isFinite(proposal?.baselineValue)
      ? proposal.baselineValue
      : null;
  const base = {
    metric,
    baselineValue,
    baselineRounds: Number.isFinite(baseline?.rounds) ? baseline.rounds : null,
    postRounds: postUsage?.rounds ?? 0,
    evidence,
    verifiedAt: now,
  };

  if (
    !postUsage ||
    postUsage.ledgerMissing ||
    !Number.isFinite(postUsage.rounds) ||
    postUsage.rounds < thresholds.minPostApplyTurns
  ) {
    return {
      ...base,
      verdict: "insufficient_evidence",
      label: VERIFICATION_VERDICTS.insufficient_evidence,
      message: INSUFFICIENT_EVIDENCE_VERIFY,
      claimImproved: false,
      postValue: null,
      reason: !postUsage || postUsage.ledgerMissing ? "ledger_missing" : "insufficient_post_usage",
    };
  }

  const postValue = metricValueOf(postUsage, proposal);
  if (!Number.isFinite(baselineValue) || !Number.isFinite(postValue)) {
    return {
      ...base,
      verdict: "insufficient_evidence",
      label: VERIFICATION_VERDICTS.insufficient_evidence,
      message: INSUFFICIENT_EVIDENCE_VERIFY,
      claimImproved: false,
      postValue: Number.isFinite(postValue) ? postValue : null,
      reason: "metric_unavailable",
    };
  }

  const minRel = Number.isFinite(thresholds.minRelativeImprovement)
    ? thresholds.minRelativeImprovement
    : 0.2;
  const improved =
    baselineValue > 0 && postValue <= baselineValue * (1 - minRel) + 1e-9;
  const verdict = improved ? "improved" : "no_improvement";
  return {
    ...base,
    verdict,
    label: VERIFICATION_VERDICTS[verdict],
    message: VERIFICATION_VERDICTS[verdict],
    claimImproved: improved,
    postValue,
    delta: round6(postValue - baselineValue),
    relativeChange: baselineValue > 0 ? round6((postValue - baselineValue) / baselineValue) : null,
    reason: improved ? "metric_improved" : "metric_not_improved",
  };
}