import { test } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import {
  upsertThread,
  getThread,
  ownershipOf,
  setOwnership,
  listOwnershipEvents,
} from "../lib/conversation-thread.js";

function freshDb() {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE conversation_threads (
    surface TEXT NOT NULL, thread_key TEXT NOT NULL,
    owner_kind TEXT NOT NULL DEFAULT 'unassigned', owner_ref TEXT,
    window_json TEXT, history_ref TEXT,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    PRIMARY KEY (surface, thread_key)
  )`);
  db.exec(`CREATE TABLE thread_ownership_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT, surface TEXT NOT NULL, thread_key TEXT NOT NULL,
    from_kind TEXT, to_kind TEXT NOT NULL, to_ref TEXT, actor TEXT, reason TEXT, at INTEGER NOT NULL
  )`);
  return db;
}

test("upsert creates the thread and ownership is readable", () => {
  const db = freshDb();
  upsertThread(db, { surface: "wecom", threadKey: "chat-1", ownerKind: "ai" });
  assert.equal(getThread(db, "wecom", "chat-1").ownerKind, "ai");
  assert.deepEqual(ownershipOf(db, "wecom", "chat-1"), { ownerKind: "ai", ownerRef: null });
});

test("human takeover is an event; repeated inbound does not spam events", () => {
  const db = freshDb();
  upsertThread(db, { surface: "chatwoot", threadKey: "c-1", ownerKind: "ai" });
  upsertThread(db, { surface: "chatwoot", threadKey: "c-1", ownerKind: "ai" });
  assert.equal(listOwnershipEvents(db, "chatwoot", "c-1").length, 0);
  setOwnership(db, "chatwoot", "c-1", { toKind: "human", toRef: "7", actor: "assignee", reason: "handoff" });
  upsertThread(db, { surface: "chatwoot", threadKey: "c-1", ownerKind: "human", ownerRef: "7" });
  const events = listOwnershipEvents(db, "chatwoot", "c-1");
  assert.equal(events.length, 1);
  assert.equal(events[0].from_kind, "ai");
  assert.equal(events[0].to_kind, "human");
});

test("missing thread reads as unassigned", () => {
  const db = freshDb();
  assert.deepEqual(ownershipOf(db, "telegram", "nope"), { ownerKind: "unassigned", ownerRef: null });
});
