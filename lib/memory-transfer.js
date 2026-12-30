// ── Cross-harness memory transfer bundles (pure) ─────────────────────────────
//
// Memory must be portable across harnesses and scopes without becoming a
// trust hole. An export is a deterministic, digest-addressed bundle of active
// memories (content + evidence + provenance, never runtime counters or local
// review/pin state). An import is planned against the target address first:
//   · insert     new content, no active subject conflict
//   · supersede  active subject conflict when policy=supersede (explicit)
//   · duplicate  same content hash already present in target (idempotent)
//   · conflict   active subject conflict when policy=skip (default, no write)
//   · skip       same content exists but target entry is not active
// Invalid bundles fail closed before any planning or writes.
//
// Pure functions only. PG persistence lives in lib/harness-layer-store.js.

import crypto from "node:crypto";
import {
  MEMORY_KINDS,
  HarnessMemoryError,
  normalizeMemoryEntry,
  normalizeMemorySource,
  memoryAddress,
  stableJson,
} from "./harness-memory-contract.js";

export const MEMORY_TRANSFER_BUNDLE_SCHEMA = "memory-transfer-bundle/1";
export const MEMORY_TRANSFER_PLAN_SCHEMA = "memory-transfer-plan/1";
export const MEMORY_TRANSFER_RUN_SCHEMA = "memory-transfer-import/1";
export const MEMORY_TRANSFER_MAX_ITEMS = 200;
export const MEMORY_TRANSFER_CONFLICT_POLICIES = Object.freeze(["skip", "supersede"]);
export const MEMORY_TRANSFER_ITEM_ACTIONS = Object.freeze(["insert", "supersede", "duplicate", "conflict", "skip"]);

export class MemoryTransferError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = "MemoryTransferError";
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

function numOrNull(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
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

export function normalizeMemoryTransferPolicy(policy = "skip") {
  const p = text(policy || "skip").toLowerCase() || "skip";
  if (!MEMORY_TRANSFER_CONFLICT_POLICIES.includes(p)) {
    throw new MemoryTransferError("MEMORY_TRANSFER_POLICY_INVALID", `onConflict 必须是 ${MEMORY_TRANSFER_CONFLICT_POLICIES.join("/")}（实际 ${p}）`);
  }
  return p;
}

function canonicalBundleSource(source = {}) {
  const raw = source && typeof source === "object" ? source : {};
  const addr = memoryAddress({
    tenantId: raw.tenantId ?? raw.tenant_id,
    projectId: raw.projectId ?? raw.project_id,
    scope: raw.scope,
  });
  const addressKey = text(raw.addressKey ?? raw.address_key);
  if (addressKey && addressKey !== addr.key) {
    throw new MemoryTransferError("MEMORY_TRANSFER_BUNDLE_INVALID", `bundle.source.addressKey 与地址不一致：${addressKey} != ${addr.key}`);
  }
  return {
    tenantId: addr.tenantId,
    projectId: addr.projectId,
    scope: addr.scope,
    addressKey: addr.key,
    harness: text(raw.harness) || "unknown",
  };
}

function canonicalTransferItem(raw = {}, index = 0) {
  const item = raw && typeof raw === "object" ? raw : {};
  const sourceEntryId = text(item.sourceEntryId ?? item.source_entry_id ?? item.entryId ?? item.entry_id);
  if (!sourceEntryId) {
    throw new MemoryTransferError("MEMORY_TRANSFER_ITEM_INVALID", `items[${index}] 缺少 sourceEntryId`);
  }
  const kind = text(item.kind);
  if (!MEMORY_KINDS.includes(kind)) {
    throw new MemoryTransferError("MEMORY_TRANSFER_ITEM_INVALID", `items[${index}] kind 非法：${kind || "空"}`);
  }
  const title = text(item.title);
  const body = text(item.body);
  if (!title || !body) {
    throw new MemoryTransferError("MEMORY_TRANSFER_ITEM_INVALID", `items[${index}] 缺少 title/body`);
  }
  const evidenceRefs = uniqueStrings(item.evidenceRefs ?? item.evidence_refs);
  if (evidenceRefs.length === 0) {
    throw new MemoryTransferError("MEMORY_TRANSFER_ITEM_EVIDENCE_MISSING", `items[${index}] 缺少 evidenceRefs（无证据记忆不传递）：${sourceEntryId}`);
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
    sourceStatus: "active",
    sourceCreatedAt: numOrNull(item.sourceCreatedAt ?? item.source_created_at ?? item.createdAt ?? item.created_at),
    sourceUpdatedAt: numOrNull(item.sourceUpdatedAt ?? item.source_updated_at ?? item.updatedAt ?? item.updated_at),
    sourceLastVerifiedAt: numOrNull(item.sourceLastVerifiedAt ?? item.source_last_verified_at ?? item.lastVerifiedAt ?? item.last_verified_at),
  };
}

function canonicalItems(rawItems, { sourceEntryId } = {}) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new MemoryTransferError("MEMORY_TRANSFER_EMPTY", "memory transfer bundle 至少需要一条 active 记忆");
  }
  if (rawItems.length > MEMORY_TRANSFER_MAX_ITEMS) {
    throw new MemoryTransferError("MEMORY_TRANSFER_TOO_LARGE", `memory transfer bundle 最多 ${MEMORY_TRANSFER_MAX_ITEMS} 条（实际 ${rawItems.length}）`);
  }
  const items = rawItems.map((raw, idx) => canonicalTransferItem(raw, idx));
  const seen = new Set();
  for (const item of items) {
    if (seen.has(item.sourceEntryId)) {
      throw new MemoryTransferError("MEMORY_TRANSFER_DUPLICATE_ITEM", `bundle 中 sourceEntryId 重复：${sourceEntryId ?? item.sourceEntryId}`);
    }
    seen.add(item.sourceEntryId);
  }
  return items.sort((a, b) => a.sourceEntryId.localeCompare(b.sourceEntryId));
}

