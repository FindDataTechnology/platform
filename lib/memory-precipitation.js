// ── Runtime memory precipitation, reuse-first planning & reuse receipts ──────
//
// Successful runtime turns may propose durable memories. Proposals are pure
// data: extraction adds runtime evidence (runtime-turn/runtime-assembly),
// planning compares the proposal against ACTIVE entries and existing candidate
// state so repeated observations reuse/supersede instead of duplicating.
// Runtime precipitation NEVER auto-accepts a candidate: it lands `pending` and
// follows the existing explicit accept/reject + writeback receipt flow.
//
// Reuse receipts record which active memory entries were actually injected
// into a successful turn. Event ids are deterministic per (entryId, turnKey)
// so idempotent replays never double count `used_count`.
//
// Pure functions only. PG persistence lives in lib/harness-layer-store.js.

import { createHash } from "node:crypto";
import {
  normalizeMemoryCandidate,
  MEMORY_KINDS,
  HarnessMemoryError,
} from "./harness-memory-contract.js";

export const MEMORY_PRECIPITATION_SCHEMA = "memory-precipitation/1";
export const MEMORY_CANDIDATE_PLAN_SCHEMA = "memory-candidate-plan/1";
export const MEMORY_REUSE_RECEIPT_SCHEMA = "memory-reuse-receipt/1";
export const MEMORY_PRECIPITATION_AUDIT_SCHEMA = "memory-precipitation-audit/1";
export const MEMORY_CANDIDATE_RECOMMENDATIONS = Object.freeze(["adopt", "reuse", "supersede", "merge", "rejected"]);

export class MemoryPrecipitationError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = "MemoryPrecipitationError";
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
  return createHash("sha1").update(stableJson(value)).digest("hex");
}

function firstText(...values) {
  for (const v of values) {
    const s = text(v);
    if (s) return s;
  }
  return "";
}

/**
 * Extract structured runtime memory proposals from a successful turn result.
 * Accepts `result.memoryProposals` or `result.memoryCandidates`. Invalid items
 * are collected in `errors` and never abort the successful turn.
 */
export function extractRuntimeMemoryProposals(result, {
  tenantId = "default",
  projectId = "default",
  scope = "project",
  harness = "unknown",
  role = null,
  agentId = null,
  changeId = null,
  narrativeId = null,
  taskId = null,
  roundId = null,
  assemblyId = null,
  turnKey = null,
  now = Date.now(),
} = {}) {
  const rawList = asArray(result?.memoryProposals ?? result?.memoryCandidates);
  const baseEvidence = [
    turnKey ? `runtime-turn:${turnKey}` : null,
    assemblyId ? `runtime-assembly:${assemblyId}` : null,
  ].filter(Boolean);
  const proposals = [];
  const errors = [];
  rawList.forEach((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      errors.push({ index, code: "MEMORY_PROPOSAL_INVALID", message: "memory proposal must be an object" });
      return;
    }
    try {
      const rawSource = raw.source && typeof raw.source === "object" && !Array.isArray(raw.source) ? raw.source : {};
      const source = {
        harness: firstText(rawSource.harness, raw.harness, harness, "unknown"),
        role: firstText(rawSource.role, raw.role, role) || null,
        agentId: firstText(rawSource.agentId, rawSource.agent_id, raw.agentId, raw.agent_id, agentId) || null,
        changeId: firstText(rawSource.changeId, rawSource.change_id, raw.changeId, raw.change_id, changeId) || null,
        narrativeId: firstText(rawSource.narrativeId, rawSource.narrative_id, raw.narrativeId, raw.narrative_id, narrativeId) || null,
        roundId: firstText(rawSource.roundId, rawSource.round_id, raw.roundId, raw.round_id, roundId) || null,
        taskId: firstText(rawSource.taskId, rawSource.task_id, raw.taskId, raw.task_id, taskId) || null,
      };
      const evidenceRefs = uniqueStrings([
        ...asArray(raw.evidenceRefs ?? raw.evidence_refs ?? raw.evidence),
        ...baseEvidence,
      ]);
      const cand = normalizeMemoryCandidate({
        ...raw,
        tenantId: raw.tenantId ?? raw.tenant_id ?? tenantId ?? "default",
        projectId: raw.projectId ?? raw.project_id ?? projectId ?? "default",
        scope: raw.scope ?? scope ?? "project",
        evidenceRefs,
        source,
      }, { now });
      proposals.push({
        ...cand,
        tenantId: cand.address.tenantId,
        projectId: cand.address.projectId,
        scope: cand.address.scope,
        addressKey: cand.address.key,
      });
    } catch (err) {
      errors.push({
        index,
        code: err?.code || "MEMORY_PROPOSAL_INVALID",
        message: err?.message || String(err),
      });
    }
  });
  return { schema: MEMORY_PRECIPITATION_SCHEMA, proposals, errors };
}

