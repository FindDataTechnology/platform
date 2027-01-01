// ── Multi-perspective ledger projection (perspective-ledger/1) ──────────────
//
// One authoritative event/obligation stream, several read perspectives:
//   · all_tasks — cross-task summary for an operator/agent entering the system
//   · task      — one long-running narrative (objective, stage, blockers, decisions)
//   · change    — one Tide change / work item thread
//
// Agent-to-agent interaction is structured (request / offer / handoff /
// objection / decision / ack) instead of free-form chat, so obligations and
// evidence stay queryable in every perspective. No second message ledger is
// created here; rows are persisted by harness-layer-store and projected
// together with Work Narrative events.

import crypto from "node:crypto";

export const PERSPECTIVE_LEDGER_SCHEMA = "perspective-ledger/1";
export const AGENT_INTERACTION_SCHEMA = "agent-interaction/1";
export const INTERACTION_INTENTS = Object.freeze(["request", "offer", "handoff", "objection", "decision", "ack"]);
export const INTERACTION_STATUSES = Object.freeze(["open", "acked", "resolved", "closed"]);

export class PerspectiveLedgerError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = "PerspectiveLedgerError";
    this.code = code;
    if (details) this.details = details;
  }
}

function asArray(v) {
  return Array.isArray(v) ? v : [];
}

function text(v) {
  return typeof v === "string" ? v.trim() : "";
}

