// Pure tests for runtime memory precipitation: extraction with runtime
// evidence, reuse-first planning, deterministic reuse receipts and audit.
import test from "node:test";
import assert from "node:assert/strict";
import {
  extractRuntimeMemoryProposals,
  planMemoryCandidateProposal,
  buildMemoryUsageEvent,
  buildMemoryPrecipitationAudit,
  MemoryPrecipitationError,
} from "../lib/memory-precipitation.js";
import { normalizeMemoryCandidate } from "../lib/harness-memory-contract.js";

const baseRaw = {
  kind: "decision",
  subject: "memory-reuse",
  title: "Reuse injected memory rather than duplicating",
  body: "Record reuse receipts for injected memories on successful turns.",
  confidence: 0.8,
  evidenceRefs: ["docs/spec.md"],
};

test("extract: adds runtime evidence/source, supports aliases, isolates invalid items", () => {
  const out = extractRuntimeMemoryProposals({
    memoryProposals: [baseRaw, { kind: "nope", subject: "x", title: "x", body: "x", evidenceRefs: ["e"] }],
  }, {
    tenantId: "t1",
    projectId: "p1",
    scope: "task:task-1",
    harness: "doubao-acp",
    role: "engineer",
    agentId: "agent-1",
    changeId: "change-1",
    taskId: "task-1",
    assemblyId: "asm-1",
    turnKey: "turn:abc",
    now: 5000,
  });
  assert.equal(out.schema, "memory-precipitation/1");
  assert.equal(out.proposals.length, 1);
  assert.equal(out.errors.length, 1);
  const p = out.proposals[0];
  assert.equal(p.address.tenantId, "t1");
  assert.equal(p.address.projectId, "p1");
  assert.equal(p.address.scope, "task:task-1");
  assert.equal(p.tenantId, "t1");
  assert.equal(p.projectId, "p1");
  assert.equal(p.scope, "task:task-1");
  assert.equal(p.addressKey, "hmem:t1:p1:task:task-1");
  assert.equal(p.source.harness, "doubao-acp");
  assert.equal(p.source.role, "engineer");
  assert.equal(p.source.agentId, "agent-1");
  assert.equal(p.source.changeId, "change-1");
  assert.equal(p.source.taskId, "task-1");
  assert.deepEqual(p.evidenceRefs, ["docs/spec.md", "runtime-turn:turn:abc", "runtime-assembly:asm-1"]);
  assert.equal(p.status, "pending");

  const { evidenceRefs: _drop, ...baseNoEvidence } = baseRaw;
  const alias = extractRuntimeMemoryProposals({ memoryCandidates: [{ ...baseNoEvidence, evidence_refs: ["a"], tenant_id: "t2" }] }, { turnKey: "turn:x" });
  assert.equal(alias.proposals.length, 1);
  assert.equal(alias.proposals[0].address.tenantId, "t2");
  assert.deepEqual(alias.proposals[0].evidenceRefs, ["a", "runtime-turn:turn:x"]);
});

test("plan: adopt -> merge pending -> reuse exact active -> supersede different content -> rejected frozen", () => {
  const incoming = normalizeMemoryCandidate(baseRaw, { now: 1000 });
  const adopted = planMemoryCandidateProposal({ incoming, entries: [] });
  assert.equal(adopted.recommendation, "adopt");
  assert.equal(adopted.willSupersede, false);

  const pending = normalizeMemoryCandidate(baseRaw, { now: 1000 });
  const merged = planMemoryCandidateProposal({ incoming, entries: [], existingCandidate: pending });
  assert.equal(merged.recommendation, "merge");
  assert.equal(merged.existingCandidateId, pending.candidateId);

  const rejected = { ...pending, status: "rejected" };
  assert.equal(planMemoryCandidateProposal({ incoming, entries: [], existingCandidate: rejected }).recommendation, "rejected");

  const exactEntry = {
    entryId: "me:1",
    tenantId: "default",
    addressKey: incoming.address.key,
    subject: incoming.subject,
    kind: incoming.kind,
    status: "active",
    contentHash: incoming.contentHash,
    usedCount: 2,
  };
  const reused = planMemoryCandidateProposal({ incoming, entries: [exactEntry] });
  assert.equal(reused.recommendation, "reuse");
  assert.equal(reused.reuseEntryId, "me:1");
  assert.equal(reused.matches[0].usedCount, 2);

  const older = { ...exactEntry, entryId: "me:old", contentHash: "different", title: "old body" };
  const supersede = planMemoryCandidateProposal({ incoming, entries: [older] });
  assert.equal(supersede.recommendation, "supersede");
  assert.equal(supersede.willSupersede, true);
  assert.deepEqual(supersede.supersedeEntryIds, ["me:old"]);

  const acceptedReceipt = { status: "accepted", entryId: "me:accepted" };
  const already = planMemoryCandidateProposal({ incoming, entries: [], existingCandidate: { ...pending, status: "accepted" }, existingReceipt: acceptedReceipt });
  assert.equal(already.recommendation, "reuse");
  assert.equal(already.reuseEntryId, "me:accepted");
});

