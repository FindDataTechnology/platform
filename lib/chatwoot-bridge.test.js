import { test } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { handoffToChatwoot, ensureContact } from "../lib/chatwoot-bridge.js";
import { resolveIdentity } from "../lib/channel-identity.js";
import { ownershipOf } from "../lib/conversation-thread.js";

function freshDb() {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE channel_identity (platform TEXT, chat_key TEXT, room_id TEXT, conversation_id TEXT, created_at INTEGER, unbound_at INTEGER, PRIMARY KEY(platform,chat_key))`);
  db.exec(`CREATE TABLE conversation_threads (surface TEXT, thread_key TEXT, owner_kind TEXT DEFAULT 'unassigned', owner_ref TEXT, window_json TEXT, history_ref TEXT, created_at INTEGER, updated_at INTEGER, PRIMARY KEY(surface,thread_key))`);
  db.exec(`CREATE TABLE thread_ownership_events (id INTEGER PRIMARY KEY AUTOINCREMENT, surface TEXT, thread_key TEXT, from_kind TEXT, to_kind TEXT, to_ref TEXT, actor TEXT, reason TEXT, at INTEGER)`);
  db.exec(`CREATE TABLE thread_bridges (chatwoot_account TEXT, conversation_id TEXT, platform TEXT, chat_key TEXT, bot_id TEXT, created_at INTEGER, PRIMARY KEY(chatwoot_account,conversation_id))`);
  return db;
}

const BOT = {
  id: "support-1",
  type: "chatwoot",
  credentials: { baseUrl: "https://desk.example", apiToken: "t", accountId: "1", inboxId: 3, assigneeId: 7 },
};

function fakeFetch(log) {
  return async (url, init) => {
    log.push({ url, method: init?.method ?? "GET", body: init?.body });
    const u = String(url);
    if (u.endsWith("/contacts") && init?.method === "POST") return json({ error: "exists" }, 422);
    if (u.includes("/contacts/search")) return json({ payload: [{ id: 11, identifier: "paas:wecom:chat-1" }] });
    if (u.endsWith("/conversations") && init?.method === "POST") return json({ id: 22 });
    if (u.includes("/custom_attributes")) return json({});
    if (u.includes("/assignments")) return json({ id: 1, assignee_id: 7 });
    return json({}, 404);
  };
}
function json(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) };
}

test("bridges a WeCom chat into Chatwoot and records ownership + mapping", async () => {
  const db = freshDb();
  const log = [];
  const r = await handoffToChatwoot(db, {
    platform: "wecom",
    chatKey: "chat-1",
    senderName: "访客",
    supportBot: BOT,
    sourceBotId: "wecom-1",
    summary: "客户在问退款",
    fetchImpl: fakeFetch(log),
  });
  assert.equal(r.ok, true);
  assert.equal(r.conversationId, "22");
  assert.deepEqual(ownershipOf(db, "wecom", "chat-1"), { ownerKind: "human", ownerRef: "22" });
  assert.deepEqual(resolveIdentity(db, "wecom", "chat-1"), { roomId: null, conversationId: "22" });
  const bridgeRow = db.prepare("SELECT platform, bot_id FROM thread_bridges WHERE conversation_id='22'").get();
  assert.equal(bridgeRow.platform, "wecom");
  assert.equal(bridgeRow.bot_id, "wecom-1");
  assert.ok(log.some((c) => c.url.includes("/assignments")));
});

test("ensureContact reuses an existing contact on 422", async () => {
  const log = [];
  const id = await ensureContact({ base: "https://desk.example", token: "t", accountId: "1", inboxId: 3, identifier: "paas:telegram:x", name: null, fetchImpl: fakeFetch(log) });
  assert.equal(id, 11);
});

test("fails closed with no support bot", async () => {
  await assert.rejects(
    handoffToChatwoot(freshDb(), { platform: "wecom", chatKey: "c", supportBot: null, fetchImpl: fakeFetch([]) }),
    /no support chatwoot bot/,
  );
});
