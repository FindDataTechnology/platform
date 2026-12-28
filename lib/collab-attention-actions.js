// ── Collab attention action orchestrator (collab-attention/1) ───────────────
//
// One closed loop for approve / reject / assign:
//   1. permission (owner / collaboration owner / RBAC update on the resource)
//   2. idempotent action claim (stable actionId; repeated action returns the
//      first decision and writes nothing twice)
//   3. write back to the authoritative source ledger when the kind has one
//      (standard revision approve/reject, Goal resume on approve, fleet alert
//      resolve)
//   4. index the action, update the item, write the decision record into the
//      agent_messages ledger (link the source alert when it is a fleet alert)
//   5. append a narrative event and sync the narrative's Zhiyu topic
//
// No second approval/message ledger: agent_messages remains the obligation /
// decision record ledger; narratives remain the continuous work timeline.

import { randomBytes } from "node:crypto";
import { createEnvelope } from "./agent-message.js";
import {
  ATTENTION_ACTIONS,
  ATTENTION_KIND_LABELS,
  COLLAB_ATTENTION_ACTION_SCHEMA,
  CollabAttentionError,
  attentionActionId,
  attentionOverdue,
  attentionEventId,
  attentionNarrativeKindForId,
  normalizeAttentionActor,
  normalizeAttentionItem,
  resolveAttentionPermission,
} from "./collab-attention.js";
import { resumeGoal as defaultResumeGoal } from "./goal-loop-controller.js";

// Lazy: work-narrative-topic pulls the zhiyu store (better-sqlite3) at import
// time; keeping it dynamic makes this module importable in thin test envs
// while topic sync stays identical whenever a topicSink is supplied.
async function syncNarrativeTopicLazy(args) {
  const { syncNarrativeTopic } = await import("./work-narrative-topic.js");
  return syncNarrativeTopic(args);
}

function safeAddressId(id, fallback = "collab-attention") {
  const cleaned = String(id ?? "").replace(/\s+/g, "_").replace(/^:+|:+$/g, "").slice(0, 120);
  return cleaned || fallback;
}

export function messageAddressForActor(id) {
  const raw = String(id ?? "").trim();
  if (/^(user|agent|role|team|topic):/.test(raw)) {
    const [kind, ...rest] = raw.split(":");
    return `${kind}:${safeAddressId(rest.join(":"))}`;
  }
  return `user:${safeAddressId(raw, "collab-owner")}`;
}

export function messageAddressForOwner(id, fallback = "agent:facet-steward-team/steward") {
  const raw = String(id ?? "").trim();
  if (!raw) return fallback;
  if (/^(user|agent|role|team|topic):/.test(raw)) {
    const [kind, ...rest] = raw.split(":");
    return `${kind}:${safeAddressId(rest.join(":"))}`;
  }
  if (raw.includes("@")) return `user:${safeAddressId(raw)}`;
  if (raw.startsWith("facet-steward-team/")) return `agent:${safeAddressId(raw)}`;
  return `role:${safeAddressId(raw)}`;
}

export function attentionDecisionLabel(action) {
  if (action === "approve") return "批准";
  if (action === "reject") return "拒绝";
  if (action === "assign") return "指派";
  return action;
}

function effectiveSourcePolicies({ item, actor, policies = [], collaborationOwners = [] }) {
  const list = Array.isArray(policies) ? [...policies] : [];
  const actorId = actor?.id;
  if (actorId && (collaborationOwners.includes(actorId) || (actor.email && collaborationOwners.includes(actor.email)))) {
    const resource = item.kind === "standard_revision" && item.metadata?.standardId
      ? `standard:${item.metadata.standardId}`
      : `attention:${item.itemId}`;
    list.push({
      id: "collab-attention-owner",
      principal: { kind: actor.kind && actor.kind !== "user" ? actor.kind : "user", id: String(actorId).replace(/^user:/, "") },
      resource,
      actions: ["update"],
      effect: "allow",
      mode: "enforce",
    });
  }
  return list;
}

