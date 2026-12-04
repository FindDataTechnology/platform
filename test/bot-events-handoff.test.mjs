// bot-events handoff guard (Chatwoot AI reception): the AI must go silent once a
// HUMAN owns the conversation. The only trustworthy signal is the assignee:
//   · assignee.type === "User" — a human owns it.
// `conversationStatus === "pending"` is deliberately NOT a stop condition: on a
// bot inbox Chatwoot writes `pending` on every new conversation, so gating on it
// silenced the AI on the very first message (fixed 2026-11-23; see the long
// comment in server/routes/bot-events.js). The pending case is now a
// MUST-RUN case, asserted below.
// Unassigned / AgentBot-owned / fields-absent all keep today's behaviour.
//
// Runs a real express app on an ephemeral port with the injectable
// ctx.botTurnRunner seam; no network beyond loopback.

import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { registerBotEventRoutes } from "../server/routes/bot-events.js";

const TOKEN = "tok-test";
const BINDING = "binding-1";
const BOT = { id: "bot-1", name: "Reception", enabled: true, fdBotBindingId: BINDING };

let server = null;
let turns = [];

beforeEach(() => {
  process.env.BOTS_EVENTS_TOKEN = TOKEN;
});

afterEach(async () => {
  if (server) await new Promise((r) => server.close(r));
  server = null;
  delete process.env.BOTS_EVENTS_TOKEN;
});

async function start(extra = {}) {
  turns = [];
  const app = express();
  registerBotEventRoutes({
    app,
    db: { listBots: () => [BOT], ...(extra.db ?? {}) },
    ...(extra.ctx ?? {}),
    botTurnRunner: (botId, args) => {
      turns.push({ botId, args });
      return Promise.resolve();
    },
  });
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  return `http://127.0.0.1:${server.address().port}/api/bots/events`;
}

function post(url, envelope) {
  return fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ bindingId: BINDING, chatKey: "chat-1", text: "hi", ...envelope }),
  });
}

test("assignee User → turn NOT run, note handed-off", async () => {
  const url = await start();
  const res = await post(url, { assignee: { id: 42, type: "User" } });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, note: "handed-off" });
  assert.equal(turns.length, 0);
});

test("conversationStatus pending → the turn STILL runs (pending means the AI is serving)", async () => {
  const url = await start();
  const res = await post(url, { conversationStatus: "pending", text: "在吗" });
  assert.equal(res.status, 200);
  // Not handed off: pending is what a bot inbox writes on every new
  // conversation, so treating it as "escalated" silenced the AI on the first
  // message. The turn must run.
  const body = await res.json();
  assert.notEqual(body.note, "handed-off", "pending is not a handoff signal");
  assert.equal(turns.length, 1, "the turn ran");
});

test("assignee null or absent → turn runs as today", async () => {
  const url = await start();
  assert.equal((await post(url, { assignee: null })).status, 200);
  await post(url, {});
  assert.equal(turns.length, 2);
});

test("assignee AgentBot → turn runs as today", async () => {
  const url = await start();
  const res = await post(url, { assignee: { id: 7, type: "AgentBot" } });
  assert.deepEqual(await res.json(), { ok: true });
  assert.equal(turns.length, 1);
});
test("a human agent's outgoing Chatwoot reply relays to the originating channel", async () => {
  const sent = [];
  const url = await start({
    db: {
      prepare: () => ({ get: () => ({ platform: "wecom", chat_key: "chat-9", bot_id: "wecom-bot" }) }),
    },
    ctx: { botSendTo: (botId, chatKey, text) => { sent.push({ botId, chatKey, text }); return Promise.resolve(); } },
  });
  const res = await post(url, {
    platform: "chatwoot",
    chatKey: "3:12",
    direction: "outgoing",
    text: "人工回复：已退款",
    senderName: "Agent",
  });
  assert.deepEqual(await res.json(), { ok: true, note: "relayed" });
  assert.deepEqual(sent, [{ botId: "wecom-bot", chatKey: "chat-9", text: "人工回复：已退款" }]);
  assert.equal(turns.length, 0, "a human reply never runs an AI turn");
});

