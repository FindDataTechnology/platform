// ── Long-term collaboration memory service (writeback · retry · retrieval) ──
//
// Orchestrates pure core + PG store + adapters:
//   · writebackDigest: one row per (tenant, digestId, target); duplicates are
//     idempotent; content revisions use a NEW digestId and supersede (never
//     delete) the previous active entry; adapter failure is recorded failed and
//     retryable without throwing into narrative sync.
//   · retryWritebackFromStore: retry a failed digest from the stored job body.
//   · retrieveMemoryKnowledge: tenant-scoped retrieval with explicit health
//     descriptor (`ok` / `degraded` / `unavailable`) and retrieval audit log.

import {
  COLLAB_MEMORY_WRITEBACK_RESULT_SCHEMA,
  CollabMemoryError,
  buildNarrativeQuery,
  buildRetrievalDescriptor,
  buildWritePayload,
  entryToCitation,
  extractExternalRef,
  normalizeDigest,
  normalizeTargets,
  rankEntries,
  refForTarget,
  stableJson,
} from "./collab-memory.js";
import { checkAdapterHealth, writeViaAdapter } from "./collab-memory-adapters.js";

function resultFromJob(job, extra = {}) {
  return {
    target: job.target,
    status: job.status,
    ref: job.ref ?? null,
    externalRef: job.externalRef ?? null,
    attempts: job.attempts,
    lastError: job.lastError ?? null,
    job,
    ...extra,
  };
}

/**
 * Write a verified digest to one or more memory/knowledge targets.
 * Never throws for adapter failures (returns per-target failed results);
 * throws only for invalid digest input.
 */
export async function writebackDigest({
  store,
  digest,
  tenantId = "default",
  actor = null,
  targets = null,
  adapters = {},
  now = Date.now(),
}) {
  if (!store) throw new CollabMemoryError("COLLAB_MEMORY_PG_REQUIRED", "memory store 未提供");
  const entry = normalizeDigest(digest, { tenantId, now });
  const wanted = normalizeTargets(targets);
  const results = [];
  for (const target of wanted) {
    let begin;
    try {
      begin = await store.beginWriteback({ entry, target, actor, now });
    } catch (err) {
      if (err?.code === "COLLAB_MEMORY_DIGEST_CONFLICT") {
        results.push({
          target,
          status: "conflict",
          duplicate: false,
          retriable: false,
          error: err.code,
          message: err.message,
          ref: refForTarget(target, entry.tenantId, entry.digestId),
        });
        continue;
      }
      throw err;
    }
    if (begin.duplicate) {
      results.push(resultFromJob(begin.job, { duplicate: true, retriable: false, supersedes: begin.supersedes ?? [] }));
      continue;
    }
    const ref = refForTarget(target, entry.tenantId, entry.digestId);
    const payload = buildWritePayload({ entry, target, ref, supersedes: begin.supersedes ?? [] });
    try {
      const raw = await writeViaAdapter({ adapters, target, payload });
      const externalRef = extractExternalRef(raw) ?? (target === "knowledge" ? ref : null);
      const succeeded = await store.markWritebackSucceeded({
        tenantId: entry.tenantId,
        digestId: entry.digestId,
        target,
        externalRef,
        now,
      });
      results.push({
        target,
        status: "succeeded",
        duplicate: false,
        retriable: false,
        ref: succeeded.entry.ref,
        externalRef: succeeded.entry.externalRef,
        supersedes: begin.supersedes ?? [],
        superseded: succeeded.superseded ?? [],
        entry: succeeded.entry,
        job: succeeded.job,
      });
    } catch (err) {
      const failed = await store.markWritebackFailed({
        tenantId: entry.tenantId,
        digestId: entry.digestId,
        target,
        error: `${err?.code ?? "COLLAB_MEMORY_ADAPTER_FAILED"}: ${err?.message ?? err}`,
        now,
      });
      results.push({
        target,
        status: "failed",
        duplicate: false,
        retriable: true,
        error: err?.code ?? "COLLAB_MEMORY_ADAPTER_FAILED",
        message: String(err?.message ?? err),
        ref,
        job: failed,
      });
    }
  }
  const allOk = results.every((r) => r.status === "succeeded" || r.status === "duplicate");
  const anyOk = results.some((r) => r.status === "succeeded" || r.status === "duplicate");
  return {
    schema: COLLAB_MEMORY_WRITEBACK_RESULT_SCHEMA,
    ok: allOk,
    status: allOk ? "succeeded" : anyOk ? "partial" : "failed",
    retriable: results.some((r) => r.retriable),
    tenantId: entry.tenantId,
    digestId: entry.digestId,
    narrativeId: entry.narrativeId,
    contentHash: entry.contentHash,
    metadata: entry.metadata,
    results,
  };
}

/**
 * Retry failed (or pending) writeback targets for a digest using the body and
 * metadata persisted in collab_memory_jobs — caller does not need to resend.
 */
