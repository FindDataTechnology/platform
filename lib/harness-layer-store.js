// ── Harness layer PostgreSQL store (shared 5432, PG-only) ───────────────────
//
// Owns the persistence for the Spec-Driven Harness layer additions:
//   · harness_capabilities / harness_capability_reuse_events
//   · harness_memory_entries / harness_memory_candidates / harness_memory_receipts
//   · harness_agent_interactions
//   · harness_runtime_assemblies (persistent capability+memory → ephemeral runtime)
//   · harness_runtime_executions / checkpoints / leases / turns (runtime audit,
//     restart checkpoints, same-session concurrency lease, retry idempotency)
//
// Pure validation/derivation stays in capability-ledger.js,
// harness-memory-contract.js and perspective-ledger.js. Every query is scoped
// by tenant_id where the domain is tenant-scoped (memory/memory candidates).

import { createHash } from "node:crypto";
import { resolveWorkNarrativePgUrl } from "./work-narrative-store.js";
import {
  normalizeCapability,
  normalizeReuseEvent,
  buildCapabilityAudit,
  CapabilityLedgerError,
} from "./capability-ledger.js";
import {
  normalizeMemoryCandidate,
  normalizeMemoryEntry,
  memoryAddress,
  buildWritebackReceipt,
  buildMemoryContextPack,
  evaluateMemoryHygiene,
  evaluateCrossHarnessRecall,
  HarnessMemoryError,
} from "./harness-memory-contract.js";
import {
  normalizeAgentInteraction,
  PerspectiveLedgerError,
} from "./perspective-ledger.js";
import {
  filterMemoriesValidAt,
  parseMemoryAsOf,
} from "./memory-bitemporal.js";
import {
  verifyRuntimeAssembly,
  RuntimeAssemblyError,
} from "./capability-runtime.js";
import {
  normalizeCapabilityCandidate,
  planCapabilityCandidateProposal,
  buildPromotedCapability,
  buildCapabilityCandidateAudit,
  CapabilityCandidateError,
} from "./capability-precipitation.js";
import {
  planMemoryCandidateProposal,
  buildMemoryUsageEvent,
  buildMemoryPrecipitationAudit,
  MEMORY_REUSE_RECEIPT_SCHEMA,
} from "./memory-precipitation.js";
import {
  evaluateMemoryMaintenance,
  buildMemoryMaintenanceRunId,
  MEMORY_MAINTENANCE_RUN_SCHEMA,
} from "./memory-maintenance.js";
import {
  normalizeMemoryReviewInput,
  planMemoryReview,
  MemoryReviewError,
  MEMORY_REVIEW_SCHEMA,
} from "./memory-review.js";
import {
  normalizeMemoryReviewBatchInput,
  planMemoryReviewBatch,
  MemoryReviewQueueError,
  MEMORY_REVIEW_BATCH_SCHEMA,
} from "./memory-review-queue.js";
import {
  buildMemoryTransferBundle,
  verifyMemoryTransferBundle,
  buildMemoryTransferImportId,
  planMemoryTransferImport,
  normalizeMemoryTransferPolicy,
  MemoryTransferError,
  MEMORY_TRANSFER_RUN_SCHEMA,
} from "./memory-transfer.js";
import {
  buildMemoryConflictRecord,
  planMemoryConflictResolution,
  normalizeMemoryConflictAction,
  normalizeMemoryConflictStatus,
  MemoryConflictError,
} from "./memory-conflict.js";
import {
  buildMemoryLineage,
  buildMemoryLineages,
  summarizeMemoryLineages,
  collectMemoryLineageAnomalies,
  compactMemoryLineage,
  MEMORY_LINEAGE_LIST_SCHEMA,
} from "./memory-lineage.js";

export const HARNESS_LAYER_DDL = Object.freeze([
  `CREATE TABLE IF NOT EXISTS harness_capabilities (
    capability_id TEXT PRIMARY KEY,
    tenant_id     TEXT NOT NULL DEFAULT 'default',
    schema        TEXT NOT NULL,
    kind          TEXT NOT NULL,
    name          TEXT NOT NULL,
    status        TEXT NOT NULL,
    contract      TEXT NOT NULL DEFAULT '',
    owner         TEXT NOT NULL DEFAULT '',
    version       TEXT NOT NULL DEFAULT '1',
    tags          JSONB NOT NULL DEFAULT '[]'::jsonb,
    source_refs   JSONB NOT NULL DEFAULT '[]'::jsonb,
    tests         JSONB NOT NULL DEFAULT '[]'::jsonb,
    metadata      JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at    BIGINT NOT NULL,
    updated_at    BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_harness_capabilities_status ON harness_capabilities (status, kind)`,
  `CREATE TABLE IF NOT EXISTS harness_capability_reuse_events (
    event_id       TEXT PRIMARY KEY,
    capability_id  TEXT NOT NULL,
    tenant_id      TEXT NOT NULL DEFAULT 'default',
    change_id      TEXT NOT NULL,
    outcome        TEXT NOT NULL,
    evidence_ref   TEXT NOT NULL,
    actor          TEXT NOT NULL DEFAULT 'unknown',
    note           TEXT NOT NULL DEFAULT '',
    created_at     BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_harness_cap_reuse_cap ON harness_capability_reuse_events (capability_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS harness_memory_entries (
    entry_id           TEXT PRIMARY KEY,
    schema             TEXT NOT NULL,
    tenant_id          TEXT NOT NULL,
    project_id         TEXT NOT NULL,
    scope              TEXT NOT NULL,
    address_key        TEXT NOT NULL,
    kind               TEXT NOT NULL,
    subject            TEXT NOT NULL,
    title              TEXT NOT NULL,
    body               TEXT NOT NULL,
    confidence         DOUBLE PRECISION NOT NULL DEFAULT 0.7,
    evidence_refs      JSONB NOT NULL DEFAULT '[]'::jsonb,
    tags               JSONB NOT NULL DEFAULT '[]'::jsonb,
    source             JSONB NOT NULL DEFAULT '{}'::jsonb,
    source_harness     TEXT,
    content_hash       TEXT NOT NULL,
    status             TEXT NOT NULL DEFAULT 'active',
    supersedes         JSONB NOT NULL DEFAULT '[]'::jsonb,
    candidate_id       TEXT,
    created_at         BIGINT NOT NULL,
    updated_at         BIGINT NOT NULL,
    last_verified_at   BIGINT NOT NULL,
    used_count         INTEGER NOT NULL DEFAULT 0,
    success_count      INTEGER NOT NULL DEFAULT 0,
    contradicted_count INTEGER NOT NULL DEFAULT 0
  )`,
  `ALTER TABLE harness_memory_entries ADD COLUMN IF NOT EXISTS expired_at BIGINT`,
  `ALTER TABLE harness_memory_entries ADD COLUMN IF NOT EXISTS expire_reason TEXT`,
  `ALTER TABLE harness_memory_entries ADD COLUMN IF NOT EXISTS valid_from BIGINT`,
  `ALTER TABLE harness_memory_entries ADD COLUMN IF NOT EXISTS valid_to BIGINT`,
  `ALTER TABLE harness_memory_entries ADD COLUMN IF NOT EXISTS superseded_at BIGINT`,
  `ALTER TABLE harness_memory_entries ADD COLUMN IF NOT EXISTS pinned BOOLEAN NOT NULL DEFAULT FALSE`,
  `ALTER TABLE harness_memory_entries ADD COLUMN IF NOT EXISTS pinned_at BIGINT`,
  `ALTER TABLE harness_memory_entries ADD COLUMN IF NOT EXISTS pinned_by TEXT`,
  `ALTER TABLE harness_memory_entries ADD COLUMN IF NOT EXISTS reviewed_at BIGINT`,
  `ALTER TABLE harness_memory_entries ADD COLUMN IF NOT EXISTS reviewed_by TEXT`,
  `ALTER TABLE harness_memory_entries ADD COLUMN IF NOT EXISTS review_note TEXT`,
  `CREATE INDEX IF NOT EXISTS idx_harness_mem_addr ON harness_memory_entries (tenant_id, address_key, status, updated_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_harness_mem_subject ON harness_memory_entries (tenant_id, address_key, subject)`,
  `CREATE TABLE IF NOT EXISTS harness_memory_candidates (
    candidate_id   TEXT PRIMARY KEY,
    schema         TEXT NOT NULL,
    tenant_id      TEXT NOT NULL,
    project_id     TEXT NOT NULL,
    scope          TEXT NOT NULL,
    address_key    TEXT NOT NULL,
    kind           TEXT NOT NULL,
    subject        TEXT NOT NULL,
    title          TEXT NOT NULL,
    body           TEXT NOT NULL,
    confidence     DOUBLE PRECISION NOT NULL DEFAULT 0.7,
    evidence_refs  JSONB NOT NULL DEFAULT '[]'::jsonb,
    tags           JSONB NOT NULL DEFAULT '[]'::jsonb,
    source         JSONB NOT NULL DEFAULT '{}'::jsonb,
    source_harness TEXT,
    content_hash   TEXT NOT NULL,
    status         TEXT NOT NULL DEFAULT 'pending',
    created_at     BIGINT NOT NULL,
    decided_at     BIGINT,
    decided_by     TEXT,
    reason         TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_harness_mem_cand_tenant ON harness_memory_candidates (tenant_id, status, created_at DESC)`,
  `ALTER TABLE harness_memory_candidates ADD COLUMN IF NOT EXISTS recommendation TEXT`,
  `ALTER TABLE harness_memory_candidates ADD COLUMN IF NOT EXISTS matches JSONB NOT NULL DEFAULT '[]'::jsonb`,
  `ALTER TABLE harness_memory_candidates ADD COLUMN IF NOT EXISTS updated_at BIGINT`,
  `CREATE TABLE IF NOT EXISTS harness_memory_receipts (
    receipt_id   TEXT PRIMARY KEY,
    candidate_id TEXT NOT NULL,
    entry_id     TEXT,
    tenant_id    TEXT NOT NULL,
    address_key  TEXT NOT NULL,
    status       TEXT NOT NULL,
    code         TEXT NOT NULL,
    reason       TEXT,
    created_at   BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_harness_mem_receipts_tenant ON harness_memory_receipts (tenant_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS harness_memory_usage_events (
    event_id     TEXT PRIMARY KEY,
    schema       TEXT NOT NULL,
    tenant_id    TEXT NOT NULL,
    project_id   TEXT NOT NULL,
    entry_id     TEXT NOT NULL,
    address_key  TEXT,
    harness      TEXT,
    turn_key     TEXT,
    assembly_id  TEXT,
    evidence_ref TEXT NOT NULL,
    created_at   BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_harness_mem_usage_tenant ON harness_memory_usage_events (tenant_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_harness_mem_usage_entry ON harness_memory_usage_events (entry_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS harness_memory_maintenance_runs (
    run_id            TEXT PRIMARY KEY,
    schema            TEXT NOT NULL,
    tenant_id         TEXT NOT NULL,
    project_id        TEXT,
    scope             TEXT,
    apply             BOOLEAN NOT NULL DEFAULT FALSE,
    policy            JSONB NOT NULL DEFAULT '{}'::jsonb,
    summary           JSONB NOT NULL DEFAULT '{}'::jsonb,
    actions           JSONB NOT NULL DEFAULT '[]'::jsonb,
    expired_entry_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    actor             TEXT NOT NULL DEFAULT 'unknown',
    created_at        BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_harness_mem_maint_tenant ON harness_memory_maintenance_runs (tenant_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS harness_memory_reviews (
    review_id      TEXT PRIMARY KEY,
    schema         TEXT NOT NULL,
    tenant_id      TEXT NOT NULL,
    project_id     TEXT NOT NULL,
    entry_id       TEXT NOT NULL,
    decision       TEXT NOT NULL,
    from_status    TEXT NOT NULL,
    to_status      TEXT NOT NULL,
    pinned_before  BOOLEAN NOT NULL DEFAULT FALSE,
    pinned_after   BOOLEAN NOT NULL DEFAULT FALSE,
    actor          TEXT NOT NULL DEFAULT 'unknown',
    note           TEXT NOT NULL DEFAULT '',
    created_at     BIGINT NOT NULL
  )`,
  `ALTER TABLE harness_memory_reviews ADD COLUMN IF NOT EXISTS batch_id TEXT`,
  `CREATE INDEX IF NOT EXISTS idx_harness_mem_reviews_tenant ON harness_memory_reviews (tenant_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_harness_mem_reviews_entry ON harness_memory_reviews (entry_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_harness_mem_reviews_batch ON harness_memory_reviews (tenant_id, batch_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS harness_memory_review_batches (
    batch_id    TEXT PRIMARY KEY,
    schema      TEXT NOT NULL,
    tenant_id   TEXT NOT NULL,
    project_id  TEXT,
    apply       BOOLEAN NOT NULL DEFAULT FALSE,
    actor       TEXT NOT NULL DEFAULT 'unknown',
    note        TEXT NOT NULL DEFAULT '',
    summary     JSONB NOT NULL DEFAULT '{}'::jsonb,
    items       JSONB NOT NULL DEFAULT '[]'::jsonb,
    review_ids  JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at  BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_harness_mem_review_batches_tenant ON harness_memory_review_batches (tenant_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS harness_memory_transfer_runs (
    run_id         TEXT PRIMARY KEY,
    schema         TEXT NOT NULL,
    tenant_id      TEXT NOT NULL,
    project_id     TEXT NOT NULL,
    scope          TEXT NOT NULL,
    address_key    TEXT NOT NULL,
    bundle_id      TEXT NOT NULL,
    bundle_digest  TEXT NOT NULL,
    source         JSONB NOT NULL DEFAULT '{}'::jsonb,
    policy         TEXT NOT NULL DEFAULT 'skip',
    apply          BOOLEAN NOT NULL DEFAULT FALSE,
    actor          TEXT NOT NULL DEFAULT 'unknown',
    note           TEXT NOT NULL DEFAULT '',
    summary        JSONB NOT NULL DEFAULT '{}'::jsonb,
    items          JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at     BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_harness_mem_transfer_runs_tenant ON harness_memory_transfer_runs (tenant_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_harness_mem_transfer_runs_bundle ON harness_memory_transfer_runs (tenant_id, bundle_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS harness_memory_conflicts (
    conflict_id        TEXT PRIMARY KEY,
    schema             TEXT NOT NULL,
    tenant_id          TEXT NOT NULL,
    project_id         TEXT NOT NULL,
    scope              TEXT NOT NULL,
    address_key        TEXT NOT NULL,
    run_id             TEXT NOT NULL,
    bundle_id          TEXT NOT NULL,
    bundle_digest      TEXT NOT NULL,
    source             JSONB NOT NULL DEFAULT '{}'::jsonb,
    source_entry_id    TEXT NOT NULL,
    target_entry_id    TEXT NOT NULL,
    target_content_hash TEXT,
    conflict_entry_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    source_item        JSONB NOT NULL DEFAULT '{}'::jsonb,
    target_snapshot    JSONB NOT NULL DEFAULT '{}'::jsonb,
    status             TEXT NOT NULL DEFAULT 'open',
    resolution_action  TEXT,
    resolution_id      TEXT,
    resolution_note    TEXT,
    resolved_by        TEXT,
    resolved_at        BIGINT,
    result_entry_id    TEXT,
    resolution_details JSONB,
    created_at         BIGINT NOT NULL,
    updated_at         BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_harness_mem_conflicts_tenant ON harness_memory_conflicts (tenant_id, status, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_harness_mem_conflicts_run ON harness_memory_conflicts (tenant_id, run_id)`,
  `CREATE INDEX IF NOT EXISTS idx_harness_mem_conflicts_addr ON harness_memory_conflicts (tenant_id, address_key, status)`,
  `CREATE TABLE IF NOT EXISTS harness_agent_interactions (
    interaction_id TEXT PRIMARY KEY,
    schema         TEXT NOT NULL,
    tenant_id      TEXT NOT NULL DEFAULT 'default',
    project_id     TEXT NOT NULL DEFAULT 'default',
    narrative_id   TEXT,
    change_id      TEXT,
    task_id        TEXT,
    from_json      JSONB NOT NULL DEFAULT '{}'::jsonb,
    to_json        JSONB,
    intent         TEXT NOT NULL,
    summary        TEXT NOT NULL,
    details        JSONB,
    evidence_refs  JSONB NOT NULL DEFAULT '[]'::jsonb,
    obligation     JSONB,
    status         TEXT NOT NULL DEFAULT 'open',
    created_at     BIGINT NOT NULL,
    updated_at     BIGINT NOT NULL,
    acked_at       BIGINT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_harness_interactions_narrative ON harness_agent_interactions (tenant_id, narrative_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_harness_interactions_change ON harness_agent_interactions (tenant_id, change_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS harness_runtime_assemblies (
    assembly_id        TEXT PRIMARY KEY,
    digest             TEXT NOT NULL,
    schema             TEXT NOT NULL,
    tenant_id          TEXT NOT NULL DEFAULT 'default',
    project_id         TEXT NOT NULL DEFAULT 'default',
    goal               TEXT NOT NULL,
    role               TEXT,
    capability_digest  TEXT,
    memory_address     TEXT,
    session_key        TEXT,
    assembly           JSONB NOT NULL,
    created_at         BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_harness_runtime_assemblies_tenant ON harness_runtime_assemblies (tenant_id, project_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_harness_runtime_assemblies_goal ON harness_runtime_assemblies (tenant_id, goal, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS harness_runtime_executions (
    execution_id      TEXT PRIMARY KEY,
    tenant_id         TEXT NOT NULL DEFAULT 'default',
    project_id        TEXT NOT NULL DEFAULT 'default',
    goal              TEXT,
    task_id           TEXT,
    change_id         TEXT,
    assembly_id       TEXT,
    session_key       TEXT,
    session_id        TEXT,
    harness           TEXT,
    attempt           INTEGER NOT NULL DEFAULT 1,
    status            TEXT NOT NULL,
    resumed           TEXT,
    resume_degraded   BOOLEAN NOT NULL DEFAULT FALSE,
    recovered         BOOLEAN NOT NULL DEFAULT FALSE,
    error             TEXT,
    metadata          JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at        BIGINT NOT NULL,
    updated_at        BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_harness_runtime_exec_tenant ON harness_runtime_executions (tenant_id, project_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_harness_runtime_exec_session ON harness_runtime_executions (tenant_id, session_key, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS harness_runtime_checkpoints (
    checkpoint_key    TEXT PRIMARY KEY,
    tenant_id         TEXT NOT NULL DEFAULT 'default',
    project_id        TEXT NOT NULL DEFAULT 'default',
    session_key       TEXT NOT NULL,
    session_id        TEXT,
    harness           TEXT,
    assembly_id       TEXT,
    status            TEXT NOT NULL,
    attempts          INTEGER NOT NULL DEFAULT 0,
    last_turn_key     TEXT,
    summary           TEXT,
    state             JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at        BIGINT NOT NULL,
    updated_at        BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_harness_runtime_ckpt_tenant ON harness_runtime_checkpoints (tenant_id, project_id, updated_at DESC)`,
  `CREATE TABLE IF NOT EXISTS harness_runtime_leases (
    lease_key         TEXT PRIMARY KEY,
    tenant_id         TEXT NOT NULL DEFAULT 'default',
    project_id        TEXT NOT NULL DEFAULT 'default',
    session_key       TEXT NOT NULL,
    harness           TEXT NOT NULL,
    holder            TEXT NOT NULL,
    expires_at        BIGINT NOT NULL,
    created_at        BIGINT NOT NULL,
    updated_at        BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_harness_runtime_leases_session ON harness_runtime_leases (tenant_id, session_key, expires_at)`,
  `CREATE TABLE IF NOT EXISTS harness_runtime_turns (
    turn_key          TEXT PRIMARY KEY,
    tenant_id         TEXT NOT NULL DEFAULT 'default',
    project_id        TEXT NOT NULL DEFAULT 'default',
    session_key       TEXT,
    task_id           TEXT,
    assembly_id       TEXT,
    fingerprint       TEXT NOT NULL,
    status            TEXT NOT NULL,
    attempt           INTEGER NOT NULL DEFAULT 1,
    error             TEXT,
    result            JSONB,
    created_at        BIGINT NOT NULL,
    updated_at        BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_harness_runtime_turns_session ON harness_runtime_turns (tenant_id, session_key, updated_at DESC)`,
  `CREATE TABLE IF NOT EXISTS harness_capability_candidates (
    candidate_id            TEXT PRIMARY KEY,
    schema                  TEXT NOT NULL,
    fingerprint             TEXT NOT NULL,
    tenant_id               TEXT NOT NULL DEFAULT 'default',
    project_id              TEXT NOT NULL DEFAULT 'default',
    status                  TEXT NOT NULL DEFAULT 'proposed',
    kind                    TEXT NOT NULL,
    name                    TEXT NOT NULL,
    suggested_capability_id TEXT NOT NULL,
    contract                TEXT NOT NULL DEFAULT '',
    tags                    JSONB NOT NULL DEFAULT '[]'::jsonb,
    source_refs             JSONB NOT NULL DEFAULT '[]'::jsonb,
    tests                   JSONB NOT NULL DEFAULT '[]'::jsonb,
    evidence_refs           JSONB NOT NULL DEFAULT '[]'::jsonb,
    ledger_matches          JSONB NOT NULL DEFAULT '[]'::jsonb,
    recommendation          TEXT NOT NULL DEFAULT 'adopt',
    rationale               TEXT NOT NULL DEFAULT '',
    source_kind             TEXT NOT NULL DEFAULT 'manual',
    source_ref              TEXT,
    change_id               TEXT,
    task_id                 TEXT,
    session_id              TEXT,
    proposed_by             TEXT NOT NULL DEFAULT 'unknown',
    promoted_capability_id  TEXT,
    rejection_reason        TEXT,
    metadata                JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at              BIGINT NOT NULL,
    updated_at              BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_harness_cap_candidates_scope ON harness_capability_candidates (tenant_id, project_id, status, updated_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_harness_cap_candidates_kind ON harness_capability_candidates (tenant_id, kind, status)`,
]);

