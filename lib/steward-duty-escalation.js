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
// 幂等：dedupeKey = `steward-duty:<duty>:<fingerprint>`；优先用 escalate.incidentKey
// 作为稳定事件键（同一未解决事件跨轮措辞/数字变化仍合并，只累加 occurrences），
// 没有 incidentKey 时退回原来的 question+options 指纹。任何写失败都不改判词，只把
// 结果写进报告 `escalationDelivery`（queued:false + skipped/error）。

import { createEnvelope, dedupeFingerprint } from "./agent-message.js";
import { agentMessagePgUrl, createAgentMessageStore, openAgentMessageDb } from "./agent-message-store.js";

export const STEWARD_TEAM_AGENT_PREFIX = "agent:facet-steward-team/";
export const STEWARD_TEAM_STEWARD_ADDRESS = "agent:facet-steward-team/steward";

function text(v, max = 200) {
  return String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

/** A stable, model-supplied incident slug (e.g. `tide-pump-stopped`).
 *  Changing ages/counts must never land in this value: the same unresolved
 *  incident keeps one dedupe key across rounds while its wording drifts. */
export function normalizeIncidentKey(raw) {
  const slug = text(raw, 80).toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[-._]+|[-._]+$/g, "");
  return slug.length >= 3 ? slug : "";
}

export function escalationIncidentKey(output) {
  const esc = output?.escalate && typeof output.escalate === "object" ? output.escalate : null;
  return normalizeIncidentKey(typeof esc?.incidentKey === "string" ? esc.incidentKey : "");
}

/** Incident key carried by a delivered escalation message (refs or body). */
export function dutyEscalationIncidentKey(msg) {
  const refs = Array.isArray(msg?.refs) ? msg.refs : [];
  for (const ref of refs) {
    if (typeof ref === "string" && ref.startsWith("incident:")) {
      const key = normalizeIncidentKey(ref.slice("incident:".length));
      if (key) return key;
    }
  }
  const m = /^incident:\s*([a-z0-9._-]+)\s*$/im.exec(String(msg?.body ?? ""));
  return m ? normalizeIncidentKey(m[1]) : "";
}

/** Open/acked escalations belonging to one duty (newest last via store order). */
export function listDutyEscalations({
  duty,
  states = ["open", "acked"],
  env = process.env,
  store = null,
  sqlitePath = null,
  limit = 1000,
} = {}) {
  const prefix = `steward-duty:${text(duty || "unknown", 40)}:`;
  let targetStore = store;
  if (!targetStore) {
    if (!sqlitePath && !agentMessagePgUrl(env)) return [];
    const opened = openAgentMessageDb({ env, sqlitePath });
    targetStore = createAgentMessageStore(opened.db);
  }
  targetStore.ensureSchema();
  return targetStore.listAll({ states, limit })
    .filter((m) => typeof m.dedupeKey === "string" && m.dedupeKey.startsWith(prefix));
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
  const incidentKey = escalationIncidentKey(output);
  const title = `值守升级：${text(duty || "duty", 40)}（${status}）${text(question, 120)}`;
  const body = [
    `duty: ${text(duty || "unknown", 80)}`,
    `status: ${status}`,
    `assignee: ${fromId}`,
    incidentKey ? `incident: ${incidentKey}` : "",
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
    ...(incidentKey ? [`incident:${incidentKey}`] : []),
    ...(reportPath ? [`report:${reportPath}`] : []),
    ...(taskId ? [`task:${taskId}`] : []),
  ];
  const dedupeBasis = incidentKey ? `incident:${incidentKey}` : `${question}\n${JSON.stringify(options)}`;
  const envelope = createEnvelope({
    from: `${STEWARD_TEAM_AGENT_PREFIX}${fromId}`,
    to: STEWARD_TEAM_STEWARD_ADDRESS,
    form: "alert",
    title,
    body,
    refs,
    priority: output?.needsUserDecision === true ? "high" : "normal",
    dedupeKey: `steward-duty:${text(duty || "unknown", 40)}:${dedupeFingerprint(dedupeBasis)}`,
  }, { now });
  return {
    envelope,
    summary: {
      to: STEWARD_TEAM_STEWARD_ADDRESS,
      title: envelope.title,
      dedupeKey: envelope.dedupeKey,
      ...(incidentKey ? { incidentKey } : {}),
      priority: envelope.priority,
    },
  };
}

/**
 * Close escalations for one duty that are no longer active.
 *
 * - A validated healthy round with no escalation closes every open/acked alert
 *   of this duty (pump recovered, disk freed, ...).
 * - A non-healthy round carrying `activeIncidents` (all incident keys still
 *   active this round, including escalate.incidentKey) closes only prior alerts
 *   whose incident key is absent from that list. Legacy alerts without an
 *   incident key are left for a healthy round.
 *
 * Only rows tagged with `steward-duty:<duty>:` are touched. Never throws;
 * failures land in `escalationResolution`.
 */
export function resolveDutyEscalationsOnHealthy({
  duty,
  output,
  env = process.env,
  now = Date.now(),
  store = null,
  sqlitePath = null,
} = {}) {
  const hasActiveIncidents = Array.isArray(output?.activeIncidents);
  if (!output || output.status !== "healthy") {
    if (!hasActiveIncidents) return { ok: true, resolved: 0, skipped: "not-healthy" };
  } else if (escalationNeeded(output) && !hasActiveIncidents) {
    return { ok: true, resolved: 0, skipped: "escalation-requested" };
  }
  try {
    let targetStore = store;
    let backend = "injected";
    if (!targetStore) {
      if (!sqlitePath && !agentMessagePgUrl(env)) {
        return { ok: true, resolved: 0, skipped: "no-message-store" };
      }
      const opened = openAgentMessageDb({ env, sqlitePath });
      backend = opened.backend;
      targetStore = createAgentMessageStore(opened.db);
    }
    targetStore.ensureSchema();
    const prefix = `steward-duty:${text(duty || "unknown", 40)}:`;
    const openAlerts = targetStore.listAll({ states: ["open", "acked"], limit: 1000 })
      .filter((m) => typeof m.dedupeKey === "string" && m.dedupeKey.startsWith(prefix));
    const active = new Set();
    if (hasActiveIncidents) {
      for (const raw of output.activeIncidents) {
        const key = normalizeIncidentKey(raw);
        if (key) active.add(key);
      }
      const current = escalationIncidentKey(output);
      if (current) active.add(current);
    }
    const healthyClosesAll = output.status === "healthy" && !escalationNeeded(output);
    const ids = [];
    for (const msg of openAlerts) {
      const incident = dutyEscalationIncidentKey(msg);
      if (!healthyClosesAll) {
        if (!hasActiveIncidents) continue;
        if (!incident) continue; // legacy fingerprint alert: only a healthy round closes it
        if (active.has(incident)) continue;
      }
      const note = healthyClosesAll
        ? `healthy ${text(duty || "duty", 40)} round at ${new Date(now).toISOString()}`
        : `incident ${incident} not active in ${text(duty || "duty", 40)} round at ${new Date(now).toISOString()}`;
      targetStore.transition(msg.id, "resolved", {
        now,
        by: STEWARD_TEAM_STEWARD_ADDRESS,
        note,
      });
      ids.push(msg.id);
    }
    return { ok: true, resolved: ids.length, backend, ...(ids.length ? { ids } : {}) };
  } catch (err) {
    return { ok: false, resolved: 0, error: String(err?.message ?? err).slice(0, 200) };
  }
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