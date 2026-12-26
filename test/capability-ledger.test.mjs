// Pure tests for the reusable capability ledger (capability-ledger/1).
import test from "node:test";
import assert from "node:assert/strict";
import {
  CapabilityLedgerError,
  normalizeCapability,
  normalizeReuseEvent,
  rankReuseCandidates,
  buildCapabilityAudit,
  CAPABILITY_LEDGER_SCHEMA,
} from "../lib/capability-ledger.js";

const ready = {
  id: "cap.memory-context-pack",
  kind: "service",
  name: "跨 harness 记忆上下文包",
  status: "ready",
  contract: "buildMemoryContextPack() 同地址同选择、按预算裁剪",
  owner: "facet",
  version: "1.0.0",
  tags: ["harness", "memory", "reuse"],
  sourceRefs: ["lib/harness-memory-contract.js"],
  tests: ["test/harness-memory-contract.test.mjs"],
};

test("ready capability requires contract, tests and source_refs", () => {
  const ok = normalizeCapability(ready);
  assert.equal(ok.schema, CAPABILITY_LEDGER_SCHEMA);
  assert.equal(ok.status, "ready");
  assert.equal(ok.reuseCount, undefined);
  for (const [field, code] of [["contract", "CAPABILITY_CONTRACT_MISSING"], ["tests", "CAPABILITY_TESTS_MISSING"], ["sourceRefs", "CAPABILITY_SOURCE_MISSING"]]) {
    const bad = { ...ready };
    if (field === "contract") bad.contract = "";
    if (field === "tests") bad.tests = [];
    if (field === "sourceRefs") bad.sourceRefs = [];
    assert.throws(() => normalizeCapability(bad), (err) => err instanceof CapabilityLedgerError && err.code === code);
  }
  assert.equal(normalizeCapability({ id: "cap.draft-one", kind: "script", name: "x" }).status, "draft");
  assert.throws(() => normalizeCapability({ id: "bad id", kind: "script" }), /不合法/);
  assert.throws(() => normalizeCapability({ id: "cap.k", kind: "unknown" }), /kind/);
});

test("reuse event requires changeId and evidenceRef, id is deterministic", () => {
  const ev = normalizeReuseEvent({ capabilityId: "cap.memory-context-pack", changeId: "chg-1", outcome: "reused", evidenceRef: "test/run.log" }, { now: 1000 });
  assert.equal(ev.outcome, "reused");
  assert.equal(ev.eventId, "reuse:cap.memory-context-pack:chg-1:reused:test/run.log");
  assert.equal(ev.createdAt, 1000);
  assert.throws(() => normalizeReuseEvent({ capabilityId: "cap.memory-context-pack", outcome: "reused", evidenceRef: "x" }), /changeId/);
  assert.throws(() => normalizeReuseEvent({ capabilityId: "cap.memory-context-pack", changeId: "chg-1", outcome: "reused" }), /evidenceRef/);
  assert.throws(() => normalizeReuseEvent({ capabilityId: "cap.memory-context-pack", changeId: "chg-1", outcome: "bogus", evidenceRef: "x" }), /outcome/);
});

test("reuse-first ranking prioritizes matches and reuse count, ignores non-ready", () => {
  const caps = [
    { ...normalizeCapability(ready), reuseCount: 2 },
    { ...normalizeCapability({ ...ready, id: "cap.other", name: "Other", contract: "unrelated" }), reuseCount: 9 },
    normalizeCapability({ ...ready, id: "cap.draft", status: "draft", contract: "", tests: [], sourceRefs: [], name: "记忆草稿" }),
  ];
  const ranked = rankReuseCandidates(caps, "跨 harness 记忆上下文包");
  assert.equal(ranked[0].id, "cap.memory-context-pack");
  assert.ok(!ranked.some((r) => r.id === "cap.draft"));
  const emptyQuery = rankReuseCandidates(caps, "", { limit: 2 });
  assert.equal(emptyQuery.length, 2);
  assert.ok(emptyQuery[0].reuseCount >= emptyQuery[1].reuseCount);
});

test("capability audit reports ready/draft counts, reuse rate and per-cap counts", () => {
  const caps = [normalizeCapability(ready), normalizeCapability({ id: "cap.draft", kind: "script", name: "draft" })];
  const audit = buildCapabilityAudit(caps, [
    { capabilityId: "cap.memory-context-pack", outcome: "reused" },
    { capabilityId: "cap.memory-context-pack", outcome: "reused" },
    { capabilityId: "cap.memory-context-pack", outcome: "blocked" },
  ]);
  assert.equal(audit.total, 2);
  assert.equal(audit.ready, 1);
  assert.equal(audit.draft, 1);
  assert.equal(audit.reuseEvents, 3);
  assert.equal(audit.reusedCapabilities, 1);
  assert.equal(audit.reuseRate, 1);
  assert.equal(audit.capabilities.find((c) => c.id === "cap.memory-context-pack").reuseCount, 2);
});