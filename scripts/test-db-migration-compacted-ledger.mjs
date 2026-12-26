#!/usr/bin/env node
// ── Compacted cell ledgers must still upgrade (2026-11-08 incident) ──────────
//
// A cell's `schema_migrations` is not a faithful record of DDL. Old cells carry
// a COMPACTED ledger (see the historical note in db.js), so a version can be
// marked applied without its `CREATE TABLE` ever having run. Before the runner
// had guards, a bare `ALTER TABLE` on one of those missing tables threw inside
// the migration transaction and `initDb` disabled the whole database.
//
// This test builds a compacted v37 shape (tables created above v37 dropped,
// ledger trimmed) and asserts the upgrade completes to head with the later
// tables restored, while the retired legacy Chatwoot tables are dropped by the
// retirement migration. It also pins the runner's ADD COLUMN guard: re-running
// a column-adding migration whose column already exists must not throw.
//
//   node --test scripts/test-db-migration-compacted-ledger.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "db-compacted-ledger-"));
process.env.DB_PATH = path.join(TMP, "platform.db");
process.chdir(TMP);

test.after(() => {
  fs.rmSync(TMP, { recursive: true, force: true });
});

const db = await import("../db.js");
const { SCHEMA_HEAD } = await import("../db.js");
await db.initDb();

// Tables created by migrations ABOVE v37 — a real v37 cell does not have them,
// so dropping them reproduces the shape instead of relying on luck.
const ABOVE_37 = [
  "connector_role_mappings",
  "connector_binding_ledger",
  "persona_candidates",
  "projects",
  "skill_candidates",
  "local_fleet_deployments",
];

function schemaVersion() {
  return db.getDb().prepare("SELECT MAX(version) AS v FROM schema_migrations").get().v;
}

function tableNames() {
  return new Set(
    db.getDb().prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name),
  );
}

function columnsOf(table) {
  return db.getDb().prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name);
}

test("a compacted v37 cell ledger upgrades to head instead of disabling the database", async () => {
  assert.equal(schemaVersion(), SCHEMA_HEAD);

  // ── Reproduce a compacted pre-v100 cell ───────────────────────────────────
  const handle = db.getDb();
  for (const table of ABOVE_37) handle.exec(`DROP TABLE IF EXISTS ${table}`);
  // Versions need not be contiguous (nothing sits between 36 and 99), so the
  // base is whatever is left.
  handle.exec("DELETE FROM schema_migrations WHERE version > 37");
  // Simulate leftover retired tables from an old cell so the retirement
  // migration's DROP can be observed.
  handle.exec("CREATE TABLE user_chatwoot_credentials (email TEXT PRIMARY KEY, token TEXT)");
  handle.exec("CREATE TABLE thread_bridges (platform TEXT, chat_key TEXT)");
  const base = schemaVersion();
  assert.ok(base <= 37, `expected a pre-v100 base, got v${base}`);

  // ── The upgrade ───────────────────────────────────────────────────────────
  await db.initDb();

  assert.equal(schemaVersion(), SCHEMA_HEAD, "the run must reach head, not stop at the first ALTER");
  const tables = tableNames();
  assert.equal(tables.has("user_chatwoot_credentials"), false, "retired credential table is dropped at head");
  assert.equal(tables.has("thread_bridges"), false, "retired bridge table is dropped at head");
  assert.equal(tables.has("connector_binding_ledger"), true);
  assert.ok(columnsOf("connector_binding_ledger").includes("role"));
  assert.equal(tables.has("connector_role_mappings"), true);
});

test("re-running a column-adding migration whose column exists does not throw", async () => {
  // Forget v101 while leaving its column in place: the naive ALTER would throw
  // "duplicate column name" and, inside one transaction, kill the whole run.
  assert.ok(columnsOf("bots").includes("owner_email"));
  db.getDb().exec("DELETE FROM schema_migrations WHERE version = 101");
  await db.initDb();
  assert.equal(schemaVersion(), SCHEMA_HEAD);
  assert.ok(columnsOf("bots").includes("owner_email"));
});

test("a column-adding migration on an absent table is skipped, not fatal", async () => {
  // Same class, different table: a cell can lack `bots` (v?? CREATE skipped by
  // compaction) while v101/v103/v104/v111 alter it. Skipping must not abort.
  db.getDb().exec("DELETE FROM schema_migrations WHERE version IN (101, 103, 104, 111)");
  db.getDb().exec("DROP TABLE bots");
  await db.initDb();
  assert.equal(schemaVersion(), SCHEMA_HEAD, "ALTERs on a missing table are skipped, the run still completes");
  assert.equal(tableNames().has("bots"), false, "nothing invents the table behind the ledger's back");
});