export async function retryWritebackFromStore({
  store,
  tenantId = "default",
  digestId,
  targets = null,
  actor = null,
  adapters = {},
  now = Date.now(),
}) {
  if (!store) throw new CollabMemoryError("COLLAB_MEMORY_PG_REQUIRED", "memory store 未提供");
  if (!digestId) throw new CollabMemoryError("COLLAB_MEMORY_INVALID", "digestId 必填");
  const jobs = await store.listJobs({ tenantId, digestId, limit: 20 });
  if (!jobs.length) {
    throw new CollabMemoryError("COLLAB_MEMORY_NOT_FOUND", `没有找到可重试的回写记录：${tenantId}/${digestId}`);
  }
  let wanted = targets ? normalizeTargets(targets) : null;
  if (!wanted) {
    const retryable = jobs.filter((j) => j.status === "failed" || j.status === "pending").map((j) => j.target);
    wanted = normalizeTargets(retryable.length ? [...new Set(retryable)] : jobs.map((j) => j.target));
  }
  const sample = jobs.find((j) => wanted.includes(j.target)) ?? jobs[0];
  const meta = sample.metadata ?? {};
  const digest = {
    digestId: sample.digestId,
    narrativeId: sample.narrativeId,
    title: sample.title,
    text: sample.body,
    kind: meta.kind ?? "digest",
    eventIds: Array.isArray(meta.eventIds) ? meta.eventIds : [],
    standardVersions: Array.isArray(meta.standardVersions) ? meta.standardVersions : [],
    asOf: meta.as_of ?? sample.updatedAt ?? now,
    ...(meta.profileId ? { profileId: meta.profileId } : {}),
    ...(meta.profileVersion ? { profileVersion: meta.profileVersion } : {}),
  };
  const out = await writebackDigest({ store, digest, tenantId, actor, targets: wanted, adapters, now });
  return { ...out, retried: true };
}

/**
 * Tenant-scoped retrieval used by context packs and the search API.
 * Citations come from the local PG index only (each row was written after
 * adapter success and carries tenant_id), so external adapter responses can
 * never leak another tenant's content. Adapter health is probed separately and
 * reflected in an explicit descriptor (`ok` / `degraded` / `unavailable`).
 */
export async function retrieveMemoryKnowledge({
  store,
  tenantId = "default",
  narrative = null,
  narrativeId = null,
  actor = null,
  profileId = null,
  profileVersion = null,
  query = null,
  targets = null,
  includeSuperseded = false,
  limit = 5,
  adapters = {},
  log = true,
  now = Date.now(),
} = {}) {
  const resolvedNarrativeId = narrativeId ?? narrative?.narrativeId ?? null;
  const q = String(query ?? "").trim() || buildNarrativeQuery(narrative);
  if (!store) {
    const descriptor = buildRetrievalDescriptor({
      tenantId,
      narrativeId: resolvedNarrativeId,
      query: q,
      sources: {
        memory: { status: "unavailable", reason: "memory_store_unavailable" },
        knowledge: { status: "unavailable", reason: "memory_store_unavailable" },
      },
      citations: [],
      reason: "memory_store_unavailable",
    });
    return { descriptor, citations: [], entries: [] };
  }
  let wantedTargets = null;
  try {
    wantedTargets = targets ? normalizeTargets(targets) : null;
  } catch {
    wantedTargets = null;
  }
  const [memoryHealth, knowledgeHealth] = await Promise.all([
    wantedTargets && !wantedTargets.includes("memory")
      ? Promise.resolve({ status: "unavailable", reason: "not_requested" })
      : checkAdapterHealth(adapters?.memory, { label: "memory adapter" }),
    wantedTargets && !wantedTargets.includes("knowledge")
      ? Promise.resolve({ status: "unavailable", reason: "not_requested" })
      : checkAdapterHealth(adapters?.knowledge, { label: "knowledge adapter" }),
  ]);
  const sources = { memory: memoryHealth, knowledge: knowledgeHealth };
  let entries = [];
  try {
    entries = await store.searchEntries({
      tenantId,
      targets: wantedTargets,
      includeSuperseded,
      limit: 1000,
    });
  } catch (err) {
    const descriptor = buildRetrievalDescriptor({
      tenantId,
      narrativeId: resolvedNarrativeId,
      query: q,
      sources,
      citations: [],
      reason: "memory_store_query_failed",
    });
    descriptor.storeError = String(err?.message ?? err).slice(0, 200);
    return { descriptor, citations: [], entries: [] };
  }
  let ranked;
  if (q || resolvedNarrativeId) {
    ranked = rankEntries(entries, { query: q, narrativeId: resolvedNarrativeId, limit });
  } else {
    const n = Math.min(20, Math.max(1, Number(limit) || 5));
    ranked = entries.slice(0, n).map((entry) => ({ ...entry, score: 0 }));
  }
  const citations = ranked.map(entryToCitation);
  const descriptor = buildRetrievalDescriptor({
    tenantId,
    narrativeId: resolvedNarrativeId,
    query: q,
    sources,
    citations,
  });
  if (log) {
    try {
      const row = await store.recordRetrieval({
        tenantId,
        narrativeId: resolvedNarrativeId,
        actor,
        profileId,
        profileVersion,
        query: q,
        descriptor,
        memoryRefs: descriptor.refs.memory,
        knowledgeRefs: descriptor.refs.knowledge,
        resultCount: citations.length,
        now,
      });
      descriptor.retrievalId = row?.retrievalId ?? null;
      descriptor.audited = true;
    } catch (err) {
      descriptor.audited = false;
      descriptor.auditError = String(err?.message ?? err).slice(0, 200);
    }
  }
  return { descriptor, citations, entries: ranked };
}

/** State fingerprint helper for observability tests. */
export function memoryWritebackFingerprint(result) {
  return stableJson({
    digestId: result?.digestId,
    results: (result?.results ?? []).map((r) => ({ target: r.target, status: r.status, ref: r.ref, externalRef: r.externalRef })),
  });
}