async function ensureAttentionNarrative({ narrativeStore, item, now }) {
  if (!narrativeStore) return null;
  const narrativeId = item.narrativeId || `work:attention:${item.itemId}`;
  const existing = await narrativeStore.getNarrative(narrativeId);
  if (existing) return existing;
  const { kind, subjectId } = attentionNarrativeKindForId(narrativeId);
  await narrativeStore.upsertNarrative({
    narrativeId,
    kind,
    subjectId,
    space: item.kind === "manual_request" ? "collab-attention" : null,
    title: `${ATTENTION_KIND_LABELS[item.kind] ?? "待拍板"}：${item.title}`.slice(0, 180),
    objective: `为待拍板项 ${item.itemId} 保留请求、拍板与升级时间线`,
    status: "active",
    phase: item.status,
    summary: item.summary || item.sourceRef,
    nextAction: item.status === "pending" ? "等待负责人拍板" : "已拍板",
    evidence: [
      { kind: "attention", label: "待拍板项", value: item.itemId },
      { kind: "source", label: "来源", value: item.sourceRef },
    ],
    metadata: {
      attentionItemId: item.itemId,
      attentionKind: item.kind,
      sourceRef: item.sourceRef,
      owner: item.owner,
      createdAt: item.createdAt,
      updatedAt: now,
    },
    createdAt: item.createdAt,
    updatedAt: now,
  });
  return narrativeStore.getNarrative(narrativeId);
}

async function writeDecisionAgentMessage({ agentMessageStore, item, action, actor, reason, target, actionId, now }) {
  if (!agentMessageStore) return { messageId: null, created: false };
  const label = attentionDecisionLabel(action);
  const title = `拍板${label}：${item.title}`.slice(0, 180);
  const lines = [
    `${actor.id} 对 attention item ${item.itemId} 执行 ${action}`,
    `来源：${item.kind} · ${item.sourceRef}`,
    ...(target ? [`指派给：${target}`] : []),
    ...(reason ? [`理由：${reason}`] : []),
  ];
  const envelope = createEnvelope({
    from: messageAddressForActor(actor.id),
    to: messageAddressForOwner(target || item.assignee || item.owner),
    form: "notice",
    title,
    body: lines.join("\n"),
    refs: [
      `attention:${item.itemId}`,
      item.sourceRef,
      ...(item.narrativeId ? [`narrative:${item.narrativeId}`] : []),
    ],
    dedupeKey: `attention:${actionId}`.slice(0, 200),
    priority: item.priority === "urgent" ? "high" : item.priority,
  }, { now });
  const inserted = await Promise.resolve(agentMessageStore.insert(envelope));
  const message = inserted?.message ?? (typeof agentMessageStore.getById === "function" ? agentMessageStore.getById(envelope.id) : null);
  const messageId = message?.id ?? inserted?.message?.id ?? envelope.id;
  if (message && !["resolved", "expired"].includes(message.state)) {
    await Promise.resolve(agentMessageStore.transition(messageId, "resolved", {
      by: messageAddressForActor(actor.id),
      note: `${label}${reason ? `：${reason}` : ""}`,
      now,
    }));
  }
  return { messageId, created: Boolean(inserted?.created) };
}

