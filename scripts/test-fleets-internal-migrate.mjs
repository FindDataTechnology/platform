// make-meta-fleet-a-real-field 3.1: fleets `internal` column migration tests
//
//   node --test scripts/test-fleets-internal-migrate.mjs
//
// Asserts the migration that a test-copy fleets.db goes through:
//   1. old schema (no internal column) → plan names add-column; existing rows
//      are preserved and default to 0.
//   2. apply is idempotent (second pass is a noop, no ALTER error).
//   3. rollback resets internal=1 markers to 0 and keeps the column.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import Database from "better-sqlite3";
import { applyMigration, planMigration, rollbackFlags } from "./fleets-internal-migrate.mjs";

function oldSchemaDb(dir, name) {
  const file = path.join(dir, name);
  const db = new Database(file);
  // Pre-make-meta-fleet shape: no `internal` column.
  db.exec(`CREATE TABLE fleets (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    owner_email TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'active',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`);
  const ins = db.prepare("INSERT INTO fleets (id, name, owner_email, state, created_at, updated_at) VALUES (?,?,?,?,?,?)");
  ins.run("fleet-a", "团队 A", "owner@example.com", "active", 1796670000000, 1796670000000);
  ins.run("fleet-b", "团队 B", "owner@example.com", "active", 1796670000000, 1796670000000);
  return { db, file };
}

test("old schema: plan names add-column; apply preserves rows and defaults internal=0", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "fleets-internal-"));
  try {
    const { db, file } = oldSchemaDb(dir, "fleets.db");
    const plan = planMigration(db);
    assert.equal(plan.action, "add-column");
    assert.equal(plan.rows, 2);

    const res = applyMigration(db);
    assert.equal(res.applied, true);
    const cols = db.prepare("PRAGMA table_info(fleets)").all().map((c) => c.name);
    assert.ok(cols.includes("internal"), "internal column exists after apply");

    const rows = db.prepare("SELECT id, internal FROM fleets ORDER BY id").all();
    assert.deepEqual(rows, [
      { id: "fleet-a", internal: 0 },
      { id: "fleet-b", internal: 0 },
    ]);

    // idempotent: second apply is a noop, no ALTER error
    const second = applyMigration(db);
    assert.equal(second.applied, false);
    assert.equal(second.plan.action, "noop");

    db.close();
    const reopened = new Database(file, { readonly: true });
    assert.ok(reopened.prepare("PRAGMA table_info(fleets)").all().some((c) => c.name === "internal"));
    reopened.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rollback resets internal=1 markers to 0 and retains the column", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "fleets-internal-rb-"));
  try {
    const { db } = oldSchemaDb(dir, "fleets.db");
    applyMigration(db);
    db.prepare("UPDATE fleets SET internal = 1 WHERE id = ?").run("fleet-a");

    const rb = rollbackFlags(db);
    assert.equal(rb.before, 1);
    assert.equal(rb.reset, 1);

    const rows = db.prepare("SELECT id, internal FROM fleets ORDER BY id").all();
    assert.deepEqual(rows, [
      { id: "fleet-a", internal: 0 },
      { id: "fleet-b", internal: 0 },
    ]);
    const cols = db.prepare("PRAGMA table_info(fleets)").all().map((c) => c.name);
    assert.ok(cols.includes("internal"), "column retained after rollback");
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rollback on a column-absent db is a safe noop", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "fleets-internal-nocol-"));
  try {
    const { db } = oldSchemaDb(dir, "fleets.db");
    const rb = rollbackFlags(db);
    assert.equal(rb.reset, 0);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