function countKinds(items) {
  const kinds = {};
  for (const item of items) kinds[item.kind] = (kinds[item.kind] ?? 0) + 1;
  return kinds;
}

function digestFor({ source, generatedAt, note, items }) {
  return sha1({ source, generatedAt, note, items });
}

/**
 * Build a deterministic, digest-addressed transfer bundle from active entries.
 * Only active entries are accepted; evidenceRefs are mandatory; runtime
 * counters, pin/review state and target-local state are intentionally excluded.
 */
export function buildMemoryTransferBundle({
  entries = [],
  source = {},
  expectedSource = null,
  harness = "unknown",
  note = "",
  generatedAt = Date.now(),
} = {}) {
  const list = asArray(entries);
  if (list.length === 0) {
    throw new MemoryTransferError("MEMORY_TRANSFER_EMPTY", "没有可导出的 active 记忆");
  }
  if (list.length > MEMORY_TRANSFER_MAX_ITEMS) {
    throw new MemoryTransferError("MEMORY_TRANSFER_TOO_LARGE", `memory transfer bundle 最多 ${MEMORY_TRANSFER_MAX_ITEMS} 条（实际 ${list.length}）`);
  }
  const sourceAddr = memoryAddress({
    tenantId: source.tenantId ?? source.tenant_id,
    projectId: source.projectId ?? source.project_id,
    scope: source.scope,
  });
  if (expectedSource) {
    const expected = memoryAddress({
      tenantId: expectedSource.tenantId ?? expectedSource.tenant_id,
      projectId: expectedSource.projectId ?? expectedSource.project_id,
      scope: expectedSource.scope,
    });
    if (expected.key !== sourceAddr.key) {
      throw new MemoryTransferError("MEMORY_TRANSFER_SOURCE_MISMATCH", `导出条目地址与来源不一致：${sourceAddr.key} != ${expected.key}`);
    }
  }
  for (const entry of list) {
    if (!entry || typeof entry !== "object") {
      throw new MemoryTransferError("MEMORY_TRANSFER_ITEM_INVALID", "entries 中存在非对象条目");
    }
    if (entry.status && entry.status !== "active") {
      throw new MemoryTransferError("MEMORY_TRANSFER_ENTRY_NOT_ACTIVE", `只能导出 active 记忆：${entry.entryId ?? "?"}（${entry.status}）`);
    }
    if (entry.addressKey && entry.addressKey !== sourceAddr.key) {
      throw new MemoryTransferError("MEMORY_TRANSFER_SOURCE_MISMATCH", `条目 ${entry.entryId ?? "?"} 不属于导出地址 ${sourceAddr.key}`);
    }
  }
  const canonical = canonicalItems(list.map((e) => ({
    sourceEntryId: e.entryId ?? e.entry_id,
    kind: e.kind,
    subject: e.subject,
    title: e.title,
    body: e.body,
    confidence: e.confidence,
    evidenceRefs: e.evidenceRefs ?? e.evidence_refs,
    tags: e.tags,
    source: e.source ?? { harness: e.sourceHarness ?? e.source_harness },
    sourceCreatedAt: e.createdAt ?? e.created_at,
    sourceUpdatedAt: e.updatedAt ?? e.updated_at,
    sourceLastVerifiedAt: e.lastVerifiedAt ?? e.last_verified_at,
  })));
  const ts = Number(generatedAt) || Date.now();
  const bundleSource = {
    tenantId: sourceAddr.tenantId,
    projectId: sourceAddr.projectId,
    scope: sourceAddr.scope,
    addressKey: sourceAddr.key,
    harness: text(harness) || "unknown",
  };
  const canonicalNote = text(note);
  const digest = digestFor({ source: bundleSource, generatedAt: ts, note: canonicalNote, items: canonical });
  return {
    schema: MEMORY_TRANSFER_BUNDLE_SCHEMA,
    bundleId: `mtb:${digest.slice(0, 20)}`,
    digest,
    generatedAt: ts,
    source: bundleSource,
    note: canonicalNote,
    summary: { items: canonical.length, kinds: countKinds(canonical) },
    items: canonical,
  };
}

