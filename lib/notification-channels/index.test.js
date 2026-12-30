import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { builtinChannels, channelAvailability, configureChannelRuntime, deliver, getChannel } from "./index.js";
import { BROADCAST_LEDGER_DDL, createNotificationStore } from "../broadcast-store.js";

function freshStore() {
  const data = mkdtempSync(join(tmpdir(), "fd-channels-"));
  const db = new DatabaseSync(join(data, "app.db"));
  db.exec(BROADCAST_LEDGER_DDL);
  db.exec(`CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY, broadcast_id TEXT, recipient_kind TEXT NOT NULL, recipient_id TEXT NOT NULL,
    source TEXT NOT NULL, ref_json TEXT, action_json TEXT, title TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '', state TEXT NOT NULL DEFAULT 'unread', created_at TEXT NOT NULL,
    acted_at TEXT, acted_by TEXT)`);
  return {data, db, store: createNotificationStore({db})};
}

test("builtin notification channels cover native/generic transports plus IM and Zhiyu", () => {
  assert.deepEqual(builtinChannels.map((c) => c.id), ["websocket", "sse", "inbox", "email", "webhook", "im", "zhiyu"]);
  assert.equal(getChannel("mattermost"), undefined);
  assert.ok(getChannel("inbox").capabilities.includes("persistent"));
  assert.ok(getChannel("im").capabilities.includes("im"));
  assert.ok(getChannel("zhiyu").capabilities.includes("internal_comm"));
});

test("unconfigured channels are honestly skipped, never claimed as sent", async () => {
  configureChannelRuntime({notifyStore: null, broadcastWs: null, sseClients: null, env: {}});
  const out = await deliver({id: "m0", event: "task.completed", payload: {}}, ["inbox", "websocket", "email", "webhook", "sse", "im", "zhiyu"]);
  assert.equal(out.overallSuccess, false);
  for (const r of out.results) {
    assert.equal(r.success, false, r.channelId);
    assert.equal(r.skipped, true, r.channelId);
    assert.equal(r.error.code, "not_configured", r.channelId);
  }
});

test("inbox channel really persists into the notification store", async () => {
  const {data, store} = freshStore();
  try {
    configureChannelRuntime({notifyStore: store, env: {NOTIFY_OWNER_EMAIL: "owner@test"}});
    const out = await deliver({id: "m1", event: "task.completed", payload: {title: "done", summary: "all good"}}, ["inbox"]);
    assert.equal(out.overallSuccess, true);
    const rows = store.listFor({recipientKind: "user", recipientId: "owner@test"});
    assert.equal(rows.length, 1);
    assert.equal(rows[0].title, "done");
    assert.equal(rows[0].source, "notify");
  } finally {
    rmSync(data, {recursive: true, force: true});
  }
});

test("websocket and sse reach wired clients", async () => {
  const wsSeen = [];
  const sseFrames = [];
  configureChannelRuntime({
    broadcastWs: (msg) => { wsSeen.push(msg); return 2; },
    sseClients: new Set([{write: (f) => sseFrames.push(f)}, {write: (f) => sseFrames.push(f)}]),
    env: {},
  });
  const out = await deliver({id: "m2", event: "agent.error", payload: {error: "boom"}}, ["websocket", "sse"]);
  assert.equal(out.overallSuccess, true);
  assert.equal(wsSeen.length, 1);
  assert.equal(out.results[0].sockets, 2);
  assert.equal(sseFrames.length, 2);
  assert.ok(sseFrames[0].startsWith("event: notification"));
});

