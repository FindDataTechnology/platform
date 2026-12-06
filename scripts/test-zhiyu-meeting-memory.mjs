// Integration tests — room-end minutes → fd-memory page
// (capture-meeting-outcomes-into-memory).
// Run: node --test scripts/test-zhiyu-meeting-memory.mjs
//
//   - room with messages + owner ends → ONE memory page, metadata correct
//   - repeated end → idempotent, no second page
//   - empty room → no write
//   - fleet-bound room → writes to d/<fleetId>/shared
//   - unbound room → writes to owner personal root
//   - capture failure → room end + notification still succeed (degrade open)

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { registerZhiyuRoutes } from "../gateway/zhiyu/index.js";

const tick = () => new Promise((r) => setTimeout(r, 60));

async function boot({ memoryClients } = {}) {
  const express = (await import("express")).default;
  const app = express();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "zhiyu-meeting-memory-"));
  const zhiyu = registerZhiyuRoutes(app, {
    dataRoot: tmp,
    resolveUser: (req) => (req.headers["x-user"] ? { email: req.headers["x-user"], groups: [] } : null),
    rejectUnauthenticated: (_req, res) => res.status(401).json({ error: "auth" }),
    callAgent: async () => ({ text: "占位回答" }),
    env: {},
    ssePollMs: 60,
    startTimers: false,
    memoryClients,
  });
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const cli = (email) => {
    const call = async (method, p, body) => {
      const r = await fetch(`${base}${p}`, {
        method,
        headers: { "x-user": email, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: r.status, body: await r.json().catch(() => null) };
    };
    return { get: (p) => call("GET", p), post: (p, b) => call("POST", p, b ?? {}) };
  };
  return { srv, base, cli, zhiyu, close: () => srv.close() };
}

// A memory-client fake that records writes and can be made to fail.
function fakeMemory() {
  const writes = [];
  const memory = {
    async writeSharedPage(p) {
      writes.push({ kind: "shared", ...p });
    },
    async writeDigest(project, title, body, opts) {
      writes.push({ kind: "personal", project, title, body, ...(opts ?? {}) });
    },
    async readPages() {
      return [];
    },
  };
  return { memory, writes };
}

test("owner ends a room with messages → one page with correct metadata", async () => {
  const { memory, writes } = fakeMemory();
  const { cli, close } = await boot({
    memoryClients: { fleetMemoryFor: async () => memory, chatMemoryClientFor: async () => memory },
  });
  const a = cli("owner@x");
  const roomId = (await a.post("/api/zhiyu/rooms", { title: "复盘会" })).body.room.id;
  await a.post(`/api/zhiyu/rooms/${roomId}/messages`, { content: "我们达成了方案 B" });
  await a.post(`/api/zhiyu/rooms/${roomId}/messages`, { content: "下周交付" });
  const end = await a.post(`/api/zhiyu/rooms/${roomId}/end`);
  assert.equal(end.status, 200);
  await tick();
  assert.equal(writes.length, 1, "exactly one page is written");
  const w = writes[0];
  assert.equal(w.kind, "personal", "unbound room falls back to owner personal root");
  assert.equal(w.project, "default");
  assert.match(w.title, /复盘会/);
  assert.ok(w.metadata, "page carries metadata");
  assert.equal(w.metadata.roomId, roomId);
  assert.equal(w.metadata.messageCount, 2);
  assert.equal(w.metadata.endedReason, "owner_ended");
  assert.ok(Array.isArray(w.metadata.participants));
  assert.ok(w.metadata.at, "page carries an at timestamp");
  close();
});

test("repeated end is idempotent — no second page", async () => {
  const { memory, writes } = fakeMemory();
  const { cli, close } = await boot({
    memoryClients: { fleetMemoryFor: async () => memory, chatMemoryClientFor: async () => memory },
  });
  const a = cli("owner@x");
  const roomId = (await a.post("/api/zhiyu/rooms", { title: "重复结束" })).body.room.id;
  await a.post(`/api/zhiyu/rooms/${roomId}/messages`, { content: "一条发言" });
  await a.post(`/api/zhiyu/rooms/${roomId}/end`);
  await a.post(`/api/zhiyu/rooms/${roomId}/end`); // second end
  await tick();
  assert.equal(writes.length, 1, "a repeated end does not add a page");
  close();
});

test("empty room end writes nothing", async () => {
  const { memory, writes } = fakeMemory();
  const { cli, close } = await boot({
    memoryClients: { fleetMemoryFor: async () => memory, chatMemoryClientFor: async () => memory },
  });
  const a = cli("owner@x");
  const roomId = (await a.post("/api/zhiyu/rooms", { title: "空房" })).body.room.id;
  await a.post(`/api/zhiyu/rooms/${roomId}/end`);
  await tick();
  assert.equal(writes.length, 0, "a meeting with no messages is not persisted");
  close();
});

test("fleet-bound room writes to the team shared partition", async () => {
  const { memory, writes } = fakeMemory();
  const { cli, zhiyu, close } = await boot({
    memoryClients: { fleetMemoryFor: async () => memory, chatMemoryClientFor: async () => memory },
  });
  const a = cli("owner@x");
  const roomId = (await a.post("/api/zhiyu/rooms", { title: "团队会" })).body.room.id;
  zhiyu.store.fleetSubAdd({ roomId, fleetId: "fleet-9", fleetName: "客服班组", ownerEmail: "owner@x" });
  await a.post(`/api/zhiyu/rooms/${roomId}/messages`, { content: "客服指标达成" });
  await a.post(`/api/zhiyu/rooms/${roomId}/end`);
  await tick();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].kind, "shared");
  assert.equal(writes[0].fleetId, "fleet-9");
  close();
});

