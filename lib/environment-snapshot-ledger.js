// Environment snapshot ledger (openspec: virtualized-agent-environments, 5.2).
//
// The read face must answer "when was this env last snapshotted / last migrated,
// and what's its RPO" from REAL records — not a fabricated number. This is the
// append-only ledger those records land in. Writes happen when a snapshot or a
// migration actually runs (the executor / backup job); the read face only reads.
//
// Read path NEVER creates tables: a missing ledger means "never recorded" (null),
// which the face renders as an honest gap, not a zero. Recovery facts also
// answer migratability: an env without a recoverable snapshot is flagged
// singleNodeOnly (known gap), never reported as migratable.

import Database from "better-sqlite3";
import { sqliteTestMode } from "./platform-pg-url.js";

/** Open the configured ledger DB read-only. Unset/unreadable → null, which the
 * read face renders as unknown (never a fabricated zero, never a created table).
 * Runtime is PostgreSQL-only (2026-12-29): opening a SQLite ledger file is
 * allowed only in test-fixture mode; production callers must provide a PG
 * ledger handle (or treat the ledger as absent). */
export function openLedgerDb(file, { env = process.env } = {}) {
  const p = typeof file === "string" ? file.trim() : "";
  if (!p) return null;
  const fixtureAllowed =
    sqliteTestMode(env || process.env)
    || sqliteTestMode(process.env)
    || String((env || process.env)?.PLATFORM_ALLOW_SQLITE_TESTS ?? "") === "1"
    || String(process.env?.PLATFORM_ALLOW_SQLITE_TESTS ?? "") === "1";
  if (!fixtureAllowed) {
    const err = new Error(
      "openLedgerDb: SQLite environment snapshot ledger is test-fixture only; runtime requires PostgreSQL",
    );
    err.code = "LOCAL_ENV_LEDGER_SQLITE_TEST_ONLY";
    throw err;
  }
  try {
    return new Database(p, { readonly: true });
  } catch {
    return null;
  }
}

// Per-env RTO caliber (platform-cell-state-protection: the spec SHALL give a
// per-env RTO/RPO caliber). RTO = wall-clock from loss of an env's host to the
// env restored from its last snapshot and resumed on another capable host.
//
// The ledger records WHEN a snapshot/migration/restore finished, not how long
// recovery took, so there is no honest measured RTO yet. `measuredSeconds`
// stays null (unknown) until a restore drill records a real duration; the
// declared target below is POLICY, never reported as a measurement.
export const RTO_TARGET_SECONDS = 600;
export const RTO_DEFINITION =
  "Wall-clock from loss of an env's host to the env restored from its last snapshot and resumed on another capable host; target is declared policy, measurement requires a recorded restore drill.";

function rtoCaliber() {
  return {
    targetSeconds: RTO_TARGET_SECONDS,
    measuredSeconds: null, // no restore duration is recorded in the ledger yet
    basis: "declared-target", // becomes "measured" once a drill records a duration
    definition: RTO_DEFINITION,
  };
}

export function ensureEnvSnapshotLedger(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS env_snapshot_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    env_id TEXT NOT NULL,
    kind TEXT NOT NULL,          -- 'snapshot' | 'migration' | 'restore'
    ref TEXT,                    -- snapshot ref (path/object key)
    sha TEXT,                    -- content digest
    target TEXT,                 -- migration target host
    result TEXT NOT NULL,        -- 'ok' | 'failed'
    at INTEGER NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_env_snap_env ON env_snapshot_events(env_id, at)`);
}

/** Record one real snapshot/migration/restore event. */
export function recordEnvEvent(db, { envId, kind, ref = null, sha = null, target = null, result = "ok", at = Date.now() } = {}) {
  ensureEnvSnapshotLedger(db);
  db.prepare(
    `INSERT INTO env_snapshot_events (env_id, kind, ref, sha, target, result, at) VALUES (?,?,?,?,?,?,?)`,
  ).run(String(envId), String(kind), ref, sha, target, result, at);
  return { ok: true };
}

// Read-only, tolerant: returns null when the ledger/table/row is absent.
function ledgerExists(db) {
  try {
    return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='env_snapshot_events'").get();
  } catch {
    return false;
  }
}

function lastOfKind(db, envId, kinds) {
  try {
    const placeholders = kinds.map(() => "?").join(",");
    const row = db
      .prepare(`SELECT env_id, kind, ref, sha, target, result, at FROM env_snapshot_events WHERE env_id = ? AND kind IN (${placeholders}) ORDER BY at DESC LIMIT 1`)
      .get(envId, ...kinds);
    return row ?? null;
  } catch {
    return null;
  }
}

/**
 * Recovery facts for one env, from real ledger rows.
 * rpoSeconds = now - lastOkSnapshotAt (null when never snapshotted).
 */
export function recoveryForEnv(db, envId, now = Date.now()) {
  // No ledger -> we cannot tell; null (unknown), never a fabricated false.
  if (!db || !ledgerExists(db)) return { lastSnapshotAt: null, lastMigration: null, rpoSeconds: null, migratable: null, singleNodeOnly: null, rto: rtoCaliber() };
  const snap = lastOfKind(db, envId, ["snapshot", "restore", "migration"]);
  const mig = lastOfKind(db, envId, ["migration"]);
  const lastSnapshotAt = snap && snap.result === "ok" ? snap.at : null;
  // A recoverable snapshot is the only thing that makes an env migratable.
  // Without one it exists only on its node's disk -> honest known gap, never
  // reported as migratable (platform-cell-state-protection).
  const migratable = lastSnapshotAt != null;
  return {
    lastSnapshotAt,
    lastSnapshotRef: snap?.ref ?? null,
    lastMigration: mig ? { at: mig.at, target: mig.target, result: mig.result } : null,
    rpoSeconds: lastSnapshotAt != null ? Math.max(0, Math.floor((now - lastSnapshotAt) / 1000)) : null,
    migratable,
    singleNodeOnly: !migratable,
    rto: rtoCaliber(),
  };
}

/** Attach recovery facts to an environment-fact list (read face helper).
 * No ledger → recoveryForEnv still answers all-null (unknown) + RTO caliber,
 * so the face is explicit about the gap instead of omitting the field. */
export function attachRecovery(db, environments, now = Date.now()) {
  return environments.map((e) => ({ ...e, recovery: recoveryForEnv(db, e.envId, now) }));
}
