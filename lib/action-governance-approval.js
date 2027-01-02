// ── Action Governance approval bridge（复用 collab-attention/1）────────────────
//
// 审批项是通用 attention 队列里的 `action_approval` kind：绑定 action / resource /
// paramsDigest / 人工审批要求 / 过期时间。人通过 `facet attention approve` 或
// 网页拍板；调用方拿 itemId 回到 governace.decide 校验，执行后消费（一次性）。

import { randomBytes } from "node:crypto";
import { normalizeAttentionItem, normalizeAttentionActor } from "./collab-attention.js";
import {
  ActionGovernanceError,
  DEFAULT_APPROVAL_TTL_MS,
  GOVERNANCE_APPROVE_PERMISSION,
  inferPrincipalKind,
} from "./action-governance.js";

export const ACTION_APPROVAL_REQUEST_SCHEMA = "action-approval-request/1";

function nonEmptyString(v) {
  return typeof v === "string" && v.trim().length > 0;
}

function toMs(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? Math.trunc(value) : null;
  const s = String(value).trim();
  if (/^-?\d+$/.test(s)) return Number(s);
  const parsed = Date.parse(s);
  return Number.isFinite(parsed) ? parsed : null;
}

function requestFromDecision(decision) {
  if (!decision || decision.schema !== "governance-decision/1") {
    throw new ActionGovernanceError("GOVERNANCE_DECISION_REQUIRED", "需要 governance-decision/1 决策结果");
  }
  if (decision.decision !== "require_approval") {
    throw new ActionGovernanceError("GOVERNANCE_APPROVAL_NOT_REQUIRED", `当前决策是 ${decision.decision}，不需要创建人工审批`, { decision: decision.decision });
  }
  return {
    action: decision.action,
    ability: decision.ability ?? null,
    resource: decision.resource,
    effect: decision.effect,
    paramsDigest: decision.paramsDigest,
    subject: decision.subject ?? null,
  };
}

function approvalTtlMs(decision) {
  const specs = decision?.requirements?.approvals ?? [];
  const ttls = specs.map((spec) => Number(spec.expiresInMs)).filter((n) => Number.isFinite(n) && n > 0);
  return ttls.length ? Math.min(...ttls) : DEFAULT_APPROVAL_TTL_MS;
}

export function buildActionApprovalItem({
  decision,
  request = null,
  requester,
  owner = null,
  title = null,
  summary = null,
  itemId = null,
  now = Date.now(),
} = {}) {
  const requestInfo = request
    ? {
        action: request.action,
        ability: request.ability ?? null,
        resource: request.resource,
        effect: request.effect ?? "reversible",
        paramsDigest: request.paramsDigest ?? decision?.paramsDigest ?? null,
        subject: request.subject ?? null,
      }
    : requestFromDecision(decision);
  if (!nonEmptyString(requestInfo.paramsDigest)) {
    throw new ActionGovernanceError("GOVERNANCE_INVALID", "审批请求需要 paramsDigest");
  }
  const principal = normalizeAttentionActor(requester);
  if (!principal) throw new ActionGovernanceError("GOVERNANCE_ACTOR_REQUIRED", "创建审批需要已认证的 requester");
  const ts = Number(now);
  const expiresAt = ts + approvalTtlMs(decision);
  const digestPart = requestInfo.paramsDigest.replace(/^sha256:/, "").slice(0, 16);
  const id = nonEmptyString(itemId)
    ? itemId.trim()
    : `action_approval:${digestPart}:${ts.toString(36)}:${randomBytes(3).toString("hex")}`;
  const reqs = Array.isArray(decision?.requirements?.approvals) ? decision.requirements.approvals : [];
  const defaultTitle = `动作审批：${requestInfo.action} @ ${requestInfo.resource}`;
  return normalizeAttentionItem({
    itemId: id,
    kind: "action_approval",
    title: title || defaultTitle,
    summary: summary || `动作 ${requestInfo.action} 作用于 ${requestInfo.resource}，等待人工审批；参数摘要 ${requestInfo.paramsDigest}`,
    sourceRef: `action:${requestInfo.action}`,
    narrativeId: `work:attention:${id}`,
    owner: owner || principal.id,
    priority: "high",
    createdAt: ts,
    updatedAt: ts,
    deadlineAt: expiresAt,
    metadata: {
      schema: ACTION_APPROVAL_REQUEST_SCHEMA,
      action: requestInfo.action,
      ability: requestInfo.ability,
      resource: requestInfo.resource,
      effect: requestInfo.effect,
      paramsDigest: requestInfo.paramsDigest,
      requiredApproval: reqs,
      requiredChecks: Array.isArray(decision?.requirements?.checks) ? decision.requirements.checks : [],
      modeIds: Array.isArray(decision?.modeIds) ? decision.modeIds : [],
      requestedBy: principal.id,
      requestedAt: ts,
      expiresAt,
    },
  }, { now: ts });
}

