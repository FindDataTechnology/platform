// Bitemporal memory recall: valid time ("when it was true") vs recorded time
// ("when it was written down") — story us-ym-temporal-truth A1/A2.
import test from "node:test";
import assert from "node:assert/strict";
import {
  MemoryBitemporalError,
  parseMemoryAsOf,
  isMemoryValidAt,
  memoryValidityOf,
  annotateMemoryTemporal,
  filterMemoriesValidAt,
} from "../lib/memory-bitemporal.js";
import {
  memoryAddress,
  normalizeMemoryEntry,
  buildMemoryContextPack,
  renderMemoryContextMarkdown,
} from "../lib/harness-memory-contract.js";

const T1 = Date.UTC(2026, 6, 1, 8, 0, 0);
const T2 = Date.UTC(2026, 6, 15, 8, 0, 0);
const T3 = Date.UTC(2026, 6, 20, 8, 0, 0);
const addr = { tenantId: "t1", projectId: "p1", scope: "task:bitemporal" };
const address = memoryAddress(addr);

const oldEntry = {
  ...addr,
  entryId: "me:old",
  addressKey: address.key,
  kind: "decision",
  subject: "deploy-window",
  title: "发布窗口定在周三",
  body: "当时与运营约定周三发布。",
  confidence: 0.8,
  status: "superseded",
  supersedes: [],
  createdAt: T1,
  recordedAt: T1,
  updatedAt: T2,
  lastVerifiedAt: T1,
  validFrom: T1,
  validTo: T2,
  supersededAt: T2,
  evidenceRefs: ["e1"],
};

const newEntry = {
  ...addr,
  entryId: "me:new",
  addressKey: address.key,
  kind: "decision",
  subject: "deploy-window",
  title: "发布窗口改为周四",
  body: "运营调整，周四发布。",
  confidence: 0.9,
  status: "active",
  supersedes: ["me:old"],
  createdAt: T2,
  recordedAt: T2,
  updatedAt: T2,
  lastVerifiedAt: T2,
  validFrom: T2,
  validTo: null,
  supersededAt: null,
  evidenceRefs: ["e2"],
};

test("parseMemoryAsOf accepts ms/ISO/numeric strings and fails closed on garbage", () => {
  assert.equal(parseMemoryAsOf(null), null);
  assert.equal(parseMemoryAsOf(undefined), null);
  assert.equal(parseMemoryAsOf(""), null);
  assert.equal(parseMemoryAsOf(T1), T1);
  assert.equal(parseMemoryAsOf(String(T1)), T1);
  assert.equal(parseMemoryAsOf(new Date(T1).toISOString()), T1);
  for (const bad of ["not-a-time", 0, -5, NaN, {}]) {
    assert.throws(
      () => parseMemoryAsOf(bad),
      (e) => e instanceof MemoryBitemporalError && e.code === "MEMORY_AS_OF_INVALID",
      `should reject ${String(bad)}`,
    );
  }
});

test("valid time is separate from recorded time: recordedAt gates as-of recall", () => {
  // Old fact was valid [T1, T2); new fact was recorded and became valid at T2.
  assert.equal(isMemoryValidAt(oldEntry, T1), true);
  assert.equal(isMemoryValidAt(oldEntry, T2), false, "validTo is exclusive");
  assert.equal(isMemoryValidAt(newEntry, T1 + 1), false, "not recorded yet at T1");
  assert.equal(isMemoryValidAt(newEntry, T2), true);
  assert.equal(isMemoryValidAt(newEntry, T3), true);

  // A fact that only became known (recorded) later is still invisible to
  // queries before its recorded time even if its back-dated valid time starts early.
  const backdated = { ...newEntry, entryId: "me:backdated", createdAt: T3, recordedAt: T3, validFrom: T1 };
  assert.equal(isMemoryValidAt(backdated, T2), false);
  assert.equal(isMemoryValidAt(backdated, T3), true);
});

test("A1: as-of recall returns the version valid at T1 and marks it 已失效 (superseded)", () => {
  const pack = buildMemoryContextPack({ ...addr, harness: "doubao-acp", memories: [oldEntry, newEntry], asOf: T1 });

  assert.equal(pack.asOf, T1);
  assert.deepEqual(pack.citations.map((c) => c.entryId), ["me:old"]);
  const cite = pack.citations[0];
  assert.equal(cite.status, "superseded");
  assert.equal(cite.validity, "superseded");
  assert.equal(cite.stale, true);
  assert.equal(cite.superseded, true);
  assert.equal(cite.supersededBy, "me:new");
  assert.equal(cite.supersededAt, T2);
  assert.equal(cite.recordedAt, T1);
  assert.equal(cite.validFrom, T1);
  assert.equal(cite.validTo, T2);

  const section = pack.sections[0];
  assert.equal(section.status, "superseded");
  assert.equal(section.stale, true);
  assert.match(section.staleNote, /已失效/);
  assert.match(section.staleNote, /me:new/);

  const md = renderMemoryContextMarkdown(pack);
  assert.match(md, /发布窗口定在周三/);
  assert.match(md, /已失效/);
  assert.match(md, /as-of/);
  assert.doesNotMatch(md, /发布窗口改为周四/, "at T1 the corrected version did not exist yet");
});

