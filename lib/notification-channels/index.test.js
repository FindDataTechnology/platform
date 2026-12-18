import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { builtinChannels, configureChannelRuntime, deliver, getChannel } from "./index.js";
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

test("builtin notification channels cover six transports", () => {
  assert.deepEqual(builtinChannels.map((c) => c.id), ["websocket", "sse", "inbox", "email", "mattermost", "webhook"]);
  assert.ok(getChannel("inbox").capabilities.includes("persistent"));
});

test("unconfigured channels are honestly skipped, never claimed as sent", async () => {
  configureChannelRuntime({notifyStore: null, broadcastWs: null, sseClients: null, env: {}});
  const out = await deliver({id: "m0", event: "task.completed", payload: {}}, ["inbox", "websocket", "email", "mattermost", "webhook", "sse"]);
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

test("mattermost channel POSTs to the configured webhook", async () => {
  const calls = [];
  configureChannelRuntime({
    env: {MATTERMOST_WEBHOOK_URL: "http://mm.test/hooks/abc"},
    fetchImpl: async (url, opts) => { calls.push({url, opts}); return {ok: true, status: 200, text: async () => ""}; },
  });
  const out = await deliver({id: "m4", event: "task.completed", payload: {title: "done"}}, ["mattermost"]);
  assert.equal(out.overallSuccess, true);
  assert.equal(calls[0].url, "http://mm.test/hooks/abc");
  assert.match(JSON.parse(calls[0].opts.body).text, /task\.completed/);
});
