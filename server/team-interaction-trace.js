// 团队交互轨迹落库入口（team-builder us-tb-interaction-trace-store）。
//
// 两个写入口共用同一套 schema：
//   · recordInteractionTraceFromTurn —— 回合结束（recordTurnEvent）时自动留存：
//     job 的提示词 + 回合产出文本 + toolBlocks（调用/结果）+ 判定/时间/来源。
//   · createExplicitInteractionTrace —— 显式 POST 录入一条结构化交互记录。

import {
  buildInteractionTraceRecord,
  interactionTraceFromTurn,
  newInteractionTraceId,
  validateInteractionTraceInput,
  validateInteractionTraceRecord,
} from "../lib/team-interaction-trace.js";

/**
 * 回合结束时自动落一条交互轨迹（幂等：同一 turnId 只落一条）。
 * 任何异常都不打断回合结算——由调用方兜底告警。
 */
export function recordInteractionTraceFromTurn({
  db,
  job,
  request,
  post,
  outcome,
  shaped,
  event,
  startedAt = null,
  endedAt = null,
  fleet = null,
  member = null,
  now = Date.now(),
} = {}) {
  if (!db || typeof db.appendInteractionTrace !== "function") return null;
  if (!post?.fleetId || !post?.memberId) return null;
  const resolvedFleet = fleet ?? (typeof db.getFleet === "function" ? db.getFleet(post.fleetId) : null);
  const resolvedMember = member ?? (typeof db.getMember === "function" ? db.getMember(post.memberId) : null);
  const record = interactionTraceFromTurn({
    id: newInteractionTraceId(now),
    fleetId: post.fleetId,
    fleet: resolvedFleet,
    member: resolvedMember,
    post,
    job,
    request,
    outcome,
    shaped,
    event,
    startedAt,
    endedAt,
    now,
  });
  const validation = validateInteractionTraceRecord(record);
  if (!validation.ok) {
    console.warn(`[interaction-trace] turn trace rejected: ${validation.errors.map((e) => e.field).join(", ")}`);
    return null;
  }
  return db.appendInteractionTrace({ fleetId: post.fleetId, record, turnId: record.turnId });
}

/** 显式录入一条交互轨迹（POST /api/fleets/:id/interaction-traces）。 */
export function createExplicitInteractionTrace({ db, fleet, body, now = Date.now() } = {}) {
  if (!db || typeof db.appendInteractionTrace !== "function") {
    return { ok: false, status: 500, errors: [{ field: "$", error: "fleet store unavailable" }] };
  }
  const inputCheck = validateInteractionTraceInput(body);
  if (!inputCheck.ok) return { ok: false, status: 400, errors: inputCheck.errors };

  const memberId = body.member ?? body.memberId ?? null;
  let member = null;
  if (memberId !== null && memberId !== undefined && memberId !== "") {
    member = typeof db.getMember === "function" ? db.getMember(memberId) : null;
    if (!member || member.fleetId !== fleet.id) {
      return {
        ok: false,
        status: 400,
        errors: [{ field: "member", error: `member '${String(memberId)}' does not belong to this fleet` }],
      };
    }
  }

  const rawVerdict = body.verdict;
  let verdict = "unknown";
  let verdictDetail = body.verdictDetail ?? null;
  if (typeof rawVerdict === "string" && rawVerdict.trim()) verdict = rawVerdict.trim();
  else if (rawVerdict && typeof rawVerdict === "object" && !Array.isArray(rawVerdict)) {
    verdict = String(rawVerdict.status ?? rawVerdict.verdict ?? rawVerdict.decision ?? "unknown");
    verdictDetail = rawVerdict;
  }

  const record = buildInteractionTraceRecord({
    id: newInteractionTraceId(now),
    fleetId: fleet.id,
    session: body.session ?? body.sessionId ?? null,
    member: memberId ?? null,
    role: body.role ?? member?.title ?? member?.ref ?? null,
    messages: body.messages ?? [],
    toolCalls: body.tool_calls ?? body.toolCalls ?? [],
    results: body.results ?? [],
    verdict,
    verdictDetail,
    timestamps: body.timestamps ?? null,
    startedAt: body.startedAt ?? null,
    endedAt: body.endedAt ?? null,
    createdAt: body.createdAt ?? null,
    source: body.source ?? "api",
    captureSource: body.captureSource ?? "api",
    turnId: body.turnId ?? null,
    redactFields: body.redactFields ?? body.redact_fields ?? [],
    now,
  });
  const validation = validateInteractionTraceRecord(record);
  if (!validation.ok) return { ok: false, status: 400, errors: validation.errors };

  const stored = db.appendInteractionTrace({ fleetId: fleet.id, record, turnId: record.turnId });
  return { ok: true, record: stored };
}