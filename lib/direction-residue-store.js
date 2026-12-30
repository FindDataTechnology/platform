// ── Direction residue trace ledger (PG, append-only) ────────────────────────
//
// Every freeze/removal outcome is written to `direction_residue_events`.
// No UPDATE/DELETE API is exposed: the table is the audit trail that links a
// worktree path/branch/HEAD to its snapshot sha256, archive ref and disposition.
// Keep DDL in sync with scripts/tide-pg-migrate.sql (section 24).

export const DIRECTION_RESIDUE_TABLE_DDL = `CREATE TABLE IF NOT EXISTS direction_residue_events (
    id              BIGSERIAL PRIMARY KEY,
    change_id       VARCHAR(128) NOT NULL,
    action          VARCHAR(32) NOT NULL CHECK (action IN ('preserve', 'freeze', 'archive-remove', 'skip')),
    status          VARCHAR(32) NOT NULL,
    worktree_path   TEXT NOT NULL,
    branch          TEXT,
    head_sha        VARCHAR(64),
    dirty           BOOLEAN NOT NULL DEFAULT FALSE,
    dirty_files     INTEGER NOT NULL DEFAULT 0,
    archive_ref     TEXT,
    snapshot_path   TEXT,
    snapshot_sha256 VARCHAR(64),
    plan_file       TEXT,
    reason          TEXT,
    detail          JSONB NOT NULL DEFAULT '{}',
    created_at      BIGINT NOT NULL
)`;

export const DIRECTION_RESIDUE_INDEX_DDL = `CREATE INDEX IF NOT EXISTS idx_direction_residue_change ON direction_residue_events(change_id, created_at DESC)`;

let _pgPool = null;
let _pgPoolUrl = null;

async function defaultPgQuery(sql, params) {
  const { pgUrl } = await import("./tide-pg-url.js");
  const url = pgUrl();
  if (!url) throw new Error("direction-residue-store: 未配置 Tide PG（TIDE_PG_* / PG_*）");
  if (!_pgPool || _pgPoolUrl !== url) {
    const { default: pg } = await import("pg");
    _pgPool = new pg.Pool({
      connectionString: url,
      max: 4,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
    });
    _pgPoolUrl = url;
  }
  return _pgPool.query(sql, params);
}

function resolveDb(db) {
  if (typeof db === "function") return db;
  if (db && typeof db.query === "function") return (sql, params) => db.query(sql, params);
  return (sql, params) => defaultPgQuery(sql, params);
}

async function runQuery(db, sql, params = []) {
  const res = await resolveDb(db)(sql, params);
  if (Array.isArray(res)) return res;
  return res?.rows ?? [];
}

function decodeEventRow(row) {
  if (!row) return null;
  let detail = row.detail;
  if (typeof detail === "string") {
    try { detail = JSON.parse(detail); } catch { detail = {}; }
  }
  return {
    id: row.id == null ? null : Number(row.id),
    changeId: row.change_id ?? row.changeId ?? null,
    action: row.action ?? null,
    status: row.status ?? null,
    worktreePath: row.worktree_path ?? row.worktreePath ?? null,
    branch: row.branch ?? null,
    headSha: row.head_sha ?? row.headSha ?? null,
    dirty: Boolean(row.dirty),
    dirtyFiles: Number(row.dirty_files ?? row.dirtyFiles ?? 0),
    archiveRef: row.archive_ref ?? row.archiveRef ?? null,
    snapshotPath: row.snapshot_path ?? row.snapshotPath ?? null,
    snapshotSha256: row.snapshot_sha256 ?? row.snapshotSha256 ?? null,
    planFile: row.plan_file ?? row.planFile ?? null,
    reason: row.reason ?? null,
    detail: detail && typeof detail === "object" ? detail : {},
    createdAt: row.created_at == null ? null : Number(row.created_at),
  };
}

export async function ensureDirectionResidueTable({ db } = {}) {
  await runQuery(db, DIRECTION_RESIDUE_TABLE_DDL, []);
  await runQuery(db, DIRECTION_RESIDUE_INDEX_DDL, []);
}

export async function recordResidueEvent(event = {}, { db, now = Date.now() } = {}) {
  const changeId = String(event.changeId ?? event.change_id ?? "").trim();
  if (!changeId) throw new Error("recordResidueEvent: changeId 不能为空");
  const action = String(event.action ?? "").trim();
  if (!["preserve", "freeze", "archive-remove", "skip"].includes(action)) {
    throw new Error(`recordResidueEvent: 未知 action=${event.action}`);
  }
  const status = String(event.status ?? "recorded").trim() || "recorded";
  const worktreePath = String(event.worktreePath ?? event.worktree_path ?? "").trim();
  if (!worktreePath) throw new Error("recordResidueEvent: worktreePath 不能为空");
  const createdAt = Number(event.createdAt ?? now);
  const detail = event.detail && typeof event.detail === "object" ? event.detail : {};
  const sql = `INSERT INTO direction_residue_events
  (change_id, action, status, worktree_path, branch, head_sha, dirty, dirty_files,
   archive_ref, snapshot_path, snapshot_sha256, plan_file, reason, detail, created_at)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
RETURNING *`;
  const params = [
    changeId,
    action,
    status,
    worktreePath,
    event.branch ?? null,
    event.headSha ?? event.head_sha ?? null,
    Boolean(event.dirty),
    Math.max(0, Number(event.dirtyFiles ?? event.dirty_files ?? 0) || 0),
    event.archiveRef ?? event.archive_ref ?? null,
    event.snapshotPath ?? event.snapshot_path ?? null,
    event.snapshotSha256 ?? event.snapshot_sha256 ?? null,
    event.planFile ?? event.plan_file ?? null,
    event.reason ?? null,
    JSON.stringify(detail),
    createdAt,
  ];
  const rows = await runQuery(db, sql, params);
  return decodeEventRow(rows[0] ?? null);
}

export async function listResidueEvents({ changeId = null, limit = 100, db } = {}) {
  const lim = Math.max(1, Math.min(1000, Number(limit) || 100));
  const rows = changeId
    ? await runQuery(
        db,
        "SELECT * FROM direction_residue_events WHERE change_id = $1 ORDER BY id DESC LIMIT $2",
        [String(changeId), lim],
      )
    : await runQuery(db, "SELECT * FROM direction_residue_events ORDER BY id DESC LIMIT $1", [lim]);
  return rows.map(decodeEventRow);
}

/** Active task claims + running ledger rows → change ids that must stay untouched. */
export async function activeResidueChangeIds({ db, now = Date.now() } = {}) {
  const out = new Set();
  const claimRows = await runQuery(
    db,
    `SELECT DISTINCT l.change_id
       FROM task_claims c
       JOIN task_ledger l ON l.task_id = c.task_id
      WHERE c.status = 'active' AND l.change_id IS NOT NULL AND l.change_id <> ''`,
    [],
  );
  for (const row of claimRows) if (row.change_id) out.add(String(row.change_id));
  const runningRows = await runQuery(
    db,
    "SELECT DISTINCT change_id FROM task_ledger WHERE status = 'running' AND change_id IS NOT NULL AND change_id <> ''",
    [],
  );
  for (const row of runningRows) if (row.change_id) out.add(String(row.change_id));
  const queueRows = await runQuery(
    db,
    "SELECT DISTINCT change_id FROM task_queue WHERE status = 'running' AND change_id IS NOT NULL AND change_id <> ''",
    [],
  ).catch(() => []);
  for (const row of queueRows) if (row.change_id) out.add(String(row.change_id));
  void now;
  return out;
}