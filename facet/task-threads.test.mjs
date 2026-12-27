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
import { AGENT_ONLINE_WINDOW_MS, createThreadStore } from "./task-threads.js";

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

// ── Service desk handoff (us-sd-seamless-handoff A1/A2) ─────────────────────

test("presence: heartbeat marks an agent online until the window expires", () => {
  const { store } = freshStore();
  const t0 = 1_800_000_000_000;
  assert.equal(store.heartbeatAgent("  ").code, "agent_ref_required");
  const hb = store.heartbeatAgent("agent@x", { now: t0 });
  assert.equal(hb.ok, true);
  assert.deepEqual(store.listOnlineAgents({ now: t0 + 1_000 }).agents.map((a) => a.ref), ["agent@x"]);
  // Another agent checks in later → most recent first.
  store.heartbeatAgent("agent2@x", { now: t0 + 2_000 });
  assert.deepEqual(store.listOnlineAgents({ now: t0 + 3_000 }).agents.map((a) => a.ref), ["agent2@x", "agent@x"]);
  // Past the presence window nobody is online.
  assert.deepEqual(store.listOnlineAgents({ now: t0 + 2_000 + AGENT_ONLINE_WINDOW_MS + 1 }).agents, []);
});

test("A2: handoff with no agent online → waiting async ticket, owner not human, honest notice, full history kept", () => {
  const { store } = freshStore();
  const t0 = 1_800_000_000_000;
  const bodies = ["我的订单是 42", "我帮您查一下", "为什么还没发货", "预计明天发出"];
  for (let i = 0; i < bodies.length; i += 1) {
    store.appendMessage({ taskId: "t1", kind: i % 2 === 0 ? "human" : "ai", author: i % 2 === 0 ? "c@x" : "ai", body: bodies[i], now: t0 + i });
  }
  // Empty thread cannot request a handoff.
  assert.equal(store.requestHandoff("empty", { requestedBy: "c@x", now: t0 }).code, "thread_empty");

  const r = store.requestHandoff("t1", { requestedBy: "c@x", note: "要人工", now: t0 + 10 });
  assert.equal(r.ok, true);
  assert.equal(r.mode, "waiting");
  assert.equal(r.status, "waiting");
  assert.equal(r.ticketId, `sd_${r.handoff.id}`);
  assert.equal(r.historyCount, 4);
  assert.equal(r.state.ownerKind, "unassigned", "must not pretend a human took over");
  assert.equal(r.state.ownerRef, null);

  const msgs = store.listMessages("t1").messages;
  assert.equal(msgs.length, 5);
  assert.deepEqual(msgs.slice(0, 4).map((m) => m.body), bodies, "conversation history stays complete");
  const notice = msgs[4];
  assert.equal(notice.kind, "system");
  assert.equal(notice.meta.code, "handoff_waiting");
  assert.match(notice.body, /没有客服在线/);
  assert.match(notice.body, /异步工单/);
  assert.ok(notice.body.includes(r.ticketId));

  // Replaying the request returns the same ticket, no duplicate notice.
  const again = store.requestHandoff("t1", { requestedBy: "c@x", now: t0 + 20 });
  assert.equal(again.duplicate, true);
  assert.equal(again.ticketId, r.ticketId);
  assert.equal(store.listMessages("t1").messages.length, 5);

  // The inbox surfaces the waiting handoff for the service desk.
  const row = store.listThreads().threads.find((x) => x.taskId === "t1");
  assert.equal(row.handoff.status, "waiting");
  assert.equal(row.handoff.ticketId, r.ticketId);
});

