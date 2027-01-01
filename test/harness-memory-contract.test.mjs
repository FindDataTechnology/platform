// Pure tests for multi-harness memory contract, writeback receipts, hygiene & recall.
import test from "node:test";
import assert from "node:assert/strict";
import {
  HarnessMemoryError,
  memoryAddress,
  memoryTransportForHarness,
  normalizeMemoryCandidate,
  buildWritebackReceipt,
  buildMemoryContextPack,
  renderMemoryContextMarkdown,
  evaluateMemoryHygiene,
  evaluateCrossHarnessRecall,
  summarizeBoardMemoryHealth,
} from "../lib/harness-memory-contract.js";

const T0 = Date.UTC(2026, 11, 26, 10, 0, 0);
const address = { tenantId: "t1", projectId: "finddata", scope: "task:task-42" };

function candidate(overrides = {}) {
  return {
    ...address,
    kind: "decision",
    subject: "memory-contract-address",
    title: "记忆地址不包含 harness 名",
    body: "同一项目/任务下的 ACP 与 CDP 必须读取同一地址、同一选择，仅传输方式不同。",
    confidence: 0.9,
    evidenceRefs: ["test/harness-memory-contract.test.mjs"],
    tags: ["multi-harness", "memory"],
    source: { harness: "doubao-acp", role: "architect", changeId: "facet-harness-memory" },
    ...overrides,
  };
}

test("memory address is harness-agnostic and stable", () => {
  const a = memoryAddress(address);
  assert.equal(a.key, "hmem:t1:finddata:task:task-42");
  assert.ok(!a.key.includes("doubao"));
  assert.equal(memoryAddress({}).key, "hmem:default:default:project");
});

test("transport matrix: ACP live MCP w/ role token vs CDP prompt injection + platform writeback", () => {
  const acp = memoryTransportForHarness("doubao-acp");
  assert.equal(acp.liveMcp, true);
  assert.equal(acp.requiresRoleToken, true);
  assert.equal(acp.promptInjection, true);
  const cdp = memoryTransportForHarness("doubao-cdp");
  assert.equal(cdp.liveMcp, false);
  assert.equal(cdp.promptInjection, true);
  assert.equal(cdp.platformWriteback, true);
  assert.equal(cdp.reason, "cdp-bridge-no-mcp");
  assert.equal(memoryTransportForHarness("mystery-harness").reason, "unknown-harness-prompt-fallback");
});

test("candidate requires kind, content, evidence and yields deterministic hash/id", () => {
  const c1 = normalizeMemoryCandidate(candidate(), { now: T0 });
  const c2 = normalizeMemoryCandidate(candidate(), { now: T0 + 5000 });
  assert.equal(c1.contentHash, c2.contentHash);
  assert.equal(c1.candidateId, c2.candidateId);
  assert.equal(c1.schema, "harness-memory-candidate/1");
  assert.equal(c1.source.harness, "doubao-acp");
  assert.throws(() => normalizeMemoryCandidate(candidate({ evidenceRefs: [] }), { now: T0 }), (e) => e instanceof HarnessMemoryError && e.code === "MEMORY_EVIDENCE_MISSING");
  assert.throws(() => normalizeMemoryCandidate(candidate({ kind: "chat" }), { now: T0 }), /kind/);
  assert.throws(() => normalizeMemoryCandidate(candidate({ title: "" }), { now: T0 }), /title/);
});

test("writeback receipt ids are deterministic per candidate+status", () => {
  const r1 = buildWritebackReceipt({ candidate: { candidateId: "mc:abc" }, status: "accepted", entryId: "me:abc", now: T0 });
  const r2 = buildWritebackReceipt({ candidate: { candidateId: "mc:abc" }, status: "accepted", entryId: "me:abc", now: T0 });
  assert.equal(r1.receiptId, r2.receiptId);
  assert.equal(r1.code, "MEMORY_WRITEBACK_ACCEPTED");
  const rej = buildWritebackReceipt({ candidate: { candidateId: "mc:abc" }, status: "rejected", reason: "无证据", now: T0 });
  assert.equal(rej.status, "rejected");
  assert.notEqual(rej.receiptId, r1.receiptId);
  assert.throws(() => buildWritebackReceipt({ candidate: {} }), /candidateId/);
});

