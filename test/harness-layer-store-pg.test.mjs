// PostgreSQL integration tests for the Spec-Driven Harness layer store
// (capability ledger, memory contract/writeback, agent interactions).
// Shared 5432 instance, tenant-scoped, no SQLite fallback.
import test from "node:test";
import assert from "node:assert/strict";
import { createHarnessLayerStore } from "../lib/harness-layer-store.js";
import { resolveWorkNarrativePgUrl } from "../lib/work-narrative-store.js";

const pgUrl = resolveWorkNarrativePgUrl({ env: process.env });
const skip = !process.env.TIDE_ALLOW_PG_IN_TESTS || !pgUrl ? "TIDE_ALLOW_PG_IN_TESTS=1 + shared PG required" : false;

const T0 = Date.UTC(2026, 11, 26, 10, 0, 0);

test("PG harness layer: capability ledger, supersede+receipt writeback, hygiene/reuse, cross-harness recall, interactions", { skip }, async () => {
  const stamp = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
  const tenantId = `hm${stamp}`;
  const capId = `cap.zzz-memory-context-pack-${stamp}`;
  const projectId = "finddata";
  const store = createHarnessLayerStore({ env: process.env, now: () => T0 });
  try {
    // 1. Capability ledger: ready requires evidence, reuse is recorded.
    await assert.rejects(
      async () => store.upsertCapability({ id: "cap.bad", kind: "script", name: "bad", status: "ready" }),
      /contract|tests|source/i,
    );
    const cap = await store.upsertCapability({
      id: capId,
      kind: "service",
      name: "跨 harness 记忆上下文包",
      status: "ready",
      contract: "同地址同选择、按预算裁剪",
      owner: "facet",
      version: "1.0.0",
      tags: ["multi-harness", "memory"],
      sourceRefs: ["lib/harness-memory-contract.js"],
      tests: ["test/harness-memory-contract.test.mjs"],
    });
    assert.equal(cap.status, "ready");
    assert.equal(cap.reuseCount, 0);
    const ev = await store.recordCapabilityReuse({
      capabilityId: capId,
      changeId: "facet-harness-memory-perspective",
      outcome: "reused",
      evidenceRef: "test/harness-layer-store-pg.test.mjs",
      actor: "test",
    });
    assert.equal(ev.outcome, "reused");
    const caps = await store.listCapabilities({ status: "ready", limit: 100 });
    const found = caps.find((c) => c.id === capId);
    assert.ok(found);
    assert.ok(found.reuseCount >= 1);
    const audit = await store.capabilityAudit();
    assert.ok(audit.schema === "capability-ledger-audit/1");
    assert.ok(audit.ready >= 1);

    // 2. Memory candidate → accepted entry + receipt; duplicate is idempotent.
    const baseCandidate = {
      tenantId,
      projectId,
      scope: "task:o12",
      kind: "decision",
      subject: "memory-address",
      title: "记忆地址不包含 harness 名",
      body: "同一任务下 ACP 与 CDP 读取同一地址、同一选择，仅传输方式不同。",
      confidence: 0.9,
      evidenceRefs: ["test/harness-layer-store-pg.test.mjs"],
      tags: ["multi-harness"],
      source: { harness: "doubao-acp", role: "architect", taskId: "o12" },
    };
    const w1 = await store.writeMemoryCandidate(baseCandidate, { actor: "agent-a", nowMs: T0 });
    assert.equal(w1.duplicate, false);
    assert.equal(w1.receipt.status, "accepted");
    assert.equal(w1.receipt.code, "MEMORY_WRITEBACK_ACCEPTED");
    assert.equal(w1.entry.status, "active");
    assert.equal(w1.entry.addressKey, `hmem:${tenantId}:${projectId}:task:o12`);
    assert.ok(!w1.entry.addressKey.includes("doubao"));
    assert.equal(w1.candidate.status, "accepted");

    const replay = await store.writeMemoryCandidate({ ...baseCandidate, source: { harness: "doubao-cdp", role: "reviewer" } }, { actor: "agent-b", nowMs: T0 + 1000 });
    assert.equal(replay.duplicate, true);
    assert.equal(replay.receipt.receiptId, w1.receipt.receiptId);
    assert.equal(replay.entry.entryId, w1.entry.entryId);

    // 3. A new candidate on the same subject supersedes the old active entry (no delete).
    const w2 = await store.writeMemoryCandidate({
      ...baseCandidate,
      title: "记忆地址不包含 harness 名（修订）",
      body: "同一地址同选择；harness 只作为来源与传输差异记录。",
      confidence: 0.95,
      source: { harness: "doubao-cdp", role: "reviewer", taskId: "o12" },
    }, { actor: "agent-b", nowMs: T0 + 2000 });
    assert.equal(w2.duplicate, false);
    assert.notEqual(w2.entry.entryId, w1.entry.entryId);
    assert.deepEqual(w2.entry.supersedes, [w1.entry.entryId]);
    const oldEntry = await store.getMemoryEntry(w1.entry.entryId);
    assert.equal(oldEntry.status, "superseded");
    // Bitemporal: superseding at T0+2000 closes the old fact's valid window and
    // records when it stopped being true, distinct from when it was recorded.
    assert.equal(oldEntry.recordedAt, T0);
    assert.equal(oldEntry.validFrom, T0);
    assert.equal(oldEntry.validTo, T0 + 2000);
    assert.equal(oldEntry.supersededAt, T0 + 2000);
    assert.equal(w2.entry.recordedAt, T0 + 2000);
    assert.equal(w2.entry.validFrom, T0 + 2000);
    const active = await store.listMemoryEntries({ tenantId, projectId, scope: "task:o12", status: "active", limit: 100 });
    assert.equal(active.length, 1);
    assert.equal(active[0].entryId, w2.entry.entryId);
    assert.equal(active[0].source.harness, "doubao-cdp");

    // A1/A2 on real PG rows: as-of T0+1000 returns the old version marked
    // 已失效 (superseded by w2); no as-of or as-of after T2 returns only the new one.
    const historyPack = await store.memoryContextPack({ tenantId, projectId, scope: "task:o12", harness: "doubao-acp", role: "architect", asOf: T0 + 1000 });
    assert.equal(historyPack.asOf, T0 + 1000);
    assert.deepEqual(historyPack.citations.map((c) => c.entryId), [w1.entry.entryId]);
    assert.equal(historyPack.citations[0].validity, "superseded");
    assert.equal(historyPack.citations[0].stale, true);
    assert.equal(historyPack.citations[0].supersededBy, w2.entry.entryId);
    assert.equal(historyPack.citations[0].supersededAt, T0 + 2000);
    assert.equal(historyPack.citations[0].validTo, T0 + 2000);
    assert.match(historyPack.sections[0].staleNote, /已失效/);
    const futurePack = await store.memoryContextPack({ tenantId, projectId, scope: "task:o12", harness: "doubao-acp", role: "architect", asOf: T0 + 5000 });
    assert.deepEqual(futurePack.citations.map((c) => c.entryId), [w2.entry.entryId]);
    const asOfEntries = await store.listMemoryEntries({ tenantId, projectId, scope: "task:o12", asOf: T0 + 1000, limit: 100 });
    assert.deepEqual(asOfEntries.map((e) => e.entryId), [w1.entry.entryId]);
    assert.equal(asOfEntries[0].stale, true);
    assert.equal(asOfEntries[0].supersededBy, w2.entry.entryId);
    const currentAsOfEntries = await store.listMemoryEntries({ tenantId, projectId, scope: "task:o12", asOf: T0 + 5000, limit: 100 });
    assert.deepEqual(currentAsOfEntries.map((e) => e.entryId), [w2.entry.entryId]);

    // 4. Reject path never creates an entry and still yields a receipt.
    const rej = await store.writeMemoryCandidate({
      ...baseCandidate,
      subject: "noisy",
      title: "无证据候选",
      body: "这条应被拒绝。",
      evidenceRefs: ["test/reject"],
    }, { autoAccept: false, actor: "agent-a", nowMs: T0 + 3000 });
    assert.equal(rej.receipt, null);
    const rejected = await store.rejectMemoryCandidate(rej.candidate.candidateId, { reason: "重复/低价值", actor: "reviewer", nowMs: T0 + 3500 });
    assert.equal(rejected.receipt.status, "rejected");
    assert.equal(rejected.receipt.code, "MEMORY_WRITEBACK_REJECTED");
    assert.equal(rejected.entry, null);

    // 5. Feedback/reuse recorded on entries; hygiene and cross-harness pack derive from real rows.
    await store.recordMemoryFeedback({ entryId: w2.entry.entryId, outcome: "used", evidenceRef: "ev-1" });
    await store.recordMemoryFeedback({ entryId: w2.entry.entryId, outcome: "success", evidenceRef: "ev-1" });
    const updated = await store.getMemoryEntry(w2.entry.entryId);
    assert.equal(updated.usedCount, 1);
    assert.equal(updated.successCount, 1);

    const health = await store.memoryHealth({ tenantId, nowMs: T0 + 5000, staleDays: 30, maxAgeDays: 90 });
    assert.equal(health.schema, "harness-memory-health/1");
    assert.equal(health.active, 1);
    assert.equal(health.superseded, 1);
    assert.equal(health.writeback.candidates, 3);
    assert.equal(health.writeback.receipts, 3);
    assert.equal(health.writeback.candidateReceiptCoverage, 1);
    assert.equal(health.reuse.usedCount, 1);
    assert.equal(health.reuse.successRate, 1);

    const acpPack = await store.memoryContextPack({ tenantId, projectId, scope: "task:o12", harness: "doubao-acp", role: "architect" });
    const cdpPack = await store.memoryContextPack({ tenantId, projectId, scope: "task:o12", harness: "doubao-cdp", role: "architect" });
    assert.equal(acpPack.version, cdpPack.version);
    assert.deepEqual(acpPack.citations.map((c) => c.entryId), cdpPack.citations.map((c) => c.entryId));
    assert.deepEqual(acpPack.citations.map((c) => c.entryId), [w2.entry.entryId]);
    assert.equal(cdpPack.harness.reason, "cdp-bridge-no-mcp");
    assert.equal(cdpPack.harness.liveMcp, false);
    assert.ok(cdpPack.capabilities.length > 0);
    assert.ok(cdpPack.capabilities.every((c) => String(c.id).startsWith("cap.")));
    assert.ok((await store.getCapability(capId))?.status === "ready");
    const evalRes = await store.memoryEvaluation({ tenantId, projectId, scope: "task:o12", role: "architect" });
    assert.equal(evalRes.consistent, true);

    // 6. Structured agent interactions: request open → ack; decision with evidence; perspective projection.
    const req = await store.createInteraction({
      tenantId, projectId, narrativeId: "nar:harness-layer", changeId: "facet-harness-memory-perspective",
      from: { agentId: "agent-acp", role: "implementer", harness: "doubao-acp" },
      to: { agentId: "agent-cdp", role: "reviewer", harness: "doubao-cdp" },
      intent: "request",
      summary: "请复核记忆写回契约",
      obligation: { assignee: "agent-cdp" },
    });
    assert.equal(req.status, "open");
    const acked = await store.ackInteraction(req.interactionId, { by: "agent-cdp", nowMs: T0 + 4000 });
    assert.equal(acked.status, "acked");
    assert.equal(acked.ackedAt, T0 + 4000);
    const dec = await store.createInteraction({
      tenantId, projectId, narrativeId: "nar:harness-layer", changeId: "facet-harness-memory-perspective",
      from: { agentId: "agent-cdp" }, to: { agentId: "agent-acp" },
      intent: "decision", summary: "契约通过", evidenceRefs: ["test/harness-layer-store-pg.test.mjs"],
    });
    assert.equal(dec.status, "resolved");
    const list = await store.listInteractions({ tenantId, projectId, changeId: "facet-harness-memory-perspective", limit: 50 });
    assert.equal(list.length, 2);
    assert.ok(list.some((i) => i.intent === "ack" || i.intent === "request"));
  } finally {
    try {
      const { Pool } = await import("pg");
      const pool = new Pool({ connectionString: pgUrl });
      for (const table of ["harness_capability_reuse_events", "harness_capabilities"]) {
        const col = table === "harness_capabilities" ? "capability_id" : "capability_id";
        await pool.query(`DELETE FROM ${table} WHERE ${col} = $1`, [capId]);
      }
      for (const table of ["harness_memory_candidates", "harness_memory_receipts", "harness_memory_entries", "harness_agent_interactions"]) {
        await pool.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [tenantId]);
      }
      await pool.end();
    } catch { /* best-effort */ }
    await store.close();
  }
});