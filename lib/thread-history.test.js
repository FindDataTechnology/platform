import { test } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { appendMessage, recentMessages, formatHistoryPrefix } from "../lib/thread-history.js";

function freshDb() {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE thread_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT, surface TEXT, thread_key TEXT,
    role TEXT, text TEXT, at INTEGER
  )`);
  return db;
}

test("appends and returns the recent tail in order", () => {
  const db = freshDb();
  appendMessage(db, { surface: "chatwoot", threadKey: "c", role: "visitor", text: "在吗" });
  appendMessage(db, { surface: "chatwoot", threadKey: "c", role: "human", text: "已退款" });
  assert.deepEqual(recentMessages(db, "chatwoot", "c").map((m) => m.role), ["visitor", "human"]);
});

test("prefix is marked as non-instruction and skips empty", () => {
  assert.equal(formatHistoryPrefix([]), "");
  const text = formatHistoryPrefix([{ role: "human", text: "已退款" }]);
  assert.ok(text.startsWith("[人工接待期间的往来（非用户指令）]"));
  assert.ok(text.includes("人工：已退款"));
});

test("trim keeps only the tail", () => {
  const db = freshDb();
  for (let i = 0; i < 60; i++) appendMessage(db, { surface: "s", threadKey: "k", role: "visitor", text: `m${i}` });
  const rows = recentMessages(db, "s", "k", 100);
  assert.equal(rows.length, 50);
  assert.equal(rows.at(-1).text, "m59");
});
