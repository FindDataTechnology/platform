// ── Memory transfer conflict inbox (pure) ───────────────────────────────────
//
// When an import runs with the default skip policy, conflicting incoming items
// are not silently overwritten: they become durable, tenant-scoped conflict
// inbox items. Resolving a conflict is always explicit and has three
// deterministic actions:
//   · keep_target     keep the current active target memory untouched
//   · merge_evidence  keep target content, union source evidenceRefs + tags
//   · accept_source   supersede the active target with the incoming memory,
//                     preserving bundle provenance + conflict resolution audit
//
// Conflicts store immutable snapshots of both sides. Before resolving, the
// target must still be active and unchanged (contentHash match); otherwise the
// resolution fails closed as stale. Pure functions only; PG persistence lives
// in lib/harness-layer-store.js.

import crypto from "node:crypto";
import {
  MEMORY_KINDS,
  normalizeMemoryEntry,
  normalizeMemorySource,
  memoryAddress,
  stableJson,
} from "./harness-memory-contract.js";

export const MEMORY_CONFLICT_SCHEMA = "memory-conflict/1";
export const MEMORY_CONFLICT_RESOLUTION_SCHEMA = "memory-conflict-resolution/1";
export const MEMORY_CONFLICT_SUMMARY_SCHEMA = "memory-conflict-summary/1";
export const MEMORY_CONFLICT_STATUSES = Object.freeze(["open", "resolved"]);
export const MEMORY_CONFLICT_ACTIONS = Object.freeze(["keep_target", "accept_source", "merge_evidence"]);

export class MemoryConflictError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = "MemoryConflictError";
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

function sha1(value) {
  return crypto.createHash("sha1").update(stableJson(value)).digest("hex");
}

export function normalizeMemoryConflictAction(action) {
  const raw = text(action).toLowerCase().replace(/[\s-]+/g, "_");
  const alias = {
    keep: "keep_target",
    target: "keep_target",
    keep_target: "keep_target",
    accept: "accept_source",
    source: "accept_source",
    accept_source: "accept_source",
    merge: "merge_evidence",
    merge_evidence: "merge_evidence",
  }[raw];
  if (!alias) {
    throw new MemoryConflictError("MEMORY_CONFLICT_ACTION_INVALID", `冲突解决动作必须是 ${MEMORY_CONFLICT_ACTIONS.join("/")}（实际 ${action ?? "空"}）`);
  }
  return alias;
}

export function normalizeMemoryConflictStatus(status = "open") {
  const raw = text(status).toLowerCase() || "open";
  if (raw === "all") return "all";
  if (!MEMORY_CONFLICT_STATUSES.includes(raw)) {
    throw new MemoryConflictError("MEMORY_CONFLICT_STATUS_INVALID", `冲突状态必须是 open/resolved/all（实际 ${status}）`);
  }
  return raw;
}

/** Deterministic conflict id: tenant + target address + bundle + both entries. */
export function buildMemoryConflictId({
  tenantId = "default",
  target = {},
  bundleId,
  sourceEntryId,
  targetEntryId,
  conflictEntryIds = [],
} = {}) {
  const addr = memoryAddress({
    tenantId: target?.tenantId ?? target?.tenant_id ?? tenantId,
    projectId: target?.projectId ?? target?.project_id,
    scope: target?.scope,
  });
  const bid = text(bundleId);
  const sid = text(sourceEntryId);
  const tid = text(targetEntryId);
  if (!bid || !sid || !tid) {
    throw new MemoryConflictError("MEMORY_CONFLICT_INVALID", "buildMemoryConflictId 需要 bundleId/sourceEntryId/targetEntryId");
  }
  const ids = uniqueStrings([tid, ...asArray(conflictEntryIds)]).sort();
  const digest = sha1({
    tenantId: addr.tenantId,
    addressKey: addr.key,
    bundleId: bid,
    sourceEntryId: sid,
    targetEntryId: tid,
    conflictEntryIds: ids,
  });
  return `mcf:${digest.slice(0, 20)}`;
}

