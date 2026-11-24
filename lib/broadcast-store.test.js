// Tests for the broadcast store (add-broadcast-and-notification-inbox 1.4).
//
// Pins the properties that make partial delivery honest and pull safe:
//   · seq is monotonic (a cursor over timestamps would skew across 65 nodes);
//   · re-reading the same broadcast inserts nothing (restart-safe pull);
//   · one recipient's failure never aborts the other 49;
//   · unread is DERIVED from state, never a stored counter.
import test from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { createBroadcastStore } from "./broadcast-store.js";

function freshDb() {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE broadcasts (id TEXT PRIMARY KEY, seq INTEGER NOT NULL, actor TEXT NOT NULL,
    audience_json TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '',
    hit_count INTEGER NOT NULL DEFAULT 0, ok_count INTEGER NOT NULL DEFAULT 0, fail_count INTEGER NOT NULL DEFAULT 0,
    wake TEXT NOT NULL DEFAULT 'none', wake_count INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL)`);
  db.exec(`CREATE UNIQUE INDEX idx_broadcasts_seq ON broadcasts(seq)`);
  db.exec(`CREATE TABLE notifications (id TEXT PRIMARY KEY, broadcast_id TEXT, recipient_kind TEXT NOT NULL,
    recipient_id TEXT NOT NULL, source TEXT NOT NULL, ref_json TEXT, action_json TEXT,
    title TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '', state TEXT NOT NULL DEFAULT 'unread',
    created_at TEXT NOT NULL, acted_at TEXT, acted_by TEXT)`);
  db.exec(`CREATE UNIQUE INDEX idx_nb ON notifications(broadcast_id, recipient_id) WHERE broadcast_id IS NOT NULL`);
  return db;
}

function store(db, ids) {
  let n = 0;
  return createBroadcastStore({ db, now: () => "2026-11-24T00:00:00Z", newId: () => ids?.[n++] ?? `id${++n}` });
}

test("record: seq is monotonic across broadcasts", () => {
  const s = store(freshDb());
  const a = s.recordBroadcast({ actor: "a@x", audience: { kind: "all" }, hitCount: 3 });
  const b = s.recordBroadcast({ actor: "a@x", audience: { kind: "all" }, hitCount: 3 });
  assert.equal(a.seq, 1);
  assert.equal(b.seq, 2);
});

test("deliver: one notification per recipient", () => {
  const db = freshDb(); const s = store(db);
  const bc = s.recordBroadcast({ actor: "a@x", audience: { kind: "org", id: "lex" }, hitCount: 3 });
  const r = s.deliverToRecipients({ broadcastId: bc.id, recipients: ["u1", "u2", "u3"], title: "变更通知" });
  assert.equal(r.ok, 3);
  assert.equal(s.listFor({ recipientKind: "user", recipientId: "u1" }).length, 1);
});

test("deliver: re-delivering the same broadcast inserts nothing (restart-safe pull)", () => {
  const db = freshDb(); const s = store(db);
  const bc = s.recordBroadcast({ actor: "a@x", audience: { kind: "all" }, hitCount: 2 });
  s.deliverToRecipients({ broadcastId: bc.id, recipients: ["u1", "u2"] });
  s.deliverToRecipients({ broadcastId: bc.id, recipients: ["u1", "u2"] });
  assert.equal(s.listFor({ recipientKind: "user", recipientId: "u1" }).length, 1, "no duplicate row");
});

test("deliver: a bad recipient fails alone, the rest still land", () => {
  const db = freshDb(); const s = store(db);
  const bc = s.recordBroadcast({ actor: "a@x", audience: { kind: "all" }, hitCount: 3 });
  const r = s.deliverToRecipients({ broadcastId: bc.id, recipients: ["u1", null, "u3"] });
  assert.equal(r.ok, 2, "null must not become the literal recipient 'null'");
  assert.equal(r.fail, 1);
});

test("unread is derived from state, never stored", () => {
  const db = freshDb(); const s = store(db);
  const bc = s.recordBroadcast({ actor: "a@x", audience: { kind: "all" }, hitCount: 1 });
  s.deliverToRecipients({ broadcastId: bc.id, recipients: ["u1"] });
  assert.equal(s.unreadCount({ recipientKind: "user", recipientId: "u1" }), 1);
  s.markRead({ id: s.listFor({ recipientKind: "user", recipientId: "u1" })[0].id });
  assert.equal(s.unreadCount({ recipientKind: "user", recipientId: "u1" }), 0);
});

test("a notification carries ref and action as structured data (agent-native)", () => {
  const db = freshDb(); const s = store(db);
  const bc = s.recordBroadcast({ actor: "a@x", audience: { kind: "all" }, hitCount: 1 });
  s.deliverToRecipients({
    broadcastId: bc.id, recipients: ["u1"],
    ref: { kind: "order", id: "A-1024" },
    action: { tool: "order_confirm", args: { orderId: "A-1024" } },
  });
  const note = s.listFor({ recipientKind: "user", recipientId: "u1" })[0];
  assert.deepEqual(note.ref, { kind: "order", id: "A-1024" });
  assert.equal(note.action.tool, "order_confirm");
});

test("pendingSince honours the cursor", () => {
  const db = freshDb(); const s = store(db);
  s.recordBroadcast({ actor: "a@x", audience: { kind: "all" }, hitCount: 1 });
  s.recordBroadcast({ actor: "a@x", audience: { kind: "all" }, hitCount: 1 });
  assert.equal(s.pendingSince(1).length, 1);
  assert.equal(s.pendingSince(0).length, 2);
});