async function applySourceAction({
  item,
  action,
  actor,
  reason,
  target,
  standardsStore,
  goalStore,
  admPlanStore,
  agentMessageStore,
  narrativeStore,
  resumeGoal,
  policies,
  collaborationOwners,
  now,
}) {
  if (item.kind === "standard_revision" && (action === "approve" || action === "reject")) {
    if (!standardsStore) {
      throw new CollabAttentionError("COLLAB_ATTENTION_SOURCE_UNAVAILABLE", "标准修订拍板需要 standardsStore");
    }
    const { standardId, revisionId } = item.metadata ?? {};
    if (!standardId || !revisionId) {
      throw new CollabAttentionError("COLLAB_ATTENTION_INVALID", "standard_revision item 缺少 standardId/revisionId");
    }
    const approver = { kind: actor.kind && actor.kind !== "user" ? actor.kind : "user", id: actor.id, email: actor.email ?? null };
    const args = {
      revisionId,
      approver,
      reason,
      policies: effectiveSourcePolicies({ item, actor, policies, collaborationOwners }),
      narrativeStore,
      now,
    };
    const res = action === "approve"
      ? await standardsStore.approveRevision(args)
      : await standardsStore.rejectRevision(args);
    return {
      sourceResult: {
        type: "standard_revision",
        standardId,
        revisionId,
        decision: action === "approve" ? "approved" : "rejected",
        activeVersion: res?.standard?.activeVersion ?? null,
        revisionStatus: res?.revision?.status ?? null,
      },
      agentMessageId: null,
    };
  }
  if (item.kind === "goal_decision" && action === "approve") {
    const goalId = item.metadata?.goalId;
    if (!goalId) throw new CollabAttentionError("COLLAB_ATTENTION_INVALID", "goal_decision item 缺少 goalId");
    if (!goalStore) throw new CollabAttentionError("COLLAB_ATTENTION_SOURCE_UNAVAILABLE", "Goal 拍板需要 goalStore");
    const resume = typeof resumeGoal === "function" ? resumeGoal : defaultResumeGoal;
    try {
      const view = await resume({ store: goalStore, goalId, now });
      return {
        sourceResult: { type: "goal_decision", goalId, resumed: true, status: view?.goal?.status ?? "active" },
        agentMessageId: null,
      };
    } catch (err) {
      if (err?.code === "GOAL_NOT_PAUSED") {
        return {
          sourceResult: { type: "goal_decision", goalId, resumed: false, skipped: "GOAL_NOT_PAUSED" },
          agentMessageId: null,
        };
      }
      throw err;
    }
  }
  if (item.kind === "fleet_escalation" && (action === "approve" || action === "reject")) {
    const sourceMessageId = item.metadata?.agentMessageId;
    let agentMessageId = sourceMessageId ?? null;
    let sourceResolved = false;
    if (agentMessageStore && sourceMessageId && typeof agentMessageStore.getById === "function") {
      const msg = await Promise.resolve(agentMessageStore.getById(sourceMessageId));
      if (msg && !["resolved", "expired"].includes(msg.state)) {
        try {
          await Promise.resolve(agentMessageStore.transition(sourceMessageId, "resolved", {
            by: messageAddressForActor(actor.id),
            note: `${attentionDecisionLabel(action)}${reason ? `：${reason}` : ""}`,
            now,
          }));
          sourceResolved = true;
        } catch (err) {
          if (err?.code !== "illegal_transition") throw err;
        }
      }
    }
    return {
      sourceResult: { type: "fleet_escalation", agentMessageId, sourceResolved },
      agentMessageId,
    };
  }
  if (item.kind === "adm.resource_plan" && (action === "approve" || action === "reject")) {
    const planId = String(item.metadata?.planId ?? "").trim();
    if (!planId) {
      throw new CollabAttentionError("COLLAB_ATTENTION_INVALID", "adm.resource_plan item 缺少 planId");
    }
    if (!admPlanStore || typeof admPlanStore.decideResourcePlan !== "function") {
      throw new CollabAttentionError(
        "COLLAB_ATTENTION_SOURCE_UNAVAILABLE",
        "ADM 资源计划拍板需要 admPlanStore（resource-plan 账本）",
      );
    }
    const res = await admPlanStore.decideResourcePlan({
      planId,
      action,
      actor: actor.id,
      reason,
      now,
    });
    return {
      sourceResult: {
        type: "adm.resource_plan",
        planId,
        action,
        planStatus: res?.plan?.status ?? null,
        decisionId: res?.decision?.decisionId ?? null,
        idempotent: Boolean(res?.idempotent),
      },
      agentMessageId: null,
    };
  }
  return { sourceResult: { type: item.kind, recorded: true }, agentMessageId: null };
}

/**
 * Execute one attention action (approve / reject / assign) with idempotency.
 * Returns `{ item, action, idempotent, narrative, topicSync, agentMessageId, sourceResult }`.
 */
