// PostgreSQL integration tests for collab-memory/1 (shared 5432, tenant scope).
import test from "node:test";
import assert from "node:assert/strict";
import { createCollabMemoryStore } from "../lib/collab-memory-store.js";
import { CollabMemoryError } from "../lib/collab-memory.js";
import { retryWritebackFromStore, retrieveMemoryKnowledge, writebackDigest } from "../lib/collab-memory-service.js";
import { resolveWorkNarrativePgUrl } from "../lib/work-narrative-store.js";

const pgUrl = resolveWorkNarrativePgUrl({ env: process.env });
const skip = !process.env.TIDE_ALLOW_PG_IN_TESTS || !pgUrl ? "TIDE_ALLOW_PG_IN_TESTS=1 + shared PG required" : false;

const T0 = Date.UTC(2026, 11, 26, 10, 0, 0);

function digest(narrativeId, digestId, text, extra = {}) {
  return {
    digestId,
    narrativeId,
    title: `摘要 ${digestId}`,
    text,
    kind: "digest",
    eventIds: ["ev-2", "ev-1"],
    standardVersions: ["std.arch@3", "std.review@1"],
    asOf: T0,
    ...extra,
  };
}

function makeFakeAdapters(state) {
  return {
    memory: {
      backend: "fake-memory",
      configured: true,
      async writePage(payload) {
        state.writes.push({ target: "memory", payload });
        if (state.failMemory) throw new CollabMemoryError("COLLAB_MEMORY_ADAPTER_FAILED", "fd-memory write failed (test)");
        return { pageId: `mem-page:${payload.metadata.digestId}` };
      },
      async health() {
        return state.failHealth === "memory" || state.failMemory
          ? { status: "unavailable", reason: "fd-memory-down" }
          : { status: "ok" };
      },
    },
    knowledge: {
      backend: "fake-knowledge",
      configured: true,
      async writeDocument(payload) {
        state.writes.push({ target: "knowledge", payload });
        if (state.failKnowledge) throw new CollabMemoryError("COLLAB_MEMORY_ADAPTER_FAILED", "knowledge write failed (test)");
        return { documentId: `doc:${payload.metadata.tenant}:${payload.metadata.digestId}` };
      },
      async health() {
        if (state.failHealth === "knowledge" || state.failHealth === "both") return { status: "unavailable", reason: "knowledge-down" };
        return { status: "ok" };
      },
    },
  };
}

