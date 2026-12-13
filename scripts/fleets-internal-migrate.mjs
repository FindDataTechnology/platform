#!/usr/bin/env node
// ── Meta-fleet `internal` column migration (make-meta-fleet-a-real-field 3.1) ──
//
// The fleet RECORD is the authority for "internal meta team" (not the
// FLEET_META_IDS env fallback). New writes carry `internal INTEGER NOT NULL
// DEFAULT 0`; older cells/leftover copies still lack the column. This runner
// brings an existing fleets.db to the new shape without touching production
// from this lane: run it against a TEST COPY first, never against the prod
// SQLite in place.
//
//   node scripts/fleets-internal-migrate.mjs <db-path>                 # dry-run plan
//   node scripts/fleets-internal-migrate.mjs <db-path> --apply         # add column (idempotent)
//   node scripts/fleets-internal-migrate.mjs <db-path> --rollback      # reset internal flags to 0
//
// Rollback discipline (SQLite):
//   · data rollback (`--rollback`): every internal=1 row is reset to 0. The
//     column stays (matches the runtime's idempotent ADD COLUMN); reverting a
//     meta marker this way is the reversible, supported undo path.
//   · physical column drop: intentionally NOT done here. Dropping a column on
//     a live fleet table needs the rebuild-table dance and is out of scope for
//     this one-shot runner; the runtime tolerates the column's presence.
//
// Exit codes: 0 plan/apply/rollback clean · 2 usage / open failure.

import fs from "node:fs";
import Database from "better-sqlite3";

const COLUMN = "internal";
const COLUMN_DDL = `ALTER TABLE fleets ADD COLUMN ${COLUMN} INTEGER NOT NULL DEFAULT 0`;

function columnsOf(db) {
  return db.prepare("PRAGMA table_info(fleets)").all().map((c) => c.name);
}

export function planMigration(db) {
  const cols = columnsOf(db);
  if (!cols.includes("internal")) {
    const count = db.prepare("SELECT COUNT(*) AS n FROM fleets").get().n;
    return {
      action: "add-column",
      ddl: COLUMN_DDL,
      rows: count,
      note: `adds \`internal\` (default 0) to ${count} existing fleet rows`,
    };
  }
  const flagged = db.prepare("SELECT COUNT(*) AS n FROM fleets WHERE internal = 1").get().n;
  return { action: "noop", rows: null, flagged, note: "column already present" };
}

export function applyMigration(db) {
  const plan = planMigration(db);
  if (plan.action !== "add-column") return { applied: false, plan };
  db.exec(COLUMN_DDL);
  // Existing rows already read default 0; make the backfill explicit and
  // auditable in case a copy's DDL ever defaults to NULL.
  db.prepare(`UPDATE fleets SET ${COLUMN} = 0 WHERE ${COLUMN} IS NULL`).run();
  return { applied: true, plan };
}

export function rollbackFlags(db) {
  if (!columnsOf(db).includes("internal")) {
    return { reset: 0, note: "column absent; nothing to reset" };
  }
  const before = db.prepare("SELECT COUNT(*) AS n FROM fleets WHERE internal = 1").get().n;
  const res = db.prepare(`UPDATE fleets SET ${COLUMN} = 0 WHERE ${COLUMN} = 1`).run();
  return { reset: res.changes, before, note: "internal flags reset to 0 (column retained)" };
}

function main(argv) {
  const flags = argv.filter((a) => a.startsWith("--"));
  const path = argv.find((a) => !a.startsWith("--"));
  if (!path) {
    console.error("usage: fleets-internal-migrate.mjs <db-path> [--apply|--rollback]");
    return 2;
  }
  if (!fs.existsSync(path)) {
    console.error(`db not found: ${path}`);
    return 2;
  }
  let db;
  try {
    db = new Database(path);
  } catch (err) {
    console.error(`open failed: ${err.message}`);
    return 2;
  }
  try {
    if (flags.includes("--apply")) {
      console.log(JSON.stringify(applyMigration(db), null, 2));
    } else if (flags.includes("--rollback")) {
      console.log(JSON.stringify(rollbackFlags(db), null, 2));
    } else {
      console.log(JSON.stringify(planMigration(db), null, 2));
    }
    return 0;
  } finally {
    db.close();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.exit(main(process.argv.slice(2)));
}