test("A1: handoff with an online agent → assigned, owner is the agent, complete history preserved", () => {
  const { store } = freshStore();
  const t0 = 1_800_000_000_000;
  const bodies = ["订单 42 没发货", "查到了，物流延迟", "能改地址吗", "可以，请提供新地址"];
  for (let i = 0; i < bodies.length; i += 1) {
    store.appendMessage({ taskId: "t1", kind: i % 2 === 0 ? "human" : "ai", author: i % 2 === 0 ? "c@x" : "ai", body: bodies[i], now: t0 + i });
  }
  store.heartbeatAgent("agent@x", { now: t0 + 100 });
  const r = store.requestHandoff("t1", { requestedBy: "c@x", note: "转人工", now: t0 + 200 });
  assert.equal(r.mode, "assigned");
  assert.equal(r.agentRef, "agent@x");
  assert.equal(r.historyCount, 4);
  assert.equal(r.state.ownerKind, "human");
  assert.equal(r.state.ownerRef, "agent@x");
  assert.equal(r.handoff.status, "assigned");

  const msgs = store.listMessages("t1").messages;
  assert.equal(msgs.length, 5);
  assert.deepEqual(msgs.slice(0, 4).map((m) => m.body), bodies, "the service desk receives the full conversation");
  assert.equal(msgs[4].meta.code, "handoff_assigned");
  assert.equal(msgs[4].meta.historyCount, 4);
  assert.equal(msgs[4].meta.agentRef, "agent@x");

  // A second handoff request while assigned is idempotent.
  const again = store.requestHandoff("t1", { requestedBy: "c@x", now: t0 + 300 });
  assert.equal(again.duplicate, true);
  assert.equal(again.mode, "assigned");
  assert.equal(store.listMessages("t1").messages.length, 5);

  // Release closes the handoff so the AI may answer again.
  const rel = store.returnHandoff("t1", { now: t0 + 400 });
  assert.equal(rel.changed, true);
  assert.equal(rel.handoff.status, "returned");
  assert.equal(store.getHandoff("t1").status, "returned");
});

test("handoff with an expired heartbeat falls back to waiting, and claiming assigns the ticket", () => {
  const { store } = freshStore();
  const t0 = 1_800_000_000_000;
  store.appendMessage({ taskId: "t1", kind: "human", body: "有人吗", now: t0 });
  store.heartbeatAgent("agent@x", { now: t0 });
  const stale = store.requestHandoff("t1", { requestedBy: "c@x", now: t0 + AGENT_ONLINE_WINDOW_MS + 1 });
  assert.equal(stale.mode, "waiting");
  assert.equal(store.readState("t1").ownerKind, "unassigned");

  const claimed = store.resolveHandoff("t1", { agentRef: "agent@x", now: t0 + AGENT_ONLINE_WINDOW_MS + 10 });
  assert.equal(claimed.changed, true);
  assert.equal(claimed.handoff.status, "assigned");
  assert.equal(claimed.handoff.agentRef, "agent@x");
  assert.equal(store.resolveHandoff("t1", { agentRef: "agent@x" }).changed, false);
  const msgs = store.listMessages("t1").messages;
  assert.equal(msgs.at(-1).meta.code, "handoff_claimed");
});

test("complete history: listAllMessages returns every message past the 500-row page cap", () => {
  const { store } = freshStore();
  for (let i = 1; i <= 520; i += 1) {
    store.appendMessage({ taskId: "long", kind: i % 2 === 0 ? "human" : "ai", body: `m${i}`, now: 1_800_000_000_000 + i });
  }
  // The cursor page is capped at 500 — a long conversation would lose its tail.
  assert.equal(store.listMessages("long", { after: 0, limit: 999 }).messages.length, 500);
  const all = store.listAllMessages("long");
  assert.equal(all.ok, true);
  assert.equal(all.truncated, false);
  assert.equal(all.messages.length, 520);
  assert.deepEqual([all.messages[0].body, all.messages.at(-1).body], ["m1", "m520"]);
  // Safety bound is honest rather than silently dropping rows.
  const bounded = store.listAllMessages("long", { max: 10 });
  assert.equal(bounded.messages.length, 10);
  assert.equal(bounded.truncated, true);
  assert.equal(bounded.messages[0].body, "m1");
});