export async function decideAttentionItem({
  store,
  narrativeStore = null,
  topicSink = null,
  agentMessageStore = null,
  standardsStore = null,
  goalStore = null,
  admPlanStore = null,
  resumeGoal = null,
  itemId,
  action,
  actor,
  reason = null,
  assignee = null,
  policies = [],
  collaborationOwners = ["owner@local"],
  now = Date.now(),
} = {}) {
  if (!store) throw new CollabAttentionError("COLLAB_ATTENTION_INVALID", "decideAttentionItem 需要 store");
  const ts = Number(typeof now === "function" ? now() : now);
  const principal = normalizeAttentionActor(actor);
  if (!principal) throw new CollabAttentionError("COLLAB_ATTENTION_ACTOR_REQUIRED", "拍板动作需要已认证的 actor");
  if (!ATTENTION_ACTIONS.includes(action)) {
    throw new CollabAttentionError("COLLAB_ATTENTION_INVALID", `未知 attention action：${action}`);
  }
  const target = action === "assign" ? String(assignee ?? "").trim() : null;
  if (action === "assign" && !target) {
    throw new CollabAttentionError("COLLAB_ATTENTION_INVALID", "指派需要 assignee");
  }
  const cleanReason = reason == null ? null : String(reason).trim().slice(0, 1000) || null;
  const item = await store.getItem(itemId);
  if (!item) throw new CollabAttentionError("COLLAB_ATTENTION_NOT_FOUND", `attention item 不存在：${itemId}`, { itemId });
  const actionId = attentionActionId(item.itemId, action, target);

  // Terminal item: repeated identical action returns the first decision; any
  // other action is a conflict (409), never a silent success.
  if (item.status !== "pending") {
    const existing = await store.getAction(actionId);
    if (existing) {
      return {
        item,
        action: existing,
        idempotent: true,
        narrative: null,
        topicSync: null,
        agentMessageId: item.agentMessageId ?? existing.agentMessageId ?? null,
        sourceResult: existing.metadata?.sourceResult ?? null,
      };
    }
    throw new CollabAttentionError(
      "COLLAB_ATTENTION_ALREADY_DECIDED",
      `attention item ${item.itemId} 已处于 ${item.status}（${item.decisionAction ?? "source_resolved"}）`,
      { itemId: item.itemId, status: item.status, decisionAction: item.decisionAction ?? null },
    );
  }

  const permission = resolveAttentionPermission({ item, actor: principal, policies, collaborationOwners });
  if (!permission.actionable) {
    throw new CollabAttentionError(
      "COLLAB_ATTENTION_FORBIDDEN",
      `主体 ${principal.id} 无权对 ${item.itemId} 执行 ${action}（${permission.reason}）`,
      { itemId: item.itemId, actorId: principal.id, permission },
    );
  }

  // Idempotent claim: repeated action after a completed run short-circuits
  // before any second source write, message or narrative event.
  const existingBefore = await store.getAction(actionId);
  if (existingBefore) {
    return {
      item,
      action: existingBefore,
      idempotent: true,
      narrative: null,
      topicSync: null,
      agentMessageId: existingBefore.agentMessageId ?? null,
      sourceResult: existingBefore.metadata?.sourceResult ?? null,
    };
  }

  // Apply source ledger write first; if it fails, no action record remains.
  let source = { sourceResult: { type: item.kind, recorded: true }, agentMessageId: null };
  if (action !== "assign") {
    try {
      source = await applySourceAction({
        item,
        action,
        actor: principal,
        reason: cleanReason,
        target,
        standardsStore,
        goalStore,
        admPlanStore,
        agentMessageStore,
        narrativeStore,
        resumeGoal,
        policies,
        collaborationOwners,
        now: ts,
      });
    } catch (err) {
      // A concurrent identical request may already have claimed the action.
      const raced = await store.getAction(actionId);
      if (raced) {
        const latest = await store.getItem(itemId);
        return {
          item: latest,
          action: raced,
          idempotent: true,
          narrative: null,
          topicSync: null,
          agentMessageId: raced.agentMessageId ?? null,
          sourceResult: raced.metadata?.sourceResult ?? null,
        };
      }
      throw err;
    }
  }

  // Decision record in agent_messages (or the resolved fleet source alert).
  let messageId = source.agentMessageId ?? null;
  let messageCreated = false;
  const needsNotice = action === "assign" || item.kind !== "fleet_escalation";
  if (needsNotice) {
    const msg = await writeDecisionAgentMessage({
      agentMessageStore,
      item,
      action,
      actor: principal,
      reason: cleanReason,
      target,
      actionId,
      now: ts,
    });
    if (msg.messageId) messageId = msg.messageId;
    messageCreated = msg.created;
  }

  const claim = await store.recordAction({
    actionId,
    itemId: item.itemId,
    action,
    actor: principal.id,
    target,
    reason: cleanReason,
    agentMessageId: messageId,
    metadata: { sourceResult: source.sourceResult ?? null, messageCreated },
    now: ts,
  });
  if (!claim.created) {
    return {
      item: await store.getItem(itemId),
      action: claim.action,
      idempotent: true,
      narrative: null,
      topicSync: null,
      agentMessageId: claim.action?.agentMessageId ?? messageId,
      sourceResult: claim.action?.metadata?.sourceResult ?? source.sourceResult ?? null,
    };
  }

  let updated;
  try {
    updated = await store.applyItemAction({
      itemId: item.itemId,
      action,
      actor: principal.id,
      reason: cleanReason,
      assignee: target,
      agentMessageId: messageId,
      now: ts,
    });
  } catch (err) {
    await store.deleteAction(actionId).catch(() => {});
    throw err;
  }

  // Narrative event + Zhiyu topic sync.
  let narrative = null;
  let topicSync = null;
  if (narrativeStore) {
    try {
      await ensureAttentionNarrative({ narrativeStore, item: updated, now: ts });
      const label = attentionDecisionLabel(action);
      const narrativeId = updated.narrativeId || `work:attention:${updated.itemId}`;
      const eventId = attentionEventId(item.itemId, action, target);
      const result = await narrativeStore.appendEvent({
        narrativeId,
        eventId,
        kind: action === "approve" ? "attention_approved" : action === "reject" ? "attention_rejected" : "attention_assigned",
        severity: action === "approve" ? "success" : action === "reject" ? "warn" : "info",
        title: action === "assign" ? `指派：${updated.title} → ${target}` : `拍板${label}：${updated.title}`.slice(0, 300),
        body: [
          `${principal.id} ${label} ${updated.itemId}`,
          `来源：${updated.kind} · ${updated.sourceRef}`,
          target ? `指派给：${target}` : null,
          cleanReason ? `理由：${cleanReason}` : null,
          messageId ? `agent_messages：${messageId}` : null,
        ].filter(Boolean).join("\n"),
        evidence: [
          { kind: "attention", label: "队列项", value: updated.itemId },
          { kind: "source", label: "来源", value: updated.sourceRef },
          { kind: "actor", label: "拍板人", value: principal.id },
          ...(cleanReason ? [{ kind: "reason", label: "理由", value: cleanReason }] : []),
          ...(target ? [{ kind: "assignee", label: "指派给", value: target }] : []),
          ...(messageId ? [{ kind: "message", label: "决策记录", value: messageId }] : []),
          ...(source.sourceResult ? [{ kind: "source_result", label: "来源回写", value: JSON.stringify(source.sourceResult) }] : []),
        ],
        refs: [
          `attention:${updated.itemId}`,
          `source:${updated.sourceRef}`,
          ...(messageId ? [`agent_message:${messageId}`] : []),
          ...(updated.kind === "standard_revision" && updated.metadata?.revisionId ? [`revision:${updated.metadata.revisionId}`] : []),
        ],
        actor: principal.id,
        source: "collab-attention",
        sourceRef: updated.sourceRef,
        occurredAt: ts,
        meta: {
          itemId: updated.itemId,
          action,
          target,
          actionId,
          agentMessageId: messageId,
          profileId: updated.profileId,
          profileVersion: updated.profileVersion,
          sourceResult: source.sourceResult ?? null,
        },
      }, { now: ts });
      narrative = { narrativeId, eventId, inserted: result?.inserted === true };
      if (topicSink) {
        try {
          topicSync = await syncNarrativeTopicLazy({ narrativeStore, sink: topicSink, narrativeId, now: ts });
        } catch (err) {
          topicSync = { ok: false, narrativeId, error: String(err?.message ?? err).slice(0, 300) };
        }
      }
    } catch (err) {
      narrative = { narrativeId: updated.narrativeId, eventId: attentionEventId(item.itemId, action, target), error: String(err?.message ?? err).slice(0, 300) };
    }
  }

  const finalItem = (await store.getItem(item.itemId)) ?? updated;
  return {
    item: finalItem,
    action: claim.action,
    idempotent: false,
    narrative,
    topicSync,
    agentMessageId: messageId,
    sourceResult: source.sourceResult ?? null,
  };
}


