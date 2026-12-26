// ── Harness layer PostgreSQL store (shared 5432, PG-only) ───────────────────
//
// Owns the persistence for the Spec-Driven Harness layer additions:
//   · harness_capabilities / harness_capability_reuse_events
//   · harness_memory_entries / harness_memory_candidates / harness_memory_receipts
//   · harness_agent_interactions
//   · harness_runtime_assemblies (persistent capability+memory → ephemeral runtime)
//
// Pure validation/derivation stays in capability-ledger.js,
// harness-memory-contract.js and perspective-ledger.js. Every query is scoped
// by tenant_id where the domain is tenant-scoped (memory/memory candidates).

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
  verifyRuntimeAssembly,
  RuntimeAssemblyError,
} from "./capability-runtime.js";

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
    createdAt: numOrNull(row.created_at),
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

  // ── Memory contract ────────────────────────────────────────────────────

  async function writeMemoryCandidate(raw = {}, { autoAccept = true, actor = "platform", nowMs = null } = {}) {
    await ensureSchema();
    const ts = Number(nowMs ?? now());
    const cand = normalizeMemoryCandidate(raw, { now: ts });
    const sourceHarness = cand.source?.harness ?? null;
    await runQuery(
      `INSERT INTO harness_memory_candidates
        (candidate_id, schema, tenant_id, project_id, scope, address_key, kind, subject, title, body, confidence,
         evidence_refs, tags, source, source_harness, content_hash, status, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,$14::jsonb,$15,$16,'pending',$17)
       ON CONFLICT (candidate_id) DO NOTHING`,
      [cand.candidateId, cand.schema, cand.address.tenantId, cand.address.projectId, cand.address.scope, cand.address.key, cand.kind, cand.subject, cand.title, cand.body, cand.confidence, JSON.stringify(cand.evidenceRefs), JSON.stringify(cand.tags), JSON.stringify(cand.source), sourceHarness, cand.contentHash, cand.createdAt],
    );
    const existingReceipt = await getReceiptByCandidate(cand.candidateId);
    if (existingReceipt) {
      const existingEntry = existingReceipt.entryId ? await getMemoryEntry(existingReceipt.entryId) : null;
      return { candidate: await getMemoryCandidate(cand.candidateId), receipt: existingReceipt, entry: existingEntry, duplicate: true };
    }
    if (!autoAccept) {
      return { candidate: await getMemoryCandidate(cand.candidateId), receipt: null, entry: null, duplicate: false };
    }
    const accepted = await acceptMemoryCandidate(cand.candidateId, { actor, nowMs: ts });
    return { ...accepted, duplicate: false };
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
            "UPDATE harness_memory_entries SET status='superseded', updated_at=$2 WHERE tenant_id=$1 AND entry_id = ANY($3::text[])",
            [cand.tenantId, ts, supersedes],
          );
        }
        await q(
          `INSERT INTO harness_memory_entries
            (entry_id, schema, tenant_id, project_id, scope, address_key, kind, subject, title, body, confidence,
             evidence_refs, tags, source, source_harness, content_hash, status, supersedes, candidate_id,
             created_at, updated_at, last_verified_at, used_count, success_count, contradicted_count)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,$14::jsonb,$15,$16,'active',$17::jsonb,$18,$19,$20,$21,0,0,0)`,
          [entry.entryId, entry.schema, entry.tenantId, entry.projectId, entry.scope, entry.addressKey, entry.kind, entry.subject, entry.title, entry.body, entry.confidence, JSON.stringify(entry.evidenceRefs), JSON.stringify(entry.tags), JSON.stringify(entry.source), cand.sourceHarness, entry.contentHash, JSON.stringify(entry.supersedes), cand.candidateId, entry.createdAt, entry.updatedAt, entry.lastVerifiedAt],
        );
      }
      const receipt = buildWritebackReceipt({ candidate: cand, status: "accepted", entryId: entry.entryId, now: ts });
      await q(
        `INSERT INTO harness_memory_receipts (receipt_id, candidate_id, entry_id, tenant_id, address_key, status, code, reason, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (receipt_id) DO NOTHING`,
        [receipt.receiptId, receipt.candidateId, receipt.entryId, cand.tenantId, cand.addressKey, receipt.status, receipt.code, receipt.reason, receipt.createdAt],
      );
      await q("UPDATE harness_memory_candidates SET status='accepted', decided_at=$2, decided_by=$3 WHERE candidate_id=$1", [cand.candidateId, ts, actor]);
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
    await runQuery("UPDATE harness_memory_candidates SET status='rejected', decided_at=$2, decided_by=$3, reason=$4 WHERE candidate_id=$1", [cand.candidateId, ts, actor, reason]);
    return { candidate: await getMemoryCandidate(candidateId), receipt, entry: null, duplicate: false };
  }

  async function listMemoryCandidates({ tenantId = null, status = null, limit = 200 } = {}) {
    await ensureSchema();
    const where = [];
    const params = [];
    if (tenantId) { params.push(String(tenantId)); where.push(`tenant_id = $${params.length}`); }
    if (status) { params.push(String(status)); where.push(`status = $${params.length}`); }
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

  async function listMemoryEntries({ tenantId = null, projectId = null, scope = null, addressKey = null, kind = null, status = "active", limit = 500 } = {}) {
    await ensureSchema();
    const where = [];
    const params = [];
    if (tenantId) { params.push(String(tenantId)); where.push(`tenant_id = $${params.length}`); }
    if (projectId) { params.push(String(projectId)); where.push(`project_id = $${params.length}`); }
    if (scope) { params.push(String(scope)); where.push(`scope = $${params.length}`); }
    if (addressKey) { params.push(String(addressKey)); where.push(`address_key = $${params.length}`); }
    if (kind) { params.push(String(kind)); where.push(`kind = $${params.length}`); }
    if (status) { params.push(String(status)); where.push(`status = $${params.length}`); }
    params.push(Math.min(2000, Math.max(1, Number(limit) || 500)));
    const res = await runQuery(
      `SELECT * FROM harness_memory_entries ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY updated_at DESC, entry_id ASC LIMIT $${params.length}`,
      params,
    );
    return (res?.rows ?? []).map(decodeEntryRow);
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

  async function memoryContextPack({ tenantId = "default", projectId = "default", scope = "project", harness = "unknown", role = null, tokenBudget = 1800, narratives = [] } = {}) {
    const [entries, caps] = await Promise.all([
      listMemoryEntries({ tenantId, projectId, scope, status: "active", limit: 500 }),
      listCapabilities({ status: "ready", limit: 200 }),
    ]);
    return buildMemoryContextPack({ tenantId, projectId, scope, harness, role, tokenBudget, memories: entries, capabilities: caps, narratives });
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
    writeMemoryCandidate,
    getMemoryCandidate,
    getMemoryEntry,
    getReceiptByCandidate,
    acceptMemoryCandidate,
    rejectMemoryCandidate,
    listMemoryCandidates,
    listMemoryReceipts,
    listMemoryEntries,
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
    close,
  };
}