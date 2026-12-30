// us-zhiyu-message-dedup (acceptance acc-zhiyu-dedup-1):
//   Given the same room is wired to an IM bridge AND a website embed window,
//   When the SAME source message arrives through both lanes,
//   Then the conversation stream shows it ONCE and labels its true source channel.
//
// Also pins the adjacent guarantees:
//   - the still-used lane keeps its real channel label (im:<platform> / embed);
//   - a duplicate from the other lane creates no extra seat, row, or round;
//   - messages without a shared source id are NOT over-deduped by content;
//   - the cell bridge forwards the bot's platform + platform message id.
//
// Run: node --test scripts/test-zhiyu-message-dedup.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { registerZhiyuRoutes } from "../gateway/zhiyu/index.js";
import { cellCredential } from "../gateway/cell-credential.js";
import { createZhiyuImBridge } from "../server/zhiyu-im-bridge.js";

const SECRET = "cell-secret-dedup-test";
const CELL_ID = "0123456789abcdef";
const TOKEN = cellCredential(SECRET, CELL_ID);

async function boot({ onHumanMessage } = {}) {
  const express = (await import("express")).default;
  const app = express();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "zhiyu-dedup-"));
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), "zhiyu-dedup-dist-"));
  fs.writeFileSync(path.join(dist, "index.html"), "<!doctype html><title>embed-shell</title>");
  const zhiyu = registerZhiyuRoutes(app, {
    dataRoot: tmp,
    resolveUser: (req) => (req.headers["x-user"] ? { email: req.headers["x-user"], groups: [] } : null),
    rejectUnauthenticated: (_req, res) => res.status(401).json({ error: "auth" }),
    env: { ZHIYU_WIDGET: "1", PAAS_BASE_URL: "https://platform.test" },
    secret: SECRET,
    webDist: dist,
    ...(onHumanMessage ? { onHumanMessage } : {}),
    ssePollMs: 60,
    startTimers: false,
  });
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const base = `http://127.0.0.1:${srv.address().port}`;

  const cli = (email) => async (method, p, body, headers = {}) => {
    const r = await fetch(`${base}${p}`, {
      method,
      headers: {
        "x-user": email,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    let json = null;
    try { json = await r.json(); } catch { /* no body */ }
    return { status: r.status, json };
  };

  const imHeaders = {
    "x-cloud-gateway-secret": TOKEN,
    "x-actor-email": "owner@x",
    "Content-Type": "application/json",
  };
  const imPost = async (p, body) => {
    const r = await fetch(`${base}${p}`, { method: "POST", headers: imHeaders, body: JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };

  // Seed: owner room with one agent seat + enabled website embed token + guest visit.
  const seedRoom = async (title) => {
    const owner = cli("owner@x");
    const created = await owner("POST", "/api/zhiyu/rooms", { title });
    const roomId = created.json.room.id;
    zhiyu.store.memberAdd({ roomId, kind: "agent", ref: "pk:agent", display: "接待分身" });
    const widget = await owner("POST", `/api/zhiyu/rooms/${roomId}/widget`, { allowlist: ["shop.example.com"] });
    assert.equal(widget.status, 200);
    const token = widget.json.token;
    const visit = await owner("POST", `/zhiyu/widget/${token}/visit`, undefined, {
      referer: "https://shop.example.com/chat",
    });
    assert.equal(visit.status, 200);
    const tty = visit.json.tty;
    const postWidget = async (body) => {
      const r = await fetch(`${base}/api/zhiyu/widget/${token}/messages?tty=${encodeURIComponent(tty)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", referer: "https://shop.example.com/chat" },
        body: JSON.stringify(body),
      });
      return { status: r.status, json: await r.json().catch(() => null) };
    };
    const getWidgetMessages = async () => {
      const r = await fetch(`${base}/api/zhiyu/widget/${token}/messages?tty=${encodeURIComponent(tty)}`, {
        headers: { referer: "https://shop.example.com/chat" },
      });
      return { status: r.status, json: await r.json().catch(() => null) };
    };
    return { owner, roomId, token, tty, postWidget, getWidgetMessages };
  };

  return { base, zhiyu, cli, imPost, seedRoom, close: () => srv.close() };
}

const humanRows = (rows, content) => rows.filter((m) => m.kind === "human" && m.content === content);

test("acc-zhiyu-dedup-1: same source message via IM bridge then embed window = one row labeled with its true channel", async () => {
  let rounds = 0;
  const { zhiyu, imPost, seedRoom, close } = await boot({ onHumanMessage: () => { rounds++; } });
  const { roomId, postWidget } = await seedRoom("去重测试");
  const content = "同一句话只出现一次";
  const sourceMessageId = "wecom-msg-9001";

  // Lane 1: IM bridge (WeCom) delivers the source message.
  const im = await imPost(`/api/zhiyu/im-bridge/rooms/${roomId}/messages`, {
    content,
    chatKey: "-1001",
    senderName: "张三",
    platform: "wecom",
    imUserId: "u-1",
    sourceMessageId,
  });
  assert.equal(im.status, 200);
  assert.equal(im.json.duplicate, undefined, "first delivery is the real message");
  assert.equal(im.json.source?.channel, "im:wecom", "row is labeled with its true channel");

  // Lane 2: the embed window posts the SAME source message.
  const membersBefore = zhiyu.store.membersOf(roomId).length;
  const embed = await postWidget({ content, sourceMessageId });
  assert.equal(embed.status, 200);
  assert.equal(embed.json.duplicate, true, "second lane is acknowledged as duplicate");
  assert.equal(embed.json.message.seq, im.json.seq, "duplicate resolves to the original row");
  assert.equal(zhiyu.store.membersOf(roomId).length, membersBefore, "no extra seat minted for the duplicate");

  // Conversation stream: exactly one human row, carrying the true source channel.
  const rows = zhiyu.store.messagesAfter(roomId, 0, {});
  const hits = humanRows(rows, content);
  assert.equal(hits.length, 1, "the same source message appears once in the stream");
  assert.equal(hits[0].meta?.source?.channel, "im:wecom", "true source channel is the IM platform");
  assert.equal(hits[0].meta?.source?.messageId, sourceMessageId);
  assert.equal(hits[0].meta?.im?.platform, "wecom", "IM provenance still intact");
  assert.equal(rounds, 1, "one round dispatched, not two");
  close();
});

test("acc-zhiyu-dedup-1 (reverse order): embed arrives first; IM echo collapses and keeps the embed label", async () => {
  let rounds = 0;
  const { zhiyu, imPost, seedRoom, close } = await boot({ onHumanMessage: () => { rounds++; } });
  const { roomId, postWidget, getWidgetMessages } = await seedRoom("去重测试-反向");
  const content = "嵌入窗先到的那句";
  const sourceMessageId = "shared-src-2";

  const embed = await postWidget({ content, sourceMessageId });
  assert.equal(embed.status, 200);
  assert.equal(embed.json.duplicate, undefined);
  assert.equal(embed.json.message.meta?.source?.channel, "embed", "embed lane labels its real channel");

  const im = await imPost(`/api/zhiyu/im-bridge/rooms/${roomId}/messages`, {
    content,
    chatKey: "-1002",
    senderName: "李四",
    platform: "telegram",
    imUserId: "u-2",
    sourceMessageId,
  });
  assert.equal(im.status, 200);
  assert.equal(im.json.duplicate, true);
  assert.equal(im.json.seq, embed.json.message.seq);

  const rows = zhiyu.store.messagesAfter(roomId, 0, {});
  const hits = humanRows(rows, content);
  assert.equal(hits.length, 1, "one row in the stream");
  assert.equal(hits[0].meta?.source?.channel, "embed", "the surviving row keeps its real source channel");
  assert.equal(rounds, 1, "one round dispatched");
  assert.equal(
    zhiyu.store.membersOf(roomId).filter((m) => String(m.ref).startsWith("im_")).length,
    0,
    "IM echo created no guest seat",
  );

  // The embed window's read face also shows the single row with its channel label.
  const got = await getWidgetMessages();
  assert.equal(got.status, 200);
  const visible = (got.json.messages ?? []).filter((m) => m.kind === "human" && m.content === content);
  assert.equal(visible.length, 1);
  assert.equal(visible[0].meta?.source?.channel, "embed");
  close();
});

test("distinct source messages with identical text are NOT collapsed by content", async () => {
  const { zhiyu, imPost, seedRoom, close } = await boot({ onHumanMessage: () => {} });
  const { roomId, postWidget } = await seedRoom("不去重正常消息");
  const content = "好的";

  // Two different source ids through the embed lane → two real messages.
  await postWidget({ content, sourceMessageId: "m-1" });
  await postWidget({ content, sourceMessageId: "m-2" });
  // Two keyless IM messages → two real messages (pre-change behavior).
  await imPost(`/api/zhiyu/im-bridge/rooms/${roomId}/messages`, { content, chatKey: "-1003", senderName: "王五", platform: "wecom", imUserId: "u-3" });
  await imPost(`/api/zhiyu/im-bridge/rooms/${roomId}/messages`, { content, chatKey: "-1003", senderName: "王五", platform: "wecom", imUserId: "u-3" });

  const rows = zhiyu.store.messagesAfter(roomId, 0, {});
  assert.equal(humanRows(rows, content).length, 4, "no content-based over-dedup");

  // Same source id twice within one lane is still one row.
  const again = await imPost(`/api/zhiyu/im-bridge/rooms/${roomId}/messages`, {
    content: "同 ID 重发",
    chatKey: "-1003",
    senderName: "王五",
    platform: "wecom",
    imUserId: "u-3",
    platformMessageId: "im-platform-id-7",
  });
  const replay = await imPost(`/api/zhiyu/im-bridge/rooms/${roomId}/messages`, {
    content: "同 ID 重发",
    chatKey: "-1003",
    senderName: "王五",
    platform: "wecom",
    imUserId: "u-3",
    platformMessageId: "im-platform-id-7",
  });
  assert.equal(again.json.duplicate, undefined);
  assert.equal(replay.json.duplicate, true);
  assert.equal(again.json.seq, replay.json.seq);
  assert.equal(humanRows(zhiyu.store.messagesAfter(roomId, 0, {}), "同 ID 重发").length, 1);
  close();
});

test("cell bridge forwards the bot platform and platform message id as the source identity", async () => {
  const posts = [];
  const bridge = createZhiyuImBridge({
    db: { isDbReady: () => true },
    env: { ...process.env, ZHIYU_IM_BRIDGE_ON: "1", CELL_GATEWAY_SECRET: SECRET },
    fetchImpl: async (url, init) => {
      posts.push({ url: String(url), body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ seq: 1 }), { status: 200 });
    },
  });
  const bot = { id: "b1", name: "企微桥", type: "wecom", ownerEmail: "owner@x", zhiRoomId: "zy_room", enabled: true };
  const ok = await bridge.handleInbound({
    bot,
    chatKey: "-1001",
    senderName: "张三",
    text: "你好",
    imUserId: "u-1",
    sourceMessageId: "wecom-msg-42",
  });
  assert.equal(ok, true);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].body.platform, "wecom", "true platform travels to the room label");
  assert.equal(posts[0].body.sourceMessageId, "wecom-msg-42", "source identity travels for cross-channel dedup");
});