/**
 * Fail-closed bundle verification: schema, item shape, uniqueness, digest and
 * bundle id must all match the canonical recomputation. Returns canonical form.
 */
export function verifyMemoryTransferBundle(bundle) {
  const raw = bundle && typeof bundle === "object" ? bundle : null;
  if (!raw) throw new MemoryTransferError("MEMORY_TRANSFER_BUNDLE_INVALID", "bundle 必须是对象");
  if (raw.schema !== MEMORY_TRANSFER_BUNDLE_SCHEMA) {
    throw new MemoryTransferError("MEMORY_TRANSFER_BUNDLE_INVALID", `bundle.schema 必须是 ${MEMORY_TRANSFER_BUNDLE_SCHEMA}`);
  }
  const source = canonicalBundleSource(raw.source);
  const generatedAt = Number(raw.generatedAt);
  if (!Number.isFinite(generatedAt) || generatedAt <= 0) {
    throw new MemoryTransferError("MEMORY_TRANSFER_BUNDLE_INVALID", "bundle.generatedAt 非法");
  }
  const items = canonicalItems(raw.items);
  const note = text(raw.note);
  const digest = digestFor({ source, generatedAt, note, items });
  if (text(raw.digest) !== digest) {
    throw new MemoryTransferError("MEMORY_TRANSFER_BUNDLE_DIGEST_MISMATCH", "bundle digest 与内容不匹配（可能被篡改）");
  }
  const bundleId = `mtb:${digest.slice(0, 20)}`;
  if (text(raw.bundleId) !== bundleId) {
    throw new MemoryTransferError("MEMORY_TRANSFER_BUNDLE_ID_MISMATCH", `bundle.bundleId 与 digest 不匹配：${raw.bundleId ?? "空"}`);
  }
  return {
    schema: MEMORY_TRANSFER_BUNDLE_SCHEMA,
    bundleId,
    digest,
    generatedAt,
    source,
    note,
    summary: { items: items.length, kinds: countKinds(items) },
    items,
  };
}

/** Deterministic import run id (dry-run/apply and target/policy/actor/note/time sensitive). */
export function buildMemoryTransferImportId({
  bundleId,
  target = {},
  policy = "skip",
  apply = false,
  actor = "unknown",
  note = "",
  at = Date.now(),
} = {}) {
  const id = text(bundleId);
  if (!id) throw new MemoryTransferError("MEMORY_TRANSFER_BUNDLE_INVALID", "buildMemoryTransferImportId 需要 bundleId");
  const addr = memoryAddress({
    tenantId: target?.tenantId ?? target?.tenant_id,
    projectId: target?.projectId ?? target?.project_id,
    scope: target?.scope,
  });
  const trace = {
    bundleId: id,
    target: { tenantId: addr.tenantId, projectId: addr.projectId, scope: addr.scope, addressKey: addr.key },
    policy: normalizeMemoryTransferPolicy(policy),
    apply: Boolean(apply),
    actor: text(actor) || "unknown",
    note: text(note),
    at: Number(at) || 0,
  };
  return `mti:${sha1(trace).slice(0, 20)}`;
}

