// Integration tests — story us-zhiyu-room-scope / acc-zhiyu-scope-1.
// Run: node --test scripts/test-zhiyu-room-scope.mjs
//
// 一场一域——空间的内容与权限不越界：
//   Given 两个独立空间 A 与 B；
//   When B 的成员查询；
//   Then 看不到 A 的任何会话/成员/席位。
//
// 真跑路径（registerZhiyuRoutes + fleet bridge + capture-ingest + meeting-agent）：
//   1.1 B 的成员查询房间/消息/成员/嵌入席位/会议/指标 → 一律看不到 A；
//   1.2 退出/被移除的旧成员（仍在 B）立即失去 A 的列表/订阅/机器面/纪要；
//   1.3 话题列表同样只列 ACTIVE 席位所在的话题。

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";

import { registerZhiyuRoutes } from "../gateway/zhiyu/index.js";
import { registerFleetRoomBridge } from "../gateway/fleet-room-bridge.js";
import { createCaptureIngestHandler } from "../gateway/zhiyu/capture-ingest.js";
import { cellCredential } from "../gateway/cell-credential.js";

const SECRET = "scope-test-gateway-secret";
const CELL = "0123456789abcdef";
const TOKEN = cellCredential(SECRET, CELL);

async function boot() {
  const app = express();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "zhiyu-scope-"));
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), "zhiyu-scope-dist-"));
  fs.writeFileSync(path.join(dist, "index.html"), "<!doctype html><title>embed-shell</title>");
  const resolveUser = (req) =>
    req.headers["x-user"] ? { email: String(req.headers["x-user"]).trim().toLowerCase(), groups: [] } : null;
  const rejectUnauthenticated = (_req, res) => res.status(401).json({ error: "auth" });
  const zhiyu = registerZhiyuRoutes(app, {
    dataRoot: tmp,
    resolveUser,
    rejectUnauthenticated,
    env: { ZHIYU_WIDGET: "1", PAAS_BASE_URL: "https://platform.test" },
    secret: SECRET,
    webDist: dist,
    callAgent: async () => ({ text: "（答复）" }),
    settleTurn: async () => {},
    ssePollMs: 60,
    startTimers: false,
    deferNotFound: true,
  });
  // Mounted after the kernel just like gateway/index.js does: fleet
  // subscription routes share /api/zhiyu/rooms/:id and need the deferred guard.
  registerFleetRoomBridge(app, {
    store: zhiyu.store,
    resolveUser,
    rejectUnauthenticated,
    sampleFleets: async () => ({ fleets: [] }),
  });
  zhiyu.registerNotFound();
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  srv.keepAliveTimeout = 120_000;
  srv.headersTimeout = 125_000;
  const base = `http://127.0.0.1:${srv.address().port}`;
  const cli = (email) => {
    const call = async (method, p, body, headers = {}) => {
      const r = await fetch(`${base}${p}`, {
        method,
        headers: {
          ...(email ? { "x-user": email } : {}),
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
          ...headers,
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const text = await r.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* SSE / bytes */ }
      return { status: r.status, body: json, text, headers: r.headers };
    };
    return {
      get: (p, h) => call("GET", p, undefined, h),
      post: (p, b, h) => call("POST", p, b, h),
      patch: (p, b, h) => call("PATCH", p, b, h),
      put: (p, b, h) => call("PUT", p, b, h),
      del: (p, h) => call("DELETE", p, undefined, h),
    };
  };
  const ingest = createCaptureIngestHandler({ store: zhiyu.store, humanMessageHook: async () => {} });
  return { srv, base, cli, zhiyu, ingest, close: () => srv.close() };
}

async function joinRoom(ownerCli, inviteeCli, roomId, ref) {
  const inv = await ownerCli.post(`/api/zhiyu/rooms/${roomId}/invites`, { kind: "user", ref });
  assert.equal(inv.status, 200, `invite ${ref}: ${inv.text}`);
  const acc = await inviteeCli.post(`/api/zhiyu/invites/${inv.body.invite.id}/accept`);
  assert.equal(acc.status, 200, `accept ${ref}: ${acc.text}`);
}

async function seedGuestSeat(ownerCli, roomId) {
  const w = await ownerCli.post(`/api/zhiyu/rooms/${roomId}/widget`, { allowlist: ["shop.example.com"] });
  assert.equal(w.status, 200, `widget mint: ${w.text}`);
  const visit = await ownerCli.post(`/zhiyu/widget/${w.body.token}/visit`, undefined, {
    referer: "https://shop.example.com/",
  });
  assert.equal(visit.status, 200, `guest visit: ${visit.text}`);
  return { token: w.body.token, tty: visit.body.tty };
}

test("acc-zhiyu-scope-1: B 的成员查询看不到 A 的任何会话/成员/嵌入席位", async () => {
  const h = await boot();
  try {
    const alice = h.cli("alice@a.test");
    const bob = h.cli("bob@b.test");
    const carol = h.cli("carol@b.test");

    // ── Room A: owner + agent seat + embed guest seat + a secret conversation
    const aRoom = (await alice.post("/api/zhiyu/rooms", { title: "A 的严肃密谈" })).body.room.id;
    h.zhiyu.store.memberAdd({ roomId: aRoom, kind: "agent", ref: "pack:agent:a", display: "A 专属分身" });
    const secret = "A 的机密对话内容 only-for-A";
    assert.equal((await alice.post(`/api/zhiyu/rooms/${aRoom}/messages`, { content: secret })).status, 200);
    const guestA = await seedGuestSeat(alice, aRoom);
    const aDetail = await alice.get(`/api/zhiyu/rooms/${aRoom}`);
    assert.equal(aDetail.status, 200);
    const guestSeat = aDetail.body.members.find((m) => m.kind === "guest");
    assert.ok(guestSeat, "A must actually own an embedded guest seat for the check to mean something");
    assert.ok(aDetail.body.members.some((m) => m.display === "A 专属分身"));

    // ── Room B: owner + one member (carol), independent of A
    const bRoom = (await bob.post("/api/zhiyu/rooms", { title: "B 的公开场" })).body.room.id;
    await joinRoom(bob, carol, bRoom, "carol@b.test");
    const bDetail = await carol.get(`/api/zhiyu/rooms/${bRoom}`);
    assert.equal(bDetail.status, 200);

    const forbidden = [
      aRoom,
      "A 的严肃密谈",
      "A 专属分身",
      "A 的机密对话内容",
      guestSeat.id,
      guestSeat.ref,
      "alice@a.test",
    ];
    const assertNoA = (label, r) => {
      for (const needle of forbidden) {
        assert.ok(!String(r.text).includes(needle), `${label} leaked ${needle}: ${r.text.slice(0, 200)}`);
      }
    };

    // Room list shows ONLY B — never A.
    const list = await carol.get("/api/zhiyu/rooms");
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.rooms.map((r) => r.id), [bRoom]);
    assertNoA("GET /rooms", list);

    // Room detail / conversations / seats / meetings / attachments / fleet subs:
    // every A-scoped read answers the same 404 as a nonexistent room.
    const reads = [
      ["GET room", `/api/zhiyu/rooms/${aRoom}`],
      ["GET messages", `/api/zhiyu/rooms/${aRoom}/messages`],
      ["GET messages?after=0", `/api/zhiyu/rooms/${aRoom}/messages?after=0`],
      ["GET events", `/api/zhiyu/rooms/${aRoom}/events`],
      ["GET stream", `/api/zhiyu/rooms/${aRoom}/stream`],
      ["GET meetings/open", `/api/zhiyu/rooms/${aRoom}/meetings/open`],
      ["GET widget", `/api/zhiyu/rooms/${aRoom}/widget`],
      ["GET attachments/status", `/api/zhiyu/rooms/${aRoom}/attachments/status`],
      ["GET fleet-subscriptions", `/api/zhiyu/rooms/${aRoom}/fleet-subscriptions`],
    ];
    for (const [label, p] of reads) {
      const r = await carol.get(p);
      assert.equal(r.status, 404, `${label} must be invisible to B's member`);
      assertNoA(label, r);
    }
    const writes = [
      ["POST message", () => carol.post(`/api/zhiyu/rooms/${aRoom}/messages`, { content: "越界发言" })],
      ["PATCH room", () => carol.patch(`/api/zhiyu/rooms/${aRoom}`, { title: "偷改" })],
      ["POST leave", () => carol.post(`/api/zhiyu/rooms/${aRoom}/leave`, {})],
      ["POST takeover", () => carol.post(`/api/zhiyu/rooms/${aRoom}/takeover`, {})],
      ["POST remove", () => carol.post(`/api/zhiyu/rooms/${aRoom}/remove`, { memberId: guestSeat.id })],
      ["POST end", () => carol.post(`/api/zhiyu/rooms/${aRoom}/end`, {})],
    ];
    for (const [label, run] of writes) {
      const r = await run();
      assert.equal(r.status, 404, `${label} on A must be refused`);
      assertNoA(label, r);
    }

    // Topic board search must not surface A's content either.
    const topics = await carol.get(`/api/zhiyu/topics?q=${encodeURIComponent("机密")}`);
    assert.equal(topics.status, 200);
    assert.deepEqual(topics.body.topics, []);
    assertNoA("GET topics", topics);

    // Inbox and aggregate metrics are scoped to the caller's own rooms.
    const inbox = await carol.get("/api/zhiyu/notifications");
    assert.equal(inbox.status, 200);
    assertNoA("GET notifications", inbox);

    const metrics = await carol.get("/api/zhiyu/metrics");
    assert.equal(metrics.status, 200);
    assert.equal(metrics.body.counts.rooms, 1, "only B is counted for B's member");
    assert.equal(metrics.body.counts.guestMembers, 0, "A's embed seat must not be counted either");
    assert.equal(metrics.body.counts.members, bDetail.body.members.length);
    assertNoA("GET metrics", metrics);

    // Reverse direction is symmetric: A's owner cannot reach B.
    const aliceRooms = await alice.get("/api/zhiyu/rooms");
    assert.deepEqual(aliceRooms.body.rooms.map((r) => r.id), [aRoom]);
    assert.equal((await alice.get(`/api/zhiyu/rooms/${bRoom}`)).status, 404);
  } finally {
    h.close();
  }
});

