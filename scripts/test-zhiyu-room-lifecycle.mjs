// Integration tests — room lifecycle & bridge watermark
// (fix-zhiyu-room-lifecycle-and-bridge-watermark).
// Run: node --test scripts/test-zhiyu-room-lifecycle.mjs
//
//   A. bridge watermark: one event flows in at most once — across repeated
//      ticks, an unchanged sample, and a process restart (a fresh bridge over
//      the same store). This is the shape production broke: 1018 copies of
//      four reports in one room.
//   B. ended-room gate: no rows while ended, the watermark KEEPS ADVANCING,
//      and reactivation does not backfill the dark period.
//   C. paging: tail window, backward window adjacency, private-row visibility
//      unchanged by paging.
//   D. retention: only ended rooms' system/event rows age out; dialogue rows
//      and active rooms are untouched; the sweep is idempotent.
//   E. route parameters: after/before/tail are mutually exclusive (400),
//      limit is validated and clamped, tail returns the newest window.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";

import { createZhiyuStore } from "../gateway/zhiyu/store.js";
import { registerFleetRoomBridge } from "../gateway/fleet-room-bridge.js";
import { registerZhiyuRoutes } from "../gateway/zhiyu/index.js";

const tmpRoot = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `zhiyu-${tag}-`));
const overview = (fleets) => ({ v: 1, sampledAt: Date.now(), fleets });
const fleetShape = (id, over = {}) => ({
  id,
  name: `fleet ${id}`,
  counts: { onDuty: 1, paused: 0, missing: 0, vacant: 0, passive: 0, failing: 0, total: 1 },
  openDecisions: { count: 0, top: [] },
  stream: [],
  ...over,
});

function bridgeFor(store, sampleRef) {
  return registerFleetRoomBridge(express(), {
    store,
    resolveUser: () => ({ email: "o@x", groups: [] }),
    rejectUnauthenticated: (_q, r) => r.status(401).json({}),
    sampleFleets: async () => sampleRef.current,
  });
}

const bridgeRows = (store, roomId, kind) =>
  store.messagesAfter(roomId, 0, { limit: 5000 }).filter((m) => m.meta?.bridge === kind);

test("bridge: one report flows in at most once — repeated ticks and a restart do not replay", async () => {
  const store = createZhiyuStore({ file: path.join(tmpRoot("wm"), "z.db") });
  const room = store.roomCreate({ title: "水位线房", ownerEmail: "o@x" });
  store.fleetSubAdd({ roomId: room.id, fleetId: "f1", fleetName: "客服班组", ownerEmail: "o@x" });

  const sample = { current: overview([fleetShape("f1", { stream: [{ title: "一线客服", at: 1000, summarySnip: "报数一" }] })]) };
  const b = bridgeFor(store, sample);
  await b.tick(); // first sight baselines silently
  await b.tick();
  await b.tick();
  assert.equal(bridgeRows(store, room.id, "report").length, 0, "baseline never dumps history");

  sample.current = overview([fleetShape("f1", { stream: [{ title: "一线客服", at: 2000, summarySnip: "报数二" }] })]);
  await b.tick();
  assert.equal(bridgeRows(store, room.id, "report").length, 1);

  // The production shape: the sampler keeps returning the SAME `at` forever.
  for (let i = 0; i < 5; i += 1) await b.tick();
  assert.equal(bridgeRows(store, room.id, "report").length, 1, "an unchanged report is never re-appended");

  // Restart = new bridge instance over the same store (in-memory state gone).
  const b2 = bridgeFor(store, sample);
  await b2.tick();
  assert.equal(bridgeRows(store, room.id, "report").length, 1, "restart does not replay what already landed");
});

test("bridge: ended room stops flowing but the watermark keeps advancing (no backfill)", async () => {
  const store = createZhiyuStore({ file: path.join(tmpRoot("gate"), "z.db") });
  const room = store.roomCreate({ title: "结束房", ownerEmail: "o@x" });
  store.fleetSubAdd({ roomId: room.id, fleetId: "f1", fleetName: "客服班组", ownerEmail: "o@x" });

  const sample = { current: overview([fleetShape("f1", { stream: [{ title: "岗", at: 1000, summarySnip: "第一条" }] })]) };
  const b = bridgeFor(store, sample);
  await b.tick(); // baseline while active

  store.roomSetStatus(room.id, "ended");
  sample.current = overview([fleetShape("f1", { stream: [{ title: "岗", at: 2000, summarySnip: "断流期" }] })]);
  await b.tick();
  await b.tick();
  assert.equal(bridgeRows(store, room.id, "report").length, 0, "an ended room receives nothing");

  store.roomSetStatus(room.id, "active");
  await b.tick();
  assert.equal(bridgeRows(store, room.id, "report").length, 0, "the dark period is not replayed");

  sample.current = overview([fleetShape("f1", { stream: [{ title: "岗", at: 3000, summarySnip: "恢复后第一条" }] })]);
  await b.tick();
  const rows = bridgeRows(store, room.id, "report");
  assert.equal(rows.length, 1, "post-recovery events resume");
  assert.match(rows[0].content, /恢复后第一条/);
});