/**
 * Plan an import into a target address. Read-only and fail-closed on bundle
 * integrity; conflicts are explicit outcomes, never silent overwrites.
 */
export function planMemoryTransferImport({
  bundle,
  target = {},
  existingEntries = [],
  onConflict = "skip",
  now = Date.now(),
} = {}) {
  const verified = verifyMemoryTransferBundle(bundle);
  const policy = normalizeMemoryTransferPolicy(onConflict);
  const addr = memoryAddress({
    tenantId: target?.tenantId ?? target?.tenant_id,
    projectId: target?.projectId ?? target?.project_id,
    scope: target?.scope,
  });
  const ts = Number(now) || Date.now();
  const existing = asArray(existingEntries).filter((e) => e && typeof e === "object" && (!e.addressKey || e.addressKey === addr.key));
  const existingByHash = new Map();
  const activeBySubject = new Map();
  for (const e of existing) {
    if (e.contentHash && !existingByHash.has(e.contentHash)) existingByHash.set(e.contentHash, e);
    if ((e.status ?? "active") === "active" && e.subject) {
      const list = activeBySubject.get(e.subject) ?? [];
      list.push(e);
      activeBySubject.set(e.subject, list);
    }
  }
  const items = verified.items.map((item) => {
    const normalized = normalizeMemoryEntry({
      entryId: null,
      tenantId: addr.tenantId,
      projectId: addr.projectId,
      scope: addr.scope,
      kind: item.kind,
      subject: item.subject,
      title: item.title,
      body: item.body,
      confidence: item.confidence,
      evidenceRefs: item.evidenceRefs,
      tags: item.tags,
      source: item.source,
      status: "active",
      createdAt: ts,
      updatedAt: ts,
      lastVerifiedAt: ts,
    }, { now: ts });
    const existingSameContent = existingByHash.get(normalized.contentHash) ?? null;
    let action;
    let reason;
    let existingEntryId = null;
    let conflictEntryIds = [];
    let supersedes = [];
    let entry = null;
    if (existingSameContent) {
      existingEntryId = existingSameContent.entryId;
      if ((existingSameContent.status ?? "active") === "active") {
        action = "duplicate";
        reason = "duplicate_active";
      } else {
        action = "skip";
        reason = "target_inactive_duplicate";
      }
    } else {
      const conflicts = (activeBySubject.get(item.subject) ?? []).filter((e) => e.contentHash !== normalized.contentHash && e.entryId !== normalized.entryId);
      if (conflicts.length > 0) {
        conflictEntryIds = conflicts.map((e) => e.entryId).sort();
        if (policy === "supersede") {
          action = "supersede";
          reason = "subject_conflict_supersede";
          supersedes = [...conflictEntryIds];
        } else {
          action = "conflict";
          reason = "subject_conflict_skip";
        }
      } else {
        action = "insert";
        reason = "new";
      }
      if (action === "insert" || action === "supersede") {
        entry = {
          ...normalized,
          source: {
            ...normalizeMemorySource(item.source),
            transfer: {
              bundleId: verified.bundleId,
              bundleDigest: verified.digest,
              fromEntryId: item.sourceEntryId,
              from: {
                tenantId: verified.source.tenantId,
                projectId: verified.source.projectId,
                scope: verified.source.scope,
                harness: verified.source.harness,
              },
              importedAt: ts,
            },
          },
          supersedes,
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
      }
    }
    return {
      sourceEntryId: item.sourceEntryId,
      targetEntryId: normalized.entryId,
      contentHash: normalized.contentHash,
      action,
      reason,
      existingEntryId,
      conflictEntryIds,
      supersedes,
      entry,
    };
  });
  const summary = { total: items.length, insert: 0, supersede: 0, duplicate: 0, conflict: 0, skip: 0, planned: 0 };
  for (const item of items) summary[item.action] += 1;
  summary.planned = summary.insert + summary.supersede;
  return {
    schema: MEMORY_TRANSFER_PLAN_SCHEMA,
    bundleId: verified.bundleId,
    bundleDigest: verified.digest,
    source: verified.source,
    target: { tenantId: addr.tenantId, projectId: addr.projectId, scope: addr.scope, addressKey: addr.key },
    policy,
    generatedAt: ts,
    summary,
    items,
  };
}

export { HarnessMemoryError };