test("former/removed member (still in B) loses A list, subscriptions, machine lanes and minutes", async () => {
  const h = await boot();
  try {
    const alice = h.cli("alice@a.test");
    const bob = h.cli("bob@b.test");
    const carol = h.cli("carol@b.test");
    const dave = h.cli("dave@b.test");
    const erin = h.cli("erin@b.test");

    const aRoom = (await alice.post("/api/zhiyu/rooms", { title: "A 密谈室" })).body.room.id;
    assert.equal((await alice.post(`/api/zhiyu/rooms/${aRoom}/messages`, { content: "A 机密对话" })).status, 200);
    const bRoom = (await bob.post("/api/zhiyu/rooms", { title: "B 场" })).body.room.id;
    await joinRoom(bob, carol, bRoom, "carol@b.test");
    await joinRoom(bob, dave, bRoom, "dave@b.test");
    await joinRoom(bob, erin, bRoom, "erin@b.test");

    // Dave is a full member of A first (genuine read; the fixture is not faked).
    await joinRoom(alice, dave, aRoom, "dave@b.test");
    assert.equal((await dave.get(`/api/zhiyu/rooms/${aRoom}`)).status, 200);
    assert.equal((await dave.get(`/api/zhiyu/rooms/${aRoom}/fleet-subscriptions`)).status, 200);
    const activeIngest = await h.ingest({
      roomId: aRoom,
      actor: { email: "dave@b.test" },
      body: { messages: [{ content: "在席可投", capture: { streamId: "s1", mode: "per_stream" } }] },
    });
    assert.equal(activeIngest.status, 200, JSON.stringify(activeIngest.body));

    // Dave leaves A → he is now only a member of B.
    assert.equal((await dave.post(`/api/zhiyu/rooms/${aRoom}/leave`, {})).status, 200);

    const list = await dave.get("/api/zhiyu/rooms");
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.rooms.map((r) => r.id), [bRoom], "left room must vanish from the list");
    assert.ok(!list.text.includes("A 密谈室"));
    assert.equal((await dave.get(`/api/zhiyu/rooms/${aRoom}`)).status, 404);
    assert.equal((await dave.get(`/api/zhiyu/rooms/${aRoom}/messages`)).status, 404);
    assert.equal((await dave.get(`/api/zhiyu/rooms/${aRoom}/fleet-subscriptions`)).status, 404);

    const leftIngest = await h.ingest({
      roomId: aRoom,
      actor: { email: "dave@b.test" },
      body: { messages: [{ content: "离开后还想投", capture: { streamId: "s1", mode: "per_stream" } }] },
    });
    assert.equal(leftIngest.status, 403, "a left seat must not keep publishing into A");

    // Owner removed by the room owner: same closure.
    await joinRoom(alice, erin, aRoom, "erin@b.test");
    const aMembers = (await alice.get(`/api/zhiyu/rooms/${aRoom}`)).body.members;
    const erinSeat = aMembers.find((m) => m.ref === "erin@b.test");
    assert.ok(erinSeat);
    assert.equal((await alice.post(`/api/zhiyu/rooms/${aRoom}/remove`, { memberId: erinSeat.id })).status, 200);
    assert.deepEqual((await erin.get("/api/zhiyu/rooms")).body.rooms.map((r) => r.id), [bRoom]);
    assert.equal((await erin.get(`/api/zhiyu/rooms/${aRoom}/fleet-subscriptions`)).status, 404);
    const removedIngest = await h.ingest({
      roomId: aRoom,
      actor: { email: "erin@b.test" },
      body: { messages: [{ content: "被移除后还想投", capture: { streamId: "s1", mode: "per_stream" } }] },
    });
    assert.equal(removedIngest.status, 403);

    // Meeting agent machine lane: the actor must belong to the meeting's room.
    const mtg = await alice.post(`/api/zhiyu/rooms/${aRoom}/meetings`, { title: "A 会议" });
    assert.equal(mtg.status, 201, mtg.text);
    const meetingId = mtg.body.meeting.id;
    h.zhiyu.store.messageAppend({ roomId: aRoom, kind: "agent", content: "A 会议里的机密发言" });
    const door = (email) => ({ "x-cloud-gateway-secret": TOKEN, "x-actor-email": email });
    const ownerSay = await fetch(`${h.base}/api/zhiyu/meetings/${meetingId}/to-say`, { headers: door("alice@a.test") });
    assert.equal(ownerSay.status, 200);
    const ownerSayBody = await ownerSay.json();
    assert.ok(ownerSayBody.items.some((i) => i.text.includes("机密发言")));
    for (const email of ["carol@b.test", "dave@b.test"]) {
      const r = await fetch(`${h.base}/api/zhiyu/meetings/${meetingId}/to-say`, { headers: door(email) });
      assert.equal(r.status, 403, `${email} must not read A's meeting feed`);
      assert.ok(!(await r.text()).includes("机密发言"));
    }

    // Ending A must not mail the shared conversation tail to members who left.
    assert.equal((await alice.post(`/api/zhiyu/rooms/${aRoom}/end`, {})).status, 200);
    const daveMinutes = (await dave.get("/api/zhiyu/notifications")).body.notifications.filter(
      (n) => n.type === "minutes" && n.roomId === aRoom,
    );
    assert.equal(daveMinutes.length, 0, "a left member must not receive room A's minutes tail");
    const aliceMinutes = (await alice.get("/api/zhiyu/notifications")).body.notifications.filter(
      (n) => n.type === "minutes" && n.roomId === aRoom,
    );
    assert.equal(aliceMinutes.length, 1, "the active owner still gets the minutes");

    // Topic board: leaving a topic removes it (and its last-message preview).
    const topic = await alice.post("/api/zhiyu/topics", { title: "A 密议话题", description: "A 话题机密正文" });
    assert.equal(topic.status, 200, topic.text);
    const topicId = topic.body.room.id;
    await joinRoom(alice, dave, topicId, "dave@b.test");
    assert.ok((await dave.get("/api/zhiyu/topics")).body.topics.some((t) => t.id === topicId));
    assert.equal((await dave.post(`/api/zhiyu/rooms/${topicId}/leave`, {})).status, 200);
    const afterLeave = await dave.get(`/api/zhiyu/topics?q=${encodeURIComponent("机密")}`);
    assert.equal(afterLeave.status, 200);
    assert.deepEqual(afterLeave.body.topics, [], "left topic must disappear from the board");
    assert.ok(!afterLeave.text.includes("A 密议话题"));
    assert.ok((await alice.get("/api/zhiyu/topics")).body.topics.some((t) => t.id === topicId));
  } finally {
    h.close();
  }
});