test("an outgoing reply for an unbridged conversation is ignored", async () => {
  const sent = [];
  const url = await start({
    db: { prepare: () => ({ get: () => undefined }) },
    ctx: { botSendTo: (...a) => { sent.push(a); return Promise.resolve(); } },
  });
  const res = await post(url, { platform: "chatwoot", chatKey: "9:99", direction: "outgoing", text: "hi" });
  assert.deepEqual(await res.json(), { ok: true, note: "outgoing ignored" });
  assert.deepEqual(sent, []);
});

test("a booting cell answers 503 so fd-bot retries instead of losing the message", async () => {
  // 2026-12-01 20:11: a real WeCom message landed ~12s into boot, the platform
  // answered 200, fd-bot marked it delivered, and nothing ever answered. The
  // honest answer while the runtime is not up is 503 — fd-bot has retry/backoff.
  const url = await start({ ctx: { ready: { dsh: false } } });
  const res = await post(url, { text: "你好" });
  assert.equal(res.status, 503);
  assert.equal(turns.length, 0, "no turn may start on a cell that is still booting");
});

test("a replayed platform message is acknowledged without running a second turn", async () => {
  // fd-bot resends when it cannot tell if the first delivery landed. The same
  // (binding, platform message) must not produce two answers.
  const seen = new Set();
  const url = await start({
    db: {
      claimBotEvent: (_binding, id) => {
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      },
    },
  });
  const first = await post(url, { platformMessageId: "m-1", text: "你好" });
  assert.equal(first.status, 200);
  assert.equal(turns.length, 1);
  const second = await post(url, { platformMessageId: "m-1", text: "你好" });
  assert.equal(second.status, 200);
  assert.deepEqual(await second.json(), { ok: true, note: "duplicate" });
  assert.equal(turns.length, 1, "the replay must not start a second turn");
});

// ── fix-bot-delivery-ack-honesty ─────────────────────────────────────────────
// A claim is written before the work so a true replay cannot run twice. But
// any answer that makes fd-bot RETRY must drop that claim first — otherwise the
// retry lands on its own dedupe row, is acknowledged as a duplicate, and the
// message is lost forever.

test("a retryable bridge failure releases its claim so the redelivery is reprocessed", async () => {
  const claimed = new Set();
  const bound = { ...BOT, zhiRoomId: "room-1" };
  let calls = 0;
  const url = await start({
    db: {
      listBots: () => [bound],
      claimBotEvent: (_b, id) => {
        if (claimed.has(id)) return false;
        claimed.add(id);
        return true;
      },
      releaseBotEvent: (_b, id) => claimed.delete(id),
    },
    ctx: {
      zhiyuImBridge: {
        async handleInbound() {
          calls += 1;
          if (calls === 1) {
            const e = new Error("gateway unreachable");
            e.retryable = true;
            throw e;
          }
          return true;
        },
      },
    },
  });
  const first = await post(url, { platformMessageId: "m-retry", text: "hi" });
  assert.equal(first.status, 503);
  assert.equal(claimed.has("m-retry"), false, "the claim must be released before asking fd-bot to retry");
  const second = await post(url, { platformMessageId: "m-retry", text: "hi" });
  assert.equal(second.status, 200);
  assert.deepEqual(await second.json(), { ok: true, via: "bridge" });
  assert.equal(calls, 2, "the redelivery must reach the bridge, not be swallowed as a duplicate");
});

test("a human reply whose sendTo fails answers 503 so fd-bot retries", async () => {
  const claimed = new Set();
  const url = await start({
    db: {
      prepare: () => ({ get: () => ({ platform: "wecom", chat_key: "chat-9", bot_id: "wecom-bot" }) }),
      claimBotEvent: (_b, id) => {
        if (claimed.has(id)) return false;
        claimed.add(id);
        return true;
      },
      releaseBotEvent: (_b, id) => claimed.delete(id),
    },
    ctx: { botSendTo: () => Promise.reject(new Error("channel down")) },
  });
  const res = await post(url, {
    platformMessageId: "m-human",
    platform: "chatwoot",
    chatKey: "3:12",
    direction: "outgoing",
    text: "已退款",
  });
  assert.equal(res.status, 503, "a 200 here tells fd-bot the human's reply was delivered");
  assert.equal(claimed.has("m-human"), false, "the claim must be released for the retry");
});

test("a media-only inbound is not acknowledged as delivered", async () => {
  const url = await start();
  const res = await post(url, { media: [{ url: "https://x/img.png", kind: "image" }], text: "" });
  assert.equal(res.status, 415);
  assert.equal(turns.length, 0, "no text turn runs for a media-only message");
});