test("PG collab-memory: idempotent writeback, metadata provenance, supersede-not-delete, adapter failure & retry", { skip }, async () => {
  const env = process.env;
  const stamp = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
  const tenantId = `o6a${stamp}`;
  const store = createCollabMemoryStore({ env });
  const state = { writes: [], failMemory: false, failKnowledge: false, failHealth: null };
  const adapters = makeFakeAdapters(state);
  const narrativeId = `nar:${tenantId}:goal`;
  let pgPool = null;
  try {
    const d1 = digest(narrativeId, "dig-a1", "# 摘要 A1\n\n- 完成写回核心\n- 下一步：检索验证");
    const first = await writebackDigest({ store, digest: d1, tenantId, actor: "agent-a", adapters, now: T0 });
    assert.equal(first.schema, "collab-memory-writeback-result/1");
    assert.equal(first.status, "succeeded");
    assert.equal(first.retriable, false);
    assert.equal(first.results.length, 2);
    assert.equal(state.writes.length, 2);
    const memResult = first.results.find((r) => r.target === "memory");
    const docResult = first.results.find((r) => r.target === "knowledge");
    assert.equal(memResult.status, "succeeded");
    assert.equal(memResult.ref, `memory:collab:${tenantId}:dig-a1`);
    assert.equal(memResult.externalRef, "mem-page:dig-a1");
    assert.equal(memResult.entry.metadata.narrativeId, narrativeId);
    assert.equal(memResult.entry.metadata.tenant, tenantId);
    assert.equal(memResult.entry.metadata.digestId, "dig-a1");
    assert.equal(memResult.entry.metadata.as_of, new Date(T0).toISOString());
    assert.deepEqual(memResult.entry.metadata.eventIds, ["ev-1", "ev-2"]);
    assert.deepEqual(memResult.entry.metadata.standardVersions, ["std.arch@3", "std.review@1"]);
    const memoryPayload = state.writes.find((w) => w.target === "memory").payload;
    assert.equal(memoryPayload.type, "note");
    assert.equal(memoryPayload.metadata.digestId, "dig-a1");
    assert.equal(memoryPayload.metadata.narrativeId, narrativeId);
    assert.equal(memoryPayload.metadata.tenant, tenantId);
    assert.ok(memoryPayload.metadata.as_of);
    assert.deepEqual(memoryPayload.metadata.eventIds, ["ev-1", "ev-2"]);
    assert.deepEqual(memoryPayload.metadata.standardVersions, ["std.arch@3", "std.review@1"]);
    assert.equal(docResult.status, "succeeded");
    assert.equal(docResult.ref, `knowledge:collab:${tenantId}:dig-a1`);
    assert.equal(docResult.externalRef, `doc:${tenantId}:dig-a1`);

    const entriesAfterFirst = await store.listEntries({ tenantId, narrativeId, status: null, limit: 100 });
    assert.equal(entriesAfterFirst.length, 2, "one memory + one knowledge record per digestId");
    const jobsAfterFirst = await store.listJobs({ tenantId, digestId: "dig-a1", limit: 20 });
    assert.equal(jobsAfterFirst.length, 2);
    assert.ok(jobsAfterFirst.every((j) => j.status === "succeeded"));

    // Idempotent replay: same digestId + same content → duplicate, no adapter call, no new rows.
    const replay = await writebackDigest({ store, digest: d1, tenantId, actor: "agent-a", adapters, now: T0 + 1000 });
    assert.equal(replay.status, "succeeded");
    assert.ok(replay.results.every((r) => r.status === "succeeded" && r.duplicate === true));
    assert.equal(state.writes.length, 2, "duplicate writeback must not call adapters again");
    const entriesAfterReplay = await store.listEntries({ tenantId, narrativeId, status: null, limit: 100 });
    assert.equal(entriesAfterReplay.length, 2, "duplicate writeback must not create new rows");
    const jobsAfterReplay = await store.listJobs({ tenantId, digestId: "dig-a1", limit: 20 });
    assert.ok(jobsAfterReplay.every((j) => j.attempts === 1));

    // Content revision uses a NEW digestId and supersedes (never deletes) the previous pages.
    const d2 = digest(narrativeId, "dig-a2", "# 摘要 A2\n\n- 完成写回核心\n- 修订：补充检索审计\n- 下一步：看板验证", { eventIds: ["ev-3"] });
    const second = await writebackDigest({ store, digest: d2, tenantId, actor: "agent-a", adapters, now: T0 + 2000 });
    assert.equal(second.status, "succeeded");
    assert.equal(state.writes.length, 4);
    for (const target of ["memory", "knowledge"]) {
      const r = second.results.find((x) => x.target === target);
      assert.equal(r.status, "succeeded");
      assert.deepEqual(r.supersedes, ["dig-a1"]);
      assert.equal(r.superseded.length, 1);
      assert.equal(r.superseded[0].digestId, "dig-a1");
      assert.equal(r.entry.status, "active");
    }
    const memoryPayload2 = state.writes.filter((w) => w.target === "memory")[1].payload;
    assert.deepEqual(memoryPayload2.metadata.supersedes, ["dig-a1"]);
    const allEntries = await store.listEntries({ tenantId, narrativeId, status: null, limit: 100 });
    assert.equal(allEntries.length, 4, "old pages are retained as superseded rows, not deleted");
    const oldActive = allEntries.filter((e) => e.digestId === "dig-a1");
    assert.ok(oldActive.every((e) => e.status === "superseded" && e.supersededByDigestId === "dig-a2" && e.supersededAt === T0 + 2000));
    const active = await store.listEntries({ tenantId, narrativeId, status: "active", limit: 100 });
    assert.equal(active.length, 2);
    assert.ok(active.every((e) => e.digestId === "dig-a2"));

    // Same digestId with different content is rejected (must create new digestId).
    const conflict = await writebackDigest({
      store,
      digest: { ...d1, text: "# 摘要 A1\n\n- 偷偷改内容" },
      tenantId,
      adapters,
      now: T0 + 3000,
    });
    assert.equal(conflict.status, "failed");
    assert.equal(conflict.retriable, false);
    assert.ok(conflict.results.every((r) => r.status === "conflict" && r.error === "COLLAB_MEMORY_DIGEST_CONFLICT"));
    assert.equal(state.writes.length, 4, "conflict must not call adapters");
    const activeAfterConflict = await store.listEntries({ tenantId, narrativeId, status: "active", limit: 100 });
    assert.equal(activeAfterConflict.length, 2);
    assert.ok(activeAfterConflict.every((e) => e.digestId === "dig-a2"));

    // Adapter failure: recorded failed + retriable, partial result does not throw, no active memory row for d3.
    state.failMemory = true;
    const d3 = digest(narrativeId, "dig-a3", "# 摘要 A3\n\n- 重试里程碑\n- 下一步：恢复 fd-memory", { eventIds: ["ev-4"] });
    const third = await writebackDigest({ store, digest: d3, tenantId, actor: "agent-a", adapters, now: T0 + 4000 });
    assert.equal(third.status, "partial");
    assert.equal(third.retriable, true);
    const failedMem = third.results.find((r) => r.target === "memory");
    assert.equal(failedMem.status, "failed");
    assert.equal(failedMem.retriable, true);
    assert.equal(failedMem.error, "COLLAB_MEMORY_ADAPTER_FAILED");
    assert.equal(failedMem.job.status, "failed");
    assert.match(failedMem.job.lastError, /fd-memory write failed/);
    const okDoc = third.results.find((r) => r.target === "knowledge");
    assert.equal(okDoc.status, "succeeded");
    const failedJobs = await store.listJobs({ tenantId, digestId: "dig-a3", limit: 20 });
    assert.equal(failedJobs.find((j) => j.target === "memory").status, "failed");
    const memActiveBeforeRetry = (await store.listEntries({ tenantId, target: "memory", status: "active", limit: 100 }));
    assert.deepEqual(memActiveBeforeRetry.map((e) => e.digestId), ["dig-a2"]);

    state.failMemory = false;
    const retried = await retryWritebackFromStore({ store, tenantId, digestId: "dig-a3", actor: "agent-a", adapters, now: T0 + 5000 });
    assert.equal(retried.retried, true);
    assert.equal(retried.status, "succeeded");
    assert.equal(retried.results.length, 1, "retry only failed target (memory)");
    assert.equal(retried.results[0].target, "memory");
    assert.equal(retried.results[0].status, "succeeded");
    assert.deepEqual(retried.results[0].supersedes, ["dig-a2"]);
    const retriedJobs = await store.listJobs({ tenantId, digestId: "dig-a3", limit: 20 });
    const memJob = retriedJobs.find((j) => j.target === "memory");
    assert.equal(memJob.status, "succeeded");
    assert.equal(memJob.attempts, 2);
    assert.equal(memJob.lastError, null);
    const memActiveAfterRetry = await store.listEntries({ tenantId, target: "memory", status: "active", limit: 100 });
    assert.deepEqual(memActiveAfterRetry.map((e) => e.digestId), ["dig-a3"]);
    const docActiveAfterRetry = await store.listEntries({ tenantId, target: "knowledge", status: "active", limit: 100 });
    assert.deepEqual(docActiveAfterRetry.map((e) => e.digestId), ["dig-a3"]);

    const stats = await store.memoryStats({ tenantId });
    assert.ok(stats.entries.total >= 6);
    assert.ok(stats.jobs.succeeded >= 5);
    assert.equal(stats.jobs.failed, 0);
  } finally {
    await store.close();
    try {
      const { default: pg } = await import("pg");
      pgPool = new pg.Pool({ connectionString: pgUrl, max: 1 });
      await pgPool.query("DELETE FROM collab_memory_jobs WHERE tenant_id = $1", [tenantId]);
      await pgPool.query("DELETE FROM collab_memory_entries WHERE tenant_id = $1", [tenantId]);
      await pgPool.query("DELETE FROM collab_memory_retrievals WHERE tenant_id = $1", [tenantId]);
    } catch { /* best-effort cleanup */ } finally {
      try { await pgPool?.end?.(); } catch { /* best-effort */ }
    }
  }
});

