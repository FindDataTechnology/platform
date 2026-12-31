// Pure core tests for collab-memory/1 (no PG, no network).
import test from "node:test";
import assert from "node:assert/strict";
import {
  COLLAB_MEMORY_DIGEST_SCHEMA,
  COLLAB_MEMORY_RETRIEVAL_SCHEMA,
  CollabMemoryError,
  buildNarrativeQuery,
  buildRetrievalDescriptor,
  buildWritePayload,
  entryToCitation,
  extractExternalRef,
  memoryRefFor,
  knowledgeRefFor,
  normalizeDigest,
  normalizeTargets,
  rankEntries,
  scoreEntry,
} from "../lib/collab-memory.js";

const NOW = Date.UTC(2026, 11, 26, 9, 0, 0);

function digest(overrides = {}) {
  return {
    digestId: "dig-1",
    narrativeId: "narr:1",
    title: "每日推进摘要",
    text: "# 每日推进摘要\n\n- 完成了 O6 核心\n- 下一步：端到端验证",
    kind: "digest",
    eventIds: ["ev-2", "ev-1"],
    standardVersions: ["std.arch@3", "std.review@1"],
    asOf: NOW,
    ...overrides,
  };
}

test("normalizeDigest: deterministic metadata, stable refs and payloads", () => {
  const a = normalizeDigest(digest(), { tenantId: "tenant-a", now: NOW });
  const b = normalizeDigest(digest({ eventIds: ["ev-1", "ev-2"], standardVersions: ["std.review@1", "std.arch@3"] }), { tenantId: "tenant-a", now: NOW });
  assert.equal(a.schema, COLLAB_MEMORY_DIGEST_SCHEMA);
  assert.equal(a.tenantId, "tenant-a");
  assert.equal(a.narrativeId, "narr:1");
  assert.equal(a.contentHash, b.contentHash, "contentHash must not depend on array order");
  assert.deepEqual(a.eventIds, ["ev-1", "ev-2"]);
  assert.deepEqual(a.standardVersions, ["std.arch@3", "std.review@1"]);
  assert.equal(a.metadata.digestId, "dig-1");
  assert.equal(a.metadata.narrativeId, "narr:1");
  assert.equal(a.metadata.tenant, "tenant-a");
  assert.equal(a.metadata.as_of, new Date(NOW).toISOString());
  assert.equal(a.metadata.as_of, a.asOfIso);
  assert.equal(a.metadata.source, "work_narrative_digest");
  assert.deepEqual(a.metadata.eventIds, ["ev-1", "ev-2"]);
  assert.deepEqual(a.metadata.standardVersions, ["std.arch@3", "std.review@1"]);
  assert.equal(memoryRefFor("tenant-a", "dig-1"), "memory:collab:tenant-a:dig-1");
  assert.equal(knowledgeRefFor("tenant-a", "dig-1"), "knowledge:collab:tenant-a:dig-1");
  assert.equal(a.digestId, "dig-1");

  const mem = buildWritePayload({ entry: a, target: "memory", supersedes: ["dig-0"] });
  assert.equal(mem.type, "note");
  assert.equal(mem.title, a.title);
  assert.equal(mem.body, a.body);
  assert.ok(mem.tags.includes("collab-digest"));
  assert.equal(mem.metadata.digestId, "dig-1");
  assert.equal(mem.metadata.narrativeId, "narr:1");
  assert.equal(mem.metadata.tenant, "tenant-a");
  assert.equal(mem.metadata.as_of, a.asOfIso);
  assert.equal(mem.metadata.localRef, "memory:collab:tenant-a:dig-1");
  assert.deepEqual(mem.metadata.supersedes, ["dig-0"]);

  const doc = buildWritePayload({ entry: a, target: "knowledge" });
  assert.equal(doc.title, a.title);
  assert.equal(doc.metadata.target, "knowledge");
  assert.equal(doc.metadata.localRef, "knowledge:collab:tenant-a:dig-1");
});

test("normalizeDigest: profile digest narrative fallback, invalid inputs, tenant mismatch", () => {
  const profile = normalizeDigest(
    { digestId: "pd:tenant-a:ops:1:2026-12-26", profileId: "ops", profileVersion: "2", period: "daily", text: "# Work digest · ops@v2", tenantId: "tenant-a" },
    { tenantId: "tenant-a", now: NOW },
  );
  assert.equal(profile.narrativeId, "profile:tenant-a:ops");
  assert.equal(profile.metadata.profileId, "ops");
  assert.equal(profile.metadata.profileVersion, "2");
  assert.equal(profile.metadata.as_of, new Date(NOW).toISOString());

  const fallback = normalizeDigest({ digestId: "x", text: "body" }, { tenantId: "tenant-a", now: NOW });
  assert.equal(fallback.narrativeId, "digest:x");
  assert.throws(() => normalizeDigest({ digestId: "x", narrativeId: "n", text: "body", tenantId: "tenant-b" }, { tenantId: "tenant-a" }), (err) => err.code === "COLLAB_MEMORY_INVALID");
  assert.throws(() => normalizeDigest(null), (err) => err instanceof CollabMemoryError && err.code === "COLLAB_MEMORY_INVALID");
  assert.throws(() => normalizeDigest({ digestId: "x", narrativeId: "n", text: " " }), (err) => err.code === "COLLAB_MEMORY_INVALID");
});

