// In-memory test doubles for collab-memory store/adapters (no PG/network).
import {
  COLLAB_MEMORY_ENTRY_SCHEMA,
  COLLAB_MEMORY_WRITEBACK_SCHEMA,
  CollabMemoryError,
  refForTarget,
} from "../lib/collab-memory.js";

export function makeFakeMemoryStore() {
  const jobs = new Map();
  const entries = [];
  const retrievals = [];
  let seq = 0;
  const keyOf = (tenantId, digestId, target) => `${tenantId}:${digestId}:${target}`;
  return {
    jobs,
    entries,
    retrievals,
    async beginWriteback({ entry, target, actor = null, now = Date.now() }) {
      const key = keyOf(entry.tenantId, entry.digestId, target);
      const existing = jobs.get(key);
      if (existing && existing.contentHash !== entry.contentHash) {
        throw new CollabMemoryError("COLLAB_MEMORY_DIGEST_CONFLICT", `digestId ${entry.digestId} 内容冲突`);
      }
      if (existing && existing.status === "succeeded") {
        return { duplicate: true, job: { ...existing }, supersedes: [...(existing.supersedes ?? [])] };
      }
      const supersedes = entries
        .filter((e) => e.tenantId === entry.tenantId && e.target === target && e.narrativeId === entry.narrativeId && e.status === "active" && e.digestId !== entry.digestId)
        .map((e) => e.digestId);
      const ref = refForTarget(target, entry.tenantId, entry.digestId);
      const job = {
        schema: COLLAB_MEMORY_WRITEBACK_SCHEMA,
        jobId: `wb:${entry.tenantId}:${target}:${entry.digestId}`,
        tenantId: entry.tenantId,
        digestId: entry.digestId,
        target,
        narrativeId: entry.narrativeId,
        contentHash: entry.contentHash,
        status: "pending",
        title: entry.title,
        body: entry.body,
        metadata: { ...entry.metadata, target, localRef: ref },
        ref,
        externalRef: null,
        supersedes,
        attempts: existing ? existing.attempts + 1 : 1,
        lastError: null,
        actor,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      jobs.set(key, job);
      return { duplicate: false, job: { ...job }, supersedes };
    },
    async markWritebackSucceeded({ tenantId, digestId, target, externalRef = null, now = Date.now() }) {
      const key = keyOf(tenantId, digestId, target);
      const job = jobs.get(key);
      if (!job) throw new CollabMemoryError("COLLAB_MEMORY_NOT_FOUND", "job not found");
      const superseded = [];
      for (const e of entries) {
        if (e.tenantId === tenantId && e.target === target && e.narrativeId === job.narrativeId && e.status === "active" && e.digestId !== digestId) {
          e.status = "superseded";
          e.supersededByDigestId = digestId;
          e.supersededAt = now;
          e.updatedAt = now;
          superseded.push({ digestId: e.digestId, ref: e.ref });
        }
      }
      job.status = "succeeded";
      job.externalRef = externalRef;
      job.lastError = null;
      job.updatedAt = now;
      let entry = entries.find((e) => e.tenantId === tenantId && e.target === target && e.digestId === digestId);
      if (!entry) {
        entry = {
          schema: COLLAB_MEMORY_ENTRY_SCHEMA,
          entryId: `entry:${tenantId}:${target}:${digestId}`,
          tenantId,
          digestId,
          target,
          ref: job.ref,
          externalRef,
          narrativeId: job.narrativeId,
          title: job.title,
          body: job.body,
          metadata: job.metadata ?? {},
          contentHash: job.contentHash,
          asOf: job.metadata?.as_of ? Date.parse(job.metadata.as_of) : null,
          asOfIso: job.metadata?.as_of ?? null,
          status: "active",
          supersededByDigestId: null,
          supersededAt: null,
          createdAt: now,
          updatedAt: now,
        };
        entries.push(entry);
      } else {
        Object.assign(entry, { ref: job.ref, externalRef, title: job.title, body: job.body, metadata: job.metadata, status: "active", supersededByDigestId: null, supersededAt: null, updatedAt: now });
      }
      return { job: { ...job }, entry: { ...entry }, superseded };
    },
    async markWritebackFailed({ tenantId, digestId, target, error, now = Date.now() }) {
      const key = keyOf(tenantId, digestId, target);
      const job = jobs.get(key);
      if (!job) return null;
      job.status = "failed";
      job.lastError = String(error ?? "adapter failed");
      job.updatedAt = now;
      return { ...job };
    },
    async getJob({ tenantId, digestId, target }) {
      const job = jobs.get(keyOf(tenantId, digestId, target));
      return job ? { ...job } : null;
    },
    async listJobs({ tenantId, digestId = null, narrativeId = null, target = null, status = null, limit = 100 } = {}) {
      return [...jobs.values()]
        .filter((j) => j.tenantId === tenantId && (!digestId || j.digestId === digestId) && (!narrativeId || j.narrativeId === narrativeId) && (!target || j.target === target) && (!status || j.status === status))
        .sort((a, b) => b.updatedAt - a.updatedAt || a.digestId.localeCompare(b.digestId) || a.target.localeCompare(b.target))
        .slice(0, limit)
        .map((j) => ({ ...j }));
    },
    async listEntries({ tenantId, digestId = null, narrativeId = null, target = null, status = "active", limit = 100 } = {}) {
      return entries
        .filter((e) => e.tenantId === tenantId && (!digestId || e.digestId === digestId) && (!narrativeId || e.narrativeId === narrativeId) && (!target || e.target === target) && (!status || e.status === status))
        .slice(0, limit)
        .map((e) => ({ ...e }));
    },
    async searchEntries({ tenantId, targets = null, includeSuperseded = false, limit = 1000 } = {}) {
      return entries
        .filter((e) => e.tenantId === tenantId && (includeSuperseded || e.status === "active") && (!targets || targets.includes(e.target)))
        .slice(0, limit)
        .map((e) => ({ ...e }));
    },
    async recordRetrieval({ tenantId, narrativeId = null, actor = null, profileId = null, profileVersion = null, query = "", descriptor, memoryRefs = [], knowledgeRefs = [], resultCount = null, now = Date.now() }) {
      seq += 1;
      const row = {
        schema: descriptor?.schema ?? "collab-memory-retrieval/1",
        retrievalId: `retr:fake-${seq}`,
        tenantId,
        narrativeId,
        actor,
        profileId,
        profileVersion,
        query,
        status: descriptor?.status ?? "unavailable",
        reason: descriptor?.reason ?? null,
        sources: descriptor?.sources ?? {},
        memoryRefs,
        knowledgeRefs,
        resultCount: resultCount ?? memoryRefs.length + knowledgeRefs.length,
        createdAt: now,
      };
      retrievals.push(row);
      return { ...row };
    },
    async listRetrievals({ tenantId, narrativeId = null, limit = 100 } = {}) {
      return retrievals
        .filter((r) => r.tenantId === tenantId && (!narrativeId || r.narrativeId === narrativeId))
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, limit)
        .map((r) => ({ ...r }));
    },
    async memoryStats({ tenantId }) {
      const es = entries.filter((e) => e.tenantId === tenantId);
      const js = [...jobs.values()].filter((j) => j.tenantId === tenantId);
      const rs = retrievals.filter((r) => r.tenantId === tenantId);
      return {
        tenantId,
        entries: {
          total: es.length,
          active: es.filter((e) => e.status === "active").length,
          superseded: es.filter((e) => e.status === "superseded").length,
          memory: es.filter((e) => e.target === "memory").length,
          knowledge: es.filter((e) => e.target === "knowledge").length,
        },
        jobs: {
          total: js.length,
          succeeded: js.filter((j) => j.status === "succeeded").length,
          failed: js.filter((j) => j.status === "failed").length,
          pending: js.filter((j) => j.status === "pending").length,
        },
        retrievals: {
          total: rs.length,
          ok: rs.filter((r) => r.status === "ok").length,
          degraded: rs.filter((r) => r.status === "degraded").length,
          unavailable: rs.filter((r) => r.status === "unavailable").length,
        },
        generatedAt: Date.now(),
      };
    },
    async close() {},
  };
}

export function makeFakeMemoryAdapters(state = { writes: [], failMemory: false, failHealth: null }) {
  state.writes = state.writes ?? [];
  return {
    memory: {
      backend: "fake-memory",
      configured: true,
      async writePage(payload) {
        state.writes.push({ target: "memory", payload });
        if (state.failMemory) throw new CollabMemoryError("COLLAB_MEMORY_ADAPTER_FAILED", "fd-memory down (fake)");
        return { pageId: `mem-page:${payload.metadata.digestId}` };
      },
      async health() {
        if (state.failHealth === "memory" || state.failHealth === "both" || state.failMemory) return { status: "unavailable", reason: "fd-memory-down" };
        return { status: "ok" };
      },
    },
    knowledge: {
      backend: "fake-knowledge",
      configured: true,
      async writeDocument(payload) {
        state.writes.push({ target: "knowledge", payload });
        return { documentId: `doc:${payload.metadata.tenant}:${payload.metadata.digestId}` };
      },
      async health() {
        if (state.failHealth === "knowledge" || state.failHealth === "both") return { status: "unavailable", reason: "doc-down" };
        return { status: "ok" };
      },
    },
  };
}