test("capture failure does not break room end or the minutes notification", async () => {
  const { cli, close } = await boot({
    memoryClients: {
      fleetMemoryFor: async () => ({
        async writeSharedPage() { throw new Error("memory down"); },
      }),
      chatMemoryClientFor: async () => ({
        async readPages() { return []; },
        async writeDigest() { throw new Error("memory down"); },
      }),
    },
  });
  const a = cli("owner@x");
  const roomId = (await a.post("/api/zhiyu/rooms", { title: "失败房" })).body.room.id;
  await a.post(`/api/zhiyu/rooms/${roomId}/messages`, { content: "一条发言" });
  const end = await a.post(`/api/zhiyu/rooms/${roomId}/end`);
  assert.equal(end.status, 200, "room end still succeeds when capture fails");
  await tick();
  const inbox = await a.get("/api/zhiyu/notifications");
  assert.ok(inbox.body.notifications.some((n) => n.type === "minutes"), "minutes notification still lands");
  close();
});

test("non-owner member cannot end the room → no capture page", async () => {
  const { memory, writes } = fakeMemory();
  const { cli, zhiyu, close } = await boot({
    memoryClients: { fleetMemoryFor: async () => memory, chatMemoryClientFor: async () => memory },
  });
  const owner = cli("owner@x");
  const roomId = (await owner.post("/api/zhiyu/rooms", { title: "非所有者" })).body.room.id;
  zhiyu.store.memberAdd({ roomId, kind: "user", ref: "member@y", display: "member@y", invitedBy: "owner@x" });
  await owner.post(`/api/zhiyu/rooms/${roomId}/messages`, { content: "一条发言" });
  // A seated but non-owner user must not be able to end the room.
  const end = await cli("member@y").post(`/api/zhiyu/rooms/${roomId}/end`);
  assert.equal(end.status, 403, "only the owner may end the room");
  await tick();
  assert.equal(writes.length, 0, "a rejected end writes nothing");
  close();
});

test("non-member cannot end the room → no capture page", async () => {
  const { memory, writes } = fakeMemory();
  const { cli, close } = await boot({
    memoryClients: { fleetMemoryFor: async () => memory, chatMemoryClientFor: async () => memory },
  });
  const owner = cli("owner@x");
  const roomId = (await owner.post("/api/zhiyu/rooms", { title: "外人" })).body.room.id;
  await owner.post(`/api/zhiyu/rooms/${roomId}/messages`, { content: "一条发言" });
  // A stranger sees the same 404 as a nonexistent room.
  const end = await cli("stranger@z").post(`/api/zhiyu/rooms/${roomId}/end`);
  assert.equal(end.status, 404, "non-members cannot see or end the room");
  await tick();
  assert.equal(writes.length, 0, "a rejected end writes nothing");
  close();
});

test("cross-team: fleet-bound room writes only to its own fleet's shared partition", async () => {
  const sharedWrites = [];
  let personalCalls = 0;
  let fleetOwnerSeen = null;
  const { cli, zhiyu, close } = await boot({
    memoryClients: {
      fleetMemoryFor: async (_env, ownerEmail) => {
        fleetOwnerSeen = ownerEmail;
        return { async writeSharedPage(p) { sharedWrites.push(p); } };
      },
      chatMemoryClientFor: async () => {
        personalCalls += 1;
        return { async readPages() { return []; }, async writeDigest() {} };
      },
    },
  });
  const a = cli("owner@x");
  const roomId = (await a.post("/api/zhiyu/rooms", { title: "跨团队" })).body.room.id;
  zhiyu.store.fleetSubAdd({ roomId, fleetId: "fleet-A", fleetName: "甲班", ownerEmail: "owner@x" });
  await a.post(`/api/zhiyu/rooms/${roomId}/messages`, { content: "甲班结论" });
  await a.post(`/api/zhiyu/rooms/${roomId}/end`);
  await tick();
  assert.equal(sharedWrites.length, 1, "one shared page");
  assert.equal(sharedWrites[0].fleetId, "fleet-A", "written to the room's own fleet, never another team");
  assert.equal(fleetOwnerSeen, "owner@x", "the fleet client is minted for the room owner");
  assert.equal(personalCalls, 0, "a fleet-bound room never falls back to the personal root");
  close();
});
