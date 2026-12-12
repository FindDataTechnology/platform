// fix-zhiyu-room-message-idempotency: a client retry (same clientMsgId) must
// land ONE human row and trigger ONE round; a different/absent key keeps the
// pre-change behavior (every post is its own message).
//
// Run: node --test scripts/test-zhiyu-message-idempotency.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { registerZhiyuRoutes } from "../gateway/zhiyu/index.js";

async function boot(hooks = {}) {
  const express = (await import("express")).default;
  const app = express();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "zhiyu-idem-"));
  const zhiyu = registerZhiyuRoutes(app, {
    dataRoot: tmp,
    resolveUser: (req) => (req.headers["x-user"] ? { email: req.headers["x-user"], groups: [] } : null),
    rejectUnauthenticated: (_req, res) => res.status(401).json({ error: "auth" }),
    env: {},
    ssePollMs: 60,
    startTimers: false,
    ...hooks,
  });
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  return { srv, zhiyu, base: `http://127.0.0.1:${srv.address().port}` };
}

function cli(base, email) {
  const call = async (method, p, body) => {
    const r = await fetch(`${base}${p}`, {
      method,
      headers: { "x-user": email, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    let json = null;
    try { json = await r.json(); } catch { /* no body */ }
    return { status: r.status, body: json };
  };
  return {
    get: (p) => call("GET", p),
    post: (p, body) => call("POST", p, body ?? {}),
    put: (p, body) => call("PUT", p, body),
  };
}

const humanRows = (msgs) => msgs.filter((m) => m.kind === "human");

test("same clientMsgId replays to one human row and one dispatch", async () => {
  let dispatches = 0;
  const { srv, base } = await boot({ onHumanMessage: () => { dispatches++; } });
  const a = cli(base, "a@x");
  const roomId = (await a.post("/api/zhiyu/rooms", { title: "" })).body.room.id;

  const first = await a.post(`/api/zhiyu/rooms/${roomId}/messages`, { content: "重试一次", clientMsgId: "c-1" });
  const second = await a.post(`/api/zhiyu/rooms/${roomId}/messages`, { content: "重试一次", clientMsgId: "c-1" });
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(second.body.duplicate, true, "replay is marked duplicate");
  assert.equal(second.body.message.seq, first.body.message.seq, "replay returns the original row");

  const msgs = (await a.get(`/api/zhiyu/rooms/${roomId}/messages`)).body.messages;
  assert.equal(humanRows(msgs).filter((m) => m.content === "重试一次").length, 1, "no second human row");
  assert.equal(dispatches, 1, "one round, not two");
  srv.close();
});

test("different clientMsgId with same content = two real messages", async () => {
  let dispatches = 0;
  const { srv, base } = await boot({ onHumanMessage: () => { dispatches++; } });
  const a = cli(base, "a@x");
  const roomId = (await a.post("/api/zhiyu/rooms", { title: "" })).body.room.id;

  await a.post(`/api/zhiyu/rooms/${roomId}/messages`, { content: "同一句话", clientMsgId: "k-1" });
  await a.post(`/api/zhiyu/rooms/${roomId}/messages`, { content: "同一句话", clientMsgId: "k-2" });
  const msgs = (await a.get(`/api/zhiyu/rooms/${roomId}/messages`)).body.messages;
  assert.equal(humanRows(msgs).filter((m) => m.content === "同一句话").length, 2);
  assert.equal(dispatches, 2);
  srv.close();
});

test("omitting clientMsgId keeps pre-change behavior (two posts, two rows)", async () => {
  let dispatches = 0;
  const { srv, base } = await boot({ onHumanMessage: () => { dispatches++; } });
  const a = cli(base, "a@x");
  const roomId = (await a.post("/api/zhiyu/rooms", { title: "" })).body.room.id;

  await a.post(`/api/zhiyu/rooms/${roomId}/messages`, { content: "无键" });
  await a.post(`/api/zhiyu/rooms/${roomId}/messages`, { content: "无键" });
  const msgs = (await a.get(`/api/zhiyu/rooms/${roomId}/messages`)).body.messages;
  assert.equal(humanRows(msgs).filter((m) => m.content === "无键").length, 2);
  assert.equal(dispatches, 2);
  srv.close();
});

test("private replay with the same clientMsgId dispatches and settles once", async () => {
  let agentCalls = 0;
  const settles = [];
  const { srv, base } = await boot({
    callAgent: async () => { agentCalls++; return { text: "私窗回答" }; },
    settleTurn: async (_member, usage) => { settles.push(usage); },
  });
  const a = cli(base, "a@x");
  const roomId = (await a.post("/api/zhiyu/rooms", { title: "私窗" })).body.room.id;
  await a.put("/api/zhiyu/policies/facade", { facadeInvite: "auto_accept" });
  await a.post(`/api/zhiyu/rooms/${roomId}/invites`, { kind: "facade", ref: "pack:agent:a", onBehalfOf: "a@x" });

  const first = await a.post(`/api/zhiyu/rooms/${roomId}/private`, { content: "私窗吩咐", clientMsgId: "p-1" });
  const second = await a.post(`/api/zhiyu/rooms/${roomId}/private`, { content: "私窗吩咐", clientMsgId: "p-1" });
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(second.body.duplicate, true);
  assert.equal(second.body.message.seq, first.body.message.seq);

  // Let the single fire-and-forget private turn run to completion.
  for (let i = 0; i < 100 && !settles.length; i++) await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setTimeout(r, 100));

  const msgs = (await a.get(`/api/zhiyu/rooms/${roomId}/messages`)).body.messages;
  assert.equal(humanRows(msgs).filter((m) => m.content === "私窗吩咐").length, 1, "one private human row");
  assert.equal(agentCalls, 1, "one private turn");
  assert.equal(settles.length, 1, "one settlement");
  srv.close();
});
