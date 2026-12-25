// Integration tests — zhiyu comm projection route (add-zhiyu-agent-comm-adapter 1.1).
// Run: node --test scripts/test-zhiyu-comm-adapter.mjs
//
// The real gateway (`registerZhiyuRoutes`) is booted on a temp dataRoot with a
// per-cell credential registry, so these cases exercise the actual route stack:
//   A1 tenant boundary + input validation (401/403/404/409/400, no rows added)
//   A2 projection row shape (kind=agent, meta.comm anchor) + idempotent retry
//   A3 the projection NEVER starts an agent turn (hook/callAgent spies stay 0)
//   A4 garbage input answers structured JSON, never a 500
//   A5 the ordinary human message route still works alongside it

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { cellCredential } from "../gateway/cell-credential.js";
import { registerZhiyuRoutes } from "../gateway/zhiyu/index.js";

const SECRET = "comm-adapter-test-secret";
const CELL_ALICE = "aaaaaaaaaaaaaaaa";
const CELL_BOB = "bbbbbbbbbbbbbbbb";
const TOKEN_ALICE = cellCredential(SECRET, CELL_ALICE);
const TOKEN_BOB = cellCredential(SECRET, CELL_BOB);
const owners = new Map([
  [CELL_ALICE, "alice@example.com"],
  [CELL_BOB, "bob@example.com"],
]);

