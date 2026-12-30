import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { HUMAN_BRIEF_ERROR_CODES as C, HUMAN_BRIEF_RECORD_SCHEMA } from "../lib/human-brief.js";
import {
  applyHumanBriefActionRecord,
  createHumanBrief,
  humanBriefStoreDir,
  humanBriefStorePath,
  listHumanBriefRecords,
  markHumanBriefRecordState,
  readHumanBriefRecord,
  searchHumanBriefRecords,
} from "../lib/human-brief-store.js";

const NOW = Date.parse("2026-12-27T08:00:00.000Z");

function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "human-brief-store-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function baseBrief(overrides = {}) {
  return {
    schema: "human-brief/1",
    briefId: "brief-001",
    dedupeKey: "contract-102-expiry",
    kind: "decision",
    title: "合同 #C-102 下月到期，建议续签但账期要改",
    summary: ["原合同 2027-01-31 到期，客户已口头同意续签。"],
    whyMe: "续签条款变更需要你拍板，金额超过 50 万。",
    source: { type: "topic", id: "topic-contract-102" },
    evidence: [{ kind: "excerpt", ref: "doc-889#L12" }],
    asks: {
      what: "decide",
      options: [
        { id: "renew", label: "按 45 天账期续签" },
        { id: "reject", label: "不续签" },
      ],
    },
    priority: "high",
    urgencyReason: "合同到期前 5 天必须给出答复",
    estSeconds: 120,
    recipient: { owner: "boss@example.com", watchers: [] },
    producedBy: { agent: "contract-scout" },
    producedAt: "2026-12-27T07:00:00.000Z",
    ...overrides,
  };
}

test("humanBriefStoreDir/path use explicit dir and reject path-like ids", (t) => {
  const dir = tmpDir(t);
  const prev = process.env.FACET_HUMAN_BRIEFS_DIR;
  process.env.FACET_HUMAN_BRIEFS_DIR = dir;
  t.after(() => {
    if (prev === undefined) delete process.env.FACET_HUMAN_BRIEFS_DIR;
    else process.env.FACET_HUMAN_BRIEFS_DIR = prev;
  });
  assert.equal(humanBriefStoreDir(), path.resolve(dir));
  assert.equal(humanBriefStorePath("brief-001"), path.join(path.resolve(dir), "brief-001.json"));
  assert.throws(
    () => humanBriefStorePath("../escape"),
    (err) => err.code === C.BRIEF_FIELD_MISSING || err.code === C.BRIEF_ID_INVALID,
  );
  assert.throws(() => humanBriefStorePath(""), (err) => err.code === C.BRIEF_FIELD_MISSING || err.code === C.BRIEF_ID_INVALID);
});

test("createHumanBrief persists a validated record and rejects duplicate open dedupeKey", (t) => {
  const dir = tmpDir(t);
  const record = createHumanBrief(baseBrief(), { dir, now: NOW, actor: "tester" });
  assert.equal(record.schema, HUMAN_BRIEF_RECORD_SCHEMA);
  assert.equal(record.brief.briefId, "brief-001");
  assert.equal(record.brief.state, "delivered");
  assert.equal(record.history.length, 1);
  assert.deepEqual(record.history[0], {
    at: new Date(NOW).toISOString(),
    by: "tester",
    action: "delivered",
  });
  assert.deepEqual(readHumanBriefRecord("brief-001", { dir }), record);

  assert.throws(
    () => createHumanBrief(baseBrief({ briefId: "brief-002" }), { dir, now: NOW + 1 }),
    (err) => err.code === C.DUPLICATE_BRIEF && err.details?.existingBriefId === "brief-001",
  );
  assert.throws(
    () => createHumanBrief(baseBrief({ briefId: "brief-001" }), { dir, now: NOW + 1 }),
    (err) => err.code === C.DUPLICATE_BRIEF && err.details?.existingBriefId === "brief-001",
  );
});

test("supersedes bumps version, records thread and marks the previous brief superseded", (t) => {
  const dir = tmpDir(t);
  createHumanBrief(baseBrief(), { dir, now: NOW });
  const next = createHumanBrief(
    baseBrief({ briefId: "brief-002", supersedes: "brief-001", version: 1 }),
    { dir, now: NOW + 5000, actor: "reviewer" },
  );
  assert.equal(next.brief.version, 2);
  assert.deepEqual(next.brief.thread, { rootId: "brief-001", prevId: "brief-001" });

  const previous = readHumanBriefRecord("brief-001", { dir });
  assert.equal(previous.brief.state, "superseded");
  assert.equal(previous.history.at(-1).action, "state:superseded");
  assert.match(previous.history.at(-1).note, /brief-002/);

  assert.throws(
    () =>
      createHumanBrief(
        baseBrief({ briefId: "brief-003", supersedes: "missing-brief" }),
        { dir, now: NOW + 6000 },
      ),
    (err) => err.code === C.BRIEF_SUPERSEDE_TARGET_MISSING || err.code === "BRIEF_SUPERSEDE_TARGET_MISSING",
  );
  assert.throws(
    () =>
      createHumanBrief(
        baseBrief({ briefId: "brief-003", dedupeKey: "different-key", supersedes: "brief-002" }),
        { dir, now: NOW + 7000 },
      ),
    (err) => err.code === C.BRIEF_FIELD_MISSING,
  );
});

