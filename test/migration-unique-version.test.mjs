// Guards paas/db.js migration chain against duplicate version numbers.
// A duplicate makes runMigrations() INSERT the same version twice on a fresh
// DB -> UNIQUE constraint failed -> initDb is FATAL (process.exit(1)), so every
// cell upgrading to that image fails to boot. See A32 P0-1.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

test("MIGRATIONS declares no duplicate version numbers", async () => {
  const { MIGRATIONS } = await import("../db.js");
  const seen = new Set();
  const dups = new Set();
  for (const m of MIGRATIONS) {
    if (seen.has(m.version)) dups.add(m.version);
    seen.add(m.version);
  }
  assert.deepEqual([...dups], [], `duplicate migration versions: ${[...dups].join(", ")}`);
});

test("initDb migrates a fresh tmp DB without throwing (and is re-runnable)", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "fd-mig-"));
  process.env.DB_PATH = path.join(dir, "app.db");
  try {
    const mod = await import("../db.js");
    await mod.initDb();
    const db = mod.getDb();
    assert.ok(db, "db should be open after initDb");
    const dups = db
      .prepare("SELECT version FROM schema_migrations GROUP BY version HAVING count(*) > 1")
      .all();
    assert.deepEqual(dups, [], "schema_migrations must not contain duplicate versions");
    assert.equal(
      db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get().v,
      mod.SCHEMA_HEAD,
      "fresh DB should reach SCHEMA_HEAD",
    );
    // Second run must be a no-op, not a re-INSERT.
    await mod.initDb();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
