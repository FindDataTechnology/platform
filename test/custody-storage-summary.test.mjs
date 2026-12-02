// GET /api/storage/summary (customer-data-custody P5.1).
//
// The contract: the summary must reconcile with what was actually seeded —
// row counts exactly, file bytes from stat — and its reclaimable figure must
// be the same retention plan the preview would return, not a second opinion.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import Database from "better-sqlite3";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "custody-summary-"));
fs.mkdirSync(path.join(root, "data", "resources-store", "files"), { recursive: true });
fs.writeFileSync(path.join(root, "data", "resources-store", "files", "a.txt"), "attachment"); // 10 bytes
fs.mkdirSync(path.join(root, "dsh", "sessions", "ws", "chat-1"), { recursive: true });
fs.writeFileSync(path.join(root, "dsh", "sessions", "ws", "chat-1", "t.jsonl"), "hello\n"); // 6 bytes
fs.mkdirSync(path.join(root, "dsh", "sessions", "ws", "cron-jobB--1"), { recursive: true });
fs.writeFileSync(path.join(root, "dsh", "sessions", "ws", "cron-jobB--1", "c.jsonl"), "cron"); // 4 bytes

const db = new Database(path.join(root, "data", "app.db"));
db.exec(`CREATE TABLE chat_sessions (id TEXT PRIMARY KEY, title TEXT, created_at TEXT, updated_at TEXT, workspace TEXT)`);
db.exec(`CREATE TABLE chat_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content TEXT, seq INTEGER, created_at TEXT, blocks TEXT)`);
const nowIso = new Date().toISOString();
const oldIso = "2019-01-02T00:00:00Z";
// old chat session -> doomed by a 1-day chat window
db.prepare("INSERT INTO chat_sessions VALUES (?,?,?,?,?)").run("chat-1", "hello", oldIso, oldIso, "/ws");
db.prepare("INSERT INTO chat_messages (session_id, role, content, seq, created_at, blocks) VALUES (?,?,?,?,?,?)")
  .run("chat-1", "user", "你好", 1, oldIso, null); // LENGTH = 2 chars
// recent cron session -> survives
db.prepare("INSERT INTO chat_sessions VALUES (?,?,?,?,?)").run("cron-jobA--1", "cron", nowIso, nowIso, "/ws");
db.prepare("INSERT INTO chat_messages (session_id, role, content, seq, created_at, blocks) VALUES (?,?,?,?,?,?)")
  .run("cron-jobA--1", "assistant", "hi", 1, nowIso, null);
// old cron session -> doomed; its transcripts follow the delete
db.prepare("INSERT INTO chat_sessions VALUES (?,?,?,?,?)").run("cron-jobB--1", "cron", oldIso, oldIso, "/ws");

process.env.PLATFORM_DATA_DIR = path.join(root, "data");
process.env.CELL_ID = "cell-summary";
const { registerCustodyRoutes, resetUsageCache, forgetUsageMemory } = await import("../server/routes/custody.js");
const { writePolicy, readPolicy, planPrune } = await import("../server/custody-retention.js");

writePolicy({ kind: "chat", windowDays: 1 }, db);
writePolicy({ kind: "cron", windowDays: 1 }, db);

const listen = (requireAdmin) => {
  const app = express();
  app.use(express.json());
  registerCustodyRoutes({ app, requireAdmin, db });
  const server = app.listen(0);
  return new Promise((r) => server.once("listening", () => r({ server, base: `http://127.0.0.1:${server.address().port}` })));
};

const admin = await listen(() => true);
const denied = await listen((_req, res) => { res.status(403).json({ error: "admin only" }); return false; });

test("summary reconciles with the seeded rows/files and the retention plan", async () => {
  const res = await fetch(`${admin.base}/api/storage/summary`);
  assert.equal(res.status, 200);
  const body = await res.json();

  // usage: row counts exact, file bytes exactly what was written.
  assert.deepEqual(body.usage.chat, { sessions: 1, messages: 1, bytes: 2 });
  assert.deepEqual(body.usage.cron, { sessions: 2, messages: 1, bytes: 2 });
  assert.deepEqual(body.usage.bot, { sessions: 0, messages: 0, bytes: 0 });
  assert.deepEqual(body.usage.transcripts, { bytes: 10, files: 2 }); // hello\n + cron
  assert.deepEqual(body.usage.resources, { bytes: 10, files: 1 }); // attachment

  // reclaimable IS the retention plan, field for field.
  const plan = planPrune(readPolicy(db), db);
  assert.equal(body.reclaimable.sessions, plan.sessions.length);
  assert.equal(body.reclaimable.sessions, 2); // chat-1 + cron-jobB--1
  assert.equal(body.reclaimable.messages, plan.messages);
  assert.equal(body.reclaimable.bytes, plan.bytes);
  assert.deepEqual(body.reclaimable.byKind, plan.byKind);
  assert.equal(body.reclaimable.transcripts, plan.transcripts.length);
  assert.equal(body.reclaimable.transcripts, 1);
  assert.equal(body.reclaimable.transcriptsBytes, 4); // cron-jobB--1/c.jsonl

  // backup section: no run yet, and the tolerance note is present.
  assert.equal(body.backup.lastRun, null);
  assert.equal(body.backup.enabled, false);
  assert.equal(typeof body.method.tolerance, "string");
  assert.ok(body.method.tolerance.length > 0);
  assert.equal(body.cellId, "cell-summary");
});