test("PG collab-memory: tenant isolation, explicit degraded/unavailable, retrieval audit", { skip }, async () => {
  const env = process.env;
  const stamp = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
  const tenantA = `o6a${stamp}`;
  const tenantB = `o6b${stamp}`;
  const sharedNarrative = "shared:goal:alpha";
  const store = createCollabMemoryStore({ env });
  const state = { writes: [], failMemory: false, failKnowledge: false, failHealth: null };
  const adapters = makeFakeAdapters(state);
  let pgPool = null;
  try {
    const a = await writebackDigest({
      store,
      digest: digest(sharedNarrative, "dig-a", "# 租户 A 摘要\n\nAlphaSecret 只属于租户 A 的目标与记忆"),
      tenantId: tenantA,
      actor: "agent-a",
      adapters,
      now: T0,
    });
    assert.equal(a.status, "succeeded");
    const b = await writebackDigest({
      store,
      digest: digest(sharedNarrative, "dig-b", "# 租户 B 摘要\n\nBetaSecret 只属于租户 B 的目标与记忆"),
      tenantId: tenantB,
      actor: "agent-b",
      adapters,
      now: T0 + 100,
    });
    assert.equal(b.status, "succeeded");

    // Tenant A retrieves only A's entries (same narrativeId + shared query term "目标 摘要").
    const ra = await retrieveMemoryKnowledge({
      store,
      tenantId: tenantA,
      narrativeId: sharedNarrative,
      query: "目标 摘要",
      actor: "agent-a",
      profileId: "ops-concise",
      profileVersion: "v2",
      adapters,
      now: T0 + 1000,
    });
    assert.equal(ra.descriptor.status, "ok");
    assert.equal(ra.descriptor.degraded, false);
    assert.ok(ra.citations.length >= 2);
    assert.ok(ra.citations.every((c) => c.tenantId === tenantA));
    assert.ok(ra.citations.every((c) => c.ref.includes(tenantA)));
    assert.ok(ra.citations.some((c) => c.kind === "memory" && c.ref === `memory:collab:${tenantA}:dig-a`));
    assert.ok(ra.citations.some((c) => c.kind === "knowledge" && c.ref === `knowledge:collab:${tenantA}:dig-a`));
    assert.ok(!JSON.stringify(ra.citations).includes("BetaSecret"));
    assert.ok(!JSON.stringify(ra.citations).includes(tenantB));
    assert.equal(ra.descriptor.audited, true);
    assert.ok(ra.descriptor.retrievalId);

    // Tenant B searching for A's secret term must not see A's rows.
    const rb = await retrieveMemoryKnowledge({
      store,
      tenantId: tenantB,
      narrativeId: null,
      query: "AlphaSecret",
      actor: "agent-b",
      adapters,
      now: T0 + 2000,
    });
    assert.equal(rb.citations.length, 0, "cross-tenant query must not match another tenant's entries");
    assert.ok(!JSON.stringify(rb.citations).includes("AlphaSecret"));
    assert.ok(rb.citations.every((c) => c.tenantId !== tenantA));
    // But B still finds its own entries by own term.
    const rbOwn = await retrieveMemoryKnowledge({
      store,
      tenantId: tenantB,
      narrativeId: null,
      query: "BetaSecret",
      actor: "agent-b",
      adapters,
      now: T0 + 2100,
    });
    assert.ok(rbOwn.citations.length >= 1);
    assert.ok(rbOwn.citations.every((c) => c.tenantId === tenantB));

    // Adapter unavailable + no matching entries → explicit unavailable, no fabricated citations.
    const unavailable = await retrieveMemoryKnowledge({
      store,
      tenantId: "o6empty" + stamp,
      narrativeId: null,
      query: "不存在的内容",
      actor: "agent-x",
      adapters: {
        memory: { configured: true, async health() { return { status: "unavailable", reason: "fd-memory-down" }; } },
        knowledge: { configured: true, async health() { return { status: "unavailable", reason: "doc-down" }; } },
      },
      now: T0 + 3000,
    });
    assert.equal(unavailable.descriptor.status, "unavailable");
    assert.equal(unavailable.descriptor.degraded, true);
    assert.equal(unavailable.descriptor.available, false);
    assert.equal(unavailable.citations.length, 0);
    assert.match(unavailable.descriptor.reason, /fd-memory-down|doc-down/);
    assert.equal(unavailable.descriptor.sources.memory.status, "unavailable");
    assert.equal(unavailable.descriptor.sources.knowledge.status, "unavailable");

    // Adapter degraded: local indexed citations still returned, explicit degraded marker + degraded source.
    const degraded = await retrieveMemoryKnowledge({
      store,
      tenantId: tenantA,
      narrativeId: sharedNarrative,
      query: "AlphaSecret",
      actor: "agent-a",
      adapters: {
        memory: { configured: true, async health() { return { status: "degraded", reason: "memory_tool_error" }; } },
        knowledge: { configured: true, async health() { return { status: "unavailable", reason: "doc-down" }; } },
      },
      now: T0 + 4000,
    });
    assert.equal(degraded.descriptor.status, "degraded");
    assert.equal(degraded.descriptor.degraded, true);
    assert.equal(degraded.descriptor.available, true);
    assert.ok(degraded.citations.length >= 1);
    assert.ok(degraded.citations.every((c) => c.tenantId === tenantA));
    assert.equal(degraded.descriptor.sources.memory.status, "degraded");
    assert.equal(degraded.descriptor.sources.knowledge.status, "unavailable");

    // Retrieval audit rows are tenant-scoped and carry actor/profile/status/sources/refs.
    const auditsA = await store.listRetrievals({ tenantId: tenantA, limit: 20 });
    assert.ok(auditsA.length >= 2);
    const audit = auditsA.find((r) => r.retrievalId === ra.descriptor.retrievalId);
    assert.ok(audit);
    assert.equal(audit.tenantId, tenantA);
    assert.equal(audit.narrativeId, sharedNarrative);
    assert.equal(audit.actor, "agent-a");
    assert.equal(audit.profileId, "ops-concise");
    assert.equal(audit.profileVersion, "v2");
    assert.equal(audit.status, "ok");
    assert.equal(audit.sources.memory.status, "ok");
    assert.ok(audit.memoryRefs.includes(`memory:collab:${tenantA}:dig-a`));
    assert.ok(audit.knowledgeRefs.includes(`knowledge:collab:${tenantA}:dig-a`));
    assert.ok(audit.resultCount >= 2);
    const auditsB = await store.listRetrievals({ tenantId: tenantB, limit: 20 });
    assert.ok(auditsB.every((r) => r.tenantId === tenantB));
    assert.ok(!auditsB.some((r) => r.retrievalId === ra.descriptor.retrievalId));

    const statsA = await store.memoryStats({ tenantId: tenantA });
    assert.equal(statsA.tenantId, tenantA);
    assert.equal(statsA.entries.active, 2);
    assert.ok(statsA.retrievals.ok >= 1);
    assert.ok(statsA.retrievals.degraded >= 1);
  } finally {
    await store.close();
    try {
      const { default: pg } = await import("pg");
      pgPool = new pg.Pool({ connectionString: pgUrl, max: 1 });
      for (const table of ["collab_memory_jobs", "collab_memory_entries", "collab_memory_retrievals"]) {
        await pgPool.query(`DELETE FROM ${table} WHERE tenant_id = ANY($1::text[])`, [[tenantA, tenantB, `o6empty${stamp}`]]);
      }
    } catch { /* best-effort cleanup */ } finally {
      try { await pgPool?.end?.(); } catch { /* best-effort */ }
    }
  }
});