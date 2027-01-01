// Custody backup (openspec: customer-data-custody P3).
//
// One target: the deployment's RustFS (the user's decision — no multi-target
// abstraction). Run: build the same archive the export builds, PUT it under
// `customer-backups/<cellId>/<yyyy-mm-dd>/`, and record the outcome so the state
// survives a restart (the P1 export keeps its job only in memory).
//
// Failure is loud and recorded: a backup that did not land MUST NOT read as
// "backed up" — that is the whole point of the ledger row.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildCustodyArchive } from "./custody-export.js";
import { s3PutFile, s3DownloadToFile } from "../lib/s3.js";
import { runRestoreDrill } from "./custody-restore.js";

export const BACKUP_PREFIX = "customer-backups";

function ensureTables(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS custody_backup_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    enabled INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS custody_backups (
    id TEXT PRIMARY KEY,
    started_at INTEGER NOT NULL,
    finished_at INTEGER,
    status TEXT NOT NULL,              -- running | ready | failed
    object_key TEXT,
    bytes INTEGER,
    digest TEXT,
    entries INTEGER,
    error TEXT
  )`);
}

/** RustFS target. CUSTODY_S3_* first, then the deployment's recording store. */
export function backupTarget(env = process.env) {
  const pick = (a, b) => env[a] || env[b] || "";
  return {
    endpoint: pick("CUSTODY_S3_ENDPOINT", "MEETING_RECORDING_ENDPOINT"),
    bucket: pick("CUSTODY_S3_BUCKET", "MEETING_RECORDING_BUCKET"),
    region: pick("CUSTODY_S3_REGION", "MEETING_RECORDING_REGION") || "us-east-1",
    accessKey: pick("CUSTODY_S3_ACCESS_KEY", "MEETING_RECORDING_ACCESS_KEY"),
    secretKey: pick("CUSTODY_S3_SECRET_KEY", "MEETING_RECORDING_SECRET_KEY"),
  };
}

export function backupConfigured(target = backupTarget()) {
  return Boolean(target.endpoint && target.bucket && target.accessKey && target.secretKey);
}

/**
 * A backup whose process died mid-run would otherwise read "running" forever,
 * which on every surface looks like "in progress" and never like "failed".
 * Anything still running past the wall-clock bound is marked failed with a
 * stable reason.
 */
export function sweepStaleBackups(db, { now = Date.now(), maxAgeMs = 2 * 60 * 60 * 1000 } = {}) {
  if (!db) return 0;
  ensureTables(db);
  const { changes } = db
    .prepare(
      "UPDATE custody_backups SET status='failed', finished_at=?, error=COALESCE(error,'stale: process died mid-backup') WHERE status='running' AND started_at < ?",
    )
    .run(now, now - maxAgeMs);
  return changes;
}

export function readBackupSettings(db) {
  if (!db) return { enabled: false };
  ensureTables(db);
  const row = db.prepare("SELECT enabled, updated_at FROM custody_backup_settings WHERE id = 1").get();
  return { enabled: Boolean(row?.enabled), updatedAt: row?.updated_at ?? null };
}

export function writeBackupSettings({ enabled }, db) {
  if (!db) throw new Error("database unavailable");
  ensureTables(db);
  db.prepare(
    `INSERT INTO custody_backup_settings (id, enabled, updated_at) VALUES (1, ?, ?)
     ON CONFLICT(id) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at`,
  ).run(enabled ? 1 : 0, Date.now());
}

export function listBackups(db, limit = 30) {
  if (!db) return [];
  ensureTables(db);
  sweepStaleBackups(db);
  return db.prepare("SELECT * FROM custody_backups ORDER BY started_at DESC LIMIT ?").all(limit);
}

/**
 * Run one backup.
 *
 * @param {object} args
 * @param {object} args.db          project DB (archive source + ledger)
 * @param {string} args.cellId
 * @param {string} args.dataDir     cell root
 * @param {string} [args.stagingDir] where the archive is built before upload
 * @param {Function} [args.putObject] injection seam (tests); defaults to s3PutObject
 * @param {object} [args.target]    RustFS target override
 */
export async function runBackup({
  db,
  cellId,
  dataDir,
  stagingDir = null,
  putObject = null,
  target = backupTarget(),
  now = Date.now(),
  kinds = null,
}) {
  if (!db) throw new Error("database unavailable");
  ensureTables(db);
  sweepStaleBackups(db, { now });
  const id = crypto.randomUUID();
  db.prepare("INSERT INTO custody_backups (id, started_at, status) VALUES (?,?, 'running')").run(id, now);
  const fail = (error) => {
    db.prepare("UPDATE custody_backups SET finished_at=?, status='failed', error=? WHERE id=?").run(Date.now(), String(error).slice(0, 500), id);
    return { id, status: "failed", error: String(error) };
  };
  if (!backupConfigured(target)) return fail("backup target not configured (RustFS endpoint/bucket/credentials)");

  const staging = stagingDir ?? path.join(os.tmpdir(), `custody-backup-${id}`);
  try {
    const archive = await buildCustodyArchive({
      db, cellId, dataDir, outDir: staging,
      ...(Array.isArray(kinds) && kinds.length ? { kinds } : {}),
    });
    const day = new Date(now).toISOString().slice(0, 10);
    const key = `${BACKUP_PREFIX}/${cellId}/${day}/${path.basename(archive.path)}`;
    // Stream from disk: a full archive body in memory is both an OOM risk and,
    // with one short request timeout, the difference between "backed up" and
    // "operation was aborted" (measured 2026-12-01).
    const wrote = putObject
      ? await putObject({ ...target, key, body: fs.readFileSync(archive.path), contentType: "application/zip" })
      : await s3PutFile({ ...target, key, filePath: archive.path, size: archive.bytes, sha256: archive.digest, contentType: "application/zip" });
    if (!wrote?.ok) return fail(`upload failed: ${wrote?.status ?? "unknown"} ${wrote?.error ?? ""}`.trim());
    db.prepare(
      "UPDATE custody_backups SET finished_at=?, status='ready', object_key=?, bytes=?, digest=?, entries=? WHERE id=?",
    ).run(Date.now(), key, archive.bytes, archive.digest, archive.manifest.entries.length, id);
    return { id, status: "ready", key, bytes: archive.bytes, digest: archive.digest, entries: archive.manifest.entries.length };
  } catch (err) {
    return fail(err?.message || err);
  } finally {
    try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

const DAY_MS = 86_400_000;
let backupTimer = null;
let bootTimer = null;

/**
 * Daily backup when the customer has enabled it. The boot run is deferred and
 * skipped entirely when disabled — a backup nobody asked for is a cost, not a
 * feature.
 */
export function startCustodyBackupTimer({ db, cellId, dataDir, intervalMs = DAY_MS, bootDelayMs = 5 * 60_000, log = console }) {
  if (backupTimer) return;
  let warnedUnconfigured = false;
  const tick = () => {
    // A settings/custody-table read failure must not become an uncaught
    // exception from a timer: before this guard a missing table on a local
    // deployment killed the whole server 5 minutes after boot, and the
    // supervisor silently restarted it in a loop.
    try {
      if (!readBackupSettings(db).enabled) return;
    } catch (err) {
      log.warn(`[custody-backup] settings read failed: ${err?.message || err}`);
      return;
    }
    if (!backupConfigured()) {
      if (!warnedUnconfigured) {
        warnedUnconfigured = true;
        log.warn("[custody-backup] enabled but RustFS target is not configured; skipping until it is");
      }
      return;
    }
    void runBackup({ db, cellId, dataDir }).then(async (r) => {
      if (r.status !== "ready") {
        log.warn(`[custody-backup] failed: ${r.error}`);
        return;
      }
      log.log(`[custody-backup] ready ${r.key} (${r.bytes} bytes)`);
      // A backup only counts as usable once a restore of it has succeeded.
      try {
        const t = backupTarget();
        const drill = await runRestoreDrill({
          db,
          backup: { id: r.id, object_key: r.key },
          getArchiveFile: async (key) => {
            const file = path.join(os.tmpdir(), `custody-drill-${Date.now()}.zip`);
            const got = await s3DownloadToFile({ ...t, key, filePath: file });
            if (!got?.ok) throw new Error(`RustFS read failed: ${got?.status ?? "unknown"}`);
            return file;
          },
        });
        log.log(`[custody-backup] drill ${drill.ok ? "ok" : "FAILED"} for ${r.id}${drill.detail ? `: ${drill.detail}` : ""}`);
      } catch (err) {
        log.warn(`[custody-backup] drill errored: ${err?.message || err}`);
      }
    });
  };
  bootTimer = setTimeout(tick, bootDelayMs);
  bootTimer.unref?.();
  backupTimer = setInterval(tick, intervalMs);
  backupTimer.unref?.();
}

export function stopCustodyBackupTimer() {
  if (bootTimer) clearTimeout(bootTimer);
  if (backupTimer) clearInterval(backupTimer);
  bootTimer = null;
  backupTimer = null;
}
