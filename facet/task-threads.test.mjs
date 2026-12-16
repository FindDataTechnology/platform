// ── Task conversation thread store tests (facet-task-conversations 1.2) ─────
//
// Pins the store's contracts: schema creation is idempotent (open twice),
// cursor pagination boundaries, replayed clientMsgId never doubles a row,
// and the read cursor only moves forward.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createThreadStore } from "./task-threads.js";

function freshStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "thread-store-"));
  const file = path.join(dir, "threads.db");
  return { store: createThreadStore({ file }), dir, file };
}

test("schema is idempotent: reopening the same file keeps rows", () => {
  const { store, file } = freshStore();
  const r = store.appendMessage({ taskId: "t1", kind: "human", body: "hello" });
  assert.equal(r.ok, true);
  store.close();
  const again = createThreadStore({ file });
  const list = again.listMessages("t1");
  assert.equal(list.messages.length, 1);
  assert.equal(list.messages[0].body, "hello");
  again.close();
});

test("pagination: after/limit window is exclusive and capped", () => {
  const { store } = freshStore();
  for (let i = 1; i <= 5; i += 1) store.appendMessage({ taskId: "t1", kind: "human", body: `m${i}` });
  const page1 = store.listMessages("t1", { after: 0, limit: 2 });
  assert.deepEqual(page1.messages.map((m) => m.body), ["m1", "m2"]);
  const page2 = store.listMessages("t1", { after: page1.messages.at(-1).id, limit: 2 });
  assert.deepEqual(page2.messages.map((m) => m.body), ["m3", "m4"]);
  // Empty thread reads as an honest empty list.
  assert.deepEqual(store.listMessages("nope").messages, []);
});

test("clientMsgId replay lands one row and returns the existing one", () => {
  const { store } = freshStore();
  const a = store.appendMessage({ taskId: "t1", kind: "human", body: "hi", clientMsgId: "c-1" });
  assert.equal(a.duplicate, false);
  const b = store.appendMessage({ taskId: "t1", kind: "human", body: "hi again", clientMsgId: "c-1" });
  assert.equal(b.duplicate, true);
  assert.equal(b.message.id, a.message.id);
  assert.equal(store.listMessages("t1").messages.length, 1);
  // Same clientMsgId on a DIFFERENT task is a different message.
  const c = store.appendMessage({ taskId: "t2", kind: "human", body: "hi", clientMsgId: "c-1" });
  assert.equal(c.duplicate, false);
});

test("validation: empty body / unknown kind refused, oversized refused", () => {
  const { store } = freshStore();
  assert.equal(store.appendMessage({ taskId: "t1", kind: "human", body: "  " }).code, "body_required");
  assert.equal(store.appendMessage({ taskId: "t1", kind: "robot", body: "x" }).code, "kind_invalid");
  assert.equal(store.appendMessage({ taskId: "", kind: "human", body: "x" }).code, "task_id_required");
  assert.equal(
    store.appendMessage({ taskId: "t1", kind: "human", body: "x".repeat(16_001) }).code,
    "body_too_long",
  );
});

test("read cursor only moves forward", () => {
  const { store } = freshStore();
  const a = store.appendMessage({ taskId: "t1", kind: "human", body: "a" });
  const b = store.appendMessage({ taskId: "t1", kind: "ai", body: "b" });
  store.advanceRead("t1", b.message.id);
  assert.equal(store.readState("t1").lastReadCursor, b.message.id);
  // A stale cursor (older id) must not unread.
  store.advanceRead("t1", a.message.id);
  assert.equal(store.readState("t1").lastReadCursor, b.message.id);
});

test("ownership flips and defaults to ai", () => {
  const { store } = freshStore();
  assert.equal(store.readState("t1").ownerKind, "ai");
  const claimed = store.setOwner("t1", { ownerKind: "human", ownerRef: "aloadtree@gmail.com" });
  assert.equal(claimed.state.ownerKind, "human");
  assert.equal(claimed.state.ownerRef, "aloadtree@gmail.com");
  const released = store.setOwner("t1", { ownerKind: "ai" });
  assert.equal(released.state.ownerKind, "ai");
  assert.equal(store.setOwner("t1", { ownerKind: "robot" }).code, "owner_kind_invalid");
});

test("setOwner keeps the read cursor", () => {
  const { store } = freshStore();
  const m = store.appendMessage({ taskId: "t1", kind: "human", body: "x" });
  store.advanceRead("t1", m.message.id);
  store.setOwner("t1", { ownerKind: "human", ownerRef: "me" });
  assert.equal(store.readState("t1").lastReadCursor, m.message.id);
});

test("inbox: one row per thread, last message, unread past the read cursor", () => {
  const { store } = freshStore();
  store.appendMessage({ taskId: "t1", kind: "human", body: "a" });
  const m2 = store.appendMessage({ taskId: "t1", kind: "ai", body: "b" });
  store.appendMessage({ taskId: "t2", kind: "human", body: "c" });
  store.advanceRead("t1", m2.message.id); // t1 fully read
  const inbox = store.listThreads();
  assert.equal(inbox.threads.length, 2);
  const t2 = inbox.threads.find((r) => r.taskId === "t2");
  const t1 = inbox.threads.find((r) => r.taskId === "t1");
  assert.equal(t2.unread, 1);
  assert.equal(t1.unread, 0);
  assert.equal(t1.last.body, "b"); // last message per thread
  // Ordered by last activity desc — t2 spoke later.
  assert.deepEqual(inbox.threads.map((r) => r.taskId), ["t2", "t1"]);
});