function uniqueStrings(list) {
  const out = [];
  const seen = new Set();
  for (const item of asArray(list)) {
    const s = text(item);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

function stableJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  return `{${Object.keys(value)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`)
    .join(",")}}`;
}

function sha1(value) {
  return crypto.createHash("sha1").update(stableJson(value)).digest("hex");
}

export function normalizeAgentInteraction(raw = {}, { now = Date.now() } = {}) {
  const tenantId = text(raw.tenantId ?? raw.tenant_id) || "default";
  const projectId = text(raw.projectId ?? raw.project_id) || "default";
  const intent = text(raw.intent);
  const summary = text(raw.summary ?? raw.title ?? raw.body);
  const fromRaw = raw.from && typeof raw.from === "object" ? raw.from : raw;
  const from = {
    agentId: text(fromRaw.agentId ?? fromRaw.agent_id ?? raw.fromAgent ?? raw.from_agent),
    role: text(fromRaw.role ?? raw.fromRole ?? raw.from_role) || null,
    harness: text(fromRaw.harness ?? raw.fromHarness ?? raw.from_harness) || null,
  };
  const toRaw = raw.to && typeof raw.to === "object" ? raw.to : {};
  const to = raw.to
    ? {
        agentId: text(toRaw.agentId ?? toRaw.agent_id ?? raw.toAgent ?? raw.to_agent) || null,
        role: text(toRaw.role ?? raw.toRole ?? raw.to_role) || null,
        harness: text(toRaw.harness ?? raw.toHarness ?? raw.to_harness) || null,
      }
    : null;
  const evidenceRefs = uniqueStrings(raw.evidenceRefs ?? raw.evidence_refs ?? raw.evidence);
  if (!INTERACTION_INTENTS.includes(intent)) {
    throw new PerspectiveLedgerError("INTERACTION_INTENT_INVALID", `intent 必须是 ${INTERACTION_INTENTS.join("/")}（实际 ${intent || "空"}）`);
  }
  if (!from.agentId) throw new PerspectiveLedgerError("INTERACTION_FROM_MISSING", "交互必须带 from.agentId");
  if (!summary) throw new PerspectiveLedgerError("INTERACTION_SUMMARY_MISSING", "交互必须带 summary");
  if (["decision", "objection"].includes(intent) && evidenceRefs.length === 0) {
    throw new PerspectiveLedgerError("INTERACTION_EVIDENCE_MISSING", `${intent} 类型交互必须带 evidenceRefs`);
  }
  const narrativeId = text(raw.narrativeId ?? raw.narrative_id) || null;
  const changeId = text(raw.changeId ?? raw.change_id) || null;
  const taskId = text(raw.taskId ?? raw.task_id) || null;
  const createdAt = Number(raw.createdAt ?? raw.created_at ?? now) || now;
  const obligationRaw = raw.obligation && typeof raw.obligation === "object" ? raw.obligation : null;
  const status = text(raw.status) || (intent === "ack" ? "acked" : intent === "decision" ? "resolved" : "open");
  if (!INTERACTION_STATUSES.includes(status)) {
    throw new PerspectiveLedgerError("INTERACTION_STATUS_INVALID", `status 必须是 ${INTERACTION_STATUSES.join("/")}`);
  }
  const idSeed = text(raw.interactionId ?? raw.interaction_id) || sha1({ tenantId, projectId, from, to, intent, summary, narrativeId, changeId, taskId, createdAt }).slice(0, 24);
  return {
    schema: AGENT_INTERACTION_SCHEMA,
    interactionId: idSeed.startsWith("ia:") ? idSeed : `ia:${idSeed}`,
    tenantId,
    projectId,
    narrativeId,
    changeId,
    taskId,
    from,
    to,
    intent,
    summary,
    details: raw.details && typeof raw.details === "object" ? raw.details : null,
    evidenceRefs,
    obligation: obligationRaw
      ? {
          id: text(obligationRaw.id) || `ob:${idSeed}`,
          assignee: text(obligationRaw.assignee) || to?.agentId || null,
          dueAt: obligationRaw.dueAt ?? obligationRaw.due_at ?? null,
          status: text(obligationRaw.status) || "open",
        }
      : null,
    status,
    createdAt,
    updatedAt: createdAt,
    ackedAt: status === "acked" || status === "resolved" || status === "closed" ? Number(raw.ackedAt ?? raw.acked_at ?? createdAt) || createdAt : null,
  };
}

function eventSignal(ev) {
  const kind = text(ev?.kind);
  const title = text(ev?.title);
  const body = text(ev?.body);
  const hay = `${kind} ${title} ${body}`.toLowerCase();
  return {
    eventId: ev?.eventId ?? ev?.event_id ?? null,
    seq: ev?.seq ?? null,
    kind,
    title,
    body,
    severity: ev?.severity ?? "info",
    createdAt: ev?.createdAt ?? ev?.created_at ?? null,
    evidence: asArray(ev?.evidence),
    refs: asArray(ev?.refs),
    isDecision: /decision|决策|拍板|approved|rejected|accept/.test(hay),
    isBlocker: ev?.severity === "error" || ev?.severity === "warn" || /block|阻塞|受阻|failed|error/.test(hay),
    isOpenQuestion: /question|问题|待拍板|未决|pending/.test(hay),
  };
}

function narrativeSummary(n, events, interactions) {
  const signals = asArray(events).map(eventSignal);
  const openInteractions = asArray(interactions).filter((i) => i.status === "open" || i.status === "acked");
  return {
    narrativeId: n?.narrativeId ?? n?.narrative_id ?? null,
    title: n?.title ?? null,
    kind: n?.kind ?? null,
    subjectId: n?.subjectId ?? n?.subject_id ?? null,
    status: n?.status ?? "unknown",
    phase: n?.phase ?? null,
    objective: n?.objective ?? null,
    summary: n?.summary ?? null,
    eventCount: signals.length,
    recentEvents: signals.slice(-12).map(({ isDecision: _d, isBlocker: _b, isOpenQuestion: _q, ...e }) => e),
    decisions: signals.filter((s) => s.isDecision).slice(-8).map((s) => ({ eventId: s.eventId, title: s.title, body: s.body, createdAt: s.createdAt })),
    blockers: signals.filter((s) => s.isBlocker).slice(-8).map((s) => ({ eventId: s.eventId, title: s.title, severity: s.severity, createdAt: s.createdAt })),
    openQuestions: signals.filter((s) => s.isOpenQuestion).slice(-8).map((s) => ({ eventId: s.eventId, title: s.title, createdAt: s.createdAt })),
    openInteractions: openInteractions.map((i) => ({
      interactionId: i.interactionId,
      intent: i.intent,
      from: i.from?.agentId ?? null,
      to: i.to?.agentId ?? null,
      summary: i.summary,
      obligation: i.obligation ?? null,
      status: i.status,
    })),
    pendingInteractionCount: openInteractions.length,
    updatedAt: n?.updatedAt ?? n?.updated_at ?? null,
  };
}

export function projectPerspective({
  scope = "all_tasks",
  targetId = null,
  narratives = [],
  eventsByNarrative = {},
  interactions = [],
} = {}) {
  const evMap = eventsByNarrative instanceof Map ? eventsByNarrative : new Map(Object.entries(eventsByNarrative || {}));
  const narrativeList = asArray(narratives);
  const interactionList = asArray(interactions);
  const taskByNarrative = new Map();
  for (const n of narrativeList) {
    const id = n?.narrativeId ?? n?.narrative_id;
    if (!id) continue;
    const events = asArray(evMap.get(id));
    const related = interactionList.filter((i) => i.narrativeId === id);
    taskByNarrative.set(id, narrativeSummary(n, events, related));
  }
  const tasks = [...taskByNarrative.values()];
  const byStatus = {};
  for (const t of tasks) byStatus[t.status] = (byStatus[t.status] ?? 0) + 1;
  const openCount = interactionList.filter((i) => i.status === "open").length;

  if (scope === "all_tasks" || !scope) {
    return {
      schema: PERSPECTIVE_LEDGER_SCHEMA,
      scope: "all_tasks",
      targetId: null,
      summary: {
        tasks: tasks.length,
        active: byStatus.active ?? 0,
        blocked: byStatus.blocked ?? 0,
        completed: byStatus.completed ?? 0,
        byStatus,
        openInteractions: openCount,
      },
      tasks: tasks
        .slice()
        .sort((a, b) => Number(b.pendingInteractionCount) - Number(a.pendingInteractionCount) || String(a.narrativeId).localeCompare(String(b.narrativeId))),
      interactions: interactionList.slice(-30),
    };
  }

  let task = null;
  if (scope === "task") {
    task = taskByNarrative.get(String(targetId ?? "")) ?? null;
  } else if (scope === "change") {
    const id = String(targetId ?? "");
    const exactId = id.startsWith("change:") ? id : `change:${id}`;
    task = taskByNarrative.get(exactId) ?? tasks.find((t) => t.kind === "change" && (t.subjectId === id || t.narrativeId === id)) ?? null;
    if (!task) {
      const related = interactionList.filter((i) => i.changeId === id);
      task = {
        narrativeId: exactId,
        title: id,
        kind: "change",
        subjectId: id,
        status: "unknown",
        phase: null,
        objective: null,
        summary: null,
        eventCount: 0,
        recentEvents: [],
        decisions: [],
        blockers: [],
        openQuestions: [],
        openInteractions: related.filter((i) => i.status === "open" || i.status === "acked"),
        pendingInteractionCount: related.filter((i) => i.status === "open" || i.status === "acked").length,
        updatedAt: null,
      };
    }
  } else {
    throw new PerspectiveLedgerError("PERSPECTIVE_SCOPE_INVALID", `scope 必须是 all_tasks / task / change（实际 ${scope}）`);
  }
  if (!task && scope === "task") {
    throw new PerspectiveLedgerError("PERSPECTIVE_NOT_FOUND", `找不到叙事视角：${targetId}`);
  }
  const relatedInteractions = interactionList.filter((i) => {
    if (scope === "change" && (i.changeId === targetId || i.narrativeId === task.narrativeId)) return true;
    return i.narrativeId === task.narrativeId;
  });
  return {
    schema: PERSPECTIVE_LEDGER_SCHEMA,
    scope,
    targetId,
    task,
    interactions: relatedInteractions.slice(-50),
  };
}

export function renderPerspectiveMarkdown(p) {
  if (!p || p.schema !== PERSPECTIVE_LEDGER_SCHEMA) return "";
  const lines = [];
  if (p.scope === "all_tasks") {
    lines.push("# 全任务视角（perspective-ledger/1）", "");
    lines.push(`任务数 ${p.summary.tasks} · 进行中 ${p.summary.active} · 受阻 ${p.summary.blocked} · 待处理交互 ${p.summary.openInteractions}`, "");
    for (const t of p.tasks.slice(0, 20)) {
      lines.push(`- ${t.narrativeId} · ${t.title ?? ""} · ${t.status}/${t.phase ?? "-"} · 待处理交互 ${t.pendingInteractionCount}`);
    }
    return `${lines.join("\n").trimEnd()}\n`;
  }
  const t = p.task;
  lines.push(`# ${p.scope === "change" ? "单变更视角" : "单任务视角"}：${t.title ?? t.narrativeId}`, "");
  lines.push(`- narrative ${t.narrativeId} · ${t.status}/${t.phase ?? "-"} · events ${t.eventCount}`);
  if (t.objective) lines.push(`- 目标：${t.objective}`);
  if (t.summary) lines.push(`- 摘要：${t.summary}`);
  for (const [label, items] of [["最近事件", t.recentEvents], ["决策", t.decisions], ["阻塞", t.blockers], ["未决问题", t.openQuestions]]) {
    if (!items?.length) continue;
    lines.push("", `## ${label}`);
    for (const item of items.slice(-8)) lines.push(`- ${item.title ?? item.eventId ?? ""}${item.body ? ` — ${item.body}` : ""}`);
  }
  if (p.interactions?.length) {
    lines.push("", "## 智能体交互");
    for (const i of p.interactions.slice(-12)) {
      lines.push(`- [${i.intent}] ${i.from?.agentId ?? "?"} → ${i.to?.agentId ?? "all"} · ${i.summary} (${i.status})${i.evidenceRefs?.length ? ` [${i.evidenceRefs[0]}]` : ""}`);
    }
  }
  return `${lines.join("\n").trimEnd()}\n`;
}