test("read/list handle missing, corrupt, foreign and sorted records", (t) => {
  const dir = tmpDir(t);
  assert.equal(readHumanBriefRecord("missing", { dir }), null);
  assert.deepEqual(listHumanBriefRecords({ dir: path.join(dir, "absent") }), []);

  fs.writeFileSync(path.join(dir, "bad.json"), "{not json", "utf8");
  assert.throws(() => readHumanBriefRecord("bad", { dir }), (err) => err.code === C.BRIEF_RECORD_CORRUPT);

  fs.writeFileSync(path.join(dir, "foreign.json"), JSON.stringify({ schema: "other/1" }), "utf8");
  assert.throws(() => readHumanBriefRecord("foreign", { dir }), (err) => err.code === C.BRIEF_RECORD_CORRUPT);

  fs.writeFileSync(path.join(dir, "not-a-brief.json"), "{}", "utf8");
  fs.writeFileSync(path.join(dir, "ignore.txt"), "ignored", "utf8");
  createHumanBrief(baseBrief({ briefId: "older", dedupeKey: "older-key", producedAt: "2026-12-26T07:00:00.000Z" }), { dir, now: NOW - 1000 });
  createHumanBrief(baseBrief({ briefId: "newer", dedupeKey: "newer-key", producedAt: "2026-12-27T07:30:00.000Z" }), { dir, now: NOW });

  const records = listHumanBriefRecords({ dir });
  assert.deepEqual(records.map((r) => r.brief.briefId), ["newer", "older"]);
});

test("action records enforce transitions and persist history", (t) => {
  const dir = tmpDir(t);
  createHumanBrief(baseBrief(), { dir, now: NOW });
  const seen = applyHumanBriefActionRecord("brief-001", { action: "seen" }, { dir, now: NOW + 1000, actor: "u1" });
  assert.equal(seen.brief.state, "seen");
  assert.equal(seen.history.at(-1).action, "seen");

  const read = applyHumanBriefActionRecord("brief-001", { action: "read" }, { dir, now: NOW + 2000, actor: "u1" });
  assert.equal(read.brief.state, "read");

  const decided = applyHumanBriefActionRecord(
    "brief-001",
    { action: "decide", option: "renew", note: "按新账期续签" },
    { dir, now: NOW + 3000, actor: "boss" },
  );
  assert.equal(decided.brief.state, "decided");
  assert.equal(decided.brief.resolution.option, "renew");
  assert.equal(decided.history.at(-1).action, "decide");

  assert.throws(
    () => applyHumanBriefActionRecord("missing", { action: "seen" }, { dir }),
    (err) => err.code === C.BRIEF_NOT_FOUND,
  );
  assert.throws(
    () => applyHumanBriefActionRecord("brief-001", { action: "dismiss" }, { dir, now: NOW + 4000 }),
    (err) => err.code === C.BAD_STATE_TRANSITION,
  );
});

test("markHumanBriefRecordState and search preserve filters and skip corrupt files", (t) => {
  const dir = tmpDir(t);
  createHumanBrief(baseBrief({ briefId: "brief-open", dedupeKey: "open-key" }), { dir, now: NOW });
  createHumanBrief(
    baseBrief({ briefId: "brief-report", dedupeKey: "report-key", kind: "report", asks: { what: "none" }, priority: "normal", urgencyReason: undefined }),
    { dir, now: NOW + 1000 },
  );
  const marked = markHumanBriefRecordState("brief-open", "expired", { dir, now: NOW + 2000, by: "timer", note: "ttl" });
  assert.equal(marked.brief.state, "expired");
  assert.equal(marked.history.at(-1).action, "state:expired");
  assert.equal(marked.history.at(-1).note, "ttl");

  fs.writeFileSync(path.join(dir, "corrupt.json"), "{", "utf8");
  const openOnly = searchHumanBriefRecords("", { dir, includeClosed: false });
  assert.deepEqual(openOnly.map((r) => r.brief.briefId), ["brief-report"]);
  const byKind = searchHumanBriefRecords("合同", { dir, kind: "decision" });
  assert.deepEqual(byKind.map((r) => r.brief.briefId), ["brief-open"]);
});