test("A1: recall at T3 without as-of returns only the post-T2 corrected version", () => {
  const pack = buildMemoryContextPack({ ...addr, harness: "doubao-cdp", memories: [oldEntry, newEntry] });
  assert.equal(pack.asOf, null);
  assert.deepEqual(pack.citations.map((c) => c.entryId), ["me:new"]);
  assert.equal(pack.citations[0].validity, "active");
  assert.equal(pack.citations[0].stale, false);
  assert.equal(pack.sections[0].staleNote, "");
  const md = renderMemoryContextMarkdown(pack);
  assert.match(md, /发布窗口改为周四/);
  assert.doesNotMatch(md, /已失效/);
  assert.doesNotMatch(md, /发布窗口定在周三/);

  const atT3 = buildMemoryContextPack({ ...addr, harness: "doubao-cdp", memories: [oldEntry, newEntry], asOf: T3 });
  assert.deepEqual(atT3.citations.map((c) => c.entryId), ["me:new"]);

  // Exactly at the supersede boundary T2 the old version is already invalid,
  // and only the new one is returned.
  const atT2 = buildMemoryContextPack({ ...addr, memories: [oldEntry, newEntry], asOf: T2 });
  assert.deepEqual(atT2.citations.map((c) => c.entryId), ["me:new"]);
});

test("A2: history queries without as-of never mix superseded facts into current recall", () => {
  // Both rows are handed to the builder (as the store does for history); the
  // default recall must drop the superseded one and keep only active.
  const pack = buildMemoryContextPack({ ...addr, harness: "doubao-acp", memories: [oldEntry, newEntry] });
  assert.deepEqual(pack.citations.map((c) => c.entryId), ["me:new"]);
  assert.equal(pack.sections.length, 1);
  assert.ok(pack.citations.every((c) => !c.stale && c.validity === "active"));

  const filtered = filterMemoriesValidAt([oldEntry, newEntry], T1);
  assert.deepEqual(filtered.map((e) => e.entryId), ["me:old"]);
  assert.equal(filtered[0].stale, true);
});

test("legacy superseded rows without explicit superseded_at fall back to updatedAt", () => {
  const legacy = { ...oldEntry };
  delete legacy.validTo;
  delete legacy.supersededAt;
  const temporal = memoryValidityOf(legacy, [legacy, newEntry]);
  assert.equal(temporal.validTo, T2);
  assert.equal(temporal.supersededAt, T2);
  assert.equal(temporal.supersededBy, "me:new");
  assert.equal(isMemoryValidAt(legacy, T1), true);
  assert.equal(isMemoryValidAt(legacy, T2), false);

  const annotated = annotateMemoryTemporal(legacy, { asOf: T1, allEntries: [legacy, newEntry] });
  assert.equal(annotated.asOf, T1);
  assert.equal(annotated.stale, true);
});

test("normalizeMemoryEntry carries recordedAt and valid-time fields (validFrom can differ from createdAt)", () => {
  const normalized = normalizeMemoryEntry({
    ...addr,
    kind: "fact",
    subject: "policy-window",
    title: "政策窗口",
    body: "回溯登记的政策事实。",
    evidenceRefs: ["e9"],
    createdAt: T3,
    validFrom: T1,
    validTo: T2,
    supersededAt: T2,
    status: "superseded",
  }, { now: T3 });
  assert.equal(normalized.recordedAt, T3);
  assert.equal(normalized.createdAt, T3);
  assert.equal(normalized.validFrom, T1);
  assert.equal(normalized.validTo, T2);
  assert.equal(normalized.supersededAt, T2);

  const defaults = normalizeMemoryEntry({
    ...addr,
    kind: "fact",
    title: "默认有效起点",
    body: "未显式给 validFrom 时等于记录时间。",
    evidenceRefs: ["e10"],
    createdAt: T2,
  }, { now: T2 });
  assert.equal(defaults.recordedAt, T2);
  assert.equal(defaults.validFrom, T2);
  assert.equal(defaults.validTo, null);
  assert.equal(defaults.supersededAt, null);
});