test("same address produces identical selection/version across ACP and CDP; only transport differs", () => {
  const memories = [
    { ...address, entryId: "me:1", addressKey: memoryAddress(address).key, kind: "decision", title: "T1", body: "B1", confidence: 0.9, updatedAt: T0, evidenceRefs: ["e1"] },
    { ...address, entryId: "me:2", addressKey: memoryAddress(address).key, kind: "fact", title: "T2", body: "B2", confidence: 0.5, updatedAt: T0 + 10, evidenceRefs: ["e2"] },
    { ...address, entryId: "me:3", addressKey: memoryAddress(address).key, kind: "risk", title: "T3", body: "B3", confidence: 0.7, updatedAt: T0 + 20, evidenceRefs: ["e3"], status: "superseded" },
  ];
  const caps = [{ id: "cap.a", name: "Cap A", kind: "service", contract: "c", status: "ready", reuseCount: 3 }];
  const acp = buildMemoryContextPack({ ...address, harness: "doubao-acp", role: "architect", memories, capabilities: caps, tokenBudget: 1800 });
  const cdp = buildMemoryContextPack({ ...address, harness: "doubao-cdp", role: "architect", memories, capabilities: caps, tokenBudget: 1800 });
  assert.equal(acp.version, cdp.version);
  assert.deepEqual(acp.citations.map((c) => c.entryId), cdp.citations.map((c) => c.entryId));
  assert.deepEqual(acp.citations.map((c) => c.entryId), ["me:1", "me:2"]);
  assert.equal(acp.capabilities[0].id, "cap.a");
  assert.equal(acp.harness.harness, "doubao-acp");
  assert.equal(cdp.harness.harness, "doubao-cdp");
  assert.notEqual(acp.harness.reason, cdp.harness.reason);
  const md = renderMemoryContextMarkdown(cdp);
  assert.match(md, /跨 Harness 记忆上下文包/);
  assert.match(md, /memory:harness:t1:me:1/);
  assert.match(md, /写回契约/);
  const evalRes = evaluateCrossHarnessRecall({ ...address, memories, capabilities: caps });
  assert.equal(evalRes.consistent, true);
  assert.equal(evalRes.mismatched.length, 0);
});

test("memory pack respects token budget and records trimming", () => {
  const memories = Array.from({ length: 12 }, (_, i) => ({
    ...address,
    entryId: `me:${i}`,
    addressKey: memoryAddress(address).key,
    kind: "fact",
    title: `标题 ${i}`,
    body: "很长的正文".repeat(60),
    confidence: 0.9 - i * 0.01,
    updatedAt: T0 + i,
    evidenceRefs: ["e"],
  }));
  const pack = buildMemoryContextPack({ ...address, harness: "doubao-cdp", memories, tokenBudget: 300 });
  assert.equal(pack.budget.tokenBudget, 300);
  assert.equal(pack.budget.trimmed, true);
  assert.ok(pack.budget.dropped > 0);
  assert.ok(pack.sections.length < memories.length);
  assert.ok(pack.budget.estimatedTokens <= 300);
});

test("hygiene measures duplicates, stale, uncited, reuse and receipt coverage from stored rows", () => {
  const now = T0 + 100 * 86400_000;
  const entries = [
    { ...address, entryId: "me:a", addressKey: "hmem:t1:finddata:task:task-42", subject: "same", kind: "fact", title: "A", body: "A", evidenceRefs: ["e"], lastVerifiedAt: T0, createdAt: T0, updatedAt: T0, usedCount: 2, successCount: 1, status: "active" },
    { ...address, entryId: "me:b", addressKey: "hmem:t1:finddata:task:task-42", subject: "same", kind: "fact", title: "B", body: "B", evidenceRefs: [], lastVerifiedAt: T0, createdAt: T0, updatedAt: T0, status: "active" },
    { ...address, entryId: "me:c", addressKey: "hmem:t1:finddata:task:task-42", subject: "other", kind: "fact", title: "C", body: "C", evidenceRefs: ["e"], lastVerifiedAt: now, createdAt: now, updatedAt: now, status: "superseded" },
  ];
  const candidates = [
    { candidateId: "mc:1", tenantId: "t1", addressKey: "hmem:t1:finddata:task:task-42", status: "accepted" },
    { candidateId: "mc:2", tenantId: "t1", addressKey: "hmem:t1:finddata:task:task-42", status: "pending" },
  ];
  const receipts = [{ receiptId: "mr:1", candidateId: "mc:1", status: "accepted", tenantId: "t1", addressKey: "hmem:t1:finddata:task:task-42" }];
  const h = evaluateMemoryHygiene({ entries, candidates, receipts, now, staleDays: 30, maxAgeDays: 90 });
  assert.equal(h.schema, "harness-memory-health/1");
  assert.equal(h.active, 2);
  assert.equal(h.superseded, 1);
  assert.equal(h.duplicateGroups, 1);
  assert.equal(h.duplicateEntries, 1);
  assert.equal(h.stale, 2);
  assert.equal(h.uncited, 1);
  assert.equal(h.reuse.entriesUsed, 1);
  assert.equal(h.reuse.usedCount, 2);
  assert.equal(h.reuse.successRate, 0.5);
  assert.equal(h.writeback.candidates, 2);
  assert.equal(h.writeback.receipts, 1);
  assert.equal(h.writeback.candidateReceiptCoverage, 0.5);
  assert.equal(h.writeback.acceptanceRate, 1);
  assert.ok(h.hygieneScore >= 0 && h.hygieneScore <= 1);
  const board = summarizeBoardMemoryHealth(h);
  assert.equal(board.available, true);
  assert.equal(board.candidateReceiptCoverage, 0.5);
  assert.deepEqual(summarizeBoardMemoryHealth(null), { available: false, reason: "memory_health_unavailable" });
});