test("bridge: overlapping ticks do not double-write (single-flight)", async () => {
  const store = createZhiyuStore({ file: path.join(tmpRoot("flight"), "z.db") });
  const room = store.roomCreate({ title: "叠跑房", ownerEmail: "o@x" });
  store.fleetSubAdd({ roomId: room.id, fleetId: "f1", fleetName: "客服班组", ownerEmail: "o@x" });

  let gate = null;
  let release = () => {};
  const sample = { current: overview([fleetShape("f1", { stream: [{ title: "岗", at: 1000, summarySnip: "基线" }] })]) };
  const b = registerFleetRoomBridge(express(), {
    store,
    resolveUser: () => ({ email: "o@x", groups: [] }),
    rejectUnauthenticated: (_q, r) => r.status(401).json({}),
    sampleFleets: async () => {
      if (gate) await gate; // only the overlapping round is slow
      return sample.current;
    },
  });
  await b.tick(); // baseline

  sample.current = overview([fleetShape("f1", { stream: [{ title: "岗", at: 2000, summarySnip: "新报数" }] })]);
  gate = new Promise((r) => {
    release = r;
  });
  const t1 = b.tick(); // starts sampling (parked on the gate)
  const t2 = b.tick(); // must return immediately — the first round is in flight
  await t2;
  release();
  await t1;
  gate = null;

  assert.equal(bridgeRows(store, room.id, "report").length, 1, "the skipped round adds nothing");
  await b.tick();
  assert.equal(bridgeRows(store, room.id, "report").length, 1, "and the next round does not replay it");
});

test("bridge: two owners' subscriptions never clobber each other's baseline", async () => {
  const store = createZhiyuStore({ file: path.join(tmpRoot("owners"), "z.db") });
  const roomA = store.roomCreate({ title: "甲房", ownerEmail: "a@x" });
  const roomB = store.roomCreate({ title: "乙房", ownerEmail: "b@x" });
  store.fleetSubAdd({ roomId: roomA.id, fleetId: "fa", fleetName: "甲队", ownerEmail: "a@x" });
  store.fleetSubAdd({ roomId: roomB.id, fleetId: "fb", fleetName: "乙队", ownerEmail: "b@x" });

  const byOwner = {
    "a@x": overview([fleetShape("fa", { stream: [{ title: "岗", at: 1000, summarySnip: "甲一" }] })]),
    "b@x": overview([fleetShape("fb", { stream: [{ title: "岗", at: 1000, summarySnip: "乙一" }] })]),
  };
  const b = registerFleetRoomBridge(express(), {
    store,
    resolveUser: () => ({ email: "a@x", groups: [] }),
    rejectUnauthenticated: (_q, r) => r.status(401).json({}),
    sampleFleets: async (owner) => byOwner[owner],
  });
  await b.tick(); // both baseline
  assert.equal(bridgeRows(store, roomA.id, "report").length + bridgeRows(store, roomB.id, "report").length, 0);

  byOwner["a@x"] = overview([fleetShape("fa", { stream: [{ title: "岗", at: 2000, summarySnip: "甲二" }] })]);
  byOwner["b@x"] = overview([fleetShape("fb", { stream: [{ title: "岗", at: 2000, summarySnip: "乙二" }] })]);
  await b.tick();
  const a = bridgeRows(store, roomA.id, "report");
  const bb = bridgeRows(store, roomB.id, "report");
  assert.equal(a.length, 1, "owner A's new report flows");
  assert.equal(bb.length, 1, "owner B's new report flows in the same tick");
  assert.match(a[0].content, /甲二/);
  assert.match(bb[0].content, /乙二/);
});

test("paging: tail window, backward adjacency, private visibility unchanged", () => {
  const store = createZhiyuStore({ file: path.join(tmpRoot("page"), "z.db") });
  const room = store.roomCreate({ title: "长房", ownerEmail: "o@x" });
  for (let i = 1; i <= 12; i += 1) {
    store.messageAppend({ roomId: room.id, kind: "human", content: `m${i}` });
  }
  // A private row in the middle (viewer mem_x only).
  store.messageAppend({ roomId: room.id, kind: "human", visibility: "private:mem_x", content: "私窗" });

  const tail = store.messagesTail(room.id, 5);
  assert.equal(tail.length, 5);
  assert.deepEqual(tail.map((m) => m.seq), [8, 9, 10, 11, 12], "the last five VISIBLE rows, ascending");
  for (let i = 1; i < tail.length; i += 1) assert.ok(tail[i].seq > tail[i - 1].seq, "seq ascending");

  const before = store.messagesBefore(room.id, tail[0].seq, { limit: 5 });
  assert.equal(before.length, 5);
  assert.equal(before[before.length - 1].seq, tail[0].seq - 1, "windows are adjacent, never overlapping");

  // Walk to the head: the union equals the visible row count for this viewer
  // (12 shared rows; the private row at seq 13 is not visible to anon).
  let cursor = before[0].seq;
  let acc = 5 + before.length;
  for (;;) {
    const win = store.messagesBefore(room.id, cursor, { limit: 5 });
    if (win.length === 0) break;
    acc += win.length;
    cursor = win[0].seq;
  }
  assert.equal(acc, 12, "every visible row is reachable exactly once");

  const mine = store.messagesTail(room.id, 50, { viewerMemberId: "mem_x" });
  assert.ok(mine.some((m) => m.content === "私窗"), "the owner of a private row sees it while paging");
  const theirs = store.messagesTail(room.id, 50, { viewerMemberId: "mem_y" });
  assert.ok(!theirs.some((m) => m.content === "私窗"), "nobody else does");
});