test("webhook channel POSTs with an HMAC signature", async () => {
  const calls = [];
  configureChannelRuntime({
    env: {NOTIFY_WEBHOOK_URL: "http://hook.test/x", NOTIFY_WEBHOOK_SECRET: "s3cret"},
    fetchImpl: async (url, opts) => { calls.push({url, opts}); return {ok: true, status: 200}; },
  });
  const out = await deliver({id: "m3", event: "knowledge.published", payload: {title: "t"}}, ["webhook"]);
  assert.equal(out.overallSuccess, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://hook.test/x");
  assert.match(calls[0].opts.headers["x-fd-signature"], /^[0-9a-f]{64}$/);
});

test("im channel sends through fd-bot bindings, honors payload destination and reports refusals", async () => {
  const calls = [];
  configureChannelRuntime({
    env: {
      FD_BOT_URL: "http://fd-bot.test",
      FD_BOT_SECRET: "fd-secret",
      NOTIFY_IM_BINDING_ID: "bind-env",
      NOTIFY_IM_CHAT_KEY: "chat-env",
    },
    fetchImpl: async (url, opts) => {
      calls.push({url, headers: opts.headers, body: JSON.parse(opts.body)});
      const body = JSON.parse(opts.body);
      if (body.bindingId === "bind-refused") {
        return {ok: true, status: 200, text: async () => JSON.stringify({ok: false, failure: "invalid-credentials", detail: "bad token"})};
      }
      return {ok: true, status: 200, text: async () => JSON.stringify({ok: true, platform: "feishu"})};
    },
  });
  const availability = channelAvailability();
  assert.equal(availability.im.available, true);
  assert.equal(availability.im.reason, null);

  const envOut = await deliver({id: "im-1", event: "custom", payload: {title: "T", summary: "S"}}, ["im"]);
  assert.equal(envOut.overallSuccess, true);
  assert.equal(calls[0].url, "http://fd-bot.test/v1/send");
  assert.equal(calls[0].headers["x-fd-bot-internal-token"], "fd-secret");
  assert.equal(calls[0].headers.authorization, "Bearer fd-secret");
  assert.deepEqual(calls[0].body, {bindingId: "bind-env", chatKey: "chat-env", text: "T\nS"});
  assert.equal(envOut.results[0].platform, "feishu");

  const payloadOut = await deliver({
    id: "im-2",
    event: "custom",
    payload: {title: "T", summary: "S", botBindingId: "bind-payload", chatKey: "chat-payload"},
  }, ["im"]);
  assert.equal(payloadOut.overallSuccess, true);
  assert.deepEqual(calls[1].body, {bindingId: "bind-payload", chatKey: "chat-payload", text: "T\nS"});

  const refused = await deliver({
    id: "im-3",
    event: "custom",
    payload: {title: "T", botBindingId: "bind-refused", chatKey: "chat-payload"},
  }, ["im"]);
  assert.equal(refused.overallSuccess, false);
  assert.equal(refused.results[0].success, false);
  assert.equal(refused.results[0].skipped, false);
  assert.equal(refused.results[0].error.code, "invalid-credentials");
  assert.equal(refused.results[0].error.retryable, false);
  configureChannelRuntime({env: {}, fetchImpl: null});
});

test("zhiyu channel projects into a room through the shared comm adapter and reports failures honestly", async () => {
  const calls = [];
  configureChannelRuntime({
    env: {
      CELL_GATEWAY_SECRET: "cell-secret",
      CELL_USER_EMAIL: "owner@test",
      GATEWAY_INTERNAL_URL: "http://gateway.test",
      NOTIFY_ZHIYU_ROOM_ID: "room-env",
    },
    fetchImpl: async (url, opts) => {
      calls.push({url, headers: opts.headers, body: JSON.parse(opts.body)});
      if (url.includes("/rooms/room-fail/")) {
        return {ok: false, status: 500, text: async () => JSON.stringify({error: "projection down"})};
      }
      return {ok: true, status: 200, text: async () => JSON.stringify({ok: true, seq: 7, duplicate: false})};
    },
  });
  const availability = channelAvailability();
  assert.equal(availability.zhiyu.available, true);
  assert.equal(availability.zhiyu.reason, null);

  const envOut = await deliver({id: "zy-1", event: "custom", payload: {title: "告警", summary: "监控内容"}}, ["zhiyu"]);
  assert.equal(envOut.overallSuccess, true);
  assert.equal(calls[0].url, "http://gateway.test/api/zhiyu/comm/rooms/room-env/messages");
  assert.equal(calls[0].headers["x-cloud-gateway-secret"], "cell-secret");
  assert.equal(calls[0].headers["x-actor-email"], "owner@test");
  assert.equal(calls[0].body.messageId, "zy-1");
  assert.equal(calls[0].body.form, "alert");
  assert.equal(calls[0].body.content, "[custom] 告警\n\n监控内容");
  assert.deepEqual(calls[0].body.refs, ["zhiyu_room:room-env"]);
  assert.equal(envOut.results[0].roomId, "room-env");
  assert.equal(envOut.results[0].seq, 7);

  const overrideOut = await deliver({
    id: "zy-2",
    event: "custom",
    payload: {title: "告警", zhiyuRoomId: "room-payload"},
  }, ["zhiyu"]);
  assert.equal(overrideOut.overallSuccess, true);
  assert.equal(calls[1].body.content, "[custom] 告警");
  assert.deepEqual(calls[1].body.refs, ["zhiyu_room:room-payload"]);

  const failed = await deliver({
    id: "zy-3",
    event: "custom",
    payload: {title: "告警", zhiyuRoomId: "room-fail"},
  }, ["zhiyu"]);
  assert.equal(failed.overallSuccess, false);
  assert.equal(failed.results[0].success, false);
  assert.equal(failed.results[0].skipped, false);
  assert.equal(failed.results[0].error.code, "zhiyu_delivery_failed");
  assert.match(failed.results[0].error.message, /projection down/);
  configureChannelRuntime({env: {}, fetchImpl: null});
});

test("channelAvailability reports im/zhiyu readiness from their real configuration", () => {
  configureChannelRuntime({env: {}, fetchImpl: null});
  let availability = channelAvailability();
  assert.equal(availability.im.available, false);
  assert.match(availability.im.reason, /FD_BOT_URL\/FD_BOT_SECRET/);
  assert.equal(availability.zhiyu.available, false);
  assert.match(availability.zhiyu.reason, /CELL_GATEWAY_SECRET\/CELL_USER_EMAIL/);
  configureChannelRuntime({
    env: {
      FD_BOT_URL: "http://fd-bot.test",
      FD_BOT_SECRET: "s",
      CELL_GATEWAY_SECRET: "g",
      CELL_USER_EMAIL: "owner@test",
    },
    fetchImpl: async () => ({ok: true, status: 200, text: async () => "{}"}),
  });
  availability = channelAvailability();
  assert.equal(availability.im.available, true);
  assert.equal(availability.zhiyu.available, true);
  configureChannelRuntime({env: {}, fetchImpl: null});
});

test("retired mattermost channel is an unknown channel, never a success", async () => {
  configureChannelRuntime({env: {}});
  const out = await deliver({id: "m4", event: "task.completed", payload: {title: "done"}}, ["mattermost"]);
  assert.equal(out.overallSuccess, false);
  assert.equal(out.results[0].success, false);
  assert.equal(out.results[0].skipped, true);
  assert.equal(out.results[0].error.code, "unknown_channel");
});