/** Persist an action approval item into the shared attention queue. */
export async function createActionApprovalItem({
  store,
  decision,
  request = null,
  requester,
  owner = null,
  title = null,
  summary = null,
  itemId = null,
  now = Date.now(),
} = {}) {
  if (!store || typeof store.upsertManualItem !== "function") {
    throw new ActionGovernanceError("GOVERNANCE_STORE_REQUIRED", "createActionApprovalItem 需要 attention store");
  }
  const item = buildActionApprovalItem({ decision, request, requester, owner, title, summary, itemId, now });
  const res = await store.upsertManualItem({ item, now: Number(now) });
  return { item: res.item, created: res.created };
}

/** Convert a persisted action_approval attention item into an engine approval record. */
export function attentionItemToApproval(item) {
  if (!item || item.kind !== "action_approval") return null;
  const meta = item.metadata ?? {};
  const reqs = Array.isArray(meta.requiredApproval) ? meta.requiredApproval : [];
  const permissions = [...new Set(reqs.map((r) => r?.permission).filter((p) => nonEmptyString(p)))];
  const permission = permissions.length === 1 ? permissions[0] : GOVERNANCE_APPROVE_PERMISSION;
  const approver = item.decisionActor ?? item.decision_actor ?? null;
  return {
    id: item.itemId,
    status: item.status,
    action: meta.action ?? null,
    ability: meta.ability ?? null,
    resource: meta.resource ?? null,
    paramsDigest: meta.paramsDigest ?? null,
    permission,
    approver,
    approverKind: approver ? inferPrincipalKind(approver) : null,
    approvedAt: toMs(item.decisionAt ?? item.decision_at),
    expiresAt: toMs(meta.expiresAt ?? item.deadlineAt),
    consumedAt: toMs(meta.consumedAt),
  };
}

export async function loadActionApproval({ store, itemId } = {}) {
  if (!store || typeof store.getItem !== "function") {
    throw new ActionGovernanceError("GOVERNANCE_STORE_REQUIRED", "loadActionApproval 需要 attention store");
  }
  const item = await store.getItem(String(itemId));
  if (!item) return { item: null, approval: null };
  if (item.kind !== "action_approval") {
    throw new ActionGovernanceError("GOVERNANCE_APPROVAL_KIND", `attention item ${itemId} 不是 action_approval（kind=${item.kind}）`);
  }
  return { item, approval: attentionItemToApproval(item) };
}

/** Mark an approved action item consumed (one-shot). Rejects non-approved/consumed items. */
export async function consumeActionApproval({ store, itemId, receipt = null, actor = null, now = Date.now() } = {}) {
  if (!store || typeof store.getItem !== "function" || typeof store.patchItemMetadata !== "function") {
    throw new ActionGovernanceError("GOVERNANCE_STORE_REQUIRED", "consumeActionApproval 需要支持 patchItemMetadata 的 attention store");
  }
  const item = await store.getItem(String(itemId));
  if (!item) throw new ActionGovernanceError("GOVERNANCE_APPROVAL_NOT_FOUND", `审批项不存在：${itemId}`);
  if (item.kind !== "action_approval") throw new ActionGovernanceError("GOVERNANCE_APPROVAL_KIND", `attention item ${itemId} 不是 action_approval`);
  if (item.status !== "approved") throw new ActionGovernanceError("GOVERNANCE_APPROVAL_NOT_APPROVED", `审批项 ${itemId} 状态为 ${item.status}，不能消费`);
  if (item.metadata?.consumedAt != null) throw new ActionGovernanceError("GOVERNANCE_APPROVAL_CONSUMED", `审批项 ${itemId} 已被消费`);
  const consumedAt = Number(now);
  const updated = await store.patchItemMetadata({
    itemId: item.itemId,
    patch: {
      consumedAt,
      consumedBy: actor ?? null,
      consumptionReceipt: receipt ?? null,
    },
    now: consumedAt,
  });
  return { item: updated, consumedAt };
}