/**
 * Create one manual-request attention item. Stable itemId when the caller
 * supplies one (idempotent); otherwise `manual:<time36>:<rand>`. Appends the
 * initial narrative event and syncs the topic when stores are present.
 */
export async function createManualAttentionItem({
  store,
  narrativeStore = null,
  topicSink = null,
  item = {},
  actor,
  profile = null,
  now = Date.now(),
} = {}) {
  if (!store) throw new CollabAttentionError("COLLAB_ATTENTION_INVALID", "createManualAttentionItem 需要 store");
  const principal = normalizeAttentionActor(actor);
  if (!principal) throw new CollabAttentionError("COLLAB_ATTENTION_ACTOR_REQUIRED", "人工请求需要已认证的 actor");
  const ts = Number(typeof now === "function" ? now() : now);
  const title = String(item.title ?? "").trim();
  if (!title) throw new CollabAttentionError("COLLAB_ATTENTION_INVALID", "人工请求 title 必填");
  const itemId = String(item.itemId ?? "").trim() || `manual:${ts.toString(36)}:${randomBytes(3).toString("hex")}`;
  const narrativeId = String(item.narrativeId ?? "").trim() || `work:attention:${itemId}`;
  const normalized = normalizeAttentionItem({
    ...item,
    itemId,
    kind: "manual_request",
    title,
    summary: item.summary ?? "",
    sourceRef: item.sourceRef || `manual:${principal.id}`,
    narrativeId,
    owner: item.owner || principal.id,
    priority: item.priority || "normal",
    createdAt: item.createdAt ?? ts,
    updatedAt: ts,
    metadata: { ...(item.metadata ?? {}), createdBy: principal.id },
  }, { profile, now: ts });
  const res = await store.upsertManualItem({ item: normalized, profile, now: ts });
  let narrative = null;
  let topicSync = null;
  if (res.created && narrativeStore) {
    try {
      await ensureAttentionNarrative({ narrativeStore, item: res.item, now: ts });
      const eventId = `attention:${res.item.itemId}:requested`;
      const ev = await narrativeStore.appendEvent({
        narrativeId,
        eventId,
        kind: "attention_requested",
        severity: "info",
        title: `新增待拍板请求：${title}`.slice(0, 300),
        body: [`${principal.id} 发起人工请求 ${res.item.itemId}`, res.item.summary, `负责人：${res.item.effectiveOwner ?? "—"}`].filter(Boolean).join("\n"),
        evidence: [
          { kind: "attention", label: "队列项", value: res.item.itemId },
          { kind: "actor", label: "发起人", value: principal.id },
        ],
        refs: [`attention:${res.item.itemId}`, `source:${res.item.sourceRef}`],
        actor: principal.id,
        source: "collab-attention",
        sourceRef: res.item.sourceRef,
        occurredAt: ts,
        meta: { itemId: res.item.itemId, action: "request", priority: res.item.priority, deadlineAt: res.item.deadlineAt },
      }, { now: ts });
      narrative = { narrativeId, eventId, inserted: ev?.inserted === true };
      if (topicSink) {
        try {
          topicSync = await syncNarrativeTopicLazy({ narrativeStore, sink: topicSink, narrativeId, now: ts });
        } catch (err) {
          topicSync = { ok: false, narrativeId, error: String(err?.message ?? err).slice(0, 300) };
        }
      }
    } catch (err) {
      narrative = { narrativeId, eventId: `attention:${res.item.itemId}:requested`, error: String(err?.message ?? err).slice(0, 300) };
    }
  }
  return { item: res.item, created: res.created, narrative, topicSync };
}

