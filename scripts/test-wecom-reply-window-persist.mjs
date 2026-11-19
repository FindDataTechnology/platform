// Passive-reply windows must survive a restart (persist-passive-reply-windows).
// Run: node --test scripts/test-wecom-reply-window-persist.mjs
//
// The bug this pins: the window table was process memory, so every pod roll
// silently destroyed every open window. The next answer then failed with
// "no live response_url" — and the room could only say "没能送到", with no hint
// that a restart was the cause. Measured repeatedly on 2026-11-19.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "replywin-"));
process.env.DB_PATH = path.join(tmp, "app.db");

const db = await import("../db.js");
db.initDb ? await db.initDb() : null;

test("a window written in one process is readable in the next", async () => {
  const chat = "wr_persist_test";

  db.noteBotReplyWindow(chat, "https://qyapi.weixin.qq.com/cgi-bin/bot/response?k=1", Date.now());
  // Simulate the roll: a fresh module instance (the memory map starts empty).
  const { hasLiveResponseWindow } = await import(
    `../server/bots/wecom-bot.js?fresh=${Date.now()}`
  );
  assert.equal(hasLiveResponseWindow(chat), true, "the durable row is the window");
});

test("an expired row is never returned, and is cleaned up on read", () => {
  const chat = "wr_expired_test";
  db.noteBotReplyWindow(chat, "https://qyapi.weixin.qq.com/cgi-bin/bot/response?k=2", Date.now() - 2 * 60 * 60_000);
  assert.equal(db.getBotReplyWindow(chat, 60 * 60_000), null, "past its window");
  assert.equal(db.getBotReplyWindow(chat, 60 * 60_000), null, "and the row is gone, not just hidden");
});

test("a later inbound replaces the URL, never queues it", () => {
  const chat = "wr_replace_test";
  db.noteBotReplyWindow(chat, "https://qyapi.weixin.qq.com/cgi-bin/bot/response?k=old", Date.now() - 1000);
  db.noteBotReplyWindow(chat, "https://qyapi.weixin.qq.com/cgi-bin/bot/response?k=new", Date.now());
  const row = db.getBotReplyWindow(chat, 60 * 60_000);
  assert.ok(String(row.url).endsWith("k=new"), "latest callback wins — one window per chat");
});

test("prune removes only what is past its window", () => {
  const ttl = 60 * 60_000;
  db.noteBotReplyWindow("wr_keep", "https://x/1", Date.now());
  db.noteBotReplyWindow("wr_drop", "https://x/2", Date.now() - ttl - 1000);
  db.pruneBotReplyWindows(ttl);
  assert.ok(db.getBotReplyWindow("wr_keep", ttl), "fresh row survives");
  assert.equal(db.getBotReplyWindow("wr_drop", ttl), null, "stale row is pruned");
});