function canonicalSourceItem(raw = {}) {
  const item = raw && typeof raw === "object" ? raw : {};
  const sourceEntryId = text(item.sourceEntryId ?? item.source_entry_id);
  if (!sourceEntryId) {
    throw new MemoryConflictError("MEMORY_CONFLICT_INVALID", "conflict sourceItem 缺少 sourceEntryId");
  }
  const kind = text(item.kind);
  if (!MEMORY_KINDS.includes(kind)) {
    throw new MemoryConflictError("MEMORY_CONFLICT_INVALID", `conflict sourceItem kind 非法：${kind || "空"}`);
  }
  const title = text(item.title);
  const body = text(item.body);
  if (!title || !body) {
    throw new MemoryConflictError("MEMORY_CONFLICT_INVALID", "conflict sourceItem 缺少 title/body");
  }
  const evidenceRefs = uniqueStrings(item.evidenceRefs ?? item.evidence_refs);
  if (evidenceRefs.length === 0) {
    throw new MemoryConflictError("MEMORY_CONFLICT_INVALID", "conflict sourceItem 缺少 evidenceRefs");
  }
  const confidenceRaw = Number(item.confidence ?? 0.7);
  const confidence = Number.isFinite(confidenceRaw) ? Math.min(1, Math.max(0, confidenceRaw)) : 0.7;
  return {
    sourceEntryId,
    kind,
    subject: text(item.subject) || title,
    title,
    body,
    confidence,
    evidenceRefs,
    tags: uniqueStrings(item.tags),
    source: normalizeMemorySource(item.source ?? item),
  };
}

function canonicalTargetSnapshot(raw = {}) {
  const entry = raw && typeof raw === "object" ? raw : {};
  const entryId = text(entry.entryId ?? entry.entry_id);
  if (!entryId) {
    throw new MemoryConflictError("MEMORY_CONFLICT_INVALID", "conflict targetEntry 缺少 entryId");
  }
  const status = text(entry.status) || "active";
  if (status !== "active") {
    throw new MemoryConflictError("MEMORY_CONFLICT_TARGET_STALE", `冲突目标已不是 active：${entryId}（${status}）`);
  }
  const normalized = normalizeMemoryEntry(entry);
  return {
    entryId,
    kind: normalized.kind,
    subject: normalized.subject,
    title: normalized.title,
    body: normalized.body,
    confidence: normalized.confidence,
    evidenceRefs: normalized.evidenceRefs,
    tags: normalized.tags,
    source: normalized.source,
    contentHash: normalized.contentHash,
    status,
    pinned: Boolean(normalized.pinned),
    updatedAt: normalized.updatedAt,
  };
}

/**
 * Build the canonical conflict inbox record for a skipped active-subject
 * conflict. Both sides are snapshotted so resolution never depends on a bundle
 * still being at hand or on a target whose content silently changed.
 */
export function buildMemoryConflictRecord({
  tenantId = "default",
  projectId = "default",
  scope = "project",
  runId,
  bundleId,
  bundleDigest,
  bundleSource = {},
  sourceItem,
  targetEntry,
  conflictEntryIds = [],
  now = Date.now(),
} = {}) {
  const addr = memoryAddress({ tenantId, projectId, scope });
  const run = text(runId);
  const bid = text(bundleId);
  const digest = text(bundleDigest);
  if (!run || !bid || !digest) {
    throw new MemoryConflictError("MEMORY_CONFLICT_INVALID", "buildMemoryConflictRecord 需要 runId/bundleId/bundleDigest");
  }
  const target = canonicalTargetSnapshot(targetEntry);
  if (targetEntry.addressKey && targetEntry.addressKey !== addr.key) {
    throw new MemoryConflictError("MEMORY_CONFLICT_INVALID", `targetEntry ${target.entryId} 不属于目标地址 ${addr.key}`);
  }
  const src = canonicalSourceItem(sourceItem);
  if (src.subject !== target.subject) {
    throw new MemoryConflictError("MEMORY_CONFLICT_INVALID", `冲突双方 subject 不一致：${src.subject} != ${target.subject}`);
  }
  const conflictEntryIdsNorm = uniqueStrings([target.entryId, ...asArray(conflictEntryIds)]).sort();
  const conflictId = buildMemoryConflictId({
    tenantId: addr.tenantId,
    target: { tenantId: addr.tenantId, projectId: addr.projectId, scope: addr.scope },
    bundleId: bid,
    sourceEntryId: src.sourceEntryId,
    targetEntryId: target.entryId,
    conflictEntryIds: conflictEntryIdsNorm,
  });
  const rawSource = bundleSource && typeof bundleSource === "object" ? bundleSource : {};
  const srcAddr = memoryAddress({
    tenantId: rawSource.tenantId ?? rawSource.tenant_id ?? addr.tenantId,
    projectId: rawSource.projectId ?? rawSource.project_id ?? addr.projectId,
    scope: rawSource.scope ?? "project",
  });
  const ts = Number(now) || Date.now();
  return {
    schema: MEMORY_CONFLICT_SCHEMA,
    conflictId,
    tenantId: addr.tenantId,
    projectId: addr.projectId,
    scope: addr.scope,
    addressKey: addr.key,
    runId: run,
    bundleId: bid,
    bundleDigest: digest,
    source: {
      tenantId: srcAddr.tenantId,
      projectId: srcAddr.projectId,
      scope: srcAddr.scope,
      addressKey: srcAddr.key,
      harness: text(rawSource.harness) || "unknown",
    },
    sourceEntryId: src.sourceEntryId,
    sourceItem: src,
    targetEntryId: target.entryId,
    targetContentHash: target.contentHash,
    targetSnapshot: target,
    conflictEntryIds: conflictEntryIdsNorm,
    status: "open",
    resolution: null,
    createdAt: ts,
    updatedAt: ts,
  };
}