/**
 * Scan pending items past their SLA deadline and record one escalation per
 * item (level 1; UNIQUE(item_id, level) makes repeated scans idempotent).
 * Uses the effective profile passed in (default: system-default) and writes an
 * attention_escalated narrative event + topic sync for each newly escalated item.
 */
export async function scanAttentionEscalations({
  store,
  narrativeStore = null,
  topicSink = null,
  profile,
  now = Date.now(),
} = {}) {
  if (!store) throw new CollabAttentionError("COLLAB_ATTENTION_INVALID", "scanAttentionEscalations 需要 store");
  const ts = Number(typeof now === "function" ? now() : now);
  const items = await store.listItems({ status: "pending", limit: 500 });
  const overdue = [];
  let escalated = 0;
  let alreadyEscalated = 0;
  const errors = [];
  for (const item of items) {
    const { overdue: isOverdue, overdueMs } = attentionOverdue(item, ts);
    if (!isOverdue) continue;
    overdue.push(item.itemId);
    try {
      const res = await store.recordEscalation({ item, profile, level: 1, escalatedTo: item.assignee || item.owner || "collab-owner", now: ts });
      if (!res.created) {
        alreadyEscalated += 1;
        continue;
      }
      escalated += 1;
      if (narrativeStore) {
        try {
          const updated = (await store.getItem(item.itemId)) ?? item;
          await ensureAttentionNarrative({ narrativeStore, item: updated, now: ts });
          const narrativeId = updated.narrativeId || `work:attention:${updated.itemId}`;
          const eventId = `attention:${updated.itemId}:escalated:${res.escalation?.level ?? 1}`;
          await narrativeStore.appendEvent({
            narrativeId,
            eventId,
            kind: "attention_escalated",
            severity: "warn",
            title: `SLA 超时升级：${updated.title}`.slice(0, 300),
            body: [
              `${updated.itemId} 超过截止时间（SLA ${Math.round(Number(updated.slaMs ?? 0) / 60000)} 分钟，已超时 ${Math.round(overdueMs / 60000)} 分钟）`,
              `生效交互 profile：${profile?.profileId ?? "system-default"}@${profile?.profileVersion ?? "v1"}${profile?.profileFallback ? "（系统默认回退）" : ""}`,
              `升级至：${res.escalation?.escalatedTo ?? item.owner ?? "collab-owner"}`,
            ].join("\n"),
            evidence: [
              { kind: "attention", label: "队列项", value: updated.itemId },
              { kind: "sla", label: "SLA", value: `${Math.round(Number(updated.slaMs ?? 0) / 1000)}s` },
              { kind: "overdue", label: "超时", value: `${Math.round(overdueMs / 1000)}s` },
              { kind: "profile", label: "交互 profile", value: `${profile?.profileId ?? "system-default"}@${profile?.profileVersion ?? "v1"}` },
            ],
            refs: [`attention:${updated.itemId}`, `source:${updated.sourceRef}`, `escalation:${res.escalation?.escalationId ?? ""}`],
            actor: "system:collab-attention",
            source: "collab-attention",
            sourceRef: updated.sourceRef,
            occurredAt: ts,
            meta: {
              itemId: updated.itemId,
              escalationId: res.escalation?.escalationId ?? null,
              level: res.escalation?.level ?? 1,
              overdueMs,
              profileId: profile?.profileId ?? "system-default",
              profileVersion: profile?.profileVersion ?? "v1",
              profileFallback: Boolean(profile?.profileFallback ?? true),
            },
          }, { now: ts });
          if (topicSink) {
            try {
              await syncNarrativeTopicLazy({ narrativeStore, sink: topicSink, narrativeId, now: ts });
            } catch { /* best-effort topic sync; caller sees narrative event */ }
          }
        } catch (err) {
          errors.push({ itemId: item.itemId, error: String(err?.message ?? err).slice(0, 300) });
        }
      }
    } catch (err) {
      errors.push({ itemId: item.itemId, error: String(err?.message ?? err).slice(0, 300) });
    }
  }
  return { overdue: overdue.length, overdueItemIds: overdue, escalated, alreadyEscalated, errors };
}

export { COLLAB_ATTENTION_ACTION_SCHEMA };