test("summary is admin-gated (non-admin 403)", async () => {
  const res = await fetch(`${denied.base}/api/storage/summary`);
  assert.equal(res.status, 403);
});

// The walk is expensive (29k files on a heavy cell): inside the TTL a repeat
// call must reuse the cached numbers, not re-walk the tree. A file written
// after the first call therefore stays invisible until the cache resets.
test("repeat calls reuse cached dir usage until reset", async () => {
  const summary = async () => (await fetch(`${admin.base}/api/storage/summary`)).json();
  resetUsageCache();
  const first = await summary();
  assert.deepEqual(first.usage.transcripts, { bytes: 10, files: 2 });

  fs.writeFileSync(path.join(root, "dsh", "sessions", "ws", "chat-1", "late.jsonl"), "xxxxx"); // +5 bytes
  const second = await summary();
  assert.deepEqual(second.usage.transcripts, { bytes: 10, files: 2 }); // cached: no re-walk inside TTL

  resetUsageCache();
  const third = await summary();
  assert.deepEqual(third.usage.transcripts, { bytes: 15, files: 3 }); // fresh walk sees the new file
});

// Persistence is what makes a RESTART warm: after one completed walk, dropping
// all memory (as a process restart does) still serves the exact snapshot instantly.
test("a persisted snapshot survives a restart so the next call is instant and exact", async () => {
  resetUsageCache();
  const before = await (await fetch(`${admin.base}/api/storage/summary`)).json();
  assert.deepEqual(before.usage.transcripts, { bytes: 15, files: 3 }); // 6+4+5, tree from earlier tests
  assert.ok(fs.existsSync(path.join(root, "data", ".custody-usage.json")), "usage snapshot was not persisted");

  forgetUsageMemory(); // simulate a restart: disk snapshot remains, memory is gone
  const t0 = performance.now();
  const after = await (await fetch(`${admin.base}/api/storage/summary`)).json();
  const ms = performance.now() - t0;
  assert.ok(ms < 500, `restart call took ${ms.toFixed(0)}ms (must be < 500ms)`);
  assert.deepEqual(after.usage.transcripts, { bytes: 15, files: 3 });
  assert.equal(after.usage.transcripts.pending, undefined);
});

// The cold-path contract the fix exists for: a first-ever call must return
// fast (<2s) even though the walk is still running, with a LABELED lower-bound
// partial — never a fabricated zero and never a 39s hang — and the background
// walk must then fill in the exact total.
test("cold call returns fast with a labeled partial, then the background walk completes it", async () => {
  // Build a tree big enough that the walk cannot finish inside a tiny budget.
  const big = path.join(root, "dsh", "sessions", "ws", "big-chat");
  fs.mkdirSync(big, { recursive: true });
  for (let i = 0; i < 20000; i += 1) fs.writeFileSync(path.join(big, `f${i}.jsonl`), "x".repeat(20));

  resetUsageCache();
  process.env.CUSTODY_COLD_WAIT_MS = "1"; // force the partial path deterministically
  const t0 = performance.now();
  const pending = fetch(`${admin.base}/api/storage/summary`).then((r) => r.json());
  // Tick while the request is in flight; a blocking walk would stall these.
  let slowest = 0;
  for (let i = 0; i < 30; i += 1) {
    const s = performance.now();
    await new Promise((r) => setImmediate(r));
    slowest = Math.max(slowest, performance.now() - s);
  }
  const cold = await pending;
  const coldMs = performance.now() - t0;

  assert.ok(coldMs < 2000, `cold summary took ${coldMs.toFixed(0)}ms (must be < 2000ms)`);
  // Honest partial: flagged, and the tolerance says it is still computing.
  assert.equal(cold.usage.transcripts.pending, true);
  assert.ok(cold.usage.transcripts.files >= 0);
  assert.match(cold.method.tolerance, /进行中/);
  assert.ok(slowest < 100, `event loop stalled ${slowest.toFixed(1)}ms during cold summary`);

  // The background walk keeps running; a later call sees the exact total.
  let final;
  for (let i = 0; i < 200; i += 1) {
    const body = await (await fetch(`${admin.base}/api/storage/summary`)).json();
    if (body.usage.transcripts.pending !== true) { final = body; break; }
    await new Promise((r) => setTimeout(r, 50));
  }
  delete process.env.CUSTODY_COLD_WAIT_MS;
  assert.ok(final, "background walk did not complete within 10s");
  assert.deepEqual(final.usage.transcripts, { bytes: 6 + 4 + 5 + 20000 * 20, files: 20003 });
});

test.after(() => {
  admin.server.close();
  denied.server.close();
  // The cold-walk fixture is 20k files: not something to leak into tmpdir.
  try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* best effort */ }
});