/**
 * Plan an explicit conflict resolution. Read-only and fail-closed:
 *   · conflict must be open
 *   · target must still be active at the exact contentHash snapshotted
 *   · action must be keep_target / merge_evidence / accept_source
 * Returns entryPatch (merge), newEntry + supersedeEntryIds (accept) or neither.
 */
export function planMemoryConflictResolution({
  conflict,
  targetEntries = [],
  action,
  actor = "unknown",
  note = "",
  now = Date.now(),
} = {}) {
  if (!conflict || typeof conflict !== "object" || conflict.schema !== MEMORY_CONFLICT_SCHEMA || !text(conflict.conflictId).startsWith("mcf:")) {
    throw new MemoryConflictError("MEMORY_CONFLICT_INVALID", "planMemoryConflictResolution 需要合法的 memory-conflict/1 记录");
  }
  if (conflict.status !== "open") {
    throw new MemoryConflictError("MEMORY_CONFLICT_ALREADY_RESOLVED", `记忆冲突已解决：${conflict.conflictId}（${conflict.resolution?.action ?? conflict.status}）`, {
      conflictId: conflict.conflictId,
      status: conflict.status,
      resolution: conflict.resolution ?? null,
    });
  }
  const act = normalizeMemoryConflictAction(action);
  const actorName = text(actor) || "unknown";
  const canonicalNote = text(note);
  const ts = Number(now) || Date.now();
  const addr = memoryAddress({ tenantId: conflict.tenantId, projectId: conflict.projectId, scope: conflict.scope });
  const targets = asArray(targetEntries).filter((e) => e && typeof e === "object");
  const target = targets.find((e) => text(e.entryId ?? e.entry_id) === conflict.targetEntryId) ?? null;
  if (!target) {
    throw new MemoryConflictError("MEMORY_CONFLICT_TARGET_STALE", `冲突目标已不存在：${conflict.targetEntryId}`);
  }
  if (target.addressKey && target.addressKey !== addr.key) {
    throw new MemoryConflictError("MEMORY_CONFLICT_TARGET_STALE", `冲突目标地址已变化：${conflict.targetEntryId}`);
  }
  if (target.tenantId && target.tenantId !== addr.tenantId) {
    throw new MemoryConflictError("MEMORY_CONFLICT_TARGET_STALE", `冲突目标租户不匹配：${conflict.targetEntryId}`);
  }
  if ((text(target.status) || "active") !== "active") {
    throw new MemoryConflictError("MEMORY_CONFLICT_TARGET_STALE", `冲突目标已不是 active：${conflict.targetEntryId}（${target.status ?? "unknown"}）`);
  }
  const targetHash = text(target.contentHash ?? target.content_hash);
  if (conflict.targetContentHash && targetHash && targetHash !== conflict.targetContentHash) {
    throw new MemoryConflictError("MEMORY_CONFLICT_TARGET_STALE", `冲突目标内容已变化：${conflict.targetEntryId}`);
  }
  const src = canonicalSourceItem(conflict.sourceItem);
  const resolutionId = `mcr:${sha1({ conflictId: conflict.conflictId, action: act, actor: actorName, note: canonicalNote, at: ts }).slice(0, 20)}`;
  const base = {
    schema: MEMORY_CONFLICT_RESOLUTION_SCHEMA,
    resolutionId,
    conflictId: conflict.conflictId,
    tenantId: addr.tenantId,
    projectId: addr.projectId,
    scope: addr.scope,
    action: act,
    actor: actorName,
    note: canonicalNote,
    at: ts,
    resultEntryId: conflict.targetEntryId,
    supersedeEntryIds: [],
    entryPatch: null,
    newEntry: null,
    addedEvidenceRefs: [],
    addedTags: [],
  };

  if (act === "keep_target") {
    return base;
  }

  if (act === "merge_evidence") {
    const targetEvidence = uniqueStrings(target.evidenceRefs ?? target.evidence_refs);
    const targetTags = uniqueStrings(target.tags);
    const addedEvidenceRefs = src.evidenceRefs.filter((ref) => !targetEvidence.includes(ref));
    const addedTags = src.tags.filter((tag) => !targetTags.includes(tag));
    const mergedEvidenceRefs = uniqueStrings([...targetEvidence, ...src.evidenceRefs]);
    const mergedTags = uniqueStrings([...targetTags, ...src.tags]);
    return {
      ...base,
      resultEntryId: conflict.targetEntryId,
      entryPatch: {
        entryId: conflict.targetEntryId,
        evidenceRefs: mergedEvidenceRefs,
        tags: mergedTags,
        updatedAt: ts,
      },
      addedEvidenceRefs,
      addedTags,
    };
  }

  // accept_source: supersede active same-subject entries, insert a new active
  // entry built from the incoming snapshot with transfer + conflict provenance.
  const activeSameSubject = targets
    .filter((e) => {
      if (!e || typeof e !== "object") return false;
      if ((text(e.status) || "active") !== "active") return false;
      if (e.addressKey && e.addressKey !== addr.key) return false;
      const subject = text(e.subject) || text(e.title);
      return subject === src.subject;
    })
    .map((e) => text(e.entryId ?? e.entry_id))
    .filter(Boolean)
    .sort();
  const supersedeEntryIds = uniqueStrings([conflict.targetEntryId, ...activeSameSubject]).sort();
  const normalized = normalizeMemoryEntry(
    {
      entryId: null,
      tenantId: addr.tenantId,
      projectId: addr.projectId,
      scope: addr.scope,
      kind: src.kind,
      subject: src.subject,
      title: src.title,
      body: src.body,
      confidence: src.confidence,
      evidenceRefs: src.evidenceRefs,
      tags: src.tags,
      source: src.source,
      status: "active",
      createdAt: ts,
      updatedAt: ts,
      lastVerifiedAt: ts,
    },
    { now: ts },
  );
  const newEntry = {
    ...normalized,
    source: {
      ...normalizeMemorySource(src.source),
      transfer: {
        bundleId: conflict.bundleId,
        bundleDigest: conflict.bundleDigest,
        fromEntryId: conflict.sourceEntryId,
        from: {
          tenantId: conflict.source?.tenantId ?? null,
          projectId: conflict.source?.projectId ?? null,
          scope: conflict.source?.scope ?? null,
          harness: conflict.source?.harness ?? "unknown",
        },
        importedAt: ts,
        conflictId: conflict.conflictId,
        resolvedBy: actorName,
      },
    },
    supersedes: supersedeEntryIds,
    status: "active",
    pinned: false,
    pinnedAt: null,
    pinnedBy: null,
    reviewedAt: null,
    reviewedBy: null,
    reviewNote: null,
    usedCount: 0,
    successCount: 0,
    contradictedCount: 0,
    createdAt: ts,
    updatedAt: ts,
    lastVerifiedAt: ts,
  };
  return {
    ...base,
    resultEntryId: normalized.entryId,
    supersedeEntryIds,
    newEntry,
  };
}