/**
 * Reuse-first plan for one normalized memory candidate against the active
 * entries at the same address and any existing candidate/receipt state:
 *   · exact active (same subject + contentHash)     → reuse (accumulate evidence)
 *   · rejected candidate                            → rejected (never auto-revive)
 *   · accepted candidate/receipt                    → reuse
 *   · pending duplicate candidate (same candidateId) → merge (accumulate evidence)
 *   · same subject active, different content        → supersede (only on accept)
 *   · otherwise                                     → adopt (new pending candidate)
 */
export function planMemoryCandidateProposal({
  incoming,
  entries = [],
  existingCandidate = null,
  existingReceipt = null,
} = {}) {
  if (!incoming || typeof incoming !== "object") {
    throw new MemoryPrecipitationError("MEMORY_PROPOSAL_INVALID", "incoming memory candidate is required");
  }
  const addressKey = incoming.addressKey ?? incoming.address?.key ?? null;
  const subject = text(incoming.subject ?? incoming.title);
  const contentHash = text(incoming.contentHash);
  if (!subject || !contentHash) {
    throw new MemoryPrecipitationError("MEMORY_PROPOSAL_INVALID", "incoming memory candidate needs subject and contentHash");
  }
  const incomingTenant = incoming.tenantId ?? incoming.address?.tenantId ?? null;
  const scopedEntries = asArray(entries).filter((e) => {
    if (!e || typeof e !== "object") return false;
    if (e.status && e.status !== "active") return false;
    if (subject && (e.subject ?? e.title) !== subject) return false;
    if (addressKey && e.addressKey && e.addressKey !== addressKey) return false;
    const entryTenant = e.tenantId ?? e.address?.tenantId ?? null;
    if (incomingTenant && entryTenant && entryTenant !== incomingTenant) return false;
    return true;
  });
  const matches = scopedEntries.map((e) => ({
    entryId: e.entryId,
    kind: e.kind ?? null,
    subject: e.subject ?? subject,
    title: e.title ?? null,
    status: e.status ?? "active",
    contentHash: e.contentHash ?? null,
    confidence: e.confidence ?? null,
    usedCount: Number(e.usedCount ?? 0) || 0,
  }));
  const exact = scopedEntries.find((e) => e.contentHash === contentHash) ?? null;
  const related = scopedEntries.filter((e) => e.contentHash !== contentHash);
  const existingStatus = existingCandidate?.status ?? null;
  const base = {
    schema: MEMORY_CANDIDATE_PLAN_SCHEMA,
    candidateId: incoming.candidateId ?? null,
    subject,
    contentHash,
    matches,
    reuseEntryId: exact?.entryId ?? null,
    supersedeEntryIds: exact ? [] : related.map((e) => e.entryId),
    willSupersede: !exact && related.length > 0,
    existingCandidateId: existingCandidate?.candidateId ?? null,
    existingStatus,
  };
  if (exact) {
    return {
      ...base,
      recommendation: "reuse",
      rationale: "已有相同内容 active 记忆，复用已有条目并累积证据，不新建重复行",
    };
  }
  if (existingStatus === "rejected") {
    return {
      ...base,
      recommendation: "rejected",
      rationale: "该候选已被显式拒绝，重复观测不自动复活",
    };
  }
  if (existingStatus === "accepted" || existingReceipt?.status === "accepted") {
    return {
      ...base,
      reuseEntryId: existingReceipt?.entryId ?? exact?.entryId ?? null,
      recommendation: "reuse",
      rationale: "该候选已有接受回执，保留已决状态并复用回执条目",
    };
  }
  if (existingStatus === "pending") {
    return {
      ...base,
      recommendation: "merge",
      rationale: related.length > 0
        ? "待评审候选已存在且同 subject 有旧 active 记忆，合并证据；接受时将 supersede 旧条目"
        : "待评审候选已存在，合并证据不新增行",
    };
  }
  if (related.length > 0) {
    return {
      ...base,
      recommendation: "supersede",
      rationale: "同 subject 已有不同内容 active 记忆，先落 pending 候选，显式 accept 时才 supersede 旧条目",
    };
  }
  return {
    ...base,
    recommendation: "adopt",
    rationale: "新主题记忆，落 pending 候选等待显式 accept",
  };
}