async function boot() {
  const express = (await import("express")).default;
  const app = express();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "zy-comm-gw-"));
  const calls = { agent: 0, hook: 0 };
  const zhiyu = registerZhiyuRoutes(app, {
    dataRoot: tmp,
    resolveUser: (req) => (req.headers["x-user"] ? { email: req.headers["x-user"], groups: [] } : null),
    rejectUnauthenticated: (_req, res) => res.status(401).json({ error: "auth" }),
    env: { PAAS_BASE_URL: "https://platform.test" },
    secret: SECRET,
    cellOwnerOf: (cellId) => owners.get(cellId) ?? null,
    callAgent: async () => {
      calls.agent += 1;
      return { text: "should never be called" };
    },
    onHumanMessage: async () => {
      calls.hook += 1;
    },
    ssePollMs: 50,
    startTimers: false,
  });
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const post = async (p, body, headers = {}) => {
    const r = await fetch(`${base}${p}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  return { base, zhiyu, calls, post, close: () => srv.close() };
}

const commHeaders = (token) => ({ "x-cloud-gateway-secret": token, "x-actor-email": "mallory@example.com" });

async function createRoom(post, title = "交流间") {
  const r = await post("/api/zhiyu/rooms", { title }, { "x-user": "alice@example.com" });
  assert.equal(r.status, 200, `room create failed: ${JSON.stringify(r.json)}`);
  return r.json.room;
}

const projection = (zhiyu, roomId) => zhiyu.store.messagesAfter(roomId, 0, {});

test("A1 租户边界 + 入参校验：401/403/404/409/400 且被拒请求不落行", async () => {
  const { zhiyu, post, close } = await boot();
  try {
    const room = await createRoom(post);
    const before = projection(zhiyu, room.id).length;

    // 无凭证 → 401
    const noCred = await post(`/api/zhiyu/comm/rooms/${room.id}/messages`, { messageId: "amsg_1", content: "卡点" });
    assert.equal(noCred.status, 401);

    // bob 的 cell credential 即使把 x-actor-email 伪造成 alice 也进不了 alice 的房间 → 403
    const crossTenant = await post(
      `/api/zhiyu/comm/rooms/${room.id}/messages`,
      { messageId: "amsg_1", content: "卡点" },
      { "x-cloud-gateway-secret": TOKEN_BOB, "x-actor-email": "alice@example.com" },
    );
    assert.equal(crossTenant.status, 403);
    assert.equal(projection(zhiyu, room.id).length, before, "403 后房间不新增行");

    // 房间不存在 → 404
    const missing = await post(`/api/zhiyu/comm/rooms/zyroom_nope/messages`, { messageId: "amsg_1", content: "卡点" }, commHeaders(TOKEN_ALICE));
    assert.equal(missing.status, 404);

    // 缺 messageId / 空 content / 超长 content → 400
    const noId = await post(`/api/zhiyu/comm/rooms/${room.id}/messages`, { content: "卡点" }, commHeaders(TOKEN_ALICE));
    assert.equal(noId.status, 400);
    const noContent = await post(`/api/zhiyu/comm/rooms/${room.id}/messages`, { messageId: "amsg_1", content: "   " }, commHeaders(TOKEN_ALICE));
    assert.equal(noContent.status, 400);
    const tooLong = await post(`/api/zhiyu/comm/rooms/${room.id}/messages`, { messageId: "amsg_1", content: "x".repeat(16001) }, commHeaders(TOKEN_ALICE));
    assert.equal(tooLong.status, 400);

    // 已结束房间 → 409
    zhiyu.store.roomSetStatus(room.id, "ended");
    const ended = await post(`/api/zhiyu/comm/rooms/${room.id}/messages`, { messageId: "amsg_1", content: "卡点" }, commHeaders(TOKEN_ALICE));
    assert.equal(ended.status, 409);
    assert.equal(projection(zhiyu, room.id).length, before, "ended 房间不新增行");

    // 以上拒绝之后仍然没有一条投影行
    assert.equal(projection(zhiyu, room.id).length, before);
  } finally {
    close();
  }
});

test("A2 投影行：kind=agent、meta.comm 锚、sender 是 agent 成员；同 messageId 重投返回同 seq 且 duplicate", async () => {
  const { zhiyu, post, close } = await boot();
  try {
    const room = await createRoom(post);
    const body = {
      messageId: "amsg_1",
      threadId: "thr_1",
      from: "role:tide-worker",
      form: "request",
      content: "卡点：验收判据 1 红了",
      refs: ["task:t1", "change:c1"],
    };
    const first = await post(`/api/zhiyu/comm/rooms/${room.id}/messages`, body, commHeaders(TOKEN_ALICE));
    assert.equal(first.status, 200);
    assert.deepEqual(
      { ok: first.json.ok, duplicate: first.json.duplicate, messageId: first.json.messageId },
      { ok: true, duplicate: false, messageId: "amsg_1" },
    );
    assert.equal(typeof first.json.seq, "number");

    const rows = projection(zhiyu, room.id);
    const agentRows = rows.filter((m) => m.kind === "agent");
    assert.equal(agentRows.length, 1, "一条投影只落一行 agent 行");
    const row = agentRows[0];
    assert.equal(row.seq, first.json.seq);
    assert.equal(row.kind, "agent");
    assert.equal(row.content, body.content);
    assert.deepEqual(row.meta.comm, {
      messageId: "amsg_1",
      threadId: "thr_1",
      from: "role:tide-worker",
      form: "request",
      refs: ["task:t1", "change:c1"],
    });
    const sender = zhiyu.store.memberById(row.senderMemberId);
    assert.equal(sender.kind, "agent");
    assert.equal(sender.ref, "role:tide-worker");
    assert.equal(sender.display, "role:tide-worker");

    // 重投：同 seq、duplicate=true、行数不变
    const second = await post(`/api/zhiyu/comm/rooms/${room.id}/messages`, body, commHeaders(TOKEN_ALICE));
    assert.equal(second.status, 200);
    assert.equal(second.json.ok, true);
    assert.equal(second.json.seq, first.json.seq);
    assert.equal(second.json.duplicate, true);
    assert.equal(projection(zhiyu, room.id).filter((m) => m.kind === "agent").length, 1, "重投不新增 agent 行");
    assert.equal(projection(zhiyu, room.id).length, rows.length, "重投不新增任何行");
  } finally {
    close();
  }
});

test("A3 投影不触发 agent 回合：humanMessageHook / callAgent 都是 0 次", async () => {
  const { calls, post, close } = await boot();
  try {
    const room = await createRoom(post);
    const r = await post(
      `/api/zhiyu/comm/rooms/${room.id}/messages`,
      { messageId: "amsg_quiet", from: "role:tide-worker", form: "notice", content: "只投影，不叫人" },
      commHeaders(TOKEN_ALICE),
    );
    assert.equal(r.status, 200);
    assert.equal(calls.hook, 0, "projection must not invoke humanMessageHook");
    assert.equal(calls.agent, 0, "projection must not invoke callAgent");
    // 再等一个 SSE 轮询周期，确认没有延迟触发
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(calls.hook, 0);
    assert.equal(calls.agent, 0);
  } finally {
    close();
  }
});

test("A4 垃圾入参也回结构化 JSON error，不 500", async () => {
  const { post, close } = await boot();
  try {
    const room = await createRoom(post);
    const emptyObj = await post(`/api/zhiyu/comm/rooms/${room.id}/messages`, {}, commHeaders(TOKEN_ALICE));
    assert.equal(emptyObj.status, 400);
    assert.equal(emptyObj.json.error, "messageId required");

    const badTypes = await post(
      `/api/zhiyu/comm/rooms/${room.id}/messages`,
      { messageId: "amsg_x", content: "好", refs: "not-an-array", from: 123, threadId: {} },
      commHeaders(TOKEN_ALICE),
    );
    assert.equal(badTypes.status, 200);
    assert.equal(badTypes.json.ok, true);

    const longId = await post(`/api/zhiyu/comm/rooms/${room.id}/messages`, { messageId: "a".repeat(201), content: "好" }, commHeaders(TOKEN_ALICE));
    assert.equal(longId.status, 400);
  } finally {
    close();
  }
});

test("A5 普通 human 消息路由仍可用；投影被拒不影响房间对话", async () => {
  const { zhiyu, calls, post, close } = await boot();
  try {
    const room = await createRoom(post);
    // 投影被拒（bob 的凭证）后，alice 照常在房间说话
    const rejected = await post(`/api/zhiyu/comm/rooms/${room.id}/messages`, { messageId: "amsg_z", content: "x" }, commHeaders(TOKEN_BOB));
    assert.equal(rejected.status, 403);

    const human = await post(`/api/zhiyu/rooms/${room.id}/messages`, { content: "大家好，我在房间" }, { "x-user": "alice@example.com" });
    assert.equal(human.status, 200);
    const rows = projection(zhiyu, room.id);
    assert.ok(rows.some((m) => m.kind === "human" && m.content === "大家好，我在房间"), "human message still lands");
    assert.ok(calls.hook >= 1, "human message still goes through the normal hook path");
  } finally {
    close();
  }
});