test("retention: only ended rooms' system/event rows age out; dialogue and active rooms stay", () => {
  const store = createZhiyuStore({ file: path.join(tmpRoot("ret"), "z.db") });
  const old = Date.now() - 40 * 24 * 60 * 60 * 1000;
  const active = store.roomCreate({ title: "进行中", ownerEmail: "o@x" });
  const ended = store.roomCreate({ title: "已结束", ownerEmail: "o@x" });
  store.roomSetStatus(ended.id, "ended");

  store.messageAppend({ roomId: active.id, kind: "system", content: "old sys", createdAt: old });
  store.messageAppend({ roomId: ended.id, kind: "system", content: "old sys", createdAt: old });
  store.messageAppend({ roomId: ended.id, kind: "event", content: "", meta: { event: "pass" }, createdAt: old });
  store.messageAppend({ roomId: ended.id, kind: "human", content: "keep me", createdAt: old });
  store.messageAppend({ roomId: ended.id, kind: "agent", content: "keep me too", createdAt: old });

  const dry = store.pruneRoomSystemRows({ olderThanMs: 30 * 24 * 60 * 60 * 1000, dryRun: true });
  assert.deepEqual({ matched: dry.matched, deleted: dry.deleted }, { matched: 2, deleted: 0 }, "dry-run counts without deleting");

  const applied = store.pruneRoomSystemRows({ olderThanMs: 30 * 24 * 60 * 60 * 1000 });
  assert.equal(applied.deleted, 2);

  const left = store.messagesAfter(ended.id, 0, { limit: 100 });
  assert.deepEqual(left.map((m) => m.kind).sort(), ["agent", "human"], "dialogue survives");
  assert.equal(store.messagesAfter(active.id, 0, { limit: 100 }).length, 1, "an active room is never pruned");

  const again = store.pruneRoomSystemRows({ olderThanMs: 30 * 24 * 60 * 60 * 1000 });
  assert.equal(again.deleted, 0, "the sweep is idempotent");
});

test("route: after/before/tail are mutually exclusive; limit is validated and clamped; tail is the newest window", async () => {
  const expressApp = (await import("express")).default;
  const app = expressApp();
  const dataRoot = tmpRoot("route");
  registerZhiyuRoutes(app, {
    dataRoot,
    resolveUser: (req) => (req.headers["x-user"] ? { email: req.headers["x-user"], groups: [] } : null),
    rejectUnauthenticated: (_req, res) => res.status(401).json({ error: "auth" }),
    env: {},
    ssePollMs: 60,
    startTimers: false,
  });
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (method, p, body) => {
    const r = await fetch(`${base}${p}`, {
      method,
      headers: { "x-user": "o@x", ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  try {
    const created = await call("POST", "/api/zhiyu/rooms", { title: "翻页房" });
    assert.equal(created.status, 200);
    const roomId = created.body.room.id;
    for (let i = 1; i <= 4; i += 1) await call("POST", `/api/zhiyu/rooms/${roomId}/messages`, { content: `m${i}` });

    assert.equal((await call("GET", `/api/zhiyu/rooms/${roomId}/messages?after=1&tail=2`)).status, 400);
    assert.equal((await call("GET", `/api/zhiyu/rooms/${roomId}/messages?after=1&before=2`)).status, 400);
    assert.equal((await call("GET", `/api/zhiyu/rooms/${roomId}/messages?limit=0`)).status, 400);

    const tail = await call("GET", `/api/zhiyu/rooms/${roomId}/messages?tail=2`);
    assert.equal(tail.status, 200);
    assert.equal(tail.body.messages.length, 2);
    assert.match(tail.body.messages[1].content, /m4/, "tail ends at the newest row");

    const before = await call("GET", `/api/zhiyu/rooms/${roomId}/messages?before=${tail.body.messages[0].seq}&limit=2`);
    assert.equal(before.status, 200);
    assert.equal(before.body.messages[before.body.messages.length - 1].seq, tail.body.messages[0].seq - 1);

    const clamped = await call("GET", `/api/zhiyu/rooms/${roomId}/messages?limit=5000`);
    assert.equal(clamped.status, 200, "an over-large limit is clamped, not rejected");
  } finally {
    srv.close();
  }
});
