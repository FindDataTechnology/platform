// zhiku us-zk-review-publish (openspec: zhiku-review-publish-evidence):
// review `ignore` is a persisted citation-ledger event (`via='ignore'`) that
// the review queue's cooldown reads back. The host port used to coerce every
// non-cite event to 'search', and v148's CHECK rejected 'ignore', so ignored
// proposals stayed in the queue forever. These tests pin both the fresh DB
// contract and the v160 upgrade path for an existing table.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";

test("recordKnowledgeCitations preserves via='ignore' and listKnowledgeCitations filters it", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "fd-knowledge-ignore-"));
  process.env.DB_PATH = path.join(dir, "app.db");
  try {
    const db = await import("../db.js");
    await db.initDb();
    const at = "2026-12-28T00:00:00.000Z";
    db.recordKnowledgeCitations([
      { concept_id: "promotions/ignore-me", at, via: "ignore", ref: "重复内容" },
      { concept_id: "promotions/ignore-me", at, via: "cite", ref: "promoted" },
    ]);
    const ignores = db.listKnowledgeCitations({ conceptId: "promotions/ignore-me", via: "ignore" });
    assert.equal(ignores.length, 1, "ignore event must be durable and queryable by via='ignore'");
    assert.equal(ignores[0].via, "ignore");
    assert.equal(ignores[0].ref, "重复内容");
    const all = db.listKnowledgeCitations({ conceptId: "promotions/ignore-me" });
    assert.deepEqual(all.map((r) => r.via).sort(), ["cite", "ignore"]);
    const tableSql = db
      .getDb()
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'knowledge_citations'")
      .get().sql;
    assert.match(tableSql, /'ignore'/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("v160 rebuild admits via='ignore', keeps existing rows, and re-applies as a no-op", async () => {
  const { MIGRATIONS } = await import("../db.js");
  const migration = MIGRATIONS.find((m) => m.version === 160);
  assert.ok(migration?.apply, "v160 must be an apply() migration");

  const raw = new Database(":memory:");
  try {
    raw.exec(`CREATE TABLE knowledge_citations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      concept_id TEXT NOT NULL,
      at TEXT NOT NULL,
      via TEXT NOT NULL CHECK (via IN ('search', 'cite')),
      ref TEXT
    )`);
    raw.prepare("INSERT INTO knowledge_citations (concept_id, at, via, ref) VALUES (?, ?, ?, ?)")
      .run("notes/legacy", "2026-12-01T00:00:00.000Z", "search", null);

    migration.apply(raw);
    const sql = raw.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'knowledge_citations'").get().sql;
    assert.match(sql, /'ignore'/);
    const legacy = raw.prepare("SELECT concept_id, via FROM knowledge_citations").all();
    assert.deepEqual(legacy, [{ concept_id: "notes/legacy", via: "search" }], "existing citation rows survive the rebuild");
    raw.prepare("INSERT INTO knowledge_citations (concept_id, at, via, ref) VALUES (?, ?, ?, ?)")
      .run("notes/ignored", "2026-12-28T00:00:00.000Z", "ignore", "重复");

    migration.apply(raw);
    assert.equal(raw.prepare("SELECT count(*) AS n FROM knowledge_citations").get().n, 2, "second apply must not rebuild or drop rows");
  } finally {
    raw.close();
  }
});
