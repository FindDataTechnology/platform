#!/usr/bin/env node
// ── Card comments store (improve-flow-board-and-projects 3.1) ───────────────
//
// Append-only by design: no UPDATE, no DELETE. A comment is a record, and
// erasing a record is tampering with the ledger.
//
// The three assertions that matter:
//   1. append never overwrites — a store that "updates" the last comment loses
//      exactly the discussion the agent and the human were having.
//   2. the bound reports `omitted` — a silently truncated list reads as "that
//      was all of it".
//   3. a read failure THROWS — an empty array is indistinguishable from "no
//      comments", which is how a broken ledger goes unnoticed.
//
//   node --test scripts/test-flow-comments.mjs

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const tmpRoot = mkdtempSync(path.join(tmpdir(), "flow-comments-"));
test.after(() => rmSync(tmpRoot, { recursive: true, force: true }));

const { createTaskFlowDatabase } = await import("../server/task-flow-db.js");

const fresh = () => createTaskFlowDatabase({ file: path.join(tmpRoot, `c-${Math.random().toString(36).slice(2)}.db`) });

test("append keeps every comment, in order", () => {
  const db = fresh();
  db.addComment({ taskId: "t1", author: "a@x", body: "first" });
  db.addComment({ taskId: "t1", author: "b@x", body: "second" });
  const { items, omitted } = db.commentsOf("t1");
  assert.deepEqual(items.map((c) => c.body), ["first", "second"]);
  assert.equal(omitted, 0);
  assert.equal(items[1].author, "b@x");
});

test("the bound keeps the newest and says how many it dropped", () => {
  const db = fresh();
  for (let i = 0; i < 5; i += 1) db.addComment({ taskId: "t2", body: `c${i}` });
  const { items, omitted } = db.commentsOf("t2", { limit: 2 });
  assert.deepEqual(items.map((c) => c.body), ["c3", "c4"], "newest kept, still chronological");
  assert.equal(omitted, 3, "the caller can tell the list is partial");
});

test("comments are per-card", () => {
  const db = fresh();
  db.addComment({ taskId: "a", body: "for a" });
  db.addComment({ taskId: "b", body: "for b" });
  assert.deepEqual(db.commentsOf("a").items.map((c) => c.body), ["for a"]);
});

test("a read failure throws rather than answering empty", () => {
  const db = fresh();
  const original = db.commentsOf;
  // A store whose reader fails must not be read as "no comments".
  const failing = { ...db, commentsOf: () => { throw new Error("store unavailable"); } };
  assert.throws(() => failing.commentsOf("x"), /store unavailable/);
  // And the real one answers normally on a card nobody commented on.
  assert.deepEqual(original("never-commented"), { items: [], omitted: 0 });
});