test("rankEntries: relevance + same-narrative boost + superseded penalty; citations preserve provenance", () => {
  const entries = [
    {
      entryId: "entry:t1:memory:d1",
      tenantId: "t1",
      target: "memory",
      ref: "memory:collab:t1:d1",
      externalRef: "page:1",
      digestId: "d1",
      narrativeId: "narr:1",
      title: "每日推进摘要",
      body: "O6 长期记忆写回完成",
      metadata: { eventIds: ["ev-1"], standardVersions: ["std.arch@3"], asOf: new Date(NOW).toISOString() },
      asOf: NOW,
      status: "active",
      source: "x",
    },
    {
      entryId: "entry:t1:knowledge:d0",
      tenantId: "t1",
      target: "knowledge",
      ref: "knowledge:collab:t1:d0",
      externalRef: "knowledge:collab:t1:d0",
      digestId: "d0",
      narrativeId: "narr:0",
      title: "旧版摘要",
      body: "O6 长期记忆写回旧版本",
      metadata: { eventIds: ["ev-0"], standardVersions: ["std.arch@2"] },
      asOf: NOW - 1000,
      status: "superseded",
    },
    {
      entryId: "entry:t1:knowledge:d2",
      tenantId: "t1",
      target: "knowledge",
      ref: "knowledge:collab:t1:d2",
      externalRef: "knowledge:collab:t1:d2",
      digestId: "d2",
      narrativeId: "narr:1",
      title: "另一份摘要",
      body: "无关内容",
      metadata: {},
      asOf: NOW - 2000,
      status: "active",
    },
  ];
  const ranked = rankEntries(entries, { query: "长期记忆 writeback", narrativeId: "narr:1", limit: 5 });
  assert.equal(ranked[0].digestId, "d1");
  assert.ok(ranked.some((e) => e.digestId === "d2"), "same narrative should be included even with low text match");
  assert.ok(
    scoreEntry(entries[0], { query: "长期记忆", narrativeId: "narr:1" }) > scoreEntry(entries[1], { query: "长期记忆", narrativeId: "narr:0" }),
    "superseded entry should carry a penalty",
  );

  const cit = entryToCitation(entries[0]);
  assert.equal(cit.kind, "memory");
  assert.equal(cit.ref, "memory:collab:t1:d1");
  assert.equal(cit.digestId, "d1");
  assert.equal(cit.narrativeId, "narr:1");
  assert.equal(cit.tenantId, "t1");
  assert.equal(cit.source, "fd-memory");
  assert.equal(cit.externalRef, "page:1");
  assert.equal(cit.asOf, new Date(NOW).toISOString());
  assert.deepEqual(cit.standardVersions, ["std.arch@3"]);
  assert.ok(cit.sourceRefs.includes("ev:ev-1"));
  assert.ok(cit.sourceRefs.includes("memory:collab:t1:d1"));
});

test("retrieval descriptor: explicit ok / degraded / unavailable with no fabricated memory", () => {
  const ok = buildRetrievalDescriptor({
    tenantId: "t1",
    narrativeId: "narr:1",
    query: "q",
    sources: { memory: { status: "ok" }, knowledge: { status: "ok" } },
    citations: [{ kind: "memory", ref: "memory:collab:t1:d1" }],
  });
  assert.equal(ok.schema, COLLAB_MEMORY_RETRIEVAL_SCHEMA);
  assert.equal(ok.status, "ok");
  assert.equal(ok.degraded, false);
  assert.equal(ok.available, true);
  assert.deepEqual(ok.refs, { memory: ["memory:collab:t1:d1"], knowledge: [] });

  const degraded = buildRetrievalDescriptor({
    tenantId: "t1",
    narrativeId: "narr:1",
    query: "q",
    sources: { memory: { status: "unavailable", reason: "role_token_missing" }, knowledge: { status: "ok" } },
    citations: [{ kind: "knowledge", ref: "knowledge:collab:t1:d1" }],
  });
  assert.equal(degraded.status, "degraded");
  assert.equal(degraded.degraded, true);
  assert.equal(degraded.available, true);
  assert.match(degraded.reason, /role_token_missing/);

  const unavailable = buildRetrievalDescriptor({
    tenantId: "t1",
    narrativeId: "narr:1",
    query: "q",
    sources: { memory: { status: "unavailable", reason: "memory-unreachable" }, knowledge: { status: "unavailable", reason: "not_requested" } },
    citations: [],
  });
  assert.equal(unavailable.status, "unavailable");
  assert.equal(unavailable.available, false);
  assert.equal(unavailable.degraded, true);
  assert.match(unavailable.reason, /memory-unreachable/);

  const localOnly = buildRetrievalDescriptor({
    tenantId: "t1",
    narrativeId: "narr:1",
    query: "q",
    sources: { memory: { status: "unavailable", reason: "memory-unreachable" }, knowledge: { status: "unavailable", reason: "memory-unreachable" } },
    citations: [{ kind: "memory", ref: "memory:collab:t1:d1" }],
  });
  assert.equal(localOnly.status, "degraded", "local indexed citations remain available but status is explicitly degraded");
  assert.equal(localOnly.available, true);
});

test("helpers: normalizeTargets, extractExternalRef, buildNarrativeQuery", () => {
  assert.deepEqual(normalizeTargets(null), ["memory", "knowledge"]);
  assert.deepEqual(normalizeTargets("knowledge,memory"), ["memory", "knowledge"]);
  assert.throws(() => normalizeTargets("bad"), (err) => err.code === "COLLAB_MEMORY_INVALID");
  assert.equal(extractExternalRef({ externalRef: "p1" }), "p1");
  assert.equal(extractExternalRef({ page: { id: "page-9" } }), "page-9");
  assert.equal(extractExternalRef({}), null);
  assert.match(buildNarrativeQuery({ title: "T", objective: "O", summary: "S" }), /T/);
  assert.equal(buildNarrativeQuery({}), "");
});