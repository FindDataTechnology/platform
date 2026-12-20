// tide-ci-reader batch progress + ghost/fixture ready filtering (2026-12-20).
//
// Measured before fix: 177 ready cards (111 `demo` fixtures + 24 op/impl/op-explicit
// fixtures + 42 real), reader did `ready.slice(0, 40)` every 180s tick, so two ticks
// in a row both logged "re-judged 40/177: 1 pass, 39 other" and the remaining cards
// never got judged. This test pins the two pure helpers that fix it.

import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { knownChangeIds, filterKnownChanges, selectReaderBatch } from "./tide-ci-reader.mjs";

test("knownChangeIds: live + archive change ids; ghost fixture change_ids filtered out", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "ci-reader-known-"));
  mkdirSync(path.join(dir, "real-change"));
  mkdirSync(path.join(dir, "archive", "2026-12-20-archived-change"), { recursive: true });
  writeFileSync(path.join(dir, "not-a-dir.txt"), "x");
  const known = knownChangeIds(dir);
  assert.ok(known.has("real-change"));
  assert.ok(known.has("archived-change"));
  const tasks = [
    { task_id: "bl-real--1.1", change_id: "real-change" },
    { task_id: "bl-archived--2.1", change_id: "archived-change" },
    { task_id: "bl-demo", change_id: "demo" },
    { task_id: "op-claim--1.1", change_id: "demo" },
  ];
  assert.deepEqual(
    filterKnownChanges(tasks, known).map((t) => t.task_id),
    ["bl-real--1.1", "bl-archived--2.1"],
  );
  rmSync(dir, { recursive: true, force: true });
});

test("selectReaderBatch: advances past judged ids instead of re-judging the head batch", () => {
  const ready = ["a", "b", "c", "d", "e"].map((id) => ({ task_id: id, change_id: "c" }));
  const first = selectReaderBatch(ready, { sha: "s", judged: [] }, 2);
  assert.deepEqual(first.round.map((t) => t.task_id), ["a", "b"]);
  assert.equal(first.remaining, 5);

  const second = selectReaderBatch(ready, { sha: "s", judged: ["a", "b"] }, 2);
  assert.deepEqual(second.round.map((t) => t.task_id), ["c", "d"]);
  assert.equal(second.remaining, 3);

  const done = selectReaderBatch(ready, { sha: "s", judged: ["a", "b", "c", "d", "e"] }, 2);
  assert.equal(done.round.length, 0);
  assert.equal(done.remaining, 0);

  const dupes = selectReaderBatch(ready, { sha: "s", judged: ["a", "a", "b"] }, 10);
  assert.deepEqual(dupes.round.map((t) => t.task_id), ["c", "d", "e"]);
  assert.equal(dupes.remaining, 3);
});