function parseJson(value, fallback) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      return fallback;
    }
  }
  return value;
}

function numOrNull(v) {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function text(v) {
  return typeof v === "string" ? v.trim() : "";
}

function decodeCapabilityRow(row) {
  if (!row) return null;
  return {
    schema: row.schema,
    id: row.capability_id,
    tenantId: row.tenant_id ?? "default",
    kind: row.kind,
    name: row.name,
    status: row.status,
    contract: row.contract ?? "",
    owner: row.owner ?? "",
    version: row.version ?? "1",
    tags: parseJson(row.tags, []),
    sourceRefs: parseJson(row.source_refs, []),
    tests: parseJson(row.tests, []),
    metadata: parseJson(row.metadata, {}),
    reuseCount: Number(row.reuse_count ?? 0) || 0,
    createdAt: numOrNull(row.created_at),
    updatedAt: numOrNull(row.updated_at),
  };
}

function decodeReuseRow(row) {
  if (!row) return null;
  return {
    schema: "capability-reuse-event/1",
    eventId: row.event_id,
    capabilityId: row.capability_id,
    tenantId: row.tenant_id ?? "default",
    changeId: row.change_id,
    outcome: row.outcome,
    evidenceRef: row.evidence_ref,
    actor: row.actor ?? "unknown",
    note: row.note ?? "",
    createdAt: numOrNull(row.created_at),
  };
}

function decodeCapabilityCandidateRow(row) {
  if (!row) return null;
  return {
    schema: row.schema,
    candidateId: row.candidate_id,
    fingerprint: row.fingerprint,
    tenantId: row.tenant_id ?? "default",
    projectId: row.project_id ?? "default",
    status: row.status,
    kind: row.kind,
    name: row.name,
    suggestedCapabilityId: row.suggested_capability_id,
    contract: row.contract ?? "",
    tags: parseJson(row.tags, []),
    sourceRefs: parseJson(row.source_refs, []),
    tests: parseJson(row.tests, []),
    evidenceRefs: parseJson(row.evidence_refs, []),
    ledgerMatches: parseJson(row.ledger_matches, []),
    recommendation: row.recommendation ?? "adopt",
    rationale: row.rationale ?? "",
    sourceKind: row.source_kind ?? "manual",
    sourceRef: row.source_ref ?? null,
    changeId: row.change_id ?? null,
    taskId: row.task_id ?? null,
    sessionId: row.session_id ?? null,
    proposedBy: row.proposed_by ?? "unknown",
    promotedCapabilityId: row.promoted_capability_id ?? null,
    rejectionReason: row.rejection_reason ?? null,
    metadata: parseJson(row.metadata, {}),
    createdAt: numOrNull(row.created_at),
    updatedAt: numOrNull(row.updated_at),
  };
}

function decodeCandidateRow(row) {
  if (!row) return null;
  return {
    schema: row.schema,
    candidateId: row.candidate_id,
    tenantId: row.tenant_id,
    projectId: row.project_id,
    scope: row.scope,
    addressKey: row.address_key,
    kind: row.kind,
    subject: row.subject,
    title: row.title,
    body: row.body,
    confidence: Number(row.confidence ?? 0.7),
    evidenceRefs: parseJson(row.evidence_refs, []),
    tags: parseJson(row.tags, []),
    source: parseJson(row.source, {}),
    sourceHarness: row.source_harness ?? null,
    contentHash: row.content_hash,
    status: row.status,
    recommendation: row.recommendation ?? null,
    matches: parseJson(row.matches, []),
    createdAt: numOrNull(row.created_at),
    updatedAt: numOrNull(row.updated_at) ?? numOrNull(row.created_at),
    decidedAt: numOrNull(row.decided_at),
    decidedBy: row.decided_by ?? null,
    reason: row.reason ?? null,
  };
}

function decodeEntryRow(row) {
  if (!row) return null;
  return {
    schema: row.schema,
    entryId: row.entry_id,
    tenantId: row.tenant_id,
    projectId: row.project_id,
    scope: row.scope,
    addressKey: row.address_key,
    kind: row.kind,
    subject: row.subject,
    title: row.title,
    body: row.body,
    confidence: Number(row.confidence ?? 0.7),
    evidenceRefs: parseJson(row.evidence_refs, []),
    tags: parseJson(row.tags, []),
    source: parseJson(row.source, {}),
    sourceHarness: row.source_harness ?? null,
    contentHash: row.content_hash,
    status: row.status,
    supersedes: parseJson(row.supersedes, []),
    candidateId: row.candidate_id ?? null,
    createdAt: numOrNull(row.created_at),
    updatedAt: numOrNull(row.updated_at),
    lastVerifiedAt: numOrNull(row.last_verified_at),
    usedCount: Number(row.used_count ?? 0) || 0,
    successCount: Number(row.success_count ?? 0) || 0,
    contradictedCount: Number(row.contradicted_count ?? 0) || 0,
    expiredAt: numOrNull(row.expired_at),
    expireReason: row.expire_reason ?? null,
    recordedAt: numOrNull(row.created_at),
    validFrom: numOrNull(row.valid_from),
    validTo: numOrNull(row.valid_to),
    supersededAt: numOrNull(row.superseded_at),
    pinned: Boolean(row.pinned),
    pinnedAt: numOrNull(row.pinned_at),
    pinnedBy: row.pinned_by ?? null,
    reviewedAt: numOrNull(row.reviewed_at),
    reviewedBy: row.reviewed_by ?? null,
    reviewNote: row.review_note ?? null,
  };
}

function decodeMemoryTransferRunRow(row) {
  if (!row) return null;
  return {
    schema: row.schema,
    runId: row.run_id,
    tenantId: row.tenant_id,
    projectId: row.project_id,
    scope: row.scope,
    addressKey: row.address_key,
    bundleId: row.bundle_id,
    bundleDigest: row.bundle_digest,
    source: parseJson(row.source, {}),
    policy: row.policy ?? "skip",
    apply: Boolean(row.apply),
    dryRun: !row.apply,
    actor: row.actor ?? "unknown",
    note: row.note ?? "",
    summary: parseJson(row.summary, {}),
    items: parseJson(row.items, []),
    createdAt: numOrNull(row.created_at),
  };
}

function decodeMemoryConflictRow(row) {
  if (!row) return null;
  return {
    schema: row.schema,
    conflictId: row.conflict_id,
    tenantId: row.tenant_id,
    projectId: row.project_id,
    scope: row.scope,
    addressKey: row.address_key,
    runId: row.run_id,
    bundleId: row.bundle_id,
    bundleDigest: row.bundle_digest,
    source: parseJson(row.source, {}),
    sourceEntryId: row.source_entry_id,
    sourceItem: parseJson(row.source_item, {}),
    targetEntryId: row.target_entry_id,
    targetContentHash: row.target_content_hash ?? null,
    targetSnapshot: parseJson(row.target_snapshot, {}),
    conflictEntryIds: parseJson(row.conflict_entry_ids, []),
    status: row.status ?? "open",
    resolution: row.resolution_action
      ? {
          resolutionId: row.resolution_id ?? null,
          action: row.resolution_action,
          actor: row.resolved_by ?? "unknown",
          note: row.resolution_note ?? "",
          at: numOrNull(row.resolved_at),
          resultEntryId: row.result_entry_id ?? null,
          details: parseJson(row.resolution_details, {}),
        }
      : null,
    createdAt: numOrNull(row.created_at),
    updatedAt: numOrNull(row.updated_at),
  };
}

async function insertMemoryConflictRow(q, conflict) {
  await q(
    `INSERT INTO harness_memory_conflicts
      (conflict_id, schema, tenant_id, project_id, scope, address_key, run_id, bundle_id, bundle_digest, source,
       source_entry_id, target_entry_id, target_content_hash, conflict_entry_ids, source_item, target_snapshot,
       status, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14::jsonb,$15::jsonb,$16::jsonb,'open',$17,$17)
     ON CONFLICT (conflict_id) DO NOTHING`,
    [
      conflict.conflictId, conflict.schema, conflict.tenantId, conflict.projectId, conflict.scope, conflict.addressKey,
      conflict.runId, conflict.bundleId, conflict.bundleDigest, JSON.stringify(conflict.source),
      conflict.sourceEntryId, conflict.targetEntryId, conflict.targetContentHash, JSON.stringify(conflict.conflictEntryIds),
      JSON.stringify(conflict.sourceItem), JSON.stringify(conflict.targetSnapshot), conflict.createdAt,
    ],
  );
}

function decodeMemoryMaintenanceRunRow(row) {
  if (!row) return null;
  return {
    schema: row.schema,
    runId: row.run_id,
    tenantId: row.tenant_id,
    projectId: row.project_id ?? null,
    scope: row.scope ?? null,
    apply: Boolean(row.apply),
    dryRun: !row.apply,
    policy: parseJson(row.policy, {}),
    summary: parseJson(row.summary, {}),
    actions: parseJson(row.actions, []),
    expiredEntryIds: parseJson(row.expired_entry_ids, []),
    actor: row.actor ?? "unknown",
    createdAt: numOrNull(row.created_at),
  };
}

function decodeMemoryReviewRow(row) {
  if (!row) return null;
  return {
    schema: row.schema,
    reviewId: row.review_id,
    tenantId: row.tenant_id,
    projectId: row.project_id,
    entryId: row.entry_id,
    decision: row.decision,
    fromStatus: row.from_status,
    toStatus: row.to_status,
    pinnedBefore: Boolean(row.pinned_before),
    pinnedAfter: Boolean(row.pinned_after),
    actor: row.actor ?? "unknown",
    note: row.note ?? "",
    batchId: row.batch_id ?? null,
    createdAt: numOrNull(row.created_at),
  };
}

function decodeMemoryReviewBatchRow(row) {
  if (!row) return null;
  const parseJson = (value, fallback) => {
    if (value === null || value === undefined) return fallback;
    if (typeof value === "object") return value;
    try { return JSON.parse(value); } catch { return fallback; }
  };
  return {
    schema: row.schema,
    batchId: row.batch_id,
    tenantId: row.tenant_id,
    projectId: row.project_id ?? null,
    apply: Boolean(row.apply),
    actor: row.actor ?? "unknown",
    note: row.note ?? "",
    summary: parseJson(row.summary, {}),
    items: parseJson(row.items, []),
    reviewIds: parseJson(row.review_ids, []),
    createdAt: numOrNull(row.created_at),
  };
}

function decodeReceiptRow(row) {
  if (!row) return null;
  return {
    schema: "harness-memory-writeback-receipt/1",
    receiptId: row.receipt_id,
    candidateId: row.candidate_id,
    entryId: row.entry_id ?? null,
    tenantId: row.tenant_id,
    addressKey: row.address_key,
    status: row.status,
    code: row.code,
    reason: row.reason ?? null,
    createdAt: numOrNull(row.created_at),
  };
}

function decodeInteractionRow(row) {
  if (!row) return null;
  const from = parseJson(row.from_json, {});
  const to = parseJson(row.to_json, null);
  return {
    schema: row.schema,
    interactionId: row.interaction_id,
    tenantId: row.tenant_id,
    projectId: row.project_id,
    narrativeId: row.narrative_id ?? null,
    changeId: row.change_id ?? null,
    taskId: row.task_id ?? null,
    from,
    to,
    intent: row.intent,
    summary: row.summary,
    details: parseJson(row.details, null),
    evidenceRefs: parseJson(row.evidence_refs, []),
    obligation: parseJson(row.obligation, null),
    status: row.status,
    createdAt: numOrNull(row.created_at),
    updatedAt: numOrNull(row.updated_at),
    ackedAt: numOrNull(row.acked_at),
  };
}

function decodeRuntimeAssemblyRow(row) {
  if (!row) return null;
  const assembly = parseJson(row.assembly, null);
  if (!assembly || typeof assembly !== "object") return null;
  return {
    ...assembly,
    assemblyId: row.assembly_id ?? assembly.assemblyId,
    digest: row.digest ?? assembly.digest,
    createdAt: numOrNull(row.created_at) ?? assembly.createdAt ?? null,
  };
}

function runtimeHash(value) {
  return createHash("sha256").update(JSON.stringify(value ?? null)).digest("hex").slice(0, 24);
}

function decodeRuntimeExecutionRow(row) {
  if (!row) return null;
  return {
    executionId: row.execution_id,
    tenantId: row.tenant_id ?? "default",
    projectId: row.project_id ?? "default",
    goal: row.goal ?? null,
    taskId: row.task_id ?? null,
    changeId: row.change_id ?? null,
    assemblyId: row.assembly_id ?? null,
    sessionKey: row.session_key ?? null,
    sessionId: row.session_id ?? null,
    harness: row.harness ?? null,
    attempt: Number(row.attempt ?? 1),
    status: row.status,
    resumed: row.resumed ?? null,
    resumeDegraded: row.resume_degraded === true,
    recovered: row.recovered === true,
    error: row.error ?? null,
    metadata: parseJson(row.metadata, {}),
    createdAt: numOrNull(row.created_at),
    updatedAt: numOrNull(row.updated_at),
  };
}

function decodeRuntimeCheckpointRow(row) {
  if (!row) return null;
  return {
    checkpointKey: row.checkpoint_key,
    tenantId: row.tenant_id ?? "default",
    projectId: row.project_id ?? "default",
    sessionKey: row.session_key,
    sessionId: row.session_id ?? null,
    harness: row.harness ?? null,
    assemblyId: row.assembly_id ?? null,
    status: row.status,
    attempts: Number(row.attempts ?? 0),
    lastTurnKey: row.last_turn_key ?? null,
    summary: row.summary ?? null,
    state: parseJson(row.state, {}),
    createdAt: numOrNull(row.created_at),
    updatedAt: numOrNull(row.updated_at),
  };
}

function decodeRuntimeLeaseRow(row) {
  if (!row) return null;
  return {
    leaseKey: row.lease_key,
    tenantId: row.tenant_id ?? "default",
    projectId: row.project_id ?? "default",
    sessionKey: row.session_key,
    harness: row.harness,
    holder: row.holder,
    expiresAt: numOrNull(row.expires_at),
    createdAt: numOrNull(row.created_at),
    updatedAt: numOrNull(row.updated_at),
  };
}

function decodeRuntimeTurnRow(row) {
  if (!row) return null;
  return {
    turnKey: row.turn_key,
    tenantId: row.tenant_id ?? "default",
    projectId: row.project_id ?? "default",
    sessionKey: row.session_key ?? null,
    taskId: row.task_id ?? null,
    assemblyId: row.assembly_id ?? null,
    fingerprint: row.fingerprint,
    status: row.status,
    attempt: Number(row.attempt ?? 1),
    error: row.error ?? null,
    result: parseJson(row.result, null),
    createdAt: numOrNull(row.created_at),
    updatedAt: numOrNull(row.updated_at),
  };
}

export function createHarnessLayerStore({ url = null, env = process.env, query = null, pool = null, now = () => Date.now() } = {}) {
  let ownPool = null;
  let runQuery = query;
  if (!runQuery) {
    const resolved = resolveWorkNarrativePgUrl({ url, env });
    if (!resolved) {
      throw new CapabilityLedgerError(
        "HARNESS_LAYER_PG_REQUIRED",
        "Spec-Driven Harness 层需要 PostgreSQL（共享 5432 实例）：请设置 FACET_NARRATIVE_DATABASE_URL，或配置 TIDE_PG_* / ~/.facet/tide-pg.env",
      );
    }
    runQuery = async (sql, params) => {
      if (!ownPool) {
        const { default: pg } = await import("pg");
        ownPool = pool ?? new pg.Pool({
          connectionString: resolved,
          max: 4,
          idleTimeoutMillis: 30_000,
          connectionTimeoutMillis: 5_000,
        });
      }
      return ownPool.query(sql, params);
    };
  }

  let schemaReady = null;
  async function ensureSchema() {
    if (!schemaReady) {
      schemaReady = (async () => {
        for (const ddl of HARNESS_LAYER_DDL) await runQuery(ddl, []);
      })().catch((err) => {
        schemaReady = null;
        throw err;
      });
    }
    return schemaReady;
  }

  async function withTx(fn) {
    await ensureSchema();
    if (ownPool) {
      const client = await ownPool.connect();
      try {
        await client.query("BEGIN");
        const result = await fn((sql, params) => client.query(sql, params));
        await client.query("COMMIT");
        return result;
      } catch (err) {
        try { await client.query("ROLLBACK"); } catch { /* best-effort */ }
        throw err;
      } finally {
        client.release();
      }
    }
    return fn(runQuery);
  }

  // ── Capability ledger ───────────────────────────────────────────────────

  async function upsertCapability(raw = {}) {
    await ensureSchema();
    const ts = Number(now());
    const cap = normalizeCapability(raw, { now: ts });
    const tenantId = text(raw.tenantId ?? raw.tenant_id) || "default";
    const existingRes = await runQuery("SELECT * FROM harness_capabilities WHERE capability_id = $1 LIMIT 1", [cap.id]);
    const existing = decodeCapabilityRow(existingRes?.rows?.[0]);
    if (!existing) {
      await runQuery(
        `INSERT INTO harness_capabilities
          (capability_id, tenant_id, schema, kind, name, status, contract, owner, version, tags, source_refs, tests, metadata, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12::jsonb,$13::jsonb,$14,$15)`,
        [cap.id, tenantId, cap.schema, cap.kind, cap.name, cap.status, cap.contract, cap.owner, cap.version, JSON.stringify(cap.tags), JSON.stringify(cap.sourceRefs), JSON.stringify(cap.tests), JSON.stringify(cap.metadata), cap.createdAt, cap.updatedAt],
      );
    } else {
      await runQuery(
        `UPDATE harness_capabilities
         SET tenant_id=$2, schema=$3, kind=$4, name=$5, status=$6, contract=$7, owner=$8, version=$9,
             tags=$10::jsonb, source_refs=$11::jsonb, tests=$12::jsonb, metadata=$13::jsonb, updated_at=$14
         WHERE capability_id=$1`,
        [cap.id, tenantId, cap.schema, cap.kind, cap.name, cap.status, cap.contract, cap.owner, cap.version, JSON.stringify(cap.tags), JSON.stringify(cap.sourceRefs), JSON.stringify(cap.tests), JSON.stringify({ ...(cap.metadata ?? {}), ...(existing?.metadata ?? {}) }), cap.updatedAt],
      );
    }
    return getCapability(cap.id);
  }

  async function getCapability(capabilityId) {
    await ensureSchema();
    const res = await runQuery(
      `SELECT c.*,
        (SELECT COUNT(*)::int FROM harness_capability_reuse_events e WHERE e.capability_id = c.capability_id AND e.outcome = 'reused') AS reuse_count
       FROM harness_capabilities c WHERE c.capability_id = $1 LIMIT 1`,
      [String(capabilityId)],
    );
    return decodeCapabilityRow(res?.rows?.[0]);
  }

  async function listCapabilities({ tenantId = null, status = null, kind = null, limit = 200 } = {}) {
    await ensureSchema();
    const where = [];
    const params = [];
    if (tenantId) { params.push(String(tenantId)); where.push(`c.tenant_id = $${params.length}`); }
    if (status) { params.push(String(status)); where.push(`c.status = $${params.length}`); }
    if (kind) { params.push(String(kind)); where.push(`c.kind = $${params.length}`); }
    params.push(Math.min(500, Math.max(1, Number(limit) || 200)));
    const res = await runQuery(
      `SELECT c.*,
        (SELECT COUNT(*)::int FROM harness_capability_reuse_events e WHERE e.capability_id = c.capability_id AND e.outcome = 'reused') AS reuse_count
       FROM harness_capabilities c
       ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY c.updated_at DESC, c.capability_id ASC LIMIT $${params.length}`,
      params,
    );
    return (res?.rows ?? []).map(decodeCapabilityRow);
  }

  async function recordCapabilityReuse(raw = {}) {
    await ensureSchema();
    const ts = Number(now());
    const ev = normalizeReuseEvent(raw, { now: ts });
    const cap = await getCapability(ev.capabilityId);
    if (!cap) throw new CapabilityLedgerError("CAPABILITY_NOT_FOUND", `能力不存在：${ev.capabilityId}`);
    if (cap.status !== "ready") throw new CapabilityLedgerError("CAPABILITY_NOT_READY", `能力「${ev.capabilityId}」状态为 ${cap.status}，不能记录复用`);
    const tenantId = text(raw.tenantId ?? raw.tenant_id) || "default";
    await runQuery(
      `INSERT INTO harness_capability_reuse_events (event_id, capability_id, tenant_id, change_id, outcome, evidence_ref, actor, note, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (event_id) DO NOTHING`,
      [ev.eventId, ev.capabilityId, tenantId, ev.changeId, ev.outcome, ev.evidenceRef, ev.actor, ev.note, ev.createdAt],
    );
    return ev;
  }

  async function listCapabilityReuseEvents({ capabilityId = null, limit = 200 } = {}) {
    await ensureSchema();
    const params = [];
    let where = "";
    if (capabilityId) {
      params.push(String(capabilityId));
      where = "WHERE capability_id = $1";
    }
    params.push(Math.min(500, Math.max(1, Number(limit) || 200)));
    const res = await runQuery(
      `SELECT * FROM harness_capability_reuse_events ${where} ORDER BY created_at DESC, event_id ASC LIMIT $${params.length}`,
      params,
    );
    return (res?.rows ?? []).map(decodeReuseRow);
  }

  async function capabilityAudit() {
    const [caps, events] = await Promise.all([listCapabilities({ limit: 500 }), listCapabilityReuseEvents({ limit: 1000 })]);
    return buildCapabilityAudit(caps, events);
  }

  // ── Capability precipitation candidates ─────────────────────────────────

  async function proposeCapabilityCandidate(raw = {}) {
    await ensureSchema();
    const ts = Number(now());
    const incoming = normalizeCapabilityCandidate(raw, { now: ts });
    const existing = await getCapabilityCandidate(incoming.candidateId);
    const capabilities = await listCapabilities({ tenantId: incoming.tenantId, limit: 500 });
    const plan = planCapabilityCandidateProposal({ existing, incoming, capabilities, now: ts });
    const cand = plan.candidate;
    if (!existing) {
      await runQuery(
        `INSERT INTO harness_capability_candidates
          (candidate_id, schema, fingerprint, tenant_id, project_id, status, kind, name, suggested_capability_id,
           contract, tags, source_refs, tests, evidence_refs, ledger_matches, recommendation, rationale,
           source_kind, source_ref, change_id, task_id, session_id, proposed_by, promoted_capability_id,
           rejection_reason, metadata, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb,$13::jsonb,$14::jsonb,$15::jsonb,
                 $16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26::jsonb,$27,$28)`,
        [
          cand.candidateId, cand.schema, cand.fingerprint, cand.tenantId, cand.projectId, cand.status, cand.kind, cand.name,
          cand.suggestedCapabilityId, cand.contract, JSON.stringify(cand.tags), JSON.stringify(cand.sourceRefs),
          JSON.stringify(cand.tests), JSON.stringify(cand.evidenceRefs), JSON.stringify(cand.ledgerMatches),
          cand.recommendation, cand.rationale, cand.sourceKind, cand.sourceRef, cand.changeId, cand.taskId, cand.sessionId,
          cand.proposedBy, cand.promotedCapabilityId, cand.rejectionReason, JSON.stringify(cand.metadata), cand.createdAt, cand.updatedAt,
        ],
      );
    } else {
      await runQuery(
        `UPDATE harness_capability_candidates
         SET schema=$2, fingerprint=$3, tenant_id=$4, project_id=$5, status=$6, kind=$7, name=$8,
             suggested_capability_id=$9, contract=$10, tags=$11::jsonb, source_refs=$12::jsonb, tests=$13::jsonb,
             evidence_refs=$14::jsonb, ledger_matches=$15::jsonb, recommendation=$16, rationale=$17, source_kind=$18,
             source_ref=$19, change_id=$20, task_id=$21, session_id=$22, proposed_by=$23, promoted_capability_id=$24,
             rejection_reason=$25, metadata=$26::jsonb, updated_at=$27
         WHERE candidate_id=$1`,
        [
          cand.candidateId, cand.schema, cand.fingerprint, cand.tenantId, cand.projectId, cand.status, cand.kind, cand.name,
          cand.suggestedCapabilityId, cand.contract, JSON.stringify(cand.tags), JSON.stringify(cand.sourceRefs),
          JSON.stringify(cand.tests), JSON.stringify(cand.evidenceRefs), JSON.stringify(cand.ledgerMatches),
          cand.recommendation, cand.rationale, cand.sourceKind, cand.sourceRef, cand.changeId, cand.taskId, cand.sessionId,
          cand.proposedBy, cand.promotedCapabilityId, cand.rejectionReason, JSON.stringify(cand.metadata), ts,
        ],
      );
    }
    return {
      candidate: await getCapabilityCandidate(cand.candidateId),
      created: plan.created,
      duplicate: plan.duplicate,
      matches: cand.ledgerMatches,
    };
  }

  async function getCapabilityCandidate(candidateId) {
    await ensureSchema();
    const res = await runQuery("SELECT * FROM harness_capability_candidates WHERE candidate_id = $1 LIMIT 1", [String(candidateId)]);
    return decodeCapabilityCandidateRow(res?.rows?.[0]);
  }

  async function listCapabilityCandidates({ tenantId = null, projectId = null, status = null, kind = null, recommendation = null, limit = 200 } = {}) {
    await ensureSchema();
    const where = [];
    const params = [];
    if (tenantId) { params.push(String(tenantId)); where.push(`tenant_id = $${params.length}`); }
    if (projectId) { params.push(String(projectId)); where.push(`project_id = $${params.length}`); }
    if (status) { params.push(String(status)); where.push(`status = $${params.length}`); }
    if (kind) { params.push(String(kind)); where.push(`kind = $${params.length}`); }
    if (recommendation) { params.push(String(recommendation)); where.push(`recommendation = $${params.length}`); }
    params.push(Math.min(500, Math.max(1, Number(limit) || 200)));
    const res = await runQuery(
      `SELECT * FROM harness_capability_candidates
       ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY updated_at DESC, candidate_id ASC LIMIT $${params.length}`,
      params,
    );
    return (res?.rows ?? []).map(decodeCapabilityCandidateRow);
  }

  async function promoteCapabilityCandidate(candidateId, patch = {}, { actor = "unknown", nowMs = null } = {}) {
    await ensureSchema();
    const existing = await getCapabilityCandidate(candidateId);
    if (!existing) throw new CapabilityCandidateError("CAPABILITY_CANDIDATE_NOT_FOUND", `能力候选不存在：${candidateId}`);
    if (existing.status === "promoted" && existing.promotedCapabilityId) {
      return { candidate: existing, capability: await getCapability(existing.promotedCapabilityId), alreadyPromoted: true };
    }
    const ts = Number(nowMs ?? now());
    const cap = buildPromotedCapability(existing, patch ?? {}, { now: ts });
    const capability = await upsertCapability({ ...cap, tenantId: existing.tenantId });
    const mergedMeta = { ...(existing.metadata ?? {}), promotedBy: actor ?? "unknown", promotedAt: ts };
    await runQuery(
      `UPDATE harness_capability_candidates
       SET status='promoted', promoted_capability_id=$2, contract=$3, tags=$4::jsonb, source_refs=$5::jsonb,
           tests=$6::jsonb, recommendation='reuse', rationale=$7, metadata=$8::jsonb, updated_at=$9
       WHERE candidate_id=$1`,
      [
        existing.candidateId,
        capability.id,
        capability.contract,
        JSON.stringify(capability.tags),
        JSON.stringify(capability.sourceRefs),
        JSON.stringify(capability.tests),
        `已晋升为能力账本 ready 能力 ${capability.id}`,
        JSON.stringify(mergedMeta),
        ts,
      ],
    );
    return { candidate: await getCapabilityCandidate(existing.candidateId), capability, alreadyPromoted: false };
  }

  async function rejectCapabilityCandidate(candidateId, { reason = "rejected", actor = "unknown", nowMs = null } = {}) {
    await ensureSchema();
    const existing = await getCapabilityCandidate(candidateId);
    if (!existing) throw new CapabilityCandidateError("CAPABILITY_CANDIDATE_NOT_FOUND", `能力候选不存在：${candidateId}`);
    if (existing.status === "promoted" && existing.promotedCapabilityId) {
      throw new CapabilityCandidateError("CAPABILITY_CANDIDATE_ALREADY_PROMOTED", `候选 ${candidateId} 已晋升为 ${existing.promotedCapabilityId}，不能拒绝`);
    }
    const ts = Number(nowMs ?? now());
    const mergedMeta = { ...(existing.metadata ?? {}), rejectedBy: actor ?? "unknown", rejectedAt: ts };
    await runQuery(
      `UPDATE harness_capability_candidates
       SET status='rejected', rejection_reason=$2, metadata=$3::jsonb, updated_at=$4
       WHERE candidate_id=$1`,
      [existing.candidateId, text(reason) || "rejected", JSON.stringify(mergedMeta), ts],
    );
    return getCapabilityCandidate(existing.candidateId);
  }

  async function capabilityCandidateAudit({ tenantId = null, projectId = null } = {}) {
    await ensureSchema();
    const candidates = await listCapabilityCandidates({ tenantId, projectId, limit: 500 });
    return buildCapabilityCandidateAudit(candidates);
  }

  // ── Memory contract ────────────────────────────────────────────────────

  async function writeMemoryCandidate(raw = {}, { autoAccept = true, actor = "platform", nowMs = null } = {}) {
    await ensureSchema();
    const ts = Number(nowMs ?? now());
    const cand = normalizeMemoryCandidate(raw, { now: ts });
    const sourceHarness = cand.source?.harness ?? null;
    const inserted = await runQuery(
      `INSERT INTO harness_memory_candidates
        (candidate_id, schema, tenant_id, project_id, scope, address_key, kind, subject, title, body, confidence,
         evidence_refs, tags, source, source_harness, content_hash, status, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,$14::jsonb,$15,$16,'pending',$17)
       ON CONFLICT (candidate_id) DO NOTHING
       RETURNING candidate_id`,
      [cand.candidateId, cand.schema, cand.address.tenantId, cand.address.projectId, cand.address.scope, cand.address.key, cand.kind, cand.subject, cand.title, cand.body, cand.confidence, JSON.stringify(cand.evidenceRefs), JSON.stringify(cand.tags), JSON.stringify(cand.source), sourceHarness, cand.contentHash, cand.createdAt],
    );
    const created = Boolean(inserted?.rows?.[0]?.candidate_id);
    const existingReceipt = await getReceiptByCandidate(cand.candidateId);
    if (existingReceipt) {
      const existingEntry = existingReceipt.entryId ? await getMemoryEntry(existingReceipt.entryId) : null;
      return { candidate: await getMemoryCandidate(cand.candidateId), receipt: existingReceipt, entry: existingEntry, duplicate: true };
    }
    if (!autoAccept) {
      return { candidate: await getMemoryCandidate(cand.candidateId), receipt: null, entry: null, duplicate: !created };
    }
    const accepted = await acceptMemoryCandidate(cand.candidateId, { actor, nowMs: ts });
    return { ...accepted, duplicate: false };
  }

  // Runtime memory precipitation: proposals never auto-accept. Reuse-first
  // plan keeps active entries unique, merges evidence for pending duplicates,
  // and leaves explicit accept/reject + writeback receipts untouched.
  async function proposeMemoryCandidate(raw = {}, { actor = "runtime", nowMs = null } = {}) {
    await ensureSchema();
    const ts = Number(nowMs ?? now());
    const rawAddr = raw && typeof raw.address === "object" && raw.address ? raw.address : null;
    const cand = normalizeMemoryCandidate({
      ...raw,
      tenantId: raw.tenantId ?? raw.tenant_id ?? rawAddr?.tenantId,
      projectId: raw.projectId ?? raw.project_id ?? rawAddr?.projectId,
      scope: raw.scope ?? rawAddr?.scope,
    }, { now: ts });
    const [entries, existingCandidate, existingReceipt] = await Promise.all([
      listMemoryEntries({ tenantId: cand.address.tenantId, addressKey: cand.address.key, status: "active", limit: 200 }),
      getMemoryCandidate(cand.candidateId),
      getReceiptByCandidate(cand.candidateId),
    ]);
    const plan = planMemoryCandidateProposal({ incoming: cand, entries, existingCandidate, existingReceipt });
    const mergeRefs = (a, b) => [...new Set([...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])])];
    const mergeTags = (a, b) => [...new Set([...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])])];
    if (plan.recommendation === "reuse" && plan.reuseEntryId) {
      const entry = entries.find((e) => e.entryId === plan.reuseEntryId) ?? await getMemoryEntry(plan.reuseEntryId);
      if (entry && (entry.status ?? "active") === "active") {
        const mergedEntryEvidence = mergeRefs(entry.evidenceRefs, cand.evidenceRefs);
        const mergedEntryTags = mergeTags(entry.tags, cand.tags);
        if (mergedEntryEvidence.length !== entry.evidenceRefs.length || mergedEntryTags.length !== (entry.tags?.length ?? 0)) {
          await runQuery(
            "UPDATE harness_memory_entries SET evidence_refs=$2::jsonb, tags=$3::jsonb, updated_at=$4 WHERE entry_id=$1",
            [entry.entryId, JSON.stringify(mergedEntryEvidence), JSON.stringify(mergedEntryTags), ts],
          );
        }
        if (existingCandidate && existingCandidate.status !== "rejected") {
          const mergedCandEvidence = mergeRefs(existingCandidate.evidenceRefs, cand.evidenceRefs);
          const mergedCandTags = mergeTags(existingCandidate.tags, cand.tags);
          const mergedSource = { ...(existingCandidate.source ?? {}) };
          for (const [k, v] of Object.entries(cand.source ?? {})) {
            if (v !== null && v !== undefined && v !== "") mergedSource[k] = v;
          }
          await runQuery(
            `UPDATE harness_memory_candidates
             SET evidence_refs=$2::jsonb, tags=$3::jsonb, source=$4::jsonb, source_harness=$5,
                 recommendation=$6, matches=$7::jsonb, updated_at=$8
             WHERE candidate_id=$1`,
            [existingCandidate.candidateId, JSON.stringify(mergedCandEvidence), JSON.stringify(mergedCandTags), JSON.stringify(mergedSource), cand.source.harness, plan.recommendation, JSON.stringify(plan.matches), ts],
          );
        }
        return {
          candidate: existingCandidate ? await getMemoryCandidate(existingCandidate.candidateId) : null,
          entry: await getMemoryEntry(entry.entryId),
          receipt: existingReceipt,
          duplicate: true,
          created: false,
          reused: true,
          recommendation: plan.recommendation,
          rationale: plan.rationale,
          matches: plan.matches,
          actor,
        };
      }
    }
    if (plan.recommendation === "rejected" && existingCandidate) {
      const mergedEvidence = mergeRefs(existingCandidate.evidenceRefs, cand.evidenceRefs);
      const mergedTags = mergeTags(existingCandidate.tags, cand.tags);
      const mergedSource = { ...(existingCandidate.source ?? {}) };
      for (const [k, v] of Object.entries(cand.source ?? {})) {
        if (v !== null && v !== undefined && v !== "") mergedSource[k] = v;
      }
      await runQuery(
        `UPDATE harness_memory_candidates
         SET evidence_refs=$2::jsonb, tags=$3::jsonb, source=$4::jsonb, source_harness=$5,
             recommendation='rejected', matches=$6::jsonb, updated_at=$7
         WHERE candidate_id=$1`,
        [existingCandidate.candidateId, JSON.stringify(mergedEvidence), JSON.stringify(mergedTags), JSON.stringify(mergedSource), cand.source.harness, JSON.stringify(plan.matches), ts],
      );
      return {
        candidate: await getMemoryCandidate(existingCandidate.candidateId),
        entry: null,
        receipt: existingReceipt ?? null,
        duplicate: true,
        created: false,
        reused: false,
        recommendation: plan.recommendation,
        rationale: plan.rationale,
        matches: plan.matches,
        actor,
      };
    }
    if (existingReceipt) {
      return {
        candidate: existingCandidate,
        entry: existingReceipt.entryId ? await getMemoryEntry(existingReceipt.entryId) : null,
        receipt: existingReceipt,
        duplicate: true,
        created: false,
        reused: existingReceipt.status === "accepted",
        recommendation: plan.recommendation,
        rationale: plan.rationale,
        matches: plan.matches,
        actor,
      };
    }
    if (existingCandidate) {
      const mergedEvidence = mergeRefs(existingCandidate.evidenceRefs, cand.evidenceRefs);
      const mergedTags = mergeTags(existingCandidate.tags, cand.tags);
      const mergedSource = { ...(existingCandidate.source ?? {}) };
      for (const [k, v] of Object.entries(cand.source ?? {})) {
        if (v !== null && v !== undefined && v !== "") mergedSource[k] = v;
      }
      await runQuery(
        `UPDATE harness_memory_candidates
         SET evidence_refs=$2::jsonb, tags=$3::jsonb, source=$4::jsonb, source_harness=$5,
             recommendation=$6, matches=$7::jsonb, updated_at=$8
         WHERE candidate_id=$1`,
        [existingCandidate.candidateId, JSON.stringify(mergedEvidence), JSON.stringify(mergedTags), JSON.stringify(mergedSource), cand.source.harness, plan.recommendation, JSON.stringify(plan.matches), ts],
      );
      return {
        candidate: await getMemoryCandidate(existingCandidate.candidateId),
        entry: null,
        receipt: null,
        duplicate: true,
        created: false,
        reused: false,
        recommendation: plan.recommendation,
        rationale: plan.rationale,
        matches: plan.matches,
        actor,
      };
    }
    const ins = await runQuery(
      `INSERT INTO harness_memory_candidates
        (candidate_id, schema, tenant_id, project_id, scope, address_key, kind, subject, title, body, confidence,
         evidence_refs, tags, source, source_harness, content_hash, status, recommendation, matches, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,$14::jsonb,$15,$16,'pending',$17,$18::jsonb,$19,$19)
       ON CONFLICT (candidate_id) DO NOTHING
       RETURNING candidate_id`,
      [cand.candidateId, cand.schema, cand.address.tenantId, cand.address.projectId, cand.address.scope, cand.address.key, cand.kind, cand.subject, cand.title, cand.body, cand.confidence, JSON.stringify(cand.evidenceRefs), JSON.stringify(cand.tags), JSON.stringify(cand.source), cand.source.harness, cand.contentHash, plan.recommendation, JSON.stringify(plan.matches), ts],
    );
    const created = Boolean(ins?.rows?.[0]?.candidate_id);
    if (!created) {
      const raced = await getMemoryCandidate(cand.candidateId);
      if (raced) {
        const mergedEvidence = mergeRefs(raced.evidenceRefs, cand.evidenceRefs);
        const mergedTags = mergeTags(raced.tags, cand.tags);
        await runQuery(
          "UPDATE harness_memory_candidates SET evidence_refs=$2::jsonb, tags=$3::jsonb, updated_at=$4 WHERE candidate_id=$1",
          [raced.candidateId, JSON.stringify(mergedEvidence), JSON.stringify(mergedTags), ts],
        );
      }
    }
    return {
      candidate: await getMemoryCandidate(cand.candidateId),
      entry: null,
      receipt: null,
      duplicate: !created,
      created,
      reused: false,
      recommendation: plan.recommendation,
      rationale: plan.rationale,
      matches: plan.matches,
      actor,
    };
  }

  async function recordMemoryUsage({ entryIds = [], tenantId = "default", projectId = null, harness = "unknown", turnKey = null, assemblyId = null, nowMs = null } = {}) {
    await ensureSchema();
    const ts = Number(nowMs ?? now());
    const ids = [...new Set((Array.isArray(entryIds) ? entryIds : []).map((x) => text(x)).filter(Boolean))];
    const events = [];
    let recorded = 0;
    let duplicate = 0;
    let skipped = 0;
    for (const entryId of ids) {
      const entry = await getMemoryEntry(entryId);
      if (!entry) {
        skipped += 1;
        events.push({ entryId, recorded: false, skipped: true, reason: "MEMORY_ENTRY_NOT_FOUND" });
        continue;
      }
      if (tenantId && entry.tenantId !== tenantId) {
        skipped += 1;
        events.push({ entryId, recorded: false, skipped: true, reason: "MEMORY_TENANT_MISMATCH" });
        continue;
      }
      if (entry.status && entry.status !== "active") {
        skipped += 1;
        events.push({ entryId, recorded: false, skipped: true, reason: "MEMORY_ENTRY_NOT_ACTIVE" });
        continue;
      }
      const event = buildMemoryUsageEvent({
        entryId,
        tenantId: entry.tenantId,
        projectId: projectId ?? entry.projectId,
        addressKey: entry.addressKey,
        harness,
        turnKey,
        assemblyId,
        now: ts,
      });
      const ins = await runQuery(
        `INSERT INTO harness_memory_usage_events
          (event_id, schema, tenant_id, project_id, entry_id, address_key, harness, turn_key, assembly_id, evidence_ref, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT (event_id) DO NOTHING
         RETURNING event_id`,
        [event.eventId, event.schema, event.tenantId, event.projectId, event.entryId, event.addressKey, event.harness, event.turnKey, event.assemblyId, event.evidenceRef, event.createdAt],
      );
      if (ins?.rows?.[0]?.event_id) {
        // A recorded reuse receipt only exists for successful completed turns:
        // count both used and successful feedback and refresh last_verified_at
        // (idempotent replays never reach this branch).
        await runQuery(
          "UPDATE harness_memory_entries SET used_count = used_count + 1, success_count = success_count + 1, last_verified_at = $2, updated_at = $2 WHERE entry_id = $1",
          [entryId, ts],
        );
        recorded += 1;
        events.push({ entryId, recorded: true, duplicate: false, outcome: "success", eventId: event.eventId, evidenceRef: event.evidenceRef });
      } else {
        duplicate += 1;
        events.push({ entryId, recorded: false, duplicate: true, eventId: event.eventId, evidenceRef: event.evidenceRef });
      }
    }
    return {
      schema: MEMORY_REUSE_RECEIPT_SCHEMA,
      requested: ids.length,
      recorded,
      successRecorded: recorded,
      duplicate,
      skipped,
      events,
    };
  }

  async function listMemoryUsageEvents({ tenantId = null, entryId = null, limit = 200 } = {}) {
    await ensureSchema();
    const where = [];
    const params = [];
    if (tenantId) { params.push(String(tenantId)); where.push(`tenant_id = $${params.length}`); }
    if (entryId) { params.push(String(entryId)); where.push(`entry_id = $${params.length}`); }
    params.push(Math.min(1000, Math.max(1, Number(limit) || 200)));
    const res = await runQuery(
      `SELECT * FROM harness_memory_usage_events ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC, event_id ASC LIMIT $${params.length}`,
      params,
    );
    return (res?.rows ?? []).map((row) => ({
      schema: row.schema,
      eventId: row.event_id,
      entryId: row.entry_id,
      tenantId: row.tenant_id,
      projectId: row.project_id,
      addressKey: row.address_key ?? null,
      harness: row.harness ?? null,
      turnKey: row.turn_key ?? null,
      assemblyId: row.assembly_id ?? null,
      evidenceRef: row.evidence_ref,
      createdAt: numOrNull(row.created_at),
    }));
  }

  async function memoryPrecipitationAudit({ tenantId = null, projectId = null } = {}) {
    await ensureSchema();
    const [candidates, entries, usageEvents] = await Promise.all([
      listMemoryCandidates({ tenantId, projectId, limit: 500 }),
      listMemoryEntries({ tenantId, projectId, status: null, limit: 2000 }),
      listMemoryUsageEvents({ tenantId, limit: 1000 }),
    ]);
    return buildMemoryPrecipitationAudit({ candidates, entries, usageEvents });
  }

  async function planMemoryMaintenance({ tenantId = "default", projectId = null, scope = null, nowMs = null, policy = {} } = {}) {
    await ensureSchema();
    const entries = await listMemoryEntries({ tenantId, projectId, scope, status: null, limit: 2000 });
    return evaluateMemoryMaintenance(entries, { now: Number(nowMs ?? now()), policy });
  }

  async function listMemoryMaintenanceRuns({ tenantId = null, projectId = null, scope = null, limit = 50 } = {}) {
    await ensureSchema();
    const where = [];
    const params = [];
    for (const [col, val] of [["tenant_id", tenantId], ["project_id", projectId], ["scope", scope]]) {
      if (val !== null && val !== undefined && val !== "") {
        params.push(String(val));
        where.push(`${col} = $${params.length}`);
      }
    }
    params.push(Math.min(500, Math.max(1, Number(limit) || 50)));
    const res = await runQuery(
      `SELECT * FROM harness_memory_maintenance_runs ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC, apply DESC, run_id ASC LIMIT $${params.length}`,
      params,
    );
    return (res?.rows ?? []).map(decodeMemoryMaintenanceRunRow);
  }

  async function runMemoryMaintenance({
    tenantId = "default",
    projectId = null,
    scope = null,
    apply = false,
    actor = "platform",
    nowMs = null,
    policy = {},
  } = {}) {
    await ensureSchema();
    const ts = Number(nowMs ?? now());
    const plan = await planMemoryMaintenance({ tenantId, projectId, scope, nowMs: ts, policy });
    const doApply = Boolean(apply);
    let expiredEntryIds = [];
    if (doApply && plan.expireEntryIds.length > 0) {
      expiredEntryIds = await withTx(async (q) => {
        const out = [];
        for (const action of plan.actions.filter((a) => a.action === "expire")) {
          if (!action.entryId) continue;
          const res = await q(
            `UPDATE harness_memory_entries
               SET status = 'expired', expired_at = $3, expire_reason = $4, updated_at = $3,
                   valid_to = COALESCE(valid_to, $3)
             WHERE tenant_id = $1 AND entry_id = $2 AND status = 'active'
             RETURNING entry_id`,
            [tenantId, action.entryId, ts, `maintenance:${action.reason}`],
          );
          const entryId = res?.rows?.[0]?.entry_id;
          if (entryId) out.push(entryId);
        }
        return out;
      });
    }
    const runId = buildMemoryMaintenanceRunId({
      tenantId,
      projectId,
      scope,
      apply: doApply,
      at: ts,
      expiredEntryIds,
      actionCount: plan.actions.length,
      actor,
    });
    const stored = {
      schema: MEMORY_MAINTENANCE_RUN_SCHEMA,
      runId,
      tenantId,
      projectId: projectId ?? null,
      scope: scope ?? null,
      apply: doApply,
      dryRun: !doApply,
      policy: plan.policy,
      summary: {
        ...plan.summary,
        applied: expiredEntryIds.length,
      },
      actions: plan.actions,
      expiredEntryIds,
      actor,
      createdAt: ts,
    };
    await runQuery(
      `INSERT INTO harness_memory_maintenance_runs
        (run_id, schema, tenant_id, project_id, scope, apply, policy, summary, actions, expired_entry_ids, actor, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb,$10::jsonb,$11,$12)
       ON CONFLICT (run_id) DO NOTHING`,
      [stored.runId, stored.schema, stored.tenantId, stored.projectId, stored.scope, stored.apply, JSON.stringify(stored.policy), JSON.stringify(stored.summary), JSON.stringify(stored.actions), JSON.stringify(stored.expiredEntryIds), stored.actor, stored.createdAt],
    );
    return {
      ...stored,
      plan,
      applied: expiredEntryIds.length,
    };
  }

  async function reviewMemoryEntry({
    entryId,
    decision,
    tenantId = null,
    actor = "platform",
    note = "",
    nowMs = null,
    batchId = null,
  } = {}) {
    await ensureSchema();
    const input = normalizeMemoryReviewInput({ entryId, decision, actor, note, nowMs: nowMs ?? now() });
    return withTx(async (q) => {
      const res = await q("SELECT * FROM harness_memory_entries WHERE entry_id = $1 LIMIT 1 FOR UPDATE", [input.entryId]);
      const entry = decodeEntryRow(res?.rows?.[0]);
      if (!entry || (tenantId && entry.tenantId !== String(tenantId))) {
        throw new MemoryReviewError("MEMORY_ENTRY_NOT_FOUND", `记忆条目不存在：${input.entryId}`);
      }
      const plan = planMemoryReview(entry, { ...input, entryId: entry.entryId });
      const p = plan.patch;
      await q(
        `UPDATE harness_memory_entries
           SET status=$2, pinned=$3, pinned_at=$4, pinned_by=$5, reviewed_at=$6, reviewed_by=$7,
               review_note=$8, expired_at=$9, expire_reason=$10, updated_at=$11,
               valid_to = COALESCE(valid_to, $9::bigint)
         WHERE entry_id=$1`,
        [entry.entryId, p.status, p.pinned, p.pinnedAt, p.pinnedBy, p.reviewedAt, p.reviewedBy, p.reviewNote, p.expiredAt, p.expireReason, p.updatedAt],
      );
      const ins = await q(
        `INSERT INTO harness_memory_reviews
          (review_id, schema, tenant_id, project_id, entry_id, decision, from_status, to_status, pinned_before, pinned_after, actor, note, batch_id, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         ON CONFLICT (review_id) DO NOTHING
         RETURNING review_id`,
        [plan.reviewId, plan.schema, entry.tenantId, entry.projectId, entry.entryId, plan.decision, plan.fromStatus, plan.toStatus, plan.pinnedBefore, plan.pinnedAfter, plan.actor, plan.note, batchId ? String(batchId) : null, plan.createdAt],
      );
      const updated = decodeEntryRow((await q("SELECT * FROM harness_memory_entries WHERE entry_id = $1 LIMIT 1", [entry.entryId]))?.rows?.[0]);
      return {
        schema: MEMORY_REVIEW_SCHEMA,
        reviewId: plan.reviewId,
        entryId: entry.entryId,
        decision: plan.decision,
        actor: plan.actor,
        note: plan.note,
        createdAt: plan.createdAt,
        fromStatus: plan.fromStatus,
        toStatus: plan.toStatus,
        pinnedBefore: plan.pinnedBefore,
        pinnedAfter: plan.pinnedAfter,
        expireReason: plan.expireReason,
        batchId: batchId ? String(batchId) : null,
        duplicate: !ins?.rows?.[0]?.review_id,
        entry: updated,
      };
    });
  }

  async function listMemoryReviews({ tenantId = null, projectId = null, entryId = null, decision = null, batchId = null, limit = 100 } = {}) {
    await ensureSchema();
    const where = [];
    const params = [];
    for (const [col, val] of [["tenant_id", tenantId], ["project_id", projectId], ["entry_id", entryId], ["decision", decision], ["batch_id", batchId]]) {
      if (val !== null && val !== undefined && val !== "") {
        params.push(String(val));
        where.push(`${col} = $${params.length}`);
      }
    }
    params.push(Math.min(500, Math.max(1, Number(limit) || 100)));
    const res = await runQuery(
      `SELECT * FROM harness_memory_reviews ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC, review_id ASC LIMIT $${params.length}`,
      params,
    );
    return (res?.rows ?? []).map(decodeMemoryReviewRow);
  }

  function publicBatch(batch) {
    if (!batch) return null;
    return {
      schema: batch.schema,
      batchId: batch.batchId,
      tenantId: batch.tenantId,
      projectId: batch.projectId,
      apply: batch.apply,
      actor: batch.actor,
      note: batch.note,
      summary: batch.summary,
      items: batch.items,
      reviewIds: batch.reviewIds,
      createdAt: batch.createdAt,
    };
  }

  async function runMemoryReviewBatch({
    tenantId = "default",
    projectId = null,
    items = [],
    actor = "platform",
    note = "",
    apply = false,
    nowMs = null,
    batchId = null,
  } = {}) {
    await ensureSchema();
    const input = normalizeMemoryReviewBatchInput({
      tenantId,
      projectId,
      items,
      actor,
      note,
      apply,
      nowMs: nowMs ?? now(),
      batchId,
    });
    return withTx(async (q) => {
      const existingRes = await q("SELECT * FROM harness_memory_review_batches WHERE batch_id = $1 LIMIT 1", [input.batchId]);
      const existing = decodeMemoryReviewBatchRow(existingRes?.rows?.[0]);
      if (existing) {
        if (existing.tenantId !== input.tenantId) {
          throw new MemoryReviewQueueError("MEMORY_REVIEW_BATCH_CONFLICT", `批量评审 ID 属于其他租户：${input.batchId}`);
        }
        return { ...publicBatch(existing), duplicate: true };
      }
      const entries = [];
      for (const item of input.items) {
        const res = await q(
          `SELECT * FROM harness_memory_entries WHERE entry_id = $1 LIMIT 1${input.apply ? " FOR UPDATE" : ""}`,
          [item.entryId],
        );
        const entry = decodeEntryRow(res?.rows?.[0]);
        if (entry) entries.push(entry);
      }
      const plan = planMemoryReviewBatch(entries, input);
      const runItems = [];
      const reviewIds = [];
      for (const item of plan.items) {
        if (!input.apply) {
          runItems.push({
            entryId: item.entryId,
            decision: item.decision,
            note: item.note,
            reviewId: item.reviewId,
            fromStatus: item.fromStatus,
            toStatus: item.toStatus,
            pinnedBefore: item.pinnedBefore,
            pinnedAfter: item.pinnedAfter,
            expireReason: item.expireReason,
            applied: false,
            duplicate: false,
          });
          continue;
        }
        const patch = item.patch;
        await q(
          `UPDATE harness_memory_entries
             SET status=$2, pinned=$3, pinned_at=$4, pinned_by=$5, reviewed_at=$6, reviewed_by=$7,
                 review_note=$8, expired_at=$9, expire_reason=$10, updated_at=$11,
                 valid_to = COALESCE(valid_to, $9::bigint)
           WHERE entry_id=$1`,
          [item.entryId, patch.status, patch.pinned, patch.pinnedAt, patch.pinnedBy, patch.reviewedAt, patch.reviewedBy, patch.reviewNote, patch.expiredAt, patch.expireReason, patch.updatedAt],
        );
        const entry = entries.find((e) => e.entryId === item.entryId);
        const ins = await q(
          `INSERT INTO harness_memory_reviews
            (review_id, schema, tenant_id, project_id, entry_id, decision, from_status, to_status, pinned_before, pinned_after, actor, note, batch_id, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
           ON CONFLICT (review_id) DO NOTHING
           RETURNING review_id`,
          [item.reviewId, MEMORY_REVIEW_SCHEMA, entry.tenantId, entry.projectId, item.entryId, item.decision, item.fromStatus, item.toStatus, item.pinnedBefore, item.pinnedAfter, input.actor, item.note, input.batchId, input.createdAt],
        );
        reviewIds.push(item.reviewId);
        runItems.push({
          entryId: item.entryId,
          decision: item.decision,
          note: item.note,
          reviewId: item.reviewId,
          fromStatus: item.fromStatus,
          toStatus: item.toStatus,
          pinnedBefore: item.pinnedBefore,
          pinnedAfter: item.pinnedAfter,
          expireReason: item.expireReason,
          applied: true,
          duplicate: !ins?.rows?.[0]?.review_id,
        });
      }
      const summary = {
        ...plan.summary,
        planned: plan.items.length,
        applied: input.apply ? plan.items.length : 0,
      };
      const stored = {
        schema: MEMORY_REVIEW_BATCH_SCHEMA,
        batchId: input.batchId,
        tenantId: input.tenantId,
        projectId: input.projectId,
        apply: input.apply,
        actor: input.actor,
        note: input.note,
        createdAt: input.createdAt,
        summary,
        items: runItems,
        reviewIds,
      };
      await q(
        `INSERT INTO harness_memory_review_batches
          (batch_id, schema, tenant_id, project_id, apply, actor, note, summary, items, review_ids, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10::jsonb,$11)
         ON CONFLICT (batch_id) DO NOTHING`,
        [stored.batchId, stored.schema, stored.tenantId, stored.projectId, stored.apply, stored.actor, stored.note, JSON.stringify(stored.summary), JSON.stringify(stored.items), JSON.stringify(stored.reviewIds), stored.createdAt],
      );
      return { ...stored, duplicate: false };
    });
  }

  async function getMemoryReviewBatch(batchId, { tenantId = null } = {}) {
    await ensureSchema();
    const res = await runQuery("SELECT * FROM harness_memory_review_batches WHERE batch_id = $1 LIMIT 1", [String(batchId)]);
    const row = decodeMemoryReviewBatchRow(res?.rows?.[0]);
    if (!row || (tenantId && row.tenantId !== String(tenantId))) return null;
    return publicBatch(row);
  }

  async function listMemoryReviewBatches({ tenantId = null, projectId = null, apply = null, limit = 50 } = {}) {
    await ensureSchema();
    const where = [];
    const params = [];
    for (const [col, val] of [["tenant_id", tenantId], ["project_id", projectId]]) {
      if (val !== null && val !== undefined && val !== "") {
        params.push(String(val));
        where.push(`${col} = $${params.length}`);
      }
    }
    if (apply !== null && apply !== undefined && apply !== "") {
      params.push(Boolean(apply));
      where.push(`apply = $${params.length}`);
    }
    params.push(Math.min(500, Math.max(1, Number(limit) || 50)));
    const res = await runQuery(
      `SELECT * FROM harness_memory_review_batches ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC, batch_id ASC LIMIT $${params.length}`,
      params,
    );
    return (res?.rows ?? []).map((row) => publicBatch(decodeMemoryReviewBatchRow(row)));
  }

  // ── Cross-harness memory transfer (bundle export + import run audit) ────

  async function exportMemoryTransfer({ tenantId = "default", projectId = "default", scope = "project", harness = "unknown", note = "", nowMs = null } = {}) {
    await ensureSchema();
    const ts = Number(nowMs ?? now());
    const addr = memoryAddress({ tenantId, projectId, scope });
    const entries = await listMemoryEntries({ tenantId: addr.tenantId, projectId: addr.projectId, scope: addr.scope, status: "active", limit: 2000 });
    const bundle = buildMemoryTransferBundle({
      entries,
      source: { tenantId: addr.tenantId, projectId: addr.projectId, scope: addr.scope },
      expectedSource: { tenantId: addr.tenantId, projectId: addr.projectId, scope: addr.scope },
      harness,
      note,
      generatedAt: ts,
    });
    return { schema: "memory-transfer-export/1", bundle, entries: entries.length, exportedAt: ts };
  }

  async function runMemoryTransferImport({
    tenantId = "default",
    projectId = "default",
    scope = "project",
    bundle = null,
    onConflict = "skip",
    apply = false,
    actor = "unknown",
    note = "",
    runId = null,
    nowMs = null,
  } = {}) {
    await ensureSchema();
    const verified = verifyMemoryTransferBundle(bundle);
    const addr = memoryAddress({ tenantId, projectId, scope });
    const ts = Number(nowMs ?? now());
    const policy = normalizeMemoryTransferPolicy(onConflict);
    const actorName = text(actor) || "unknown";
    const id = text(runId) || buildMemoryTransferImportId({
      bundleId: verified.bundleId,
      target: { tenantId: addr.tenantId, projectId: addr.projectId, scope: addr.scope },
      policy,
      apply,
      actor: actorName,
      note,
      at: ts,
    });
    return withTx(async (q) => {
      const existingRes = await q("SELECT * FROM harness_memory_transfer_runs WHERE run_id = $1 LIMIT 1", [id]);
      const existing = decodeMemoryTransferRunRow(existingRes?.rows?.[0]);
      if (existing) {
        if (existing.tenantId !== addr.tenantId) {
          throw new MemoryTransferError("MEMORY_TRANSFER_RUN_CONFLICT", `传递批次 ${id} 属于其他租户，不能重放`);
        }
        return { ...existing, duplicate: true };
      }
      const entriesRes = await q(
        `SELECT * FROM harness_memory_entries WHERE tenant_id = $1 AND address_key = $2 ORDER BY entry_id ASC${apply ? " FOR UPDATE" : ""}`,
        [addr.tenantId, addr.key],
      );
      const existingEntries = (entriesRes?.rows ?? []).map(decodeEntryRow);
      const plan = planMemoryTransferImport({
        bundle: verified,
        target: { tenantId: addr.tenantId, projectId: addr.projectId, scope: addr.scope },
        existingEntries,
        onConflict: policy,
        now: ts,
      });
      const bundleItemsById = new Map(verified.items.map((it) => [it.sourceEntryId, it]));
      const existingEntriesById = new Map(existingEntries.map((e) => [e.entryId, e]));
      let appliedCount = 0;
      const items = [];
      for (const item of plan.items) {
        let applied = false;
        let conflictId = null;
        if (apply) {
          if (item.action === "supersede" && item.supersedes.length > 0) {
            await q(
              "UPDATE harness_memory_entries SET status='superseded', updated_at=$3, superseded_at=$3, valid_to=$3 WHERE tenant_id=$1 AND address_key=$2 AND entry_id = ANY($4::text[]) AND status='active'",
              [addr.tenantId, addr.key, ts, item.supersedes],
            );
          }
          if ((item.action === "insert" || item.action === "supersede") && item.entry) {
            const e = item.entry;
            await q(
              `INSERT INTO harness_memory_entries
                (entry_id, schema, tenant_id, project_id, scope, address_key, kind, subject, title, body, confidence,
                 evidence_refs, tags, source, source_harness, content_hash, status, supersedes,
                 created_at, updated_at, last_verified_at, valid_from)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,$14::jsonb,$15,$16,'active',$17::jsonb,$18,$19,$20,$21)`,
              [
                e.entryId, e.schema, e.tenantId, e.projectId, e.scope, e.addressKey, e.kind, e.subject, e.title, e.body, e.confidence,
                JSON.stringify(e.evidenceRefs), JSON.stringify(e.tags), JSON.stringify(e.source), e.source?.harness ?? e.sourceHarness ?? null,
                e.contentHash, JSON.stringify(e.supersedes), e.createdAt, e.updatedAt, e.lastVerifiedAt,
                Number(e.validFrom ?? e.createdAt),
              ],
            );
            applied = true;
            appliedCount += 1;
          }
          if (item.action === "conflict") {
            const sourceItem = bundleItemsById.get(item.sourceEntryId);
            const targetEntry = existingEntriesById.get(item.conflictEntryIds[0]);
            if (!sourceItem || !targetEntry) {
              throw new MemoryConflictError("MEMORY_CONFLICT_TARGET_STALE", `无法记录冲突：缺少来源或目标快照（${item.sourceEntryId} / ${item.conflictEntryIds[0] ?? "?"}）`);
            }
            const conflict = buildMemoryConflictRecord({
              tenantId: addr.tenantId,
              projectId: addr.projectId,
              scope: addr.scope,
              runId: id,
              bundleId: verified.bundleId,
              bundleDigest: verified.digest,
              bundleSource: verified.source,
              sourceItem,
              targetEntry,
              conflictEntryIds: item.conflictEntryIds,
              now: ts,
            });
            await insertMemoryConflictRow(q, conflict);
            conflictId = conflict.conflictId;
          }
        }
        items.push({
          sourceEntryId: item.sourceEntryId,
          entryId: item.targetEntryId,
          action: item.action,
          reason: item.reason,
          existingEntryId: item.existingEntryId,
          supersedes: item.supersedes,
          applied,
          conflictId,
        });
      }
      const summary = { ...plan.summary, applied: appliedCount };
      const run = {
        schema: MEMORY_TRANSFER_RUN_SCHEMA,
        runId: id,
        tenantId: addr.tenantId,
        projectId: addr.projectId,
        scope: addr.scope,
        addressKey: addr.key,
        bundleId: verified.bundleId,
        bundleDigest: verified.digest,
        source: verified.source,
        policy,
        apply: Boolean(apply),
        dryRun: !apply,
        actor: actorName,
        note: text(note),
        summary,
        items,
        createdAt: ts,
        duplicate: false,
      };
      await q(
        `INSERT INTO harness_memory_transfer_runs
          (run_id, schema, tenant_id, project_id, scope, address_key, bundle_id, bundle_digest, source, policy, apply, actor, note, summary, items, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14::jsonb,$15::jsonb,$16)`,
        [run.runId, run.schema, run.tenantId, run.projectId, run.scope, run.addressKey, run.bundleId, run.bundleDigest, JSON.stringify(run.source), run.policy, run.apply, run.actor, run.note, JSON.stringify(run.summary), JSON.stringify(run.items), run.createdAt],
      );
      return run;
    });
  }

  async function getMemoryTransferRun(runId, { tenantId = null } = {}) {
    await ensureSchema();
    const res = await runQuery("SELECT * FROM harness_memory_transfer_runs WHERE run_id = $1 LIMIT 1", [String(runId)]);
    const run = decodeMemoryTransferRunRow(res?.rows?.[0]);
    if (!run) return null;
    if (tenantId && run.tenantId !== tenantId) return null;
    return run;
  }

  async function listMemoryTransferRuns({ tenantId = null, projectId = null, scope = null, apply = null, limit = 50 } = {}) {
    await ensureSchema();
    const where = [];
    const params = [];
    for (const [col, val] of [["tenant_id", tenantId], ["project_id", projectId], ["scope", scope]]) {
      if (val !== null && val !== undefined && val !== "") {
        params.push(String(val));
        where.push(`${col} = $${params.length}`);
      }
    }
    if (apply === true || apply === false) {
      params.push(Boolean(apply));
      where.push(`apply = $${params.length}`);
    }
    params.push(Math.min(200, Math.max(1, Number(limit) || 50)));
    const res = await runQuery(
      `SELECT * FROM harness_memory_transfer_runs ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC, run_id ASC LIMIT $${params.length}`,
      params,
    );
    return (res?.rows ?? []).map(decodeMemoryTransferRunRow).filter(Boolean);
  }


  // ── Memory transfer conflict inbox (explicit resolution + audit) ────────

  async function getMemoryConflict(conflictId, { tenantId = null } = {}) {
    await ensureSchema();
    const res = await runQuery("SELECT * FROM harness_memory_conflicts WHERE conflict_id = $1 LIMIT 1", [String(conflictId)]);
    const conflict = decodeMemoryConflictRow(res?.rows?.[0]);
    if (!conflict) return null;
    if (tenantId && conflict.tenantId !== tenantId) return null;
    return conflict;
  }

  async function listMemoryConflicts({
    tenantId = null,
    projectId = null,
    scope = null,
    runId = null,
    status = "open",
    limit = 100,
  } = {}) {
    await ensureSchema();
    const st = normalizeMemoryConflictStatus(status);
    const where = [];
    const params = [];
    for (const [col, val] of [["tenant_id", tenantId], ["project_id", projectId], ["scope", scope], ["run_id", runId]]) {
      if (val !== null && val !== undefined && val !== "") {
        params.push(String(val));
        where.push(`${col} = $${params.length}`);
      }
    }
    if (st !== "all") {
      params.push(st);
      where.push(`status = $${params.length}`);
    }
    params.push(Math.min(500, Math.max(1, Number(limit) || 100)));
    const res = await runQuery(
      `SELECT * FROM harness_memory_conflicts ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY CASE WHEN status = 'open' THEN 0 ELSE 1 END, created_at DESC, conflict_id ASC
       LIMIT $${params.length}`,
      params,
    );
    return (res?.rows ?? []).map(decodeMemoryConflictRow).filter(Boolean);
  }

  async function resolveMemoryConflict(
    conflictId,
    { tenantId = "default", action, actor = "unknown", note = "", nowMs = null } = {},
  ) {
    await ensureSchema();
    const act = normalizeMemoryConflictAction(action);
    const ts = Number(nowMs ?? now());
    return withTx(async (q) => {
      const res = await q(
        "SELECT * FROM harness_memory_conflicts WHERE conflict_id = $1 AND tenant_id = $2 FOR UPDATE",
        [String(conflictId), String(tenantId)],
      );
      const conflict = decodeMemoryConflictRow(res?.rows?.[0]);
      if (!conflict) {
        throw new MemoryConflictError("MEMORY_CONFLICT_NOT_FOUND", `记忆冲突不存在：${conflictId}`);
      }
      if (conflict.status !== "open") {
        throw new MemoryConflictError("MEMORY_CONFLICT_ALREADY_RESOLVED", `记忆冲突已解决：${conflictId}（${conflict.resolution?.action ?? conflict.status}）`, {
          conflictId,
          status: conflict.status,
          resolution: conflict.resolution ?? null,
        });
      }
      const entriesRes = await q(
        "SELECT * FROM harness_memory_entries WHERE tenant_id = $1 AND address_key = $2 ORDER BY entry_id ASC FOR UPDATE",
        [conflict.tenantId, conflict.addressKey],
      );
      const targetEntries = (entriesRes?.rows ?? []).map(decodeEntryRow);
      const plan = planMemoryConflictResolution({
        conflict,
        targetEntries,
        action: act,
        actor,
        note,
        now: ts,
      });
      if (plan.entryPatch) {
        await q(
          "UPDATE harness_memory_entries SET evidence_refs=$3::jsonb, tags=$4::jsonb, updated_at=$5 WHERE tenant_id=$1 AND address_key=$2 AND entry_id=$6 AND status='active'",
          [
            conflict.tenantId,
            conflict.addressKey,
            JSON.stringify(plan.entryPatch.evidenceRefs),
            JSON.stringify(plan.entryPatch.tags),
            ts,
            plan.entryPatch.entryId,
          ],
        );
      }
      if (plan.newEntry) {
        if (plan.supersedeEntryIds.length > 0) {
          await q(
            "UPDATE harness_memory_entries SET status='superseded', updated_at=$3, superseded_at=$3, valid_to=$3 WHERE tenant_id=$1 AND address_key=$2 AND entry_id = ANY($4::text[]) AND status='active'",
            [conflict.tenantId, conflict.addressKey, ts, plan.supersedeEntryIds],
          );
        }
        const e = plan.newEntry;
        await q(
          `INSERT INTO harness_memory_entries
            (entry_id, schema, tenant_id, project_id, scope, address_key, kind, subject, title, body, confidence,
             evidence_refs, tags, source, source_harness, content_hash, status, supersedes,
             created_at, updated_at, last_verified_at, valid_from)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,$14::jsonb,$15,$16,'active',$17::jsonb,$18,$19,$20,$21)`,
          [
            e.entryId, e.schema, e.tenantId, e.projectId, e.scope, e.addressKey, e.kind, e.subject, e.title, e.body, e.confidence,
            JSON.stringify(e.evidenceRefs), JSON.stringify(e.tags), JSON.stringify(e.source), e.source?.harness ?? e.sourceHarness ?? null,
            e.contentHash, JSON.stringify(e.supersedes), e.createdAt, e.updatedAt, e.lastVerifiedAt,
            Number(e.validFrom ?? e.createdAt),
          ],
        );
      }
      const details = {
        supersedeEntryIds: plan.supersedeEntryIds,
        addedEvidenceRefs: plan.addedEvidenceRefs,
        addedTags: plan.addedTags,
        entryPatch: plan.entryPatch
          ? { entryId: plan.entryPatch.entryId, evidenceRefs: plan.entryPatch.evidenceRefs, tags: plan.entryPatch.tags }
          : null,
      };
      const upd = await q(
        `UPDATE harness_memory_conflicts
         SET status='resolved', resolution_action=$2, resolution_id=$3, resolution_note=$4, resolved_by=$5,
             resolved_at=$6, result_entry_id=$7, resolution_details=$8::jsonb, updated_at=$6
         WHERE conflict_id=$1 AND tenant_id=$9 AND status='open'
         RETURNING *`,
        [
          conflict.conflictId,
          act,
          plan.resolutionId,
          plan.note,
          plan.actor,
          ts,
          plan.resultEntryId,
          JSON.stringify(details),
          conflict.tenantId,
        ],
      );
      const resolvedConflict = decodeMemoryConflictRow(upd?.rows?.[0]);
      if (!resolvedConflict) {
        throw new MemoryConflictError("MEMORY_CONFLICT_ALREADY_RESOLVED", `记忆冲突状态已变化：${conflict.conflictId}`);
      }
      return {
        schema: plan.schema,
        resolutionId: plan.resolutionId,
        conflictId: conflict.conflictId,
        tenantId: conflict.tenantId,
        projectId: conflict.projectId,
        scope: conflict.scope,
        action: act,
        actor: plan.actor,
        note: plan.note,
        at: ts,
        resultEntryId: plan.resultEntryId,
        supersedeEntryIds: plan.supersedeEntryIds,
        addedEvidenceRefs: plan.addedEvidenceRefs,
        addedTags: plan.addedTags,
        conflict: resolvedConflict,
      };
    });
  }

  // ── Memory lineage & cross-harness provenance audit (read-only) ─────────

  async function loadMemoryLineageBundleIds(tenantId = null) {
    await ensureSchema();
    const res = tenantId
      ? await runQuery("SELECT DISTINCT bundle_id FROM harness_memory_transfer_runs WHERE tenant_id = $1", [String(tenantId)])
      : await runQuery("SELECT DISTINCT bundle_id FROM harness_memory_transfer_runs", []);
    return (res?.rows ?? []).map((row) => row?.bundle_id).filter(Boolean);
  }

  async function loadMemoryLineageConflicts({ tenantId = null, projectId = null, scope = null, addressKey = null } = {}) {
    await ensureSchema();
    const where = [];
    const params = [];
    for (const [col, val] of [["tenant_id", tenantId], ["project_id", projectId], ["scope", scope], ["address_key", addressKey]]) {
      if (val !== null && val !== undefined && val !== "") {
        params.push(String(val));
        where.push(`${col} = $${params.length}`);
      }
    }
    const res = await runQuery(
      `SELECT * FROM harness_memory_conflicts ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY created_at ASC, conflict_id ASC LIMIT 5000`,
      params,
    );
    return (res?.rows ?? []).map(decodeMemoryConflictRow).filter(Boolean);
  }

  async function getMemoryLineage(entryId, { tenantId = null } = {}) {
    await ensureSchema();
    const entry = await getMemoryEntry(entryId);
    if (!entry) return null;
    if (tenantId && entry.tenantId !== tenantId) return null;
    const [entries, conflicts, bundleIds] = await Promise.all([
      listMemoryEntries({ tenantId: entry.tenantId, addressKey: entry.addressKey, status: null, limit: 2000 }),
      loadMemoryLineageConflicts({ tenantId: entry.tenantId, addressKey: entry.addressKey }),
      loadMemoryLineageBundleIds(entry.tenantId),
    ]);
    return buildMemoryLineage({
      tenantId: entry.tenantId,
      addressKey: entry.addressKey,
      subject: entry.subject,
      entries,
      conflicts,
      bundleIds,
      focusEntryId: entry.entryId,
      now: now(),
    });
  }

  async function listMemoryLineages({ tenantId = null, projectId = null, scope = null, limit = 20 } = {}) {
    await ensureSchema();
    const ts = Number(now());
    const [entries, conflicts, bundleIds] = await Promise.all([
      listMemoryEntries({ tenantId, projectId, scope, status: null, limit: 5000 }),
      loadMemoryLineageConflicts({ tenantId, projectId, scope }),
      loadMemoryLineageBundleIds(tenantId),
    ]);
    const lineages = buildMemoryLineages({ tenantId, projectId, scope, entries, conflicts, bundleIds, now: ts });
    const summary = summarizeMemoryLineages(lineages, { now: ts });
    const sorted = lineages.slice().sort((a, b) => {
      const aa = (a.anomalies?.length ?? 0) > 0 ? 0 : 1;
      const bb = (b.anomalies?.length ?? 0) > 0 ? 0 : 1;
      if (aa !== bb) return aa - bb;
      return (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0)
        || String(a.addressKey).localeCompare(String(b.addressKey))
        || String(a.subject).localeCompare(String(b.subject));
    });
    const cap = Math.min(50, Math.max(1, Number(limit) || 20));
    return {
      schema: MEMORY_LINEAGE_LIST_SCHEMA,
      generatedAt: ts,
      tenantId,
      total: lineages.length,
      summary,
      chains: sorted.slice(0, cap).map(compactMemoryLineage),
      anomalies: collectMemoryLineageAnomalies(lineages, { limit: 10 }),
    };
  }

  async function getMemoryCandidate(candidateId) {
    await ensureSchema();
    const res = await runQuery("SELECT * FROM harness_memory_candidates WHERE candidate_id = $1 LIMIT 1", [String(candidateId)]);
    return decodeCandidateRow(res?.rows?.[0]);
  }

  async function getMemoryEntry(entryId) {
    await ensureSchema();
    const res = await runQuery("SELECT * FROM harness_memory_entries WHERE entry_id = $1 LIMIT 1", [String(entryId)]);
    return decodeEntryRow(res?.rows?.[0]);
  }

  async function getReceiptByCandidate(candidateId) {
    await ensureSchema();
    const res = await runQuery("SELECT * FROM harness_memory_receipts WHERE candidate_id = $1 ORDER BY created_at DESC LIMIT 1", [String(candidateId)]);
    return decodeReceiptRow(res?.rows?.[0]);
  }

  async function acceptMemoryCandidate(candidateId, { actor = "platform", nowMs = null } = {}) {
    const ts = Number(nowMs ?? now());
    return withTx(async (q) => {
      const candRes = await q("SELECT * FROM harness_memory_candidates WHERE candidate_id = $1 LIMIT 1", [String(candidateId)]);
      const cand = decodeCandidateRow(candRes?.rows?.[0]);
      if (!cand) throw new HarnessMemoryError("MEMORY_CANDIDATE_NOT_FOUND", `记忆候选不存在：${candidateId}`);
      const receiptRes = await q("SELECT * FROM harness_memory_receipts WHERE candidate_id = $1 ORDER BY created_at DESC LIMIT 1", [String(candidateId)]);
      const existingReceipt = decodeReceiptRow(receiptRes?.rows?.[0]);
      if (existingReceipt) {
        const entryRes = existingReceipt.entryId
          ? await q("SELECT * FROM harness_memory_entries WHERE entry_id = $1 LIMIT 1", [existingReceipt.entryId])
          : null;
        return { candidate: cand, receipt: existingReceipt, entry: decodeEntryRow(entryRes?.rows?.[0]), duplicate: true };
      }
      const existingEntryRes = await q(
        "SELECT * FROM harness_memory_entries WHERE tenant_id = $1 AND address_key = $2 AND subject = $3 AND content_hash = $4 LIMIT 1",
        [cand.tenantId, cand.addressKey, cand.subject, cand.contentHash],
      );
      let entry = decodeEntryRow(existingEntryRes?.rows?.[0]);
      if (!entry) {
        const oldRes = await q(
          "SELECT entry_id FROM harness_memory_entries WHERE tenant_id = $1 AND address_key = $2 AND subject = $3 AND status = 'active' AND content_hash <> $4",
          [cand.tenantId, cand.addressKey, cand.subject, cand.contentHash],
        );
        const supersedes = (oldRes?.rows ?? []).map((r) => r.entry_id);
        const addr = { tenantId: cand.tenantId, projectId: cand.projectId, scope: cand.scope };
        entry = normalizeMemoryEntry(
          {
            entryId: `me:${cand.contentHash.slice(0, 16)}`,
            ...addr,
            kind: cand.kind,
            subject: cand.subject,
            title: cand.title,
            body: cand.body,
            confidence: cand.confidence,
            evidenceRefs: cand.evidenceRefs,
            tags: cand.tags,
            source: cand.source,
            contentHash: cand.contentHash,
            status: "active",
            supersedes,
            candidateId: cand.candidateId,
            createdAt: ts,
            updatedAt: ts,
            lastVerifiedAt: cand.createdAt,
          },
          { now: ts },
        );
        if (supersedes.length > 0) {
          await q(
            "UPDATE harness_memory_entries SET status='superseded', updated_at=$2, superseded_at=$2, valid_to=$2 WHERE tenant_id=$1 AND entry_id = ANY($3::text[])",
            [cand.tenantId, ts, supersedes],
          );
        }
        await q(
          `INSERT INTO harness_memory_entries
            (entry_id, schema, tenant_id, project_id, scope, address_key, kind, subject, title, body, confidence,
             evidence_refs, tags, source, source_harness, content_hash, status, supersedes, candidate_id,
             created_at, updated_at, last_verified_at, used_count, success_count, contradicted_count, valid_from)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,$14::jsonb,$15,$16,'active',$17::jsonb,$18,$19,$20,$21,0,0,0,$22)`,
          [entry.entryId, entry.schema, entry.tenantId, entry.projectId, entry.scope, entry.addressKey, entry.kind, entry.subject, entry.title, entry.body, entry.confidence, JSON.stringify(entry.evidenceRefs), JSON.stringify(entry.tags), JSON.stringify(entry.source), cand.sourceHarness, entry.contentHash, JSON.stringify(entry.supersedes), cand.candidateId, entry.createdAt, entry.updatedAt, entry.lastVerifiedAt, Number(entry.validFrom ?? entry.createdAt)],
        );
      }
      const receipt = buildWritebackReceipt({ candidate: cand, status: "accepted", entryId: entry.entryId, now: ts });
      await q(
        `INSERT INTO harness_memory_receipts (receipt_id, candidate_id, entry_id, tenant_id, address_key, status, code, reason, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (receipt_id) DO NOTHING`,
        [receipt.receiptId, receipt.candidateId, receipt.entryId, cand.tenantId, cand.addressKey, receipt.status, receipt.code, receipt.reason, receipt.createdAt],
      );
      await q("UPDATE harness_memory_candidates SET status='accepted', decided_at=$2, decided_by=$3, updated_at=$2 WHERE candidate_id=$1", [cand.candidateId, ts, actor]);
      const updatedCand = decodeCandidateRow((await q("SELECT * FROM harness_memory_candidates WHERE candidate_id = $1 LIMIT 1", [cand.candidateId]))?.rows?.[0]);
      return { candidate: updatedCand ?? cand, receipt, entry, duplicate: false };
    });
  }

  async function rejectMemoryCandidate(candidateId, { reason = "rejected", actor = "platform", nowMs = null } = {}) {
    await ensureSchema();
    const ts = Number(nowMs ?? now());
    const cand = await getMemoryCandidate(candidateId);
    if (!cand) throw new HarnessMemoryError("MEMORY_CANDIDATE_NOT_FOUND", `记忆候选不存在：${candidateId}`);
    const existing = await getReceiptByCandidate(candidateId);
    if (existing) return { candidate: cand, receipt: existing, duplicate: true };
    const receipt = buildWritebackReceipt({ candidate: { candidateId: cand.candidateId }, status: "rejected", code: "MEMORY_WRITEBACK_REJECTED", reason, now: ts });
    await runQuery(
      `INSERT INTO harness_memory_receipts (receipt_id, candidate_id, entry_id, tenant_id, address_key, status, code, reason, created_at)
       VALUES ($1,$2,NULL,$3,$4,$5,$6,$7,$8) ON CONFLICT (receipt_id) DO NOTHING`,
      [receipt.receiptId, cand.candidateId, cand.tenantId, cand.addressKey, receipt.status, receipt.code, receipt.reason, receipt.createdAt],
    );
    await runQuery("UPDATE harness_memory_candidates SET status='rejected', decided_at=$2, decided_by=$3, reason=$4, updated_at=$2 WHERE candidate_id=$1", [cand.candidateId, ts, actor, reason]);
    return { candidate: await getMemoryCandidate(candidateId), receipt, entry: null, duplicate: false };
  }

  async function listMemoryCandidates({ tenantId = null, projectId = null, scope = null, status = null, kind = null, recommendation = null, limit = 200 } = {}) {
    await ensureSchema();
    const where = [];
    const params = [];
    for (const [col, val] of [["tenant_id", tenantId], ["project_id", projectId], ["scope", scope], ["status", status], ["kind", kind], ["recommendation", recommendation]]) {
      if (val !== null && val !== undefined && val !== "") {
        params.push(String(val));
        where.push(`${col} = $${params.length}`);
      }
    }
    params.push(Math.min(500, Math.max(1, Number(limit) || 200)));
    const res = await runQuery(
      `SELECT * FROM harness_memory_candidates ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC, candidate_id ASC LIMIT $${params.length}`,
      params,
    );
    return (res?.rows ?? []).map(decodeCandidateRow);
  }

  async function listMemoryReceipts({ tenantId = null, limit = 500 } = {}) {
    await ensureSchema();
    const params = [];
    let where = "";
    if (tenantId) { params.push(String(tenantId)); where = "WHERE tenant_id = $1"; }
    params.push(Math.min(1000, Math.max(1, Number(limit) || 500)));
    const res = await runQuery(
      `SELECT * FROM harness_memory_receipts ${where} ORDER BY created_at DESC, receipt_id ASC LIMIT $${params.length}`,
      params,
    );
    return (res?.rows ?? []).map(decodeReceiptRow);
  }

  async function listMemoryEntries({ tenantId = null, projectId = null, scope = null, addressKey = null, kind = null, status = "active", asOf = null, limit = 500 } = {}) {
    await ensureSchema();
    const asOfMs = parseMemoryAsOf(asOf);
    const where = [];
    const params = [];
    if (tenantId) { params.push(String(tenantId)); where.push(`tenant_id = $${params.length}`); }
    if (projectId) { params.push(String(projectId)); where.push(`project_id = $${params.length}`); }
    if (scope) { params.push(String(scope)); where.push(`scope = $${params.length}`); }
    if (addressKey) { params.push(String(addressKey)); where.push(`address_key = $${params.length}`); }
    if (kind) { params.push(String(kind)); where.push(`kind = $${params.length}`); }
    // as-of recall lists history by valid time, so the current status column
    // must not pre-filter rows; without asOf only the requested status (active)
    // is returned.
    if (asOfMs === null && status) { params.push(String(status)); where.push(`status = $${params.length}`); }
    const maxRows = Math.min(5000, Math.max(1, Number(limit) || 500));
    params.push(asOfMs === null ? Math.min(2000, maxRows) : 5000);
    const res = await runQuery(
      `SELECT * FROM harness_memory_entries ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY updated_at DESC, entry_id ASC LIMIT $${params.length}`,
      params,
    );
    const rows = (res?.rows ?? []).map(decodeEntryRow);
    if (asOfMs === null) return rows.slice(0, maxRows);
    return filterMemoriesValidAt(rows, asOfMs).slice(0, maxRows);
  }

  async function recordMemoryFeedback({ entryId, outcome, evidenceRef = null, actor = "unknown" } = {}) {
    await ensureSchema();
    const allowed = ["used", "success", "contradicted"];
    if (!allowed.includes(outcome)) throw new HarnessMemoryError("MEMORY_FEEDBACK_OUTCOME_INVALID", `outcome 必须是 ${allowed.join("/")}`);
    const entry = await getMemoryEntry(entryId);
    if (!entry) throw new HarnessMemoryError("MEMORY_ENTRY_NOT_FOUND", `记忆条目不存在：${entryId}`);
    const col = outcome === "used" ? "used_count" : outcome === "success" ? "success_count" : "contradicted_count";
    await runQuery(`UPDATE harness_memory_entries SET ${col} = ${col} + 1, updated_at = $2 WHERE entry_id = $1`, [entryId, Number(now())]);
    return { entry: await getMemoryEntry(entryId), outcome, evidenceRef, actor };
  }

  async function memoryHealth({ tenantId = null, nowMs = null, staleDays = 30, maxAgeDays = 90 } = {}) {
    const [entries, candidates, receipts] = await Promise.all([
      listMemoryEntries({ tenantId, status: null, limit: 2000 }),
      listMemoryCandidates({ tenantId, limit: 1000 }),
      listMemoryReceipts({ tenantId, limit: 1000 }),
    ]);
    return evaluateMemoryHygiene({ entries, candidates, receipts, now: Number(nowMs ?? now()), staleDays, maxAgeDays });
  }

  async function memoryContextPack({ tenantId = "default", projectId = "default", scope = "project", harness = "unknown", role = null, tokenBudget = 1800, narratives = [], asOf = null } = {}) {
    const asOfMs = parseMemoryAsOf(asOf);
    const [entries, caps] = await Promise.all([
      // Current recall stays active-only; as-of recall reads the full history for
      // this address so superseded versions can be returned and annotated.
      listMemoryEntries({ tenantId, projectId, scope, status: asOfMs === null ? "active" : null, limit: asOfMs === null ? 500 : 2000 }),
      listCapabilities({ status: "ready", limit: 200 }),
    ]);
    return buildMemoryContextPack({ tenantId, projectId, scope, harness, role, tokenBudget, memories: entries, capabilities: caps, narratives, asOf: asOfMs });
  }

  async function memoryEvaluation({ tenantId = "default", projectId = "default", scope = "project", role = "agent", tokenBudget = 1800, harnesses = ["doubao-acp", "doubao-cdp"] } = {}) {
    const [entries, caps] = await Promise.all([
      listMemoryEntries({ tenantId, projectId, scope, status: "active", limit: 500 }),
      listCapabilities({ status: "ready", limit: 200 }),
    ]);
    return evaluateCrossHarnessRecall({ tenantId, projectId, scope, role, tokenBudget, memories: entries, capabilities: caps, harnesses });
  }

  // ── Agent interactions ────────────────────────────────────────────────

  async function createInteraction(raw = {}) {
    await ensureSchema();
    const ts = Number(now());
    const interaction = normalizeAgentInteraction(raw, { now: ts });
    await runQuery(
      `INSERT INTO harness_agent_interactions
        (interaction_id, schema, tenant_id, project_id, narrative_id, change_id, task_id, from_json, to_json, intent, summary, details, evidence_refs, obligation, status, created_at, updated_at, acked_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11,$12::jsonb,$13::jsonb,$14::jsonb,$15,$16,$17,$18)
       ON CONFLICT (interaction_id) DO NOTHING`,
      [interaction.interactionId, interaction.schema, interaction.tenantId, interaction.projectId, interaction.narrativeId, interaction.changeId, interaction.taskId, JSON.stringify(interaction.from), interaction.to ? JSON.stringify(interaction.to) : null, interaction.intent, interaction.summary, interaction.details ? JSON.stringify(interaction.details) : null, JSON.stringify(interaction.evidenceRefs), interaction.obligation ? JSON.stringify(interaction.obligation) : null, interaction.status, interaction.createdAt, interaction.updatedAt, interaction.ackedAt],
    );
    const res = await runQuery("SELECT * FROM harness_agent_interactions WHERE interaction_id = $1 LIMIT 1", [interaction.interactionId]);
    return decodeInteractionRow(res?.rows?.[0]);
  }

  async function getInteraction(interactionId) {
    await ensureSchema();
    const res = await runQuery("SELECT * FROM harness_agent_interactions WHERE interaction_id = $1 LIMIT 1", [String(interactionId)]);
    return decodeInteractionRow(res?.rows?.[0]);
  }

  async function ackInteraction(interactionId, { by: _by = null, nowMs = null, status = "acked" } = {}) {
    await ensureSchema();
    const ts = Number(nowMs ?? now());
    const existing = await getInteraction(interactionId);
    if (!existing) throw new PerspectiveLedgerError("INTERACTION_NOT_FOUND", `交互不存在：${interactionId}`);
    if (["acked", "resolved", "closed"].includes(existing.status)) return existing;
    await runQuery("UPDATE harness_agent_interactions SET status=$2, updated_at=$3, acked_at=$3 WHERE interaction_id=$1", [interactionId, status, ts]);
    return getInteraction(interactionId);
  }

  async function listInteractions({ tenantId = null, projectId = null, narrativeId = null, changeId = null, status = null, limit = 200 } = {}) {
    await ensureSchema();
    const where = [];
    const params = [];
    for (const [col, val] of [["tenant_id", tenantId], ["project_id", projectId], ["narrative_id", narrativeId], ["change_id", changeId], ["status", status]]) {
      if (val !== null && val !== undefined && val !== "") {
        params.push(String(val));
        where.push(`${col} = $${params.length}`);
      }
    }
    params.push(Math.min(500, Math.max(1, Number(limit) || 200)));
    const res = await runQuery(
      `SELECT * FROM harness_agent_interactions ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC, interaction_id ASC LIMIT $${params.length}`,
      params,
    );
    return (res?.rows ?? []).map(decodeInteractionRow);
  }

  // ── Runtime assemblies (capability + memory → ephemeral sandbox) ─────

  async function saveRuntimeAssembly(assembly = {}, { tenantId = null, projectId = null, nowMs = null } = {}) {
    await ensureSchema();
    const check = verifyRuntimeAssembly(assembly);
    if (!check.ok) {
      throw new RuntimeAssemblyError("RUNTIME_ASSEMBLY_INVALID", `runtime assembly failed verification: ${check.errors.join("; ")}`, { errors: check.errors });
    }
    const ts = Number(nowMs ?? now());
    const stored = { ...assembly, createdAt: assembly.createdAt ?? ts };
    const tid = text(tenantId ?? stored.tenantId) || "default";
    const pid = text(projectId ?? stored.projectId) || "default";
    await runQuery(
      `INSERT INTO harness_runtime_assemblies
        (assembly_id, digest, schema, tenant_id, project_id, goal, role, capability_digest, memory_address, session_key, assembly, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12)
       ON CONFLICT (assembly_id) DO NOTHING`,
      [stored.assemblyId, stored.digest, stored.schema, tid, pid, stored.goal, stored.role ?? null, stored.persistentLayers?.capability?.digest ?? null, stored.persistentLayers?.memory?.address ?? null, stored.runtime?.session?.key ?? null, JSON.stringify(stored), ts],
    );
    const ledger = stored.persistentLayers?.capability?.ledger;
    if (ledger?.checked === true && Array.isArray(ledger.bindings) && ledger.bindings.length > 0) {
      for (const binding of ledger.bindings) {
        try {
          await recordCapabilityReuse({
            capabilityId: binding.ledgerId,
            changeId: stored.changeId || "runtime-assembly",
            outcome: "reused",
            evidenceRef: `runtime-assembly:${stored.assemblyId}`,
            actor: "runtime-assembly",
            note: `atom=${binding.atomId}`,
            tenantId: tid,
          });
        } catch (err) {
          if (err instanceof CapabilityLedgerError) {
            throw new RuntimeAssemblyError(
              "RUNTIME_LEDGER_DRIFT",
              `runtime assembly ledger binding drifted while saving: ${err.message}`,
              { capabilityId: binding.ledgerId, code: err.code },
            );
          }
          throw err;
        }
      }
    }
    return getRuntimeAssembly(stored.assemblyId);
  }

  async function getRuntimeAssembly(assemblyId, { tenantId = null, projectId = null } = {}) {
    await ensureSchema();
    const where = ["assembly_id = $1"];
    const params = [String(assemblyId)];
    if (tenantId) { params.push(String(tenantId)); where.push(`tenant_id = $${params.length}`); }
    if (projectId) { params.push(String(projectId)); where.push(`project_id = $${params.length}`); }
    const res = await runQuery(`SELECT * FROM harness_runtime_assemblies WHERE ${where.join(" AND ")} LIMIT 1`, params);
    return decodeRuntimeAssemblyRow(res?.rows?.[0]);
  }

  async function listRuntimeAssemblies({ tenantId = null, projectId = null, goal = null, sessionKey = null, limit = 50 } = {}) {
    await ensureSchema();
    const where = [];
    const params = [];
    for (const [col, val] of [["tenant_id", tenantId], ["project_id", projectId], ["goal", goal], ["session_key", sessionKey]]) {
      if (val !== null && val !== undefined && val !== "") {
        params.push(String(val));
        where.push(`${col} = $${params.length}`);
      }
    }
    params.push(Math.min(200, Math.max(1, Number(limit) || 50)));
    const res = await runQuery(
      `SELECT * FROM harness_runtime_assemblies ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC, assembly_id ASC LIMIT $${params.length}`,
      params,
    );
    return (res?.rows ?? []).map(decodeRuntimeAssemblyRow).filter(Boolean);
  }

  // ── Runtime executions (per-turn audit trail) ────────────────────────

  async function saveRuntimeExecution(raw = {}) {
    await ensureSchema();
    const ts = Number(raw.updatedAt ?? raw.updated_at ?? now());
    const tenantId = text(raw.tenantId ?? raw.tenant_id) || "default";
    const projectId = text(raw.projectId ?? raw.project_id) || "default";
    const sessionKey = text(raw.sessionKey ?? raw.session_key) || null;
    const assemblyId = text(raw.assemblyId ?? raw.assembly_id) || null;
    const taskId = text(raw.taskId ?? raw.task_id) || null;
    const attempt = Math.max(1, Math.floor(Number(raw.attempt) || 1));
    const executionId = text(raw.executionId ?? raw.execution_id) || `rte:${runtimeHash({ tenantId, projectId, assemblyId, sessionKey, taskId, attempt })}`;
    const createdAt = Number(raw.createdAt ?? raw.created_at ?? ts);
    const status = text(raw.status) || "unknown";
    const metadata = raw.metadata && typeof raw.metadata === "object" ? raw.metadata : {};
    const res = await runQuery(
      `INSERT INTO harness_runtime_executions
        (execution_id, tenant_id, project_id, goal, task_id, change_id, assembly_id, session_key, session_id, harness, attempt, status, resumed, resume_degraded, recovered, error, metadata, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb,$18,$19)
       ON CONFLICT (execution_id) DO UPDATE SET
         status = EXCLUDED.status,
         resumed = EXCLUDED.resumed,
         resume_degraded = EXCLUDED.resume_degraded,
         recovered = EXCLUDED.recovered,
         error = EXCLUDED.error,
         metadata = EXCLUDED.metadata,
         session_id = EXCLUDED.session_id,
         harness = EXCLUDED.harness,
         updated_at = EXCLUDED.updated_at
       RETURNING *`,
      [executionId, tenantId, projectId, text(raw.goal) || null, taskId, text(raw.changeId ?? raw.change_id) || null, assemblyId, sessionKey, text(raw.sessionId ?? raw.session_id) || null, text(raw.harness) || null, attempt, status, text(raw.resumed) || null, raw.resumeDegraded === true || raw.resume_degraded === true, raw.recovered === true, text(raw.error) || null, JSON.stringify(metadata), createdAt, ts],
    );
    return decodeRuntimeExecutionRow(res?.rows?.[0]) ?? getRuntimeExecution(executionId);
  }

  async function getRuntimeExecution(executionId) {
    await ensureSchema();
    const res = await runQuery(`SELECT * FROM harness_runtime_executions WHERE execution_id = $1 LIMIT 1`, [String(executionId)]);
    return decodeRuntimeExecutionRow(res?.rows?.[0]);
  }

  async function listRuntimeExecutions({ tenantId = null, projectId = null, goal = null, sessionKey = null, assemblyId = null, taskId = null, status = null, limit = 50 } = {}) {
    await ensureSchema();
    const where = [];
    const params = [];
    for (const [col, val] of [["tenant_id", tenantId], ["project_id", projectId], ["goal", goal], ["session_key", sessionKey], ["assembly_id", assemblyId], ["task_id", taskId], ["status", status]]) {
      if (val !== null && val !== undefined && val !== "") {
        params.push(String(val));
        where.push(`${col} = $${params.length}`);
      }
    }
    params.push(Math.min(300, Math.max(1, Number(limit) || 50)));
    const res = await runQuery(
      `SELECT * FROM harness_runtime_executions ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC, execution_id ASC LIMIT $${params.length}`,
      params,
    );
    return (res?.rows ?? []).map(decodeRuntimeExecutionRow).filter(Boolean);
  }

  // ── Runtime checkpoints (degraded-resume fallback) ───────────────────

  function checkpointKeyFor({ tenantId, projectId, sessionKey, harness }) {
    return `ckpt:${runtimeHash({ tenantId, projectId, sessionKey, harness })}`;
  }

  async function saveRuntimeCheckpoint(raw = {}) {
    await ensureSchema();
    const ts = Number(raw.updatedAt ?? raw.updated_at ?? now());
    const tenantId = text(raw.tenantId ?? raw.tenant_id) || "default";
    const projectId = text(raw.projectId ?? raw.project_id) || "default";
    const sessionKey = text(raw.sessionKey ?? raw.session_key);
    const harness = text(raw.harness) || "unknown";
    if (!sessionKey) throw new RuntimeAssemblyError("RUNTIME_CHECKPOINT_SESSION_REQUIRED", "checkpoint needs a sessionKey");
    const key = checkpointKeyFor({ tenantId, projectId, sessionKey, harness });
    const state = raw.state && typeof raw.state === "object" ? raw.state : {};
    const status = text(raw.status) || "running";
    const attempts = Math.max(0, Math.floor(Number(raw.attempts) || 0));
    const res = await runQuery(
      `INSERT INTO harness_runtime_checkpoints
        (checkpoint_key, tenant_id, project_id, session_key, session_id, harness, assembly_id, status, attempts, last_turn_key, summary, state, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14)
       ON CONFLICT (checkpoint_key) DO UPDATE SET
         session_id = EXCLUDED.session_id,
         harness = EXCLUDED.harness,
         assembly_id = EXCLUDED.assembly_id,
         status = EXCLUDED.status,
         attempts = EXCLUDED.attempts,
         last_turn_key = EXCLUDED.last_turn_key,
         summary = EXCLUDED.summary,
         state = EXCLUDED.state,
         updated_at = EXCLUDED.updated_at
       RETURNING *`,
      [key, tenantId, projectId, sessionKey, text(raw.sessionId ?? raw.session_id) || null, harness, text(raw.assemblyId ?? raw.assembly_id) || null, status, attempts, text(raw.lastTurnKey ?? raw.last_turn_key) || null, text(raw.summary) || null, JSON.stringify(state), ts, ts],
    );
    return decodeRuntimeCheckpointRow(res?.rows?.[0]);
  }

  async function getRuntimeCheckpoint({ tenantId = "default", projectId = "default", sessionKey, harness = "unknown" } = {}) {
    await ensureSchema();
    const key = checkpointKeyFor({ tenantId, projectId, sessionKey, harness });
    const res = await runQuery(`SELECT * FROM harness_runtime_checkpoints WHERE checkpoint_key = $1 LIMIT 1`, [key]);
    return decodeRuntimeCheckpointRow(res?.rows?.[0]);
  }

  async function listRuntimeCheckpoints({ tenantId = null, projectId = null, sessionKey = null, limit = 50 } = {}) {
    await ensureSchema();
    const where = [];
    const params = [];
    for (const [col, val] of [["tenant_id", tenantId], ["project_id", projectId], ["session_key", sessionKey]]) {
      if (val !== null && val !== undefined && val !== "") {
        params.push(String(val));
        where.push(`${col} = $${params.length}`);
      }
    }
    params.push(Math.min(200, Math.max(1, Number(limit) || 50)));
    const res = await runQuery(
      `SELECT * FROM harness_runtime_checkpoints ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY updated_at DESC, checkpoint_key ASC LIMIT $${params.length}`,
      params,
    );
    return (res?.rows ?? []).map(decodeRuntimeCheckpointRow).filter(Boolean);
  }

  // ── Runtime leases (single writer per session key; forks on contention) ─

  function leaseKeyFor({ tenantId, projectId, sessionKey, harness }) {
    return `lease:${runtimeHash({ tenantId, projectId, sessionKey, harness })}`;
  }

  async function acquireRuntimeLease(raw = {}) {
    await ensureSchema();
    const ts = Number(now());
    const tenantId = text(raw.tenantId ?? raw.tenant_id) || "default";
    const projectId = text(raw.projectId ?? raw.project_id) || "default";
    const sessionKey = text(raw.sessionKey ?? raw.session_key);
    const harness = text(raw.harness) || "unknown";
    const holder = text(raw.holder) || `holder:${ts}`;
    if (!sessionKey) throw new RuntimeAssemblyError("RUNTIME_LEASE_SESSION_REQUIRED", "lease needs a sessionKey");
    const ttlMs = Math.min(3_600_000, Math.max(5_000, Math.floor(Number(raw.ttlMs) || 900_000)));
    const expiresAt = ts + ttlMs;
    const leaseKey = leaseKeyFor({ tenantId, projectId, sessionKey, harness });
    const res = await runQuery(
      `INSERT INTO harness_runtime_leases (lease_key, tenant_id, project_id, session_key, harness, holder, expires_at, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8)
       ON CONFLICT (lease_key) DO UPDATE SET
         holder = EXCLUDED.holder,
         expires_at = EXCLUDED.expires_at,
         updated_at = EXCLUDED.updated_at
       WHERE harness_runtime_leases.expires_at <= $8 OR harness_runtime_leases.holder = EXCLUDED.holder
       RETURNING *`,
      [leaseKey, tenantId, projectId, sessionKey, harness, holder, expiresAt, ts],
    );
    const acquired = (res?.rows ?? []).length > 0;
    if (acquired) return { acquired: true, lease: decodeRuntimeLeaseRow(res.rows[0]) };
    const current = await runQuery(`SELECT * FROM harness_runtime_leases WHERE lease_key = $1 LIMIT 1`, [leaseKey]);
    return { acquired: false, lease: decodeRuntimeLeaseRow(current?.rows?.[0]) };
  }

  async function renewRuntimeLease({ tenantId = "default", projectId = "default", sessionKey, harness = "unknown", holder, ttlMs = 900_000 } = {}) {
    await ensureSchema();
    const ts = Number(now());
    const leaseKey = leaseKeyFor({ tenantId, projectId, sessionKey, harness });
    const res = await runQuery(
      `UPDATE harness_runtime_leases SET expires_at = $3, updated_at = $4 WHERE lease_key = $1 AND holder = $2 RETURNING *`,
      [leaseKey, holder, ts + Math.min(3_600_000, Math.max(5_000, Number(ttlMs) || 900_000)), ts],
    );
    return decodeRuntimeLeaseRow(res?.rows?.[0]);
  }

  async function releaseRuntimeLease({ tenantId = "default", projectId = "default", sessionKey, harness = "unknown", holder } = {}) {
    await ensureSchema();
    const leaseKey = leaseKeyFor({ tenantId, projectId, sessionKey, harness });
    await runQuery(`DELETE FROM harness_runtime_leases WHERE lease_key = $1 AND holder = $2`, [leaseKey, holder]);
    return { released: true };
  }

  async function listRuntimeLeases({ tenantId = null, sessionKey = null, limit = 50 } = {}) {
    await ensureSchema();
    const where = [];
    const params = [];
    for (const [col, val] of [["tenant_id", tenantId], ["session_key", sessionKey]]) {
      if (val !== null && val !== undefined && val !== "") {
        params.push(String(val));
        where.push(`${col} = $${params.length}`);
      }
    }
    params.push(Math.min(200, Math.max(1, Number(limit) || 50)));
    const res = await runQuery(
      `SELECT * FROM harness_runtime_leases ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY expires_at DESC LIMIT $${params.length}`,
      params,
    );
    return (res?.rows ?? []).map(decodeRuntimeLeaseRow).filter(Boolean);
  }

  // ── Runtime turns (idempotency ledger) ───────────────────────────────

  async function reserveRuntimeTurn(raw = {}) {
    await ensureSchema();
    const ts = Number(now());
    const tenantId = text(raw.tenantId ?? raw.tenant_id) || "default";
    const projectId = text(raw.projectId ?? raw.project_id) || "default";
    const turnKey = text(raw.turnKey ?? raw.turn_key);
    const fingerprint = text(raw.fingerprint);
    if (!turnKey || !fingerprint) throw new RuntimeAssemblyError("RUNTIME_TURN_KEY_REQUIRED", "runtime turn needs turnKey and fingerprint");
    const attempt = Math.max(1, Math.floor(Number(raw.attempt) || 1));
    await runQuery(
      `INSERT INTO harness_runtime_turns
        (turn_key, tenant_id, project_id, session_key, task_id, assembly_id, fingerprint, status, attempt, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'started',$8,$9,$9)
       ON CONFLICT (turn_key) DO NOTHING`,
      [turnKey, tenantId, projectId, text(raw.sessionKey ?? raw.session_key) || null, text(raw.taskId ?? raw.task_id) || null, text(raw.assemblyId ?? raw.assembly_id) || null, fingerprint, attempt, ts],
    );
    return getRuntimeTurn(turnKey);
  }

  async function getRuntimeTurn(turnKey) {
    await ensureSchema();
    const res = await runQuery(`SELECT * FROM harness_runtime_turns WHERE turn_key = $1 LIMIT 1`, [String(turnKey)]);
    return decodeRuntimeTurnRow(res?.rows?.[0]);
  }

  async function completeRuntimeTurn(turnKey, { status = "completed", attempt = null, error = null, result = null } = {}) {
    await ensureSchema();
    const ts = Number(now());
    const res = await runQuery(
      `UPDATE harness_runtime_turns
       SET status = $2, attempt = COALESCE($3, attempt), error = $4, result = $5::jsonb, updated_at = $6
       WHERE turn_key = $1 RETURNING *`,
      [String(turnKey), text(status) || "completed", attempt == null ? null : Math.max(1, Math.floor(Number(attempt) || 1)), text(error) || null, result == null ? null : JSON.stringify(result), ts],
    );
    return decodeRuntimeTurnRow(res?.rows?.[0]);
  }

  async function listRuntimeTurns({ tenantId = null, projectId = null, sessionKey = null, taskId = null, limit = 50 } = {}) {
    await ensureSchema();
    const where = [];
    const params = [];
    for (const [col, val] of [["tenant_id", tenantId], ["project_id", projectId], ["session_key", sessionKey], ["task_id", taskId]]) {
      if (val !== null && val !== undefined && val !== "") {
        params.push(String(val));
        where.push(`${col} = $${params.length}`);
      }
    }
    params.push(Math.min(200, Math.max(1, Number(limit) || 50)));
    const res = await runQuery(
      `SELECT * FROM harness_runtime_turns ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY updated_at DESC, turn_key ASC LIMIT $${params.length}`,
      params,
    );
    return (res?.rows ?? []).map(decodeRuntimeTurnRow).filter(Boolean);
  }

  async function close() {
    if (ownPool) {
      try { await ownPool.end(); } catch { /* best-effort */ }
      ownPool = null;
    }
  }

  return {
    ensureSchema,
    upsertCapability,
    getCapability,
    listCapabilities,
    recordCapabilityReuse,
    listCapabilityReuseEvents,
    capabilityAudit,
    proposeCapabilityCandidate,
    getCapabilityCandidate,
    listCapabilityCandidates,
    promoteCapabilityCandidate,
    rejectCapabilityCandidate,
    capabilityCandidateAudit,
    writeMemoryCandidate,
    proposeMemoryCandidate,
    getMemoryCandidate,
    getMemoryEntry,
    getReceiptByCandidate,
    acceptMemoryCandidate,
    rejectMemoryCandidate,
    listMemoryCandidates,
    listMemoryReceipts,
    listMemoryEntries,
    recordMemoryUsage,
    listMemoryUsageEvents,
    memoryPrecipitationAudit,
    planMemoryMaintenance,
    runMemoryMaintenance,
    listMemoryMaintenanceRuns,
    reviewMemoryEntry,
    listMemoryReviews,
    runMemoryReviewBatch,
    getMemoryReviewBatch,
    listMemoryReviewBatches,
    exportMemoryTransfer,
    runMemoryTransferImport,
    getMemoryTransferRun,
    listMemoryTransferRuns,
    getMemoryConflict,
    listMemoryConflicts,
    resolveMemoryConflict,
    getMemoryLineage,
    listMemoryLineages,
    recordMemoryFeedback,
    memoryHealth,
    memoryContextPack,
    memoryEvaluation,
    createInteraction,
    getInteraction,
    ackInteraction,
    listInteractions,
    saveRuntimeAssembly,
    getRuntimeAssembly,
    listRuntimeAssemblies,
    saveRuntimeExecution,
    getRuntimeExecution,
    listRuntimeExecutions,
    saveRuntimeCheckpoint,
    getRuntimeCheckpoint,
    listRuntimeCheckpoints,
    acquireRuntimeLease,
    renewRuntimeLease,
    releaseRuntimeLease,
    listRuntimeLeases,
    reserveRuntimeTurn,
    getRuntimeTurn,
    completeRuntimeTurn,
    listRuntimeTurns,
    close,
  };
}