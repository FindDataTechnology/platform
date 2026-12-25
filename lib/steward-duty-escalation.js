// ── 值守升级投递：把 duty round 的 escalate 送进主理人收件箱 ─────────────────
//
// 值守输出里的 `escalate` / `needsUserDecision` 以前只落在本地报告 JSON 里，
// 没有人收件；这里用平台级 agent-comm（facet-agent-comm，单一 `agent_messages`
// 账本）把「需要主理人拍板/跟进」的轮次投给主理人团队 steward 收件箱：
//
//   from: agent:facet-steward-team/<assignee>
//   to:   agent:facet-steward-team/steward
//   form: alert（有认领义务；steward 在收件箱 ack/resolve）
//
// 幂等：dedupeKey = `steward-duty:<duty>:<question fingerprint>`；同一问题在
// 未结案前重复出现只累加 occurrences，不刷屏。任何写失败都不改判词，只把
// 结果写进报告 `escalationDelivery`（queued:false + skipped/error）。

import { createEnvelope, dedupeFingerprint } from "./agent-message.js";
import { agentMessagePgUrl, createAgentMessageStore, openAgentMessageDb } from "./agent-message-store.js";

export const STEWARD_TEAM_AGENT_PREFIX = "agent:facet-steward-team/";
export const STEWARD_TEAM_STEWARD_ADDRESS = "agent:facet-steward-team/steward";

function text(v, max = 200) {
  return String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

/** Whether a validated duty verdict must be delivered to the steward inbox. */
export function escalationNeeded(output) {
  if (!output || typeof output !== "object") return false;
  return Boolean(output.escalate) || output.needsUserDecision === true;
}

/** The one-line question that identifies this escalation (also dedupe input). */
export function escalationQuestion(output) {
  if (!output || typeof output !== "object") return "";
  const esc = output.escalate && typeof output.escalate === "object" ? output.escalate : null;
  const reason = esc && typeof esc.reason === "string" && esc.reason.trim()
    ? esc.reason.trim()
    : (typeof output.summary === "string" ? output.summary.trim() : "");
  return reason || "值守需要主理人跟进";
}

export function buildDutyEscalationEnvelope({
  duty,
  output,
  assignee = "planner",
  reportPath = null,
  taskId = null,
  now = Date.now(),
} = {}) {
  const status = typeof output?.status === "string" ? output.status : "unknown";
  const question = escalationQuestion(output);
  const esc = output?.escalate && typeof output.escalate === "object" ? output.escalate : null;
  const options = Array.isArray(esc?.options)
    ? esc.options.map((o) => (typeof o === "string" ? o : text(o?.label ?? o?.value ?? JSON.stringify(o), 160))).filter(Boolean)
    : [];
  const fromId = text(assignee || "planner", 80).replace(/\s+/g, "-");
  const title = `值守升级：${text(duty || "duty", 40)}（${status}）${text(question, 120)}`;
  const body = [
    `duty: ${text(duty || "unknown", 80)}`,
    `status: ${status}`,
    `assignee: ${fromId}`,
    `needsUserDecision: ${output?.needsUserDecision === true}`,
    `question: ${question}`,
    options.length > 0 ? `options:\n${options.map((o, i) => `  ${String.fromCharCode(65 + i)}. ${o}`).join("\n")}` : "",
    `summary: ${text(output?.summary, 1200)}`,
    reportPath ? `report: ${reportPath}` : "",
    taskId ? `task: ${taskId}` : "",
  ].filter(Boolean).join("\n");
  const refs = [
    `duty:${text(duty || "unknown", 80)}`,
    `agent:${fromId}`,
    ...(reportPath ? [`report:${reportPath}`] : []),
    ...(taskId ? [`task:${taskId}`] : []),
  ];
  const envelope = createEnvelope({
    from: `${STEWARD_TEAM_AGENT_PREFIX}${fromId}`,
    to: STEWARD_TEAM_STEWARD_ADDRESS,
    form: "alert",
    title,
    body,
    refs,
    priority: output?.needsUserDecision === true ? "high" : "normal",
    dedupeKey: `steward-duty:${text(duty || "unknown", 40)}:${dedupeFingerprint(`${question}\n${JSON.stringify(options)}`)}`,
  }, { now });
  return {
    envelope,
    summary: {
      to: STEWARD_TEAM_STEWARD_ADDRESS,
      title: envelope.title,
      dedupeKey: envelope.dedupeKey,
      priority: envelope.priority,
    },
  };
}

/**
 * Deliver one escalation into agent_messages. Never throws.
 * Accepts an injected `store` (tests) or `sqlitePath`; otherwise uses the shared
 * PG target from `agentMessagePgUrl(env)`. No target configured → skipped, and
 * the caller keeps the duty verdict untouched.
 */
export function recordDutyEscalation({
  duty,
  output,
  assignee = "planner",
  reportPath = null,
  taskId = null,
  env = process.env,
  now = Date.now(),
  store = null,
  sqlitePath = null,
} = {}) {
  if (!escalationNeeded(output)) {
    return { ok: true, queued: false, skipped: "no-escalation-requested" };
  }
  const { envelope, summary } = buildDutyEscalationEnvelope({
    duty, output, assignee, reportPath, taskId, now,
  });
  try {
    let targetStore = store;
    let backend = "injected";
    if (!targetStore) {
      if (!sqlitePath && !agentMessagePgUrl(env)) {
        return { ok: true, queued: false, skipped: "no-message-store", ...summary };
      }
      const opened = openAgentMessageDb({ env, sqlitePath });
      backend = opened.backend;
      targetStore = createAgentMessageStore(opened.db);
    }
    targetStore.ensureSchema();
    const res = targetStore.insert(envelope);
    return {
      ok: true,
      queued: true,
      backend,
      created: res.created === true,
      merged: res.merged === true,
      id: res.message?.id ?? envelope.id,
      occurrences: res.message?.occurrences ?? 1,
      state: res.message?.state ?? envelope.state,
      ...summary,
    };
  } catch (err) {
    return {
      ok: false,
      queued: false,
      error: String(err?.message ?? err).slice(0, 200),
      ...summary,
    };
  }
}