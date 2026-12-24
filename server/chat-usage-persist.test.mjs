// server/chat-usage-persist.test.mjs
// Tests for chat usage and speaker persistence (conversation-multi-agent-ux 1.4)

import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

// Test utilities
let testDir;
let originalDbPath;
let db;
let chatHistory;

async function setupTestDb() {
  // Set a temporary DB path BEFORE importing db.js: db.js binds
  // DEFAULT_DB_PATH from process.env at module evaluation time.
  process.env.DB_PATH = join(testDir, "test-app.db");
  // Import the modules under test after DB_PATH is in place.
  db = await import("../db.js");
  chatHistory = await import("../chat-history.js");
  // Re-init the database
  db.initDb();
  // Wait a bit for initialization
}

function teardownTestDb() {
  if (originalDbPath) {
    process.env.DB_PATH = originalDbPath;
  } else {
    delete process.env.DB_PATH;
  }
}

describe("chat-usage-persist: chat_messages.meta column migration", () => {
  before(async () => {
    testDir = await mkdtemp(join(tmpdir(), "chat-persist-test-"));
    originalDbPath = process.env.DB_PATH;
    await setupTestDb();
    // Wait for DB to be ready
    await new Promise((r) => setTimeout(r, 100));
  });

  after(async () => {
    teardownTestDb();
    await rm(testDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    // Clear chat_messages and chat_sessions for each test
    if (db.isDbReady()) {
      const d = db.getDb();
      d.prepare("DELETE FROM chat_messages").run();
      d.prepare("DELETE FROM chat_sessions").run();
    }
  });

  it("migration adds meta column to chat_messages (idempotent on re-run)", () => {
    assert.ok(db.isDbReady(), "DB should be ready");
    const cols = db
      .getDb()
      .prepare("PRAGMA table_info(chat_messages)")
      .all()
      .map((c) => c.name);
    assert.ok(cols.includes("meta"), "chat_messages should have meta column after migration v157");
    // Verify it's nullable TEXT
    const metaCol = db
      .getDb()
      .prepare("PRAGMA table_info(chat_messages)")
      .all()
      .find((c) => c.name === "meta");
    assert.strictEqual(metaCol.type, "TEXT", "meta column should be TEXT");
    assert.strictEqual(metaCol.notnull, 0, "meta column should be nullable");
  });

  it("second initDb does not throw on duplicate column (idempotent)", () => {
    // Re-init should not throw
    assert.doesNotThrow(() => {
      db.initDb();
    });
    const cols = db
      .getDb()
      .prepare("PRAGMA table_info(chat_messages)")
      .all()
      .map((c) => c.name);
    assert.ok(cols.includes("meta"), "meta column should still exist after re-init");
  });
});

describe("chat-usage-persist: recordMessage writes meta", () => {
  before(async () => {
    testDir = await mkdtemp(join(tmpdir(), "chat-persist-test-"));
    originalDbPath = process.env.DB_PATH;
    setupTestDb();
    await new Promise((r) => setTimeout(r, 100));
  });

  after(async () => {
    teardownTestDb();
    await rm(testDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    if (db.isDbReady()) {
      const d = db.getDb();
      d.prepare("DELETE FROM chat_messages").run();
      d.prepare("DELETE FROM chat_sessions").run();
    }
  });

  it("recordMessage accepts meta and persists it as JSON", () => {
    const sessionId = "test-session-1";
    const meta = {
      speaker: { kind: "preset", id: "preset-1", name: "Test Agent", model: "gpt-4", harness: "dsh" },
      usage: { inputTokens: 100, outputTokens: 50 },
      usageDetail: {
        inputTokens: 100,
        outputTokens: 50,
        cacheReadTokens: 10,
        cacheWriteTokens: 5,
        reasoningTokens: 0,
        subagentTokens: 0,
        steps: 2,
      },
      mentionTarget: "preset:preset-1",
    };

    // recordMessage should not throw even if meta serialization fails (handled internally)
    chatHistory.recordMessage(sessionId, "assistant", "Hello!", null, null, null, meta);

    // Read back and verify
    const messages = db.getChatMessages(sessionId);
    assert.strictEqual(messages.length, 1);
    const msg = messages[0];
    assert.ok(msg.meta, "message should have meta");
    assert.deepStrictEqual(msg.meta.speaker, meta.speaker);
    assert.deepStrictEqual(msg.meta.usage, meta.usage);
    assert.deepStrictEqual(msg.meta.usageDetail, meta.usageDetail);
    assert.strictEqual(msg.meta.mentionTarget, meta.mentionTarget);
  });

  it("recordMessage with null meta does not break (backward compatible)", () => {
    const sessionId = "test-session-2";
    chatHistory.recordMessage(sessionId, "user", "Hi", null, null, null, null);
    chatHistory.recordMessage(sessionId, "assistant", "Hello!", null, null, null, undefined);

    const messages = db.getChatMessages(sessionId);
    assert.strictEqual(messages.length, 2);
    // Both messages should have no meta (or meta undefined)
    for (const msg of messages) {
      assert.strictEqual(msg.meta, undefined, "messages without meta should not have meta property");
    }
  });

  it("recordMessage meta write failure does not block mirror (best-effort)", () => {
    const sessionId = "test-session-3";
    // Circular reference would fail JSON.stringify
    const badMeta = { a: 1 };
    badMeta.self = badMeta;

    // Should not throw
    assert.doesNotThrow(() => {
      chatHistory.recordMessage(sessionId, "assistant", "Test", null, null, null, badMeta);
    });

    const messages = db.getChatMessages(sessionId);
    assert.strictEqual(messages.length, 1);
    // Meta should be omitted (not persisted) due to serialization failure
    assert.strictEqual(messages[0].meta, undefined);
  });

  it("windowed reads (getChatMessagesTail) include meta", () => {
    const sessionId = "test-session-4";
    const meta1 = { speaker: { kind: "preset", id: "p1", name: "Agent 1" } };
    const meta2 = { speaker: { kind: "preset", id: "p2", name: "Agent 2" } };

    chatHistory.recordMessage(sessionId, "user", "Q1", null, null, null, null);
    chatHistory.recordMessage(sessionId, "assistant", "A1", null, null, null, meta1);
    chatHistory.recordMessage(sessionId, "user", "Q2", null, null, null, null);
    chatHistory.recordMessage(sessionId, "assistant", "A2", null, null, null, meta2);

    const tail = db.getChatMessagesTail(sessionId, 2);
    assert.strictEqual(tail.length, 2);
    // Last two messages: user Q2, assistant A2
    assert.strictEqual(tail[0].role, "user");
    assert.strictEqual(tail[0].content, "Q2");
    assert.strictEqual(tail[0].meta, undefined);
    assert.strictEqual(tail[1].role, "assistant");
    assert.strictEqual(tail[1].content, "A2");
    assert.deepStrictEqual(tail[1].meta, meta2);
  });

  it("getChatMessagesBefore includes meta", () => {
    const sessionId = "test-session-5";
    const meta = { mentionTarget: "preset:test" };

    chatHistory.recordMessage(sessionId, "user", "Q1", null, null, null, null);
    chatHistory.recordMessage(sessionId, "assistant", "A1", null, null, null, meta);
    chatHistory.recordMessage(sessionId, "user", "Q2", null, null, null, null);

    const before = db.getChatMessagesBefore(sessionId, 3, 10); // before seq 3 (Q2)
    assert.strictEqual(before.length, 2);
    assert.deepStrictEqual(before[1].meta, meta);
  });

  it("getSession (chat-history) returns messages with meta", async () => {
    const sessionId = "test-session-6";
    const meta = { usage: { inputTokens: 10, outputTokens: 5 } };

    chatHistory.recordMessage(sessionId, "user", "Hi", null, null, null, null);
    chatHistory.recordMessage(sessionId, "assistant", "Hello", null, null, null, meta);

    const sess = await chatHistory.getSession(sessionId);
    assert.ok(sess);
    assert.strictEqual(sess.messages.length, 2);
    assert.deepStrictEqual(sess.messages[1].meta, meta);
  });

  it("export endpoint data includes meta", async () => {
    const sessionId = "test-session-7";
    const meta = { usageDetail: { inputTokens: 5, outputTokens: 3, steps: 1 } };

    chatHistory.recordMessage(sessionId, "user", "Q", null, null, null, null);
    chatHistory.recordMessage(sessionId, "assistant", "A", null, null, null, meta);

    const sess = await chatHistory.getSession(sessionId);
    const all = sess.messages ?? [];
    const messages = all.slice(-2); // window=last:2
    assert.strictEqual(messages.length, 2);
    assert.deepStrictEqual(messages[1].meta, meta);
  });
});

describe("chat-usage-persist: old rows (meta NULL) surface as unreported, not fabricated", () => {
  before(async () => {
    testDir = await mkdtemp(join(tmpdir(), "chat-persist-test-"));
    originalDbPath = process.env.DB_PATH;
    setupTestDb();
    await new Promise((r) => setTimeout(r, 100));
  });

  after(async () => {
    teardownTestDb();
    await rm(testDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    if (db.isDbReady()) {
      const d = db.getDb();
      d.prepare("DELETE FROM chat_messages").run();
      d.prepare("DELETE FROM chat_sessions").run();
    }
  });

  it("pre-migration rows (NULL meta) have no meta property in getChatMessages", () => {
    const sessionId = "test-session-old";
    const d = db.getDb();
    // First create the session (FK requirement)
    d.prepare(
      `INSERT INTO chat_sessions (id, title, created_at, updated_at)
       VALUES (?, ?, ?, ?)`
    ).run(sessionId, "Old session", new Date().toISOString(), new Date().toISOString());
    // Insert a row directly with NULL meta (simulating pre-migration data)
    d.prepare(
      `INSERT INTO chat_messages (session_id, role, content, seq, created_at, blocks, meta)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(sessionId, "assistant", "Old message", 1, new Date().toISOString(), null, null);

    const messages = db.getChatMessages(sessionId);
    assert.strictEqual(messages.length, 1);
    assert.strictEqual(messages[0].meta, undefined, "NULL meta should not appear as property");
  });

  it("windowed reads also omit meta for NULL rows", () => {
    const sessionId = "test-session-old-2";
    const d = db.getDb();
    // First create the session (FK requirement)
    d.prepare(
      `INSERT INTO chat_sessions (id, title, created_at, updated_at)
       VALUES (?, ?, ?, ?)`
    ).run(sessionId, "Old session 2", new Date().toISOString(), new Date().toISOString());
    d.prepare(
      `INSERT INTO chat_messages (session_id, role, content, seq, created_at, blocks, meta)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(sessionId, "assistant", "Old message", 1, new Date().toISOString(), null, null);

    const tail = db.getChatMessagesTail(sessionId, 10);
    assert.strictEqual(tail.length, 1);
    assert.strictEqual(tail[0].meta, undefined);
  });
});
