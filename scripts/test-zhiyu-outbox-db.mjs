// Durable outbox + comm counter SQLite schema/API tests (v158).
// Run: node --test scripts/test-zhiyu-outbox-db.mjs

import assert from "node:assert/strict";
import test from "node:test";
import os from "node:os";
import path from "node:path";
import { mkdtempSync, rmSync } from "node:fs";

const dir = mkdtempSync(path.join(os.tmpdir(), "zhiyu-outbox-db-"));
process.env.DB_PATH = path.join(dir, "outbox.db");
process.env.DATABASE_URL = "";
process.env.TIDE_PG_URL = "";
const db = await import("../db.js");
await db.initDb();

test.after(() => {
  rmSync(dir, { recursive: true, force: true });
});

test("db outbox: idempotent enqueue, retry→dead→replay, stats and prune", async () => {
  assert.equal(db.enqueueBotOutbox({ botId: "b1", chatKey: "k1", roomId: "r1", seq: 7, chunks: ["a", "b"] }), 2);
  assert.equal(db.enqueueBotOutbox({ botId: "b1", chatKey: "k1", roomId: "r1", seq: 7, chunks: ["a", "b"] }), 0, "same row/chunk is never duplicated");
  const due = db.dueBotOutbox("b1", 10);
  assert.deepEqual(due.map((r) => [r.chunkIndex, r.payload]), [[0, "a"], [1, "b"]]);
  assert.equal(db.markBotOutboxDelivered(due[0].id), true);
  assert.equal(db.replayBotOutbox(due[0].id, "b1").replayed, false, "a delivered row is never replayed");
  let failed;
  for (let i = 0; i < 3; i += 1) failed = db.markBotOutboxFailed(due[1].id, "boom", { maxAttempts: 3 });
  assert.equal(failed.state, "dead");
  assert.equal(failed.attempts, 3);
  let stats = db.botOutboxStats("b1");
  assert.deepEqual([stats.pending, stats.dead, stats.delivered, stats.total], [0, 1, 1, 2]);
  assert.equal(stats.lastError, "boom");
  assert.ok(stats.lastDeliveredAt);
  assert.equal(db.listBotOutbox({ botId: "b1", state: "dead" }).length, 1);

  const replayed = db.replayBotOutbox(due[1].id, "b1");
  assert.equal(replayed.replayed, true);
  assert.equal(replayed.row.state, "pending");
  assert.equal(replayed.row.attempts, 0);
  assert.equal(db.replayDeadBotOutbox("b1"), 0, "nothing dead after single replay");

  // Another dead row → replayDead resets it in bulk.
  const again = db.dueBotOutbox("b1", 10);
  for (let i = 0; i < 3; i += 1) db.markBotOutboxFailed(again[0].id, "boom2", { maxAttempts: 3 });
  assert.equal(db.replayDeadBotOutbox("b1"), 1);
  assert.equal(db.botOutboxStats("b1").pending, 1);

  // Delivered history ages out; dead/pending stay.
  assert.equal(db.pruneBotOutbox(-1), 0, "negative window does nothing");
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(db.pruneBotOutbox(0), 1, "delivered row is pruned with an immediate cutoff");
  stats = db.botOutboxStats("b1");
  assert.deepEqual([stats.pending, stats.dead, stats.delivered], [1, 0, 0]);
});

test("db comm counters: increments are cumulative and readable by prefix", () => {
  assert.equal(db.incCommCounter("dedupe_claims_total", 1), 1);
  assert.equal(db.incCommCounter("dedupe_claims_total", 2), 3);
  db.incCommCounter("dedupe_duplicates_total", 1);
  db.incCommCounter("outbox_delivered_total", 4);
  const all = db.commCounters("");
  assert.equal(all.dedupe_claims_total, 3);
  assert.equal(all.outbox_delivered_total, 4);
  const dedupe = db.commCounters("dedupe_");
  assert.deepEqual(dedupe, { dedupe_claims_total: 3, dedupe_duplicates_total: 1 });
  db.setCommState("last_cleanup", "2026-12-25");
  assert.equal(db.getCommState("last_cleanup"), "2026-12-25");
});