/** Deterministic summary for overview/CLI/board counts. */
export function summarizeMemoryConflicts(conflicts = [], { now = Date.now() } = {}) {
  const list = asArray(conflicts).filter((c) => c && typeof c === "object");
  const summary = {
    schema: MEMORY_CONFLICT_SUMMARY_SCHEMA,
    total: list.length,
    open: 0,
    resolved: 0,
    byResolution: { keep_target: 0, accept_source: 0, merge_evidence: 0 },
    bySourceHarness: {},
    byTargetScope: {},
    oldestOpenAt: null,
    oldestOpenAgeMs: null,
  };
  let oldest = null;
  for (const conflict of list) {
    if (conflict.status === "resolved") {
      summary.resolved += 1;
      const action = conflict.resolution?.action ?? "unknown";
      summary.byResolution[action] = (summary.byResolution[action] ?? 0) + 1;
    } else {
      summary.open += 1;
      const created = Number(conflict.createdAt);
      if (Number.isFinite(created) && (oldest === null || created < oldest)) oldest = created;
    }
    const harness = text(conflict.source?.harness) || "unknown";
    summary.bySourceHarness[harness] = (summary.bySourceHarness[harness] ?? 0) + 1;
    const scope = text(conflict.scope) || "project";
    summary.byTargetScope[scope] = (summary.byTargetScope[scope] ?? 0) + 1;
  }
  if (oldest !== null) {
    summary.oldestOpenAt = oldest;
    summary.oldestOpenAgeMs = Math.max(0, Number(now) - oldest);
  }
  return summary;
}