/** Deterministic reuse receipt for an injected active memory entry in one turn. */
export function buildMemoryUsageEvent({
  entryId,
  tenantId = "default",
  projectId = "default",
  addressKey = null,
  harness = "unknown",
  turnKey = null,
  assemblyId = null,
  now = Date.now(),
} = {}) {
  const id = text(entryId);
  if (!id) throw new MemoryPrecipitationError("MEMORY_USAGE_ENTRY_MISSING", "reuse receipt requires entryId");
  const turn = text(turnKey) || "turn:manual";
  const tenant = text(tenantId) || "default";
  const project = text(projectId) || "default";
  const ts = Number(now) || Date.now();
  const eventId = `mue:${sha1({ entryId: id, turnKey: turn }).slice(0, 24)}`;
  return {
    schema: MEMORY_REUSE_RECEIPT_SCHEMA,
    eventId,
    entryId: id,
    tenantId: tenant,
    projectId: project,
    addressKey: text(addressKey) || null,
    harness: text(harness) || "unknown",
    turnKey: turn,
    assemblyId: text(assemblyId) || null,
    evidenceRef: `runtime-turn:${turn}`,
    createdAt: ts,
  };
}

export function buildMemoryPrecipitationAudit({
  candidates = [],
  entries = [],
  usageEvents = [],
  recentLimit = 12,
} = {}) {
  const cands = asArray(candidates).filter((c) => c && typeof c === "object");
  const ents = asArray(entries).filter((e) => e && typeof e === "object");
  const events = asArray(usageEvents).filter((e) => e && typeof e === "object");
  const byStatus = { pending: 0, accepted: 0, rejected: 0 };
  const byRecommendation = Object.fromEntries(MEMORY_CANDIDATE_RECOMMENDATIONS.map((r) => [r, 0]));
  const byKind = Object.fromEntries(MEMORY_KINDS.map((k) => [k, 0]));
  let withEvidence = 0;
  for (const c of cands) {
    const st = text(c.status) || "pending";
    if (Object.hasOwn(byStatus, st)) byStatus[st] += 1;
    const rec = text(c.recommendation) || "unknown";
    byRecommendation[rec] = (byRecommendation[rec] ?? 0) + 1;
    const kind = text(c.kind);
    if (kind) byKind[kind] = (byKind[kind] ?? 0) + 1;
    if (asArray(c.evidenceRefs ?? c.evidence_refs).length > 0) withEvidence += 1;
  }
  const total = cands.length;
  const decided = byStatus.accepted + byStatus.rejected;
  const activeEntries = ents.filter((e) => (e.status ?? "active") === "active");
  const reusedEntries = activeEntries.filter((e) => Number(e.usedCount ?? e.used_count ?? 0) > 0);
  const usedCount = ents.reduce((sum, e) => sum + (Number(e.usedCount ?? e.used_count ?? 0) || 0), 0);
  const successCount = ents.reduce((sum, e) => sum + (Number(e.successCount ?? e.success_count ?? 0) || 0), 0);
  const contradictedCount = ents.reduce((sum, e) => sum + (Number(e.contradictedCount ?? e.contradicted_count ?? 0) || 0), 0);
  const recent = cands
    .slice()
    .sort((a, b) => (Number(b.createdAt ?? b.created_at ?? 0) - Number(a.createdAt ?? a.created_at ?? 0)) || String(a.candidateId).localeCompare(String(b.candidateId)))
    .slice(0, Math.max(1, Number(recentLimit) || 12))
    .map((c) => ({
      candidateId: c.candidateId,
      tenantId: c.tenantId ?? null,
      projectId: c.projectId ?? null,
      scope: c.scope ?? null,
      kind: c.kind ?? null,
      subject: c.subject ?? null,
      title: c.title ?? null,
      status: c.status ?? null,
      recommendation: c.recommendation ?? null,
      evidenceCount: asArray(c.evidenceRefs ?? c.evidence_refs).length,
      matchesCount: asArray(c.matches ?? []).length,
      createdAt: c.createdAt ?? null,
      updatedAt: c.updatedAt ?? c.createdAt ?? null,
      decidedAt: c.decidedAt ?? null,
      decidedBy: c.decidedBy ?? null,
      reason: c.reason ?? null,
    }));
  return {
    schema: MEMORY_PRECIPITATION_AUDIT_SCHEMA,
    total,
    pending: byStatus.pending,
    accepted: byStatus.accepted,
    rejected: byStatus.rejected,
    byStatus,
    byRecommendation,
    byKind,
    evidenceCoverage: total > 0 ? Number((withEvidence / total).toFixed(3)) : null,
    acceptanceRate: decided > 0 ? Number((byStatus.accepted / decided).toFixed(3)) : null,
    entries: {
      total: ents.length,
      active: activeEntries.length,
      superseded: ents.filter((e) => e.status === "superseded").length,
      reused: reusedEntries.length,
      reuseRate: activeEntries.length > 0 ? Number((reusedEntries.length / activeEntries.length).toFixed(3)) : null,
      usedCount,
      successCount,
      contradictedCount,
    },
    usageReceipts: {
      total: events.length,
      entries: new Set(events.map((e) => e.entryId).filter(Boolean)).size,
      lastAt: events.reduce((max, e) => Math.max(max, Number(e.createdAt ?? 0) || 0), 0) || null,
    },
    recent,
  };
}

export { HarnessMemoryError };