test("plan: another tenant/address active entry never matches", () => {
  const incoming = normalizeMemoryCandidate(baseRaw, { now: 1000 });
  const foreign = {
    entryId: "me:foreign",
    tenantId: "other",
    addressKey: "hmem:other:default:project",
    subject: incoming.subject,
    status: "active",
    contentHash: incoming.contentHash,
  };
  const res = planMemoryCandidateProposal({ incoming, entries: [foreign] });
  assert.equal(res.recommendation, "adopt");
  assert.equal(res.matches.length, 0);
});

test("usage receipt: deterministic per (entryId, turnKey), requires entryId", () => {
  const a = buildMemoryUsageEvent({ entryId: "me:1", turnKey: "turn:1", harness: "doubao-acp", now: 1000 });
  const b = buildMemoryUsageEvent({ entryId: "me:1", turnKey: "turn:1", harness: "codex", now: 2000 });
  assert.equal(a.schema, "memory-reuse-receipt/1");
  assert.equal(a.eventId, b.eventId);
  assert.match(a.eventId, /^mue:[a-f0-9]{24}$/);
  assert.equal(a.evidenceRef, "runtime-turn:turn:1");
  assert.equal(a.createdAt, 1000);
  const c = buildMemoryUsageEvent({ entryId: "me:1", turnKey: "turn:2" });
  assert.notEqual(a.eventId, c.eventId);
  assert.throws(() => buildMemoryUsageEvent({ turnKey: "turn:1" }), (err) => err instanceof MemoryPrecipitationError && err.code === "MEMORY_USAGE_ENTRY_MISSING");
  assert.throws(() => planMemoryCandidateProposal({ incoming: {} }), (err) => err.code === "MEMORY_PROPOSAL_INVALID");
});

test("audit: pending/accepted/rejected, recommendation/kind distribution, receipt + reuse ratios", () => {
  const audit = buildMemoryPrecipitationAudit({
    candidates: [
      { candidateId: "mc:1", status: "pending", recommendation: "adopt", kind: "decision", evidenceRefs: ["runtime-turn:t1"], createdAt: 10 },
      { candidateId: "mc:2", status: "accepted", recommendation: "merge", kind: "decision", evidenceRefs: ["runtime-turn:t1", "runtime-turn:t2"], createdAt: 20 },
      { candidateId: "mc:3", status: "rejected", recommendation: "rejected", kind: "risk", evidenceRefs: [], createdAt: 30 },
    ],
    entries: [
      { entryId: "me:1", status: "active", usedCount: 3 },
      { entryId: "me:2", status: "active", usedCount: 0 },
      { entryId: "me:3", status: "superseded", usedCount: 1 },
    ],
    usageEvents: [
      { eventId: "mue:1", entryId: "me:1", createdAt: 100 },
      { eventId: "mue:2", entryId: "me:1", createdAt: 200 },
    ],
  });
  assert.equal(audit.schema, "memory-precipitation-audit/1");
  assert.equal(audit.total, 3);
  assert.equal(audit.pending, 1);
  assert.equal(audit.accepted, 1);
  assert.equal(audit.rejected, 1);
  assert.equal(audit.byRecommendation.adopt, 1);
  assert.equal(audit.byRecommendation.merge, 1);
  assert.equal(audit.byRecommendation.rejected, 1);
  assert.equal(audit.byKind.risk, 1);
  assert.equal(audit.evidenceCoverage, 0.667);
  assert.equal(audit.acceptanceRate, 0.5);
  assert.equal(audit.entries.active, 2);
  assert.equal(audit.entries.reused, 1);
  assert.equal(audit.entries.reuseRate, 0.5);
  assert.equal(audit.entries.usedCount, 4);
  assert.equal(audit.usageReceipts.total, 2);
  assert.equal(audit.usageReceipts.entries, 1);
  assert.equal(audit.usageReceipts.lastAt, 200);
  assert.equal(audit.recent[0].candidateId, "mc:3");
});