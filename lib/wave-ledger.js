// ── Wave ledger (潮汐·tide 波次台账) ─────────────────────────────────────
//
// 存储在 fleet SQLite 库（fleets.db）中，表：
//   wave_ledger: 波次主记录
//   wave_clusters: 分簇记录
//   wave_claims: 领取记录（簇锁）
//   wave_escalations: 升级记录
//
// 字段：
//   wave_ledger: wave_id, started_at, capacity, wip_limit, status, escalation_config, closed_at, created_at, updated_at
//   wave_clusters: id, wave_id, cluster_id, change_ids, target_repo, shared_files, width, status, created_at
//   wave_claims: id, wave_id, cluster_id, agent, role, branch, started_at, status, released_at
//   wave_escalations: id, wave_id, cluster_id, change_id, category, severity, payload, on_escalation, status, created_at, resolved_at, resolution
//
// 类别五类（可配置）：spec-ambiguity / cluster-conflict / approach-fork / acceptance-fail / ci-red
// onEscalation 三档（每波次配置，默认 record-and-continue）：
//   "block-until-human"  — 停下等人裁决
//   "record-and-continue" — 记录后继续（默认）
//   "silent"             — 静默记录，不阻塞、不通知

import Database from "better-sqlite3";
import { execFileSync } from "node:child_process";
import path from "node:path";
import fs from "node:fs";
import { storeDir } from "../paths.js";
// Task leases reuse the turn-claim vocabulary/constants verbatim (tide-v2
// task ④): one terminal-reason set, one heartbeat/lease clock. This module
// adds the task-level ledger, never a second lease dialect.
import { TERMINAL_REASONS, LEASE_MS, countsAsFailure } from "./turn-claim.js";
import { getDb } from "../db.js";
import { PgSyncDatabase } from "./pg-sync.js";

// PG 连接串解析与「是否 PG 后端」= lib/tide-pg-url.js（直连 SQLite 的脚本也要用，
// 所以拆成零依赖的小模块；这里 re-export 保持既有调用面）。
import { pgUrl, isPgBackend, isProductionDefaultLedgerFile, sqliteBackendForced } from "./tide-pg-url.js";
export { pgUrl, isPgBackend, isProductionDefaultLedgerFile };
import { buildTerminalNotification, notifyTerminal } from "./tide-notify.js";
import { blockedVerdictOf, blockedVerdictCodeOf, repeatedBlockedVerdict, BLOCKED_VERDICT_EVENT, BLOCKED_VERDICT_RESET, REPEAT_BLOCKED_VERDICT } from "./blocked-verdict.js";
import { classifyBlockedState } from "./task-state.js";
// Row→task projection names come from the one tide field vocabulary; the
// card→ledger column spellings are declared there too (SQLite is snake_case).
import { TASK_FIELDS, TASK_ID_FIELD, CARD_TO_LEDGER, DELIVERABLE_DECLARATIONS, TIDE_GATE_CHECKS } from "../server/tide-task-fields.js";
// One definition of "this check satisfies its slot" (pass | not_applicable):
// the ledger's ready→done admission must agree with the gate that produced the
// verdict, and not_applicable is a satisfied word there (tide-runtime-truth).
import { gateCheckSatisfied } from "../server/tide-gate.js";
import { resolveChangeBatchPolicy } from "./tide-policy.js";
// 小步集成的冲突事件名与 delivery-land 共用一份真源（漂移 = 读面读不到）。
import { DELIVERY_INTEGRATE_EVENT } from "./delivery-land.js";

const ESCALATION_CATEGORIES = Object.freeze([
  "spec-ambiguity",
  "cluster-conflict",
  "approach-fork",
  "acceptance-fail",
  "ci-red",
]);

const ON_ESCALATION_MODES = Object.freeze([
  "block-until-human",
  "record-and-continue",
  "silent",
]);

export const DEFAULT_ON_ESCALATION = "record-and-continue";

// The wave ledger is a set of TABLES in the fleet SQLite file, so it must open
// the SAME file the caller's fleet database uses. Facet passes its own
// FACET_DATA_ROOT and never sets PLATFORM_DATA_DIR, so storeDir("data") there
// resolves to <cwd>/data — a file with no fleets table at all: every wave read
// silently came back "no wave". Hosts call configureWaveLedgerDb() with the
// file they actually opened; the storeDir default keeps platform unchanged.
let waveDbFile = null;
// True when an explicit non-production sqlite path was configured: it must win
// over any inherited TIDE_PG_* / PG_* env (2026-12-19 test→prod PG leak).
let waveDbSqliteForced = false;

function sqliteFixtureAllowed(env = process.env) {
  return Boolean(env?.NODE_TEST_CONTEXT) || String(env?.PLATFORM_ALLOW_SQLITE_TESTS ?? "") === "1";
}

/** Point the wave ledger at a specific fleet db file (host boot-time wiring). */
export function configureWaveLedgerDb(file, { explicit = false } = {}) {
  const next = file ? path.resolve(file) : null;
  // Explicit non-production sqlite path (CLI `--db <tmp>`, test fixtures,
  // `configureWaveLedgerDb(<tmp>.db, { explicit: true })`) wins over PG env:
  // tests and child CLIs inheriting launchd's TIDE_PG_* must stay on sqlite.
  // The production default ledger file (or no path) still prefers PG — 线上行为不回归.
  // An explicit CLI `--db <path>` must beat an inherited TIDE_DB of the same
  // temp path (build smoke / dispatch tests set TIDE_DB + inherit TIDE_PG_*);
  // only the hard production defaults (home ledger / PLATFORM_DATA_DIR) still
  // route to PG in that case.
  const productionDefault = next !== null && (explicit === true
    ? isProductionDefaultLedgerFile(next, process.env, { ignoreEnvDb: true })
    : isProductionDefaultLedgerFile(next));
  const explicitSqlite = next !== null && !productionDefault;
  if (pgUrl() && !explicitSqlite) {
    // PG 可用时忽略生产默认 .db 路径（2026-12-19）：`tide.mjs` 启动处调
    // configureWaveLedgerDb(dbPathOf(argv))，把 ~/.facet/tide.db 钉死会导致
    // 双写（getWaveDb 走 PG、waveDbFile 路径仍落 SQLite）。有 PG 时置空 =
    // 不钉 SQLite，`getWaveDb()` 的 PG 分支胜出。
    if (waveDbFile !== null || waveDbSqliteForced) closeWaveDb();
    waveDbFile = null;
    waveDbSqliteForced = false;
    return;
  }
  waveDbSqliteForced = explicitSqlite;
  if (next !== waveDbFile) closeWaveDb();
  waveDbFile = next;
}

/**
 * True when THIS process's configured ledger backend is Postgres.
 * Unlike `isPgBackend()` (raw env), this honors the explicit non-production
 * sqlite path chosen by `configureWaveLedgerDb` — direct-SQL CLI faces must
 * ask this instead of re-reading `TIDE_PG_*` from the inherited env.
 */
export function ledgerUsesPg() {
  return Boolean(!waveDbSqliteForced && pgUrl());
}

// One connection per process (2026-12-13): getWaveDb used to `new Database()`
// on EVERY call and never close — a single `tide admit` run opens the file
// thousands of times and holds ~5k fds (db + -wal each), which starved the
// whole machine's file table and made unrelated probes die EMFILE. Cached by
// path; reconfigured only when the host repoints the file.
let waveDb = null;
let waveDbPath = null;
let waveDbLedgerInit = false;

export function closeWaveDb() {
  try { waveDb?.close(); } catch { /* already closed */ }
  waveDb = null;
  waveDbPath = null;
}

/**
 * The backend the ledger actually reads (`pg:host/db` or the sqlite file).
 * Readers must report THIS, not the argv `--db` path: with PG env set the
 * ledger ignores the file path, and a readout labelled with a sqlite path
 * that holds none of the data is how "the numbers are wrong" gets misdiagnosed.
 */
export function ledgerBackendLabel() {
  getWaveDb();
  return waveDbPath;
}

/** 获取波次数据库连接（复用 fleet db 路径） */
export function getWaveDb() {
  const pg = waveDbSqliteForced ? null : pgUrl();
  if (pg) {
    if (!waveDb || !waveDb.__pgUrl || waveDb.__pgUrl !== pg || waveDb.open === false) {
      waveDb = new PgSyncDatabase(pg);
      waveDb.__pgUrl = pg;
      waveDbPath = `pg:${pg.replace(/:[^:@/]*@/, ":***@")}`;
      waveDbLedgerInit = true; // 迁移 SQL 已建表
    }
    return waveDb;
  }
  // Live env read, not paths.js's import-time snapshot: the host may set
  // PLATFORM_DATA_DIR after an early static import already cached an empty
  // value (that caching is exactly why the stale storeDir default existed).
  if (!waveDbFile) {
    throw new Error(
      "wave ledger used before configureWaveLedgerDb; host must call it at boot"
    );
  }
  // Runtime is PG-only (2026-12-29): a production-default ledger with no PG
  // target fails closed instead of silently opening a local SQLite file.
  // Explicit non-production paths (CLI --db <tmp>, tests) and the explicit
  // TIDE_LEDGER_BACKEND=sqlite drill switch remain controlled sqlite routes.
  if (!waveDbSqliteForced && !sqliteBackendForced() && !sqliteFixtureAllowed()) {
    const err = new Error(
      "[wave-ledger] PostgreSQL 必需：未配置 TIDE_PG_* / PG_*，且台账路径不是显式非生产路径；运行时不再回退 SQLite。",
    );
    err.code = "TIDE_PG_REQUIRED";
    throw err;
  }
  const dbPath = waveDbFile ?? path.join(storeDir("data"), "fleets.db");
  // A caller may close() the shared handle (tests do, to simulate a fresh
  // process); a closed better-sqlite3 Database reports open=false — reopen.
  if (waveDb && waveDbPath === dbPath && waveDb.open !== false) {
    // The rollback drill flips TIDE_TASK_LEDGER_DISABLED mid-process and drops
    // the task tables behind our back. CREATE IF NOT EXISTS is idempotent, so
    // replay the init when the flag turned back on.
    const on = taskLedgerEnabled();
    if (on && !waveDbLedgerInit) { initTaskTables(waveDb); waveDbLedgerInit = true; }
    else if (!on) waveDbLedgerInit = false;
    return waveDb;
  }
  closeWaveDb();
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  // Two processes legitimately race claimTask (partial unique index is the
  // arbiter). Wait for the write lock instead of failing SQLITE_BUSY.
  db.pragma("busy_timeout = 10000");
  initWaveTables(db);
  waveDbLedgerInit = taskLedgerEnabled();
  if (waveDbLedgerInit) initTaskTables(db);
  waveDb = db;
  waveDbPath = dbPath;
  return db;
}

/** Rollback switch: with TIDE_TASK_LEDGER_DISABLED=1 hosts keep the old wave
 *  tables and simply stop opening the new task tables. */
export function taskLedgerEnabled() {
  return process.env.TIDE_TASK_LEDGER_DISABLED !== "1";
}

/** Retry schedule for SQLITE_BUSY writes: 100ms, 300ms, 900ms. */
const LOCK_RETRY_DELAYS = [100, 300, 900];

/**
 * Is this error a SQLite lock contention (SQLITE_BUSY / SQLITE_LOCKED)?
 * better-sqlite3 throws SqliteError with code "SQLITE_BUSY" or the message
 * contains "database is locked". */
function isLockError(e) {
  const msg = String(e?.message ?? e);
  return e?.code === "SQLITE_BUSY" || e?.code === "SQLITE_LOCKED" || /database is locked/i.test(msg);
}

/**
 * Wrap a function with bounded retry on SQLITE_BUSY.  Three attempts at
 * 100/300/900ms delays.  If all retries fail the last error is re-thrown
 * with a named `LEDGER_LOCK_TIMEOUT` wrapper so callers can distinguish
 * "could not write" from "other bug".
 */
export function withLockRetry(fn, { retries = LOCK_RETRY_DELAYS.length, delays = LOCK_RETRY_DELAYS } = {}) {
  return (...args) => {
    let lastErr;
    for (let i = 0; i <= retries; i++) {
      try {
        return fn(...args);
      } catch (e) {
        if (!isLockError(e)) throw e;
        lastErr = e;
        if (i < retries) {
          const delay = delays[i] ?? delays[delays.length - 1];
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
        }
      }
    }
    const wrapped = new Error(`LEDGER_LOCK_TIMEOUT: write failed after ${retries} retries — ${lastErr?.message ?? lastErr}`);
    wrapped.code = "LEDGER_LOCK_TIMEOUT";
    wrapped.cause = lastErr;
    throw wrapped;
  };
}

/** Write transactions start IMMEDIATE so two racers queue instead of deadlocking.
 *  Retries on SQLITE_BUSY: busy_timeout pragma handles short contention, this
 *  wrapper handles longer holds (collector writes, concurrent lane + launcher). */
export const writeTx = withLockRetry((conn, fn) => conn.transaction(fn).immediate());

/** 初始化波次表 */
function initWaveTables(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS wave_ledger (
    wave_id TEXT PRIMARY KEY,
    started_at INTEGER NOT NULL,
    capacity INTEGER NOT NULL,
    wip_limit INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    escalation_config TEXT NOT NULL DEFAULT '{}',
    closed_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`);

  // fleet_id 列对老库幂等补齐（bind-wave-ledger-to-fleet）。存量无归属波次
  // 读得到但不会出现在任何舰队看板——归属缺失不该让波次静默串台。
  const cols = db.prepare(`PRAGMA table_info(wave_ledger)`).all();
  if (!cols.some((c) => c.name === "fleet_id")) {
    db.exec(`ALTER TABLE wave_ledger ADD COLUMN fleet_id TEXT`);
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wave_ledger_fleet ON wave_ledger(fleet_id)`);

  // Wave-level events (tide-watch-notify): closeWave records `wave.closed`
  // here. NOT in task_events: its task_id carries a hard FK to task_ledger
  // (probed: a wave-scoped row fails "FOREIGN KEY constraint failed", and the
  // pragma cannot be toggled inside a write transaction), and a wave can close
  // with zero tasks — there would be no task_id to hang the event on.
  db.exec(`CREATE TABLE IF NOT EXISTS wave_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    wave_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '{}',
    at INTEGER NOT NULL
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wave_events_at ON wave_events(at, id)`);

  db.exec(`CREATE TABLE IF NOT EXISTS wave_clusters (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    wave_id TEXT NOT NULL,
    cluster_id TEXT NOT NULL,
    change_ids TEXT NOT NULL DEFAULT '[]',
    target_repo TEXT,
    shared_files TEXT NOT NULL DEFAULT '[]',
    width INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'ready',
    created_at INTEGER NOT NULL,
    FOREIGN KEY (wave_id) REFERENCES wave_ledger(wave_id) ON DELETE CASCADE
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wave_clusters_wave ON wave_clusters(wave_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wave_clusters_cluster ON wave_clusters(cluster_id)`);

  db.exec(`CREATE TABLE IF NOT EXISTS wave_claims (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    wave_id TEXT NOT NULL,
    cluster_id TEXT NOT NULL,
    agent TEXT NOT NULL,
    role TEXT NOT NULL,
    branch TEXT,
    started_at INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    released_at INTEGER,
    FOREIGN KEY (wave_id) REFERENCES wave_ledger(wave_id) ON DELETE CASCADE
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wave_claims_wave ON wave_claims(wave_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wave_claims_cluster ON wave_claims(cluster_id)`);

  db.exec(`CREATE TABLE IF NOT EXISTS wave_escalations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    wave_id TEXT NOT NULL,
    cluster_id TEXT,
    change_id TEXT,
    category TEXT NOT NULL,
    severity TEXT NOT NULL DEFAULT 'high',
    payload TEXT NOT NULL,
    on_escalation TEXT NOT NULL DEFAULT 'record-and-continue',
    status TEXT NOT NULL DEFAULT 'open',
    created_at INTEGER NOT NULL,
    resolved_at INTEGER,
    resolution TEXT,
    FOREIGN KEY (wave_id) REFERENCES wave_ledger(wave_id) ON DELETE CASCADE
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wave_escalations_wave ON wave_escalations(wave_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wave_escalations_cluster ON wave_escalations(cluster_id)`);

  // 审核留痕（agent-fleet-workbench-dashboard 1.1）：审核岗每次表态都必须落库，
  // 只在回合正文里写等于没表态——「打回了几轮、为什么」是下一轮实施的输入，
  // 也是人复盘质量的素材，丢了就再也拿不回来。
  //
  // tide-task-plan-and-role-stages 2.3：verdict 从「按 change 一张表」升级为
  // 可以挂在具体审核任务名下（task_id）。旧行 task_id 为 NULL，读面按 change
  // 级解释——升级无需改写任何存量行（加列即可，见 ensureWaveReviewColumns）。
  db.exec(`CREATE TABLE IF NOT EXISTS wave_reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    wave_id TEXT NOT NULL,
    cluster_id TEXT,
    change_id TEXT NOT NULL,
    reviewer TEXT NOT NULL,
    verdict TEXT NOT NULL,
    reasons TEXT NOT NULL DEFAULT '[]',
    round INTEGER NOT NULL,
    at INTEGER NOT NULL,
    FOREIGN KEY (wave_id) REFERENCES wave_ledger(wave_id) ON DELETE CASCADE
  )`);
  ensureWaveReviewColumns(db);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wave_reviews_wave ON wave_reviews(wave_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wave_reviews_change ON wave_reviews(change_id)`);
}

function nowMs() { return Date.now(); }
function nowIso() { return new Date().toISOString(); }
function db() { return getWaveDb(); }

/** Task APIs refuse to run when the rollback switch is on. */
function taskDb() {
  if (!taskLedgerEnabled()) throw new Error("TIDE_TASK_LEDGER_DISABLED");
  return db();
}

/** 生成下一个波次 ID：wave-YYYY-MM-DD-NN */
export function nextWaveId(existingWaves = []) {
  const today = new Date().toISOString().slice(0, 10).replace(/-/g, "-");
  const prefix = `wave-${today}-`;
  let maxN = 0;
  for (const w of existingWaves) {
    if (w.startsWith(prefix)) {
      const n = parseInt(w.slice(prefix.length), 10);
      if (Number.isFinite(n)) maxN = Math.max(maxN, n);
    }
  }
  return `${prefix}${(maxN + 1).toString().padStart(2, "0")}`;
}

/** One wave_ledger row → the camelCase record every reader uses. */
function waveRowToLedger(row) {
  return {
    waveId: row.wave_id,
    startedAt: new Date(row.started_at).toISOString(),
    capacity: row.capacity,
    wipLimit: row.wip_limit,
    status: row.status,
    escalationConfig: JSON.parse(row.escalation_config || "{}"),
    closedAt: row.closed_at ? new Date(row.closed_at).toISOString() : null,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    fleetId: row.fleet_id ?? null,
  };
}

/** 读取波次主记录 */
export function getWaveLedger(waveId) {
  const row = db().prepare("SELECT * FROM wave_ledger WHERE wave_id = ?").get(waveId);
  if (!row) return null;
  return waveRowToLedger(row);
}

/**
 * 表存在性探针 SQL：SQLite 读 sqlite_master；PG 桥读 information_schema（current_schema()
 * 与建表连接默认 schema 一致）。返回可直接交给 .prepare() 的语句。
 */
function probeLedgerTablesSql(conn, names) {
  const inList = names.map((n) => `'${n}'`).join(", ");
  if (conn instanceof PgSyncDatabase) {
    return `SELECT table_name AS name FROM information_schema.tables
      WHERE table_schema = current_schema() AND table_name IN (${inList})`;
  }
  return `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${inList})`;
}

/**
 * Non-terminal cards of one wave — exactly the set a close would leave behind
 * (tide-wave-recovery-cli). Reads on the caller's connection: cancel/requeue
 * already hold a write tx, and opening a second connection to the same file
 * inside one would block on its own lock.
 */
function activeTaskRows(conn, waveId) {
  if (!taskLedgerEnabled()) return [];
  // A ledger that predates the task tables cannot answer; the wave-level close
  // keeps its pre-task-ledger behaviour instead of refusing on an unknown.
  // Probed explicitly rather than swallowing every error: a real SQL failure
  // must surface, not be laundered into "no active tasks".
  const hasTable = conn.prepare(probeLedgerTablesSql(conn, ["task_ledger"])).get();
  if (!hasTable) return [];
  const marks = TASK_ACTIVE_STATES.map(() => "?").join(", ");
  return conn.prepare(
    `SELECT task_id, status, change_id, attempt FROM task_ledger
      WHERE wave_id = ? AND status IN (${marks})
      ORDER BY created_at, task_id`,
  ).all(waveId, ...TASK_ACTIVE_STATES).map((r) => ({
    taskId: r.task_id,
    status: r.status,
    changeId: r.change_id ?? null,
    attempt: Number(r.attempt ?? 0),
  }));
}

/** 写入/更新波次主记录 */
function upsertWaveLedgerRow(waveId, data) {
  const now = nowMs();
  const row = db().prepare("SELECT 1 FROM wave_ledger WHERE wave_id = ?").get(waveId);
  if (row) {
    db().prepare(`
      UPDATE wave_ledger SET
        capacity = ?, wip_limit = ?, status = ?,
        escalation_config = ?, closed_at = ?, updated_at = ?, fleet_id = ?
      WHERE wave_id = ?
    `).run(
      data.capacity, data.wipLimit, data.status,
      JSON.stringify(data.escalationConfig || {}),
      data.closedAt ? new Date(data.closedAt).getTime() : null,
      now, data.fleetId ?? null, waveId
    );
  } else {
    db().prepare(`
      INSERT INTO wave_ledger (wave_id, started_at, capacity, wip_limit, status, escalation_config, closed_at, created_at, updated_at, fleet_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      waveId,
      data.startedAt ? new Date(data.startedAt).getTime() : nowMs(),
      data.capacity,
      data.wipLimit,
      data.status,
      JSON.stringify(data.escalationConfig || {}),
      data.closedAt ? new Date(data.closedAt).getTime() : null,
      now,
      now,
      data.fleetId ?? null
    );
  }
}

/** 列出波次；fleetId 给定时只看该舰队（无归属波次不出现在任何舰队看板） */
export function listWaves({ fleetId = null } = {}) {
  const rows = fleetId
    ? db().prepare("SELECT wave_id FROM wave_ledger WHERE fleet_id = ? ORDER BY created_at DESC").all(fleetId)
    : db().prepare("SELECT wave_id FROM wave_ledger ORDER BY created_at DESC").all();
  return rows.map(r => r.wave_id);
}

/** 创建新波次（自动生成 ID 或指定）；fleetId 归属该舰队，同舰队同时只允许一支 open 波次 */
export function createWave({ capacity = 3, wipMultiplier = 2, customId = null, fleetId = null } = {}) {
  if (fleetId) {
    const open = listWaves({ fleetId }).filter((wid) => {
      const l = getWaveLedger(wid);
      return l && l.status === "open";
    });
    if (open.length) {
      throw new Error(
        `Fleet ${fleetId} already has an open wave ${open[0]}; close it before opening another`,
      );
    }
  }
  const existing = listWaves();
  const waveId = customId ?? nextWaveId(existing);
  const now = nowIso();
  const ledger = {
    waveId,
    startedAt: now,
    capacity,
    wipLimit: capacity * wipMultiplier,
    clusters: [],
    claims: [],
    escalations: [],
    status: "open",
    fleetId,
    escalationConfig: ESCALATION_CATEGORIES.reduce((acc, cat) => {
      acc[cat] = "record-and-continue";
      return acc;
    }, {}),
  };
  upsertWaveLedgerRow(waveId, ledger);
  return getWaveLedger(waveId);
}

/** 配置本波次的升级处置（覆盖默认）；非法处置模式点名拒绝 */
export function setWaveEscalationConfig(waveId, config) {
  const ledger = getWaveLedger(waveId);
  if (!ledger) throw new Error(`Wave ${waveId} not found`);
  for (const [cat, mode] of Object.entries(config)) {
    if (!ON_ESCALATION_MODES.includes(mode)) {
      throw new Error(`Invalid onEscalation mode: ${mode} (for category ${cat})`);
    }
    if (!ESCALATION_CATEGORIES.includes(cat)) {
      throw new Error(`Invalid escalation category: ${cat}`);
    }
  }
  ledger.escalationConfig = { ...ledger.escalationConfig, ...config };
  upsertWaveLedgerRow(waveId, ledger);
  return ledger.escalationConfig;
}

/** 记录分簇结果 */
export function setWaveClusters(waveId, clusters) {
  const ledger = getWaveLedger(waveId);
  if (!ledger) throw new Error(`Wave ${waveId} not found`);

  const now = nowMs();
  // 删除旧簇
  db().prepare("DELETE FROM wave_clusters WHERE wave_id = ?").run(waveId);

  const stmt = db().prepare(`
    INSERT INTO wave_clusters (wave_id, cluster_id, change_ids, target_repo, shared_files, width, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const inserted = clusters.map((c, i) => {
    const clusterId = c.clusterId ?? `C${i + 1}`;
    stmt.run(waveId, clusterId, JSON.stringify(c.changeIds ?? []), c.targetRepo ?? null,
      JSON.stringify(c.sharedFiles ?? []), c.width ?? c.changeIds?.length ?? 1, "ready", now);
    return {
      clusterId,
      changeIds: c.changeIds ?? [],
      targetRepo: c.targetRepo,
      sharedFiles: c.sharedFiles ?? [],
      width: c.width ?? c.changeIds?.length ?? 1,
      status: "ready",
      createdAt: nowIso(),
    };
  });
  return inserted;
}
export function claimCluster(waveId, clusterId, agent, role, branch) {
  const ledger = getWaveLedger(waveId);
  if (!ledger) throw new Error(`Wave ${waveId} not found`);
  if (role !== "implementer") {
    throw new Error(`claimCluster only locks implementer posts (got role="${role}")`);
  }

  const cluster = db().prepare("SELECT * FROM wave_clusters WHERE wave_id = ? AND cluster_id = ?").get(waveId, clusterId);
  if (!cluster) throw new Error(`Cluster ${clusterId} not found in wave ${waveId}`);

  // 检查簇锁：同簇只允许一个 active claim（无论 role），第二个领取者必须被拒
  const existingClaim = db().prepare(`
    SELECT * FROM wave_claims
    WHERE wave_id = ? AND cluster_id = ? AND status = 'active'
  `).get(waveId, clusterId);
  if (existingClaim) {
    throw new Error(
      `Cluster ${clusterId} already locked by ${existingClaim.agent} (${existingClaim.role}) since ${new Date(existingClaim.started_at).toISOString()}`
    );
  }

  const now = nowMs();
  db().prepare(`
    INSERT INTO wave_claims (wave_id, cluster_id, agent, role, branch, started_at, status)
    VALUES (?, ?, ?, ?, ?, ?, 'active')
  `).run(waveId, clusterId, agent, role, branch ?? null, now);

  db().prepare("UPDATE wave_clusters SET status = 'claimed' WHERE wave_id = ? AND cluster_id = ?").run(waveId, clusterId);

  return {
    clusterId, agent, role, branch,
    startedAt: nowIso(),
    status: "active",
  };
}

/** 释放分簇（实施完成/阻塞/合并后） */
export function releaseCluster(waveId, clusterId, agent, status = "released") {
  const ledger = getWaveLedger(waveId);
  if (!ledger) throw new Error(`Wave ${waveId} not found`);

  const claim = db().prepare(`
    SELECT * FROM wave_claims
    WHERE wave_id = ? AND cluster_id = ? AND agent = ? AND status = 'active'
  `).get(waveId, clusterId, agent);
  if (!claim) throw new Error(`No active claim for ${agent} on cluster ${clusterId}`);

  const now = nowMs();
  db().prepare(`
    UPDATE wave_claims SET status = ?, released_at = ? WHERE id = ?
  `).run(status, now, claim.id);

  const cluster = db().prepare("SELECT * FROM wave_clusters WHERE wave_id = ? AND cluster_id = ?").get(waveId, clusterId);
  if (cluster) {
    db().prepare("UPDATE wave_clusters SET status = ? WHERE wave_id = ? AND cluster_id = ?")
      .run(status === "merged" ? "merged" : "ready", waveId, clusterId);
  }
  return { ...claim, status, releasedAt: nowIso() };
}

/** 记录升级 */
export function recordEscalation(waveId, esc) {
  const ledger = getWaveLedger(waveId);
  if (!ledger) throw new Error(`Wave ${waveId} not found`);

  const onEscalation = esc.onEscalation ?? ledger.escalationConfig?.[esc.category] ?? "record-and-continue";

  // 检查 category 合法性
  if (!ESCALATION_CATEGORIES.includes(esc.category)) {
    throw new Error(`Invalid escalation category: ${esc.category}`);
  }
  // 检查 onEscalation 合法性
  if (!ON_ESCALATION_MODES.includes(onEscalation)) {
    throw new Error(`Invalid onEscalation mode: ${onEscalation}`);
  }

  db().prepare(`
    INSERT INTO wave_escalations (wave_id, cluster_id, change_id, category, severity, payload, on_escalation, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?)
  `).run(waveId, esc.clusterId ?? null, esc.changeId ?? null, esc.category, esc.severity ?? "high", esc.payload, onEscalation, nowMs());

  const row = db().prepare(
    "SELECT * FROM wave_escalations WHERE wave_id = ? ORDER BY id DESC LIMIT 1"
  ).get(waveId);

  return {
    id: row.id,
    waveId,
    clusterId: esc.clusterId ?? null,
    changeId: esc.changeId ?? null,
    category: esc.category,
    severity: esc.severity ?? "high",
    payload: esc.payload,
    onEscalation,
    status: "open",
    createdAt: nowIso(),
  };
}

/** 解决升级 */
export function resolveEscalation(waveId, escId, resolution) {
  const esc = db().prepare("SELECT * FROM wave_escalations WHERE wave_id = ? AND id = ?").get(waveId, escId);
  if (!esc) throw new Error(`Escalation ${escId} not found`);

  const now = nowMs();
  db().prepare(`
    UPDATE wave_escalations SET status = 'resolved', resolved_at = ?, resolution = ? WHERE id = ?
  `).run(now, resolution, escId);

  return { ...esc, status: "resolved", resolvedAt: nowIso(), resolution };
}

/**
 * Runner liveness check: is a `tide-run-backlog.mjs --changes <changeId>` process
 * still alive? Uses `pgrep -f` (same pattern as tide-inspect.mjs). Fail-open:
 * if pgrep is unavailable or errors, returns false (treat as "not alive") so
 * the wave can still close.
 *
 * @param {string} changeId
 * @param {(changeId: string) => boolean} [isAlive] — injectable for tests
 * @returns {boolean}
 */
export function runnerAliveFor(changeId, isAlive = null) {
  if (!changeId) return false;
  if (typeof isAlive === "function") return isAlive(changeId);
  try {
    execFileSync("pgrep", ["-f", `tide-run-backlog\\.mjs --changes ${changeId}( |$)`], { stdio: "ignore" });
    return true;
  } catch { return false; }
}

/**
 * Close one wave on a caller-held connection.
 *
 * `force` defaults to TRUE only to preserve the pre-existing behaviour of the
 * dispatch drivers, which close their own wave at exit and must never start
 * refusing because a blocked card is still there. The operator face
 * (`tide wave close`) passes force:false so a human is told WHICH cards are
 * still non-terminal instead of silently burying them under a closed wave.
 *
 * Before a force-close, a liveness precheck refuses while a runner for any
 * non-terminal change is still alive (`WAVE_CLOSE_RUNNER_ALIVE`): the card may
 * be mid-flight, and closing would let the next drive round re-dispatch it
 * (add-wave-close-liveness). `allowRunningRunner:true` is the explicit override.
 *
 * Every close that leaves non-terminal cards behind writes one
 * `task.wave_forced_closed` event per card, naming the operator — the audit
 * line the nightly hand-SQL never left (tide-wave-recovery-cli 1.1).
 */
/**
 * tide-offer-claim-window: closeWave 的 stale-offered 回收最小龄期（120s）。
 * 刚 offer 的卡正处于 offer→claim 交接窗口，不得被关波次抢收。
 */
export const STALE_OFFERED_MIN_AGE_MS = 120_000;

function applyWaveClose(conn, waveId, {
  force = true,
  operator = null,
  reason = null,
  now = nowMs(),
  allowRunningRunner = false,
  isAlive = null,
  cancelLeftovers = false,
  skipUnattempted = true,
} = {}) {
  const row = conn.prepare("SELECT * FROM wave_ledger WHERE wave_id = ?").get(waveId);
  if (!row) {
    const err = new Error(`Wave ${waveId} not found`);
    err.code = "WAVE_NOT_FOUND";
    throw err;
  }
  const active = activeTaskRows(conn, waveId);
  const publicActive = active.map(({ taskId, status, changeId }) => ({ taskId, status, changeId }));

  // Idempotent: an already-closed wave is a fact, not an error, and must not
  // grow a second set of forced-close events.
  if (row.status === "closed") {
    return { ...waveRowToLedger(row), activeTasks: publicActive, forced: false, noop: true, closedTaskIds: [], cancelledTaskIds: [] };
  }

  if (active.length > 0 && !force) {
    const named = active.map((t) => `${t.taskId}(${t.status})`).join(", ");
    const err = new Error(
      `WAVE_CLOSE_REFUSED: ${waveId} 仍有 ${active.length} 张非终态卡：${named}`,
    );
    err.code = "WAVE_CLOSE_REFUSED";
    err.waveId = waveId;
    err.activeTasks = publicActive;
    throw err;
  }

  // Liveness precheck (add-wave-close-liveness): before force-closing, check
  // if any runner for the wave's non-terminal changes is still alive. If so,
  // refuse to close — the runner may still be writing to the worktree and
  // force-closing would let the next drive round re-dispatch the same card.
  if (force && active.length > 0 && !allowRunningRunner) {
    const changeIds = [...new Set(active.map((t) => t.changeId).filter(Boolean))];
    const aliveChanges = changeIds.filter((cid) => runnerAliveFor(cid, isAlive));
    if (aliveChanges.length > 0) {
      const err = new Error(
        `WAVE_CLOSE_RUNNER_ALIVE: ${waveId} 有 ${aliveChanges.length} 个 change 的 runner 仍在运行：${aliveChanges.join(", ")}`,
      );
      err.code = "WAVE_CLOSE_RUNNER_ALIVE";
      err.waveId = waveId;
      err.aliveChanges = aliveChanges;
      throw err;
    }
  }

  let recordedForcedTaskIds = [];
  let cancelledTaskIds = [];
  writeTx(conn, () => {
    conn.prepare(
      "UPDATE wave_ledger SET status = 'closed', closed_at = ?, updated_at = ? WHERE wave_id = ?",
    ).run(now, now, waveId);
    // Driver rounds close their wave at exit while queued/offered cards simply
    // wait for the next round; a never-attempted card was not "left behind" by
    // a force close. Only attempted cards (or an operator's explicit
    // --force, which also cancels them below) get the audit event. This keeps
    // a waiting card from emitting one event per hourly wave (175 on a single
    // card measured 2026-12-25).
    const toRecord = cancelLeftovers || !skipUnattempted
      ? active
      : active.filter((t) => Number(t.attempt ?? 0) > 0 || t.status === "running" || t.status === "leased");
    for (const t of toRecord) {
      taskEvent(conn, t.taskId, "task.wave_forced_closed", {
        detail: {
          waveId,
          status: t.status,
          operator: operator ?? "operator",
          reason: reason ?? "wave_close_force",
          via: "closeWave",
        },
        now,
      });
    }
    recordedForcedTaskIds = toRecord.map((t) => t.taskId);
    // Operator-facing force close: "leftover cards" are abandoned work, not a
    // queue for the next wave. Settle them here exactly as `tide cancel` does
    // (close claim, terminal cancelled + audit event) so they cannot be
    // re-offered/re-claimed in a loop. Driver auto-close leaves this false and
    // keeps waiters for the next round.
    if (cancelLeftovers) {
      for (const t of active) {
        const activeClaim = conn.prepare("SELECT id FROM task_claims WHERE task_id = ? AND status = 'active'").get(t.taskId);
        let claimClosed = false;
        if (activeClaim) {
          const done = conn.prepare(`UPDATE task_claims SET status = 'closed', closed_at = ?, close_reason = 'wave_force_closed'
            WHERE id = ? AND status = 'active'`).run(now, activeClaim.id);
          claimClosed = done.changes > 0;
        }
        const full = conn.prepare("SELECT * FROM task_ledger WHERE task_id = ?").get(t.taskId);
        if (full) {
          taskTransition(conn, full, "cancelled", {
            now,
            detail: {
              reason: "wave_force_closed",
              via: "closeWave",
              operator: operator ?? "operator",
              claimClosed,
              claimId: activeClaim?.id ?? null,
              countsAsFailure: false,
            },
          });
          conn.prepare(`UPDATE task_ledger SET lease_owner = NULL, lease_expires_at = NULL,
            heartbeat_at = NULL, updated_at = ? WHERE task_id = ?`).run(now, t.taskId);
          taskEvent(conn, t.taskId, "task.cancelled", {
            attempt: Number(full.attempt ?? 0),
            detail: {
              reason: "wave_force_closed",
              via: "closeWave",
              operator: operator ?? "operator",
              claimClosed,
              claimId: activeClaim?.id ?? null,
              countsAsFailure: false,
            },
            now,
          });
          cancelledTaskIds.push(t.taskId);
        }
      }
    }
    // tide-watch-notify: one wave-level close event, so `tide watch` sees the
    // end of the wave even when no card lands terminal in that same instant.
    waveEvent(conn, waveId, "wave.closed", { detail: waveCloseDetail(conn, waveId), now });

    // tide-stale-offered-reclaim: offered cards stranded on a closing wave
    // have no path back (requeue only takes blocked/cancelled/failed). Reclaim
    // them to queued + event. Skip any with an active claim (running 伪装态).
    // tide-offer-claim-window: an offer younger than the handoff minimum age is
    // NOT stranded — the offer→claim handoff is still in flight, so reclaiming
    // it would race the claimer (measured: 9 consecutive false ledger_contended).
    const staleOffered = conn.prepare(
      `SELECT task_id, updated_at FROM task_ledger
       WHERE wave_id = ? AND status = 'offered'
       AND updated_at <= ?
       AND task_id NOT IN (
         SELECT task_id FROM task_claims WHERE status = 'active'
       )`,
    ).all(waveId, now - STALE_OFFERED_MIN_AGE_MS);
    for (const t of staleOffered) {
      conn.prepare("UPDATE task_ledger SET status = 'queued', updated_at = ? WHERE task_id = ?")
        .run(now, t.task_id);
      taskEvent(conn, t.task_id, "task.stale_offered_reclaimed", {
        detail: { waveId, ageMs: now - (t.updated_at ?? 0), minimumAgeMs: STALE_OFFERED_MIN_AGE_MS, via: "closeWave" },
        now,
      });
    }
  });

  return {
    ...waveRowToLedger(conn.prepare("SELECT * FROM wave_ledger WHERE wave_id = ?").get(waveId)),
    activeTasks: publicActive,
    forced: active.length > 0,
    noop: false,
    closedTaskIds: active.map((t) => t.taskId),
    recordedForcedTaskIds,
    cancelledTaskIds,
  };
}

/**
 * 关闭波次。
 *
 * `force:false` refuses (throws `WAVE_CLOSE_REFUSED`, with `activeTasks`) while
 * any card is non-terminal — the operator-facing refusal of
 * `tide wave close`; `--force` closes anyway and records who did it on every
 * card left behind. Already-closed is a no-op (idempotent, `noop:true`).
 */
export function closeWave(waveId, {
  force = true,
  operator = null,
  reason = null,
  now = nowMs(),
  allowRunningRunner = false,
  isAlive = null,
  cancelLeftovers = false,
  skipUnattempted = true,
} = {}) {
  return applyWaveClose(db(), waveId, {
    force,
    operator,
    reason,
    now,
    allowRunningRunner,
    isAlive,
    cancelLeftovers,
    skipUnattempted,
  });
}

/** 查询：某 change 是否已在某波次被领取 */
export function findChangeClaim(waveId, changeId) {
  const ledger = getWaveLedger(waveId);
  if (!ledger) return null;
  const cluster = db().prepare(`
    SELECT * FROM wave_clusters WHERE wave_id = ? AND CAST(change_ids AS TEXT) LIKE ?
  `).get(waveId, `%${changeId}%`); // 简化匹配，实际用 json_each
  if (!cluster) return null;
  const claim = db().prepare(`
    SELECT * FROM wave_claims WHERE wave_id = ? AND cluster_id = ? AND status = 'active'
  `).get(waveId, cluster.cluster_id);
  return claim ? { clusterId: cluster.cluster_id, ...claim } : null;
}

/** 查询：某 change 是否在两个不同簇被 claim（冲突） */
export function findChangeDualClaim(waveId, changeId) {
  const ledger = getWaveLedger(waveId);
  if (!ledger) return null;
  const clusters = db().prepare(`
    SELECT * FROM wave_clusters WHERE wave_id = ? AND change_ids LIKE ?
  `).all(waveId, `%${changeId}%`);
  if (clusters.length <= 1) return null;
  const claims = clusters.map(c =>
    db().prepare("SELECT * FROM wave_claims WHERE wave_id = ? AND cluster_id = ? AND status = 'active'").get(waveId, c.cluster_id)
  ).filter(Boolean);
  return {
    changeId,
    clusters: clusters.map(c => c.cluster_id),
    claims,
  };
}

/** 查询：本波次所有 open escalations */
export function listOpenEscalations(waveId) {
  const ledger = getWaveLedger(waveId);
  if (!ledger) return [];
  return db().prepare("SELECT * FROM wave_escalations WHERE wave_id = ? AND status = 'open'").all(waveId)
    .map(e => ({ ...e, createdAt: new Date(e.created_at).toISOString() }));
}

/** 查询：需人工裁决的升级 */
export function listBlockingEscalations(waveId) {
  const open = listOpenEscalations(waveId);
  return open.filter(e => e.on_escalation === "block-until-human");
}

// ── 审核留痕（workbench 1.2 / 1.3） ─────────────────────────────────────────
export const REVIEW_VERDICTS = Object.freeze(["pass", "block"]);

/**
 * 记一次审核表态。round 按 (wave, change) 自增；block 必须带至少一条理由。
 *
 * `taskId`（tide-task-plan-and-role-stages 2.3）把 verdict 挂到具体的审核任务
 * 名下；不传 = 旧的 change 级表态，存 NULL，读面照旧按 change 聚合。两者共用
 * 一张表与同一套 round 序列——升级不是第二本账。
 */
export function recordReview(waveId, { clusterId = null, changeId, reviewer, verdict, reasons = [], taskId = null, now = nowMs() } = {}) {
  const ledger = getWaveLedger(waveId);
  if (!ledger) throw new Error(`Wave ${waveId} not found`);
  if (!changeId || typeof changeId !== "string") throw new Error("recordReview requires changeId");
  if (!REVIEW_VERDICTS.includes(verdict)) throw new Error(`Invalid verdict: ${verdict} (want ${REVIEW_VERDICTS.join("|")})`);
  if (!Array.isArray(reasons)) throw new Error("reasons must be an array of strings");
  if (verdict === "block" && reasons.length === 0) {
    throw new Error("block verdict requires at least one reason — 打回必须说清为什么，否则下一轮无从下手");
  }
  if (taskId != null && (typeof taskId !== "string" || !taskId.trim())) {
    throw new Error("recordReview taskId must be a non-empty string when present");
  }

  const prev = db().prepare(
    "SELECT MAX(round) AS r FROM wave_reviews WHERE wave_id = ? AND change_id = ?"
  ).get(waveId, changeId);
  const round = (prev?.r ?? 0) + 1;

  db().prepare(`
    INSERT INTO wave_reviews (wave_id, cluster_id, change_id, reviewer, verdict, reasons, round, at, task_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(waveId, clusterId, changeId, reviewer ?? "reviewer", verdict, JSON.stringify(reasons), round, now, taskId ? taskId.trim() : null);

  return { waveId, clusterId, changeId, reviewer, verdict, reasons, round, at: now, taskId: taskId ? taskId.trim() : null };
}

/**
 * 只读投影：某波次（或某 change / 某任务）的全部审核记录，按 round 升序。
 *
 * `taskId`（tide-role-product-probe 1.1）是岗位产物探针的读面：「reviewer 回合
 * 的产物」= 一行 `task_id` 等于该卡的 wave_reviews。必须能按任务读——一个
 * change 有多张审核卡时，按 change 读会把别人的行当成本卡的产物，探针就变成
 * 恒 pass 的假绿灯。
 */
export function listReviews(waveId, { changeId = null, taskId = null } = {}) {
  const where = ["wave_id = ?"];
  const args = [waveId];
  if (changeId) { where.push("change_id = ?"); args.push(changeId); }
  if (taskId) { where.push("task_id = ?"); args.push(taskId); }
  const order = changeId || taskId ? "round" : "change_id, round";
  const rows = db().prepare(`SELECT * FROM wave_reviews WHERE ${where.join(" AND ")} ORDER BY ${order}`).all(...args);
  return rows.map(rowToReview);
}

function rowToReview(r) {
  return {
    id: r.id,
    waveId: r.wave_id,
    clusterId: r.cluster_id,
    changeId: r.change_id,
    reviewer: r.reviewer,
    verdict: r.verdict,
    reasons: safeParseArr(r.reasons),
    round: r.round,
    at: r.at,
    // NULL = 旧行，change 级表态（不是“未知”，是“升级前没有任务维度”）。
    taskId: r.task_id ?? null,
  };
}

/**
 * Pure: is `a` newer than `b` under the CROSS-WAVE rule (tide-admit-review-cross-wave)?
 *
 * `round` is a per-(wave, change) counter — two waves' rounds are not comparable,
 * so `at` leads and round only breaks ties inside one wave (identical `at`, e.g.
 * two rows written in the same millisecond).
 */
export function reviewRowIsNewer(a, b) {
  const atA = Number(a?.at ?? 0);
  const atB = Number(b?.at ?? 0);
  if (atA !== atB) return atA > atB;
  const roundA = Number(a?.round ?? 0);
  const roundB = Number(b?.round ?? 0);
  if (roundA !== roundB) return roundA > roundB;
  return Number(a?.id ?? 0) > Number(b?.id ?? 0);
}

/**
 * 跨波读面（tide-admit-review-cross-wave 1.1）：一个 change 的全部审核行，
 * 每个 taskId 只留 at 最新的一行。
 *
 * Why: `admit` used to read ONE wave (`listReviews(newestWave, {changeId})`). A
 * pass filed in an older wave whose taskId has no row in the newest wave then
 * read back as "never reviewed" — the answer went BACKWARDS from pass to
 * missing, contradicting `latestReviewFor`'s own "latest wins" semantics. A
 * change re-dispatched card by card spreads one card per wave, so "the newest
 * wave" is not "the newest verdict per card".
 *
 * Collapse rule, shared with `reviewRowIsNewer`: per `(taskId)` — NULL taskId
 * rows (pre-task-dimension, change-level statements) collapse as one bucket —
 * the newest `at` wins; `round` is only a same-wave tie-break, never a
 * cross-wave ordering. The returned list is one row per bucket, oldest first,
 * so a caller that re-sorts by round cannot resurrect a superseded verdict
 * (there is exactly one row per taskId to pick).
 */
export function listReviewsAcrossWaves(changeId, { taskId = null } = {}) {
  const id = String(changeId ?? "").trim();
  if (!id) return [];
  const where = ["change_id = ?"];
  const args = [id];
  if (taskId) { where.push("task_id = ?"); args.push(taskId); }
  const rows = db().prepare(
    `SELECT * FROM wave_reviews WHERE ${where.join(" AND ")} ORDER BY at, round, id`,
  ).all(...args).map(rowToReview);
  const newest = new Map();
  for (const row of rows) {
    const key = row.taskId ?? "";
    const prev = newest.get(key);
    if (!prev || reviewRowIsNewer(row, prev)) newest.set(key, row);
  }
  return [...newest.values()].sort((a, b) =>
    Number(a.at ?? 0) - Number(b.at ?? 0) || Number(a.id ?? 0) - Number(b.id ?? 0));
}

/**
 * 全量审核行批量读面：一次取 `wave_reviews` 全部行，调用方按 `waveId` 分组。
 * 替代「逐波 listReviews(waveId)」的 N+1；行序与 `listReviews` 同口径（change_id, round）。
 */
export function listReviewsAcrossAllWaves() {
  return db().prepare("SELECT * FROM wave_reviews ORDER BY change_id, round, id")
    .all().map(rowToReview);
}

/**
 * Pure: is this task row admit's OWN placeholder card (the merge card)?
 *
 * `tide-run-backlog` closes a plan change with ONE `bl-<change>--merge` card
 * whose acceptance is `tide admit --change <id>` — the admission judgement
 * itself. Judging that card's own gate inside `admit` is circular: its "fail"
 * only says "admit has not passed yet", and a board that ranks it as execution
 * evidence lets a process state (7e: the card waiting on admit) override every
 * plan card's real pass. Two writers spelled the card differently over time
 * (`kind=merge`, or `kind=review` with the admit item), so identity is the
 * ACCEPTANCE, with `kind` as the older shape's name.
 */
export function isMergeAdmissionCard(task) {
  if (!task) return false;
  if (String(task.kind ?? "") === "merge") return true;
  const pools = [
    Array.isArray(task.acceptance) ? task.acceptance : [],
    Array.isArray(task?.card?.acceptance) ? task.card.acceptance : [],
    Array.isArray(task?.card?.source?.flow?.acceptance) ? task.card.source.flow.acceptance : [],
  ];
  return pools.some((list) => list.some((item) => {
    if (String(item?.id ?? "") !== "admit") return false;
    const target = String(item?.target ?? item?.command ?? "");
    return /\badmit\b/.test(target) && /--change\b/.test(target);
  }));
}

function safeParseArr(raw) {
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

// ── 只读投影（console wave 泳道用） ─────────────────────────────────────────
export function listWaveClusters(waveId) {
  return db().prepare("SELECT * FROM wave_clusters WHERE wave_id = ? ORDER BY id").all(waveId);
}

export function listWaveClaims(waveId) {
  return db().prepare("SELECT * FROM wave_claims WHERE wave_id = ? ORDER BY id").all(waveId);
}

// ── Task ledger (tide-v2-task-lease-acp-workers ①④⑦) ───────────────────────
//
// task_ledger: one row per dispatchable task card (the unit of work; NOT a
//              post/role slot). task_claims: one row per attempt; at most one
//              active row per task (partial unique index) and per non-null
//              workbench_ref (the work-claim-lease unit it borrowed).
// task_events: append-only audit — every transition and lease event, so the
//              console can show attempt / expiry / reason without guessing.
//
// Old wave_* tables are untouched (rollback: drop the readers, keep the data).

// Columns added after task_claims shipped. The planner is exported so a test can
// pin "which ALTERs would this old schema need" without opening a database.
export const TASK_CLAIM_ADDED_COLUMNS = Object.freeze([
  ["flotilla_session", "TEXT"],
  ["flotilla_acp_session", "TEXT"],
]);

/** Pure: the ALTER statements an existing column set still needs. */
export function taskClaimColumnPlan(existingColumns = []) {
  const have = new Set((existingColumns ?? []).map((c) => String(c)));
  return TASK_CLAIM_ADDED_COLUMNS.filter(([name]) => !have.has(name)).map(([name, type]) => `ALTER TABLE task_claims ADD COLUMN ${name} ${type}`);
}

function ensureTaskClaimColumns(conn) {
  try {
    const cols = conn.prepare("PRAGMA table_info(task_claims)").all().map((c) => c.name);
    for (const ddl of taskClaimColumnPlan(cols)) conn.exec(ddl);
  } catch (e) {
    // A ledger that cannot read its own schema is a louder problem than a
    // missing optional column; do not mask it as "column exists".
    if (!/no such table/i.test(String(e?.message ?? e))) throw e;
  }
}

// ── wave_reviews.task_id (tide-task-plan-and-role-stages 2.3) ───────────────
// A review verdict used to be change-level only; a review TASK's verdict must
// be attributable to that card. Nullable on purpose: every pre-existing row is
// a change-level verdict, and a reader must be able to tell the two apart.
export const WAVE_REVIEW_ADDED_COLUMNS = Object.freeze([["task_id", "TEXT"]]);

/** Pure: the ALTER statements an existing wave_reviews column set still needs. */
export function waveReviewColumnPlan(existingColumns = []) {
  const have = new Set((existingColumns ?? []).map((c) => String(c)));
  return WAVE_REVIEW_ADDED_COLUMNS.filter(([name]) => !have.has(name))
    .map(([name, type]) => `ALTER TABLE wave_reviews ADD COLUMN ${name} ${type}`);
}

function ensureWaveReviewColumns(conn) {
  try {
    const cols = conn.prepare("PRAGMA table_info(wave_reviews)").all().map((c) => c.name);
    for (const ddl of waveReviewColumnPlan(cols)) conn.exec(ddl);
  } catch (e) {
    if (!/no such table/i.test(String(e?.message ?? e))) throw e;
  }
}

// ── task_ledger.kind / needs (tide-task-plan-and-role-stages 2.1) ──────────
// The ledger's task-kind vocabulary is the plan's dispatchable kinds plus
// `merge` (a merge card is a task row; merging itself is stewardship, never
// authored in tasks.yaml). The plan contract lives in server/tide-task-plan.js;
// a test pins that this list is exactly `TASK_PLAN_KINDS + merge`, so the two
// vocabularies cannot drift silently.
export const TASK_LEDGER_KINDS = Object.freeze(["implement", "review", "verify", "operate", "merge"]);

// Columns added after task_ledger shipped. Defaults are part of the migration:
// an old row is an implement unit of work with no dependencies, which is the
// pre-change semantics exactly (one change = one card = implement).
export const TASK_LEDGER_ADDED_COLUMNS = Object.freeze([
  ["kind", "TEXT NOT NULL DEFAULT 'implement'"],
  ["needs", "TEXT NOT NULL DEFAULT '[]'"],
]);

/** Pure: the ALTER statements an existing task_ledger column set still needs. */
export function taskLedgerColumnPlan(existingColumns = []) {
  const have = new Set((existingColumns ?? []).map((c) => String(c)));
  return TASK_LEDGER_ADDED_COLUMNS.filter(([name]) => !have.has(name))
    .map(([name, type]) => `ALTER TABLE task_ledger ADD COLUMN ${name} ${type}`);
}

function ensureTaskLedgerColumns(conn) {
  try {
    const cols = conn.prepare("PRAGMA table_info(task_ledger)").all().map((c) => c.name);
    for (const ddl of taskLedgerColumnPlan(cols)) conn.exec(ddl);
  } catch (e) {
    if (!/no such table/i.test(String(e?.message ?? e))) throw e;
  }
}

export const TASK_STATES = Object.freeze([
  "queued",
  "offered",
  "leased",
  "running",
  "ready",
  "blocked",
  "done",
  "failed",
  "cancelled",
]);

// Every edge is explicit; anything not listed is TASK_ILLEGAL_TRANSITION.
export const TASK_TRANSITIONS = Object.freeze({
  // queued → ready (00:15): a needs-chain card whose gate regate passes while it
  // still waits (pre-dispatch regate ran early) goes straight to the settle path
  // instead of needing another dispatch round (b7 00:12, dash 2.1 measured).
  queued: ["offered", "ready", "blocked", "cancelled"],
  // offered → ready (20:05): a pre-dispatch regate that passes proves the card
  // done; completeTask requires ready, so the settle path returns it first.
  offered: ["leased", "blocked", "queued", "cancelled", "ready"],
  // leased/running → offered (us-mm-lease-reclaim): a node whose heartbeat
  // lapses past its lease has its running card reclaimed by the node-lease
  // reclaimer so the card can be re-dispatched (see reclaimNodeLeases).
  leased: ["running", "offered", "ready", "blocked", "cancelled"],
  running: ["done", "failed", "offered", "ready", "blocked", "cancelled"],
  ready: ["offered", "blocked", "done", "cancelled"],
  blocked: ["ready", "failed", "cancelled"],
  done: [],
  failed: ["ready"],
  cancelled: [],
});

export const TASK_ACTIVE_STATES = Object.freeze(["queued", "offered", "leased", "running", "ready", "blocked"]);

/** The read face's states. `settled`/`expired` carry a closed-set reason. */
export const TASK_READ_STATES = Object.freeze([
  "never_dispatched",
  "offered",
  "leased",
  "running",
  "settled",
  "expired",
  "blocked",
  "undetermined",
]);

function normalizeWhitelistEntry(entry) {
  return String(entry ?? "").trim().replace(/^\.\//, "");
}

// Exact-path whitelist (the gate compares changed paths with `includes`), plus
// the two shapes a wave may hand us: a directory (`dir/`) and a wildcard.
function whitelistEntryCovers(entry, file) {
  if (!entry || !file) return false;
  if (entry === "*" || entry === "**" || entry === "**/*") return true;
  if (entry === file) return true;
  if (entry.endsWith("/**")) {
    const dir = entry.slice(0, -3);
    return file === dir || file.startsWith(`${dir}/`);
  }
  if (entry.endsWith("/")) return file === entry.slice(0, -1) || file.startsWith(entry);
  return false;
}

/**
 * D2 cluster lock: two slices of one cluster may run in parallel only when
 * their file whitelists are disjoint. Returns the concrete paths that collide
 * (empty = disjoint). Pure so the ledger, a reader and the gate can agree
 * without a second implementation.
 */
export function taskWhitelistIntersection(a = [], b = []) {
  const left = (Array.isArray(a) ? a : []).map(normalizeWhitelistEntry).filter(Boolean);
  const right = (Array.isArray(b) ? b : []).map(normalizeWhitelistEntry).filter(Boolean);
  const hits = new Set();
  for (const x of left) {
    for (const y of right) {
      const xInY = whitelistEntryCovers(y, x);
      const yInX = whitelistEntryCovers(x, y);
      if (!xInY && !yInX) continue;
      // Name the file when one side is the concrete path; name the entry itself
      // when both are equal or both broad.
      hits.add(yInX && !xInY ? y : x);
    }
  }
  return [...hits].sort();
}

// ── 同 change 卡级并发（tide-intra-change-parallel 1.1）────────────────────
//
// 2026-12-23 P0 实测：同 change 并发恒 1.00、parallel_share 0.1%——选卡与 claim
// 都按「整 change」排他。这里把排他的粒度下沉到卡：同 change 的卡只要
// `file_whitelist` 不相交且并发未到策略上限，就可以各自占一个槽。
//
// 两条判据都在**真拿 claim 的同一事务里**判（不是只在选卡预演里判），所以两个
// 槽位并发 claim 也不会都读成「还没满」。策略值来自 lib/tide-policy.js
// （batch.maxConcurrentCardsPerChange / batch.conflictPolicy），change 级 override
// 由卡面 `source.tide.intraChangePolicy`（tasks.yaml `policy:`）携带。

/** 一张卡是不是 merge 占位卡（merge 不吃批内并发；它的白名单覆盖整个 change 目录）。 */
export function isMergeCardRow(task) {
  if (!task) return false;
  if (String(task.kind ?? "") === "merge") return true;
  return String(task.taskId ?? task[TASK_ID_FIELD] ?? "").endsWith("--merge");
}

/**
 * A card registered through the tide card bridge carries `source.tide`.
 * Rows written by direct `createTask` callers (legacy fixtures, one-off
 * probe scripts) do NOT — for those the pre-change cluster lock stays the
 * only same-change guard. The intra-change gate is therefore scoped to tide
 * cards (either side of the pair), never to the raw ledger row shape.
 */
export function isTideCard(card) {
  return Boolean(card && typeof card === "object" && card.source && typeof card.source === "object" && card.source.tide);
}

/**
 * 同 change 并发判定（纯函数）：peers 只该传**同 change 当前 leased/running 的
 * active claim 对应行**，merge 卡不进 peers。
 *
 * 返回 `{ ok: true }` 或具名拒绝：
 *   change_concurrency_cap — 并发已达 batch.maxConcurrentCardsPerChange；
 *   change_conflict        — 白名单与某张在跑卡相交（serialize 语义，不并行写同一文件）。
 */
export function intraChangeClaimVerdict({
  task = null,
  peers = [],
  maxConcurrentCardsPerChange = 3,
  conflictPolicy = "serialize",
  mergeCard = false,
} = {}) {
  if (!task) return { ok: true, skipped: "no_task" };
  const ownChange = String(task[TASK_FIELDS.changeId] ?? task.changeId ?? "").trim();
  if (!ownChange) return { ok: true, skipped: "no_change" };
  const active = (Array.isArray(peers) ? peers : [])
    .filter((p) => p && p.taskId !== (task.taskId ?? task[TASK_ID_FIELD]))
    .filter((p) => String(p[TASK_FIELDS.changeId] ?? p.changeId ?? "").trim() === ownChange)
    .filter((p) => !(p.mergeCard === true))
    .filter((p) => ["leased", "running"].includes(String(p.status ?? "")));
  if (mergeCard === true) {
    return { ok: true, merge: true, active: active.length, maxConcurrentCardsPerChange: Number(maxConcurrentCardsPerChange) || 1 };
  }
  const cap = Number.isFinite(Number(maxConcurrentCardsPerChange)) && Number(maxConcurrentCardsPerChange) >= 1
    ? Number(maxConcurrentCardsPerChange)
    : 1;
  if (active.length >= cap) {
    return {
      ok: false,
      code: "change_concurrency_cap",
      changeId: ownChange,
      active: active.length,
      maxConcurrentCardsPerChange: cap,
      holders: active.map((p) => p.taskId),
    };
  }
  // serialize（默认）以及未知策略一律按 serialize：绝不并行写同一文件。merge-card
  // 只是「冲突时改用合并卡」的预留枚举，尚未接线；在它真的能合并之前，安全的一侧
  // 永远是串行。
  const ownFiles = task[TASK_FIELDS.fileWhitelist] ?? task.fileWhitelist ?? [];
  for (const peer of active) {
    const intersecting = taskWhitelistIntersection(ownFiles, peer[TASK_FIELDS.fileWhitelist] ?? peer.fileWhitelist ?? []);
    if (intersecting.length === 0) continue;
    return {
      ok: false,
      code: "change_conflict",
      changeId: ownChange,
      conflictPolicy: conflictPolicy ?? "serialize",
      intersecting,
      holder: { taskId: peer.taskId, status: peer.status },
    };
  }
  return { ok: true, active: active.length, maxConcurrentCardsPerChange: cap };
}

/** 读一张卡生效的批内并发策略（fail-open：配置坏 → 内置默认，绝不阻断 claim）。 */
export function intraChangePolicyOf(task) {
  const override = task?.card?.source?.tide?.intraChangePolicy ?? task?.card?.source?.tide?.policy ?? null;
  const changeId = String(task?.[TASK_FIELDS.changeId] ?? task?.changeId ?? task?.card?.source?.tide?.changeId ?? "").trim() || null;
  try {
    return resolveChangeBatchPolicy({
      repoDir: task?.[TASK_FIELDS.repo] ?? task?.repo ?? null,
      changeId,
      changeOverride: override,
    });
  } catch {
    return { maxConcurrentCardsPerChange: 3, conflictPolicy: "serialize", policySha: null, warnings: [], overrideRejected: [] };
  }
}

/**
 * 当前持有 active claim 的卡（跨波），按 repo 可选过滤。选卡侧与 claim 闸共用
 * 这一条读面：两边看到的「在跑」必须是同一批行，否则预演会放行一张 claim 必拒的卡。
 */
export function listActiveClaimSlices({ repo = null } = {}) {
  const conn = taskDb();
  const where = ["c.status = 'active'", "t.status IN ('leased','running')"];
  const args = [];
  if (repo) { where.push("t.repo = ?"); args.push(repo); }
  return conn.prepare(`
    SELECT t.task_id AS task_id, t.change_id AS change_id, t.kind AS kind,
           t.status AS status, t.file_whitelist AS file_whitelist, t.card AS card
    FROM task_claims c JOIN task_ledger t ON t.task_id = c.task_id
    WHERE ${where.join(" AND ")}
    ORDER BY c.id`).all(...args).map((r) => ({
    taskId: r.task_id,
    changeId: r.change_id ?? null,
    kind: r.kind ?? "implement",
    status: r.status,
    fileWhitelist: safeParseArr(r.file_whitelist),
    mergeCard: isMergeCardRow({ kind: r.kind, taskId: r.task_id }),
    tideCard: isTideCard(r.card ? safeParseJson(r.card) : null),
  }));
}

// ── drive/<change> 小步集成的冲突留痕（tide-intra-change-parallel 1.2）──────
//
// 交付合入集成分支失败时，「这张卡被小步集成挡住了」必须有可读的台账表达：
// 一条具名冲突事件（点名分支与文件）+（能转的卡）ready→blocked。done 是既成
// 事实，不改判：事件照写、返回 done_is_terminal，读者看到「交付已 done，
// 集成分支没合进去」，而不是把 done 偷偷抹掉。
export const DELIVERY_INTEGRATED_CONFLICT_EVENT = DELIVERY_INTEGRATE_EVENT.conflict;

export function blockTaskForIntegrationConflict(taskId, {
  branch = null,
  files = [],
  laneSha = null,
  error = null,
  now = nowMs(),
} = {}) {
  if (!taskId) throw new Error("TASK_EVENT_TASK_ID_REQUIRED");
  const conn = taskDb();
  let out;
  writeTx(conn, () => {
    const task = conn.prepare("SELECT * FROM task_ledger WHERE task_id = ?").get(taskId);
    if (!task) { out = { ok: false, code: "not_found" }; return; }
    const named = [...new Set((Array.isArray(files) ? files : []).map((f) => String(f ?? "").trim()).filter(Boolean))];
    const detail = {
      branch: branch ?? null,
      files: named,
      laneSha: laneSha ?? null,
      reason: "integration_conflict",
      ...(error ? { error: String(error) } : {}),
    };
    taskEvent(conn, taskId, DELIVERY_INTEGRATED_CONFLICT_EVENT, { attempt: task.attempt, detail, now });
    if (task.status === "blocked") {
      out = { ok: true, transitioned: false, status: "blocked", files: named, event: DELIVERY_INTEGRATED_CONFLICT_EVENT };
      return;
    }
    if (task.status !== "ready") {
      // done 是事实，不翻案；别的态不是这一步该动的边。事件已经落盘。
      out = {
        ok: false,
        code: task.status === "done" ? "done_is_terminal" : "not_ready",
        status: task.status,
        files: named,
        event: DELIVERY_INTEGRATED_CONFLICT_EVENT,
      };
      return;
    }
    taskTransition(conn, task, "blocked", { now, detail: { reason: "integration_conflict", branch: branch ?? null, files: named } });
    out = { ok: true, transitioned: true, from: task.status, to: "blocked", files: named, event: DELIVERY_INTEGRATED_CONFLICT_EVENT };
  });
  return out;
}

function initTaskTables(conn) {
  conn.exec(`CREATE TABLE IF NOT EXISTS task_ledger (
    task_id TEXT PRIMARY KEY,
    wave_id TEXT NOT NULL,
    cluster_id TEXT,
    change_id TEXT,
    repo TEXT NOT NULL,
    base_sha TEXT NOT NULL,
    branch TEXT NOT NULL,
    file_whitelist TEXT NOT NULL DEFAULT '[]',
    acceptance TEXT NOT NULL DEFAULT '[]',
    deliverable TEXT NOT NULL DEFAULT 'required',
    kind TEXT NOT NULL DEFAULT 'implement',
    needs TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'queued',
    attempt INTEGER NOT NULL DEFAULT 0,
    priority INTEGER NOT NULL DEFAULT 0,
    evidence_ref TEXT,
    lease_owner TEXT,
    lease_expires_at INTEGER,
    heartbeat_at INTEGER,
    assign_to TEXT,
    assign_reason TEXT,
    card TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (wave_id) REFERENCES wave_ledger(wave_id) ON DELETE CASCADE
  )`);
  // A ledger created before kind/needs existed grows the two columns in place
  // (additive ALTER with defaults, no row rewrite). Old rows read as an
  // implement task with no dependencies — the pre-change semantics exactly.
  ensureTaskLedgerColumns(conn);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_task_ledger_wave_status ON task_ledger(wave_id, status)`);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_task_ledger_change ON task_ledger(change_id)`);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_task_ledger_kind ON task_ledger(wave_id, kind, status)`);

  conn.exec(`CREATE TABLE IF NOT EXISTS task_claims (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT NOT NULL,
    attempt INTEGER NOT NULL,
    agent TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'worker',
    workbench_ref TEXT,
    workbench_holder TEXT,
    turn_ref TEXT,
    flotilla_session TEXT,
    flotilla_acp_session TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    started_at INTEGER NOT NULL,
    heartbeat_at INTEGER,
    lease_expires_at INTEGER NOT NULL,
    closed_at INTEGER,
    close_reason TEXT,
    FOREIGN KEY (task_id) REFERENCES task_ledger(task_id) ON DELETE CASCADE
  )`);
  // Storage-level mutual exclusion: a second active claim for one task (or
  // one workbench) cannot exist, even from another process.
  conn.exec(`CREATE UNIQUE INDEX IF NOT EXISTS uniq_task_claims_active
    ON task_claims(task_id) WHERE status = 'active'`);
  conn.exec(`CREATE UNIQUE INDEX IF NOT EXISTS uniq_task_claims_active_workbench
    ON task_claims(workbench_ref) WHERE status = 'active' AND workbench_ref IS NOT NULL`);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_task_claims_task ON task_claims(task_id, started_at)`);
  // flotilla-multi-device-session-layer: the session a claim executes under.
  // Written by linkClaimSession() at turn start; a database created before the
  // column existed grows it in place (additive ALTER, no data rewrite).
  ensureTaskClaimColumns(conn);

  conn.exec(`CREATE TABLE IF NOT EXISTS task_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT NOT NULL,
    attempt INTEGER,
    kind TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '{}',
    at INTEGER NOT NULL,
    FOREIGN KEY (task_id) REFERENCES task_ledger(task_id) ON DELETE CASCADE
  )`);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_task_events_task ON task_events(task_id, id)`);
  // 2026-12-19 泵停摆根因（第二层）：`task_events` 到 86k 行 / 318MB 后，凡是按
  // kind 过滤的查询都退化成全表扫（表上没有 kind 前导索引）。drive 每拍要跑
  // N 个 change 的 `WHERE kind='task.gate' AND json_extract(detail,'$.verdict')='block'
  // AND task_id LIKE 'bl-<change>--%'`（每 change 一条），实测单条 4-22s、单拍合计
  // 132s；再加 rolequality 的 24h 窗口扫描 12s。三者叠加把一轮顶到 560s，超过
  // launcher 的 DRIVE_CAP=420，round 每次都被 SIGTERM 打断、走不到写 pull-plan 那段
  // ——槽位 worker 无计划可领，ready 卡永久挤压。索引后同查询 8.1s → 0.012s。
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_task_events_kind_task ON task_events(kind, task_id)`);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_task_events_at ON task_events(at)`);

  // Session budget (tide conductor): every task attempt opens one agent
  // session. The ceiling is a property of the deployment right now, so it is
  // stored next to the claims it governs and checked inside the same write
  // transaction as the open — two dispatchers cannot both observe "one slot
  // free". parent_id carries the manager session that spawned a sub-session;
  // the per-parent child cap keeps one doubao session from fanning out freely.
  conn.exec(`CREATE TABLE IF NOT EXISTS session_budget (
    session_id TEXT PRIMARY KEY,
    task_id TEXT,
    parent_id TEXT,
    agent TEXT,
    pack TEXT,
    opened_at INTEGER NOT NULL,
    closed_at INTEGER
  )`);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_session_budget_open ON session_budget(closed_at, opened_at)`);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_session_budget_parent ON session_budget(parent_id, closed_at)`);

  // Every budget denial lands here, from the same transaction that refused the
  // session. The CLI reads this window instead of a live process's memory, so a
  // conductor that already exited still leaves an auditable refusal trail.
  conn.exec(`CREATE TABLE IF NOT EXISTS session_budget_refusals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    wave_id TEXT,
    session_id TEXT,
    task_id TEXT,
    parent_id TEXT,
    pack TEXT,
    reason TEXT NOT NULL,
    live INTEGER NOT NULL,
    opened_in_window INTEGER NOT NULL,
    children INTEGER NOT NULL,
    at INTEGER NOT NULL
  )`);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_budget_refusals_wave ON session_budget_refusals(wave_id, id)`);
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_budget_refusals_at ON session_budget_refusals(at)`);
  // A ledger created before pack attribution existed grows the column in place
  // (additive ALTER, no data rewrite): pre-existing rows read pack=null, which
  // is the truth — they belong to no named pack.
  ensureSessionBudgetPackColumns(conn);
  // tide-session-budget-reap 1.1: the durable name of WHY a session was closed.
  // A stale reap is a named event on the row (`close_reason='stale_reap'`),
  // never a silent filter — ledger readers can separate a normal close from a
  // reclaimed leak without consulting any process-local state.
  ensureSessionBudgetCloseReasonColumn(conn);
  // facet-slot-classes 1.1: slot_class labels WHO may exceed maxLive (merge /
  // emergency), so the highest-leverage cards can never be starved by a full
  // pool of ordinary work (measured 2026-12-21: two admit-passing merge cards
  // refused `max-live-sessions` on two consecutive steward rounds).
  ensureSessionBudgetClassColumn(conn);
  // Pack attribution (facet-slot-policy-by-pack 1.1): the index that makes the
  // per-pack live count a lookup instead of a table scan on every admit. Built
  // AFTER the migration — on a legacy ledger the column does not exist yet, and
  // an index on a missing column fails the whole open.
  conn.exec(`CREATE INDEX IF NOT EXISTS idx_session_budget_pack ON session_budget(pack, closed_at)`);
}

// ── session_budget.pack (facet-slot-policy-by-pack 1.1) ─────────────────────
// A slot used to answer "which task" and "which harness" only. Multi-pack
// machines (tide plus other faces on one box) could not answer "whose slot is
// this, and how much of the pool does that pack hold" — every pack shared one
// anonymous total. Nullable on purpose; readers must treat null as "unlabelled
// legacy row", never as a pack named "null".
export const SESSION_BUDGET_PACK_ADDED_COLUMNS = Object.freeze([["pack", "TEXT"]]);

/** Pure: the ALTER statements an existing session_budget column set needs. */
export function sessionBudgetPackColumnPlan(existingColumns = []) {
  const have = new Set((existingColumns ?? []).map((c) => String(c)));
  return SESSION_BUDGET_PACK_ADDED_COLUMNS.filter(([name]) => !have.has(name))
    .map(([name, type]) => `ALTER TABLE session_budget ADD COLUMN ${name} ${type}`);
}

function ensureSessionBudgetPackColumns(conn) {
  try {
    const cols = conn.prepare("PRAGMA table_info(session_budget)").all().map((c) => c.name);
    for (const ddl of sessionBudgetPackColumnPlan(cols)) conn.exec(ddl);
    // Same column on the refusal trail: "tide was refused its share" must be
    // readable from the durable row, not inferred from which table it hit.
    const refusalCols = conn.prepare("PRAGMA table_info(session_budget_refusals)").all().map((c) => c.name);
    if (!refusalCols.includes("pack")) conn.exec("ALTER TABLE session_budget_refusals ADD COLUMN pack TEXT");
  } catch (e) {
    if (!/no such table/i.test(String(e?.message ?? e))) throw e;
  }
}

// ── session_budget.close_reason (tide-session-budget-reap 1.1) ──────────────
// Every closure that is not the normal turn-end path carries its own name.
export const SESSION_BUDGET_REAP_ADDED_COLUMNS = Object.freeze([["close_reason", "TEXT"]]);

/** Pure: the ALTER statements an existing session_budget column set needs. */
export function sessionBudgetCloseReasonColumnPlan(existingColumns = []) {
  const have = new Set((existingColumns ?? []).map((c) => String(c)));
  return SESSION_BUDGET_REAP_ADDED_COLUMNS.filter(([name]) => !have.has(name))
    .map(([name, type]) => `ALTER TABLE session_budget ADD COLUMN ${name} ${type}`);
}

function ensureSessionBudgetCloseReasonColumn(conn) {
  try {
    const cols = conn.prepare("PRAGMA table_info(session_budget)").all().map((c) => c.name);
    for (const ddl of sessionBudgetCloseReasonColumnPlan(cols)) conn.exec(ddl);
  } catch (e) {
    if (!/no such table/i.test(String(e?.message ?? e))) throw e;
  }
}

// ── session_budget.slot_class (facet-slot-classes 1.1) ──────────────────────
// A slot used to have ONE ceiling (maxLive) for every kind of card. Merge and
// emergency work has far higher leverage per slot (one merge card closes a
// whole change), yet it queued behind ordinary implement cards and starved the
// moment the pool filled. The class label makes that distinction readable and
// lets `merge`/`emergency` spend a headroom above maxLive that `normal` can
// never borrow. Null = legacy row = normal.
export const SLOT_CLASSES = Object.freeze(["normal", "merge", "emergency"]);
export const SESSION_BUDGET_CLASS_ADDED_COLUMNS = Object.freeze([["slot_class", "TEXT"]]);

/** Pure: the ALTER statements an existing session_budget column set needs. */
export function sessionBudgetClassColumnPlan(existingColumns = []) {
  const have = new Set((existingColumns ?? []).map((c) => String(c)));
  return SESSION_BUDGET_CLASS_ADDED_COLUMNS.filter(([name]) => !have.has(name))
    .map(([name, type]) => `ALTER TABLE session_budget ADD COLUMN ${name} ${type}`);
}

function ensureSessionBudgetClassColumn(conn) {
  try {
    const cols = conn.prepare("PRAGMA table_info(session_budget)").all().map((c) => c.name);
    for (const ddl of sessionBudgetClassColumnPlan(cols)) conn.exec(ddl);
    const refusalCols = conn.prepare("PRAGMA table_info(session_budget_refusals)").all().map((c) => c.name);
    if (!refusalCols.includes("slot_class")) conn.exec("ALTER TABLE session_budget_refusals ADD COLUMN slot_class TEXT");
  } catch (e) {
    if (!/no such table/i.test(String(e?.message ?? e))) throw e;
  }
}

/** Coerce a caller's class into the enum; anything unknown reads as normal. */
export function normalizeSlotClass(value) {
  const v = typeof value === "string" ? value.trim() : "";
  return SLOT_CLASSES.includes(v) ? v : "normal";
}

/**
 * The live ceiling a class is judged against. `normal` keeps the physical wall;
 * `merge`/`emergency` may spend the headroom above it. One function so admit and
 * any pre-check can never drift apart (a pre-check with the normal ceiling
 * silently starves the exact cards the headroom exists for).
 */
export function budgetCeilingFor(limits = {}, slotClass = null) {
  const maxLive = limits.maxLive ?? SESSION_BUDGET_DEFAULTS.maxLive;
  if (normalizeSlotClass(slotClass) === "normal") return maxLive;
  return Math.max(maxLive, limits.maxEmergencyLive ?? maxLive);
}

export const SESSION_BUDGET_DEFAULTS = Object.freeze({
  // 缺省跟 harness.json 的 limits.total（24）对齐，不再留一个「launcher 不设就
  // 只许 7 个」的隐形顶——2026-12-16 提案泵/手动 dispatch 都被这个 7 拒过
  // （launcher 设了 env 才 24，其它调用路径裸奔）。env 仍可覆盖。
  maxLive: 24,
  maxNewPerHour: 40,
  maxChildrenPerSession: 4,
  windowMs: 60 * 60 * 1000,
  // facet-slot-classes 1.1: 紧急类（merge / emergency）可透支到的并发上限。
  // 用户 2026-12-21：「槽位应该是有类型的……开发的时候需要槽位、没有的情况」。
  // 0 = 不启用透支（缺省按 maxLive 的 15% 由 sessionBudgetLimits 派生）。
  maxEmergencyLive: 0,
});

/** Env-tunable limits; every value falls back to SESSION_BUDGET_DEFAULTS. */
export function sessionBudgetLimits(env = process.env) {
  const n = (k, d) => {
    const v = Number(env[k]);
    return Number.isFinite(v) && v >= 0 ? v : d;
  };
  const maxLive = n("TIDE_SESSION_MAX_LIVE", SESSION_BUDGET_DEFAULTS.maxLive);
  // Explicit env wins; otherwise the headroom is derived from the LIVE cap so a
  // single knob (maxLive) still means "this machine's concurrency".
  const emergency = n("TIDE_SESSION_MAX_EMERGENCY_LIVE", 0);
  return {
    maxLive,
    maxNewPerHour: n("TIDE_SESSION_MAX_PER_HOUR", SESSION_BUDGET_DEFAULTS.maxNewPerHour),
    maxChildrenPerSession: n("TIDE_SESSION_MAX_CHILDREN", SESSION_BUDGET_DEFAULTS.maxChildrenPerSession),
    windowMs: SESSION_BUDGET_DEFAULTS.windowMs,
    maxEmergencyLive: emergency > 0 ? emergency : Math.floor(maxLive * 1.15),
  };
}

/** Default parent session the conductor uses for worker children. */
export const DEFAULT_MANAGER_SESSION_ID = "tide-manager";

// ── stale budget session reap (tide-session-budget-reap 1.1) ────────────────
//
// A task attempt that exits without running its close hook (SIGKILL, reboot,
// dead parent) leaves a `session_budget` row open forever, and the live count
// that gates every dispatch stays poisoned: measured 2026-12-17, live=14 with
// 9 real lanes → dispatch refused `max-live-sessions` with no leak in sight.
// The fix is a named reclaim, same philosophy as tide-stale-offered-reclaim:
//   · task TERMINAL (done/failed/cancelled) → row is leaked regardless of age;
//   · task NOT running and session age > reap window (default 10min) → leaked;
//   · task RUNNING → never reaped, however old (a long turn is still a turn);
//   · no task_id (conductor/host session) → not ours to judge.
// Every closure writes closed_at + close_reason='stale_reap' and, when the task
// row exists, a `session.stale_reap` task event — an auditable event, not a
// silent filter.
export const SESSION_REAP_DEFAULT_WINDOW_MS = 10 * 60 * 1000;
export const SESSION_REAP_TERMINAL_STATUSES = Object.freeze(["done", "failed", "cancelled"]);

/** Env-tunable reap window; falls back to SESSION_REAP_DEFAULT_WINDOW_MS. */
export function sessionReapWindowMs(env = process.env) {
  const raw = Number(env.TIDE_SESSION_REAP_WINDOW_MS);
  return Number.isFinite(raw) && raw >= 0 ? raw : SESSION_REAP_DEFAULT_WINDOW_MS;
}

/**
 * Pure: which open session_budget rows are leaked budget.
 * rows: [{ sessionId, taskId, openedAt, taskStatus }] (camel or snake case).
 * Returns [{ sessionId, taskId, taskStatus, ageMs, why }].
 */
export function planStaleBudgetSessions({ rows = [], now = Date.now(), reapWindowMs = SESSION_REAP_DEFAULT_WINDOW_MS } = {}) {
  const stale = [];
  for (const r of rows ?? []) {
    const sessionId = r.sessionId ?? r.session_id ?? null;
    const taskId = r.taskId ?? r.task_id ?? null;
    if (!sessionId) continue; // 无会话签名，不可判
    // `task:undefined:<ms>` 孤儿开行（tide-budget-backfill-task-id，2026-12-19 巡检
    // #6/#10：23 行占满 24 槽）：ensureBudgetRowOn 的 camelCase 入参 bug 的写入签名，
    // 除此之外没有写入者。没有 task_id 可 JOIN，按「超过 reapWindowMs 的孤儿」具名
    // 回收（why=task_undefined_orphan）；有 task_id 的行仍按原规则判。
    const orphanUndefined = !taskId && String(sessionId).startsWith("task:undefined:");
    if (!taskId && !orphanUndefined) continue; // conductor/host session: not ours to judge
    const taskStatus = r.taskStatus ?? r.task_status ?? null;
    if (taskStatus === "running") continue; // a running card's session is never reaped
    const openedAt = Number(r.openedAt ?? r.opened_at ?? 0);
    const ageMs = now - openedAt;
    const terminal = SESSION_REAP_TERMINAL_STATUSES.includes(taskStatus);
    if (!terminal && !(ageMs > reapWindowMs)) continue;
    stale.push({
      sessionId,
      taskId: taskId ?? null,
      taskStatus,
      ageMs,
      why: terminal ? "terminal_task" : orphanUndefined ? "task_undefined_orphan" : "aged_non_running",
    });
  }
  return stale;
}

/**
 * Close stale rows inside the caller's transaction (or read-only probe).
 * Returns { stale, reaped } — `reaped` is the number of rows whose conditional
 * UPDATE actually flipped, so an apply pass reports exactly what it closed.
 * Mutates the ledger only when apply=true.
 */
function reapStaleSessionsOn(conn, { now, reapWindowMs, apply = true }) {
  const tables = new Set(
    conn
      .prepare(probeLedgerTablesSql(conn, ["task_ledger", "session_budget", "task_events"]))
      .all()
      .map((r) => r.name),
  );
  if (!tables.has("task_ledger") || !tables.has("session_budget")) return { stale: [], reaped: 0 };
  const rows = conn.prepare(`
    SELECT b.session_id, b.task_id, b.opened_at, t.status AS task_status
      FROM session_budget b LEFT JOIN task_ledger t ON t.task_id = b.task_id
     WHERE b.closed_at IS NULL
  `).all();
  const stale = planStaleBudgetSessions({ rows, now, reapWindowMs });
  if (!apply || stale.length === 0) return { stale, reaped: 0 };
  const closeRow = conn.prepare(
    "UPDATE session_budget SET closed_at = ?, close_reason = 'stale_reap' WHERE session_id = ? AND closed_at IS NULL",
  );
  const insertEvent = tables.has("task_events")
    ? conn.prepare("INSERT INTO task_events (task_id, attempt, kind, detail, at) VALUES (?, NULL, 'session.stale_reap', ?, ?)")
    : null;
  const taskExists = conn.prepare("SELECT 1 AS x FROM task_ledger WHERE task_id = ?");
  let reaped = 0;
  for (const s of stale) {
    const info = closeRow.run(now, s.sessionId);
    if (info.changes > 0) {
      reaped += info.changes;
      if (insertEvent && s.taskId && taskExists.get(s.taskId)) {
        insertEvent.run(
          s.taskId,
          JSON.stringify({ sessionId: s.sessionId, ageMs: s.ageMs, taskStatus: s.taskStatus, why: s.why, reason: "stale_reap" }),
          now,
        );
      }
    }
  }
  return { stale, reaped };
}

/**
 * Public reap entry (script / launcher / tests). apply=false is a dry run:
 * reports what would close without touching the ledger.
 */
export function reapStaleBudgetSessions({ now = Date.now(), apply = true, reapWindowMs = sessionReapWindowMs() } = {}) {
  const conn = getWaveDb();
  const run = () => {
    const liveBefore = conn.prepare("SELECT COUNT(*) AS n FROM session_budget WHERE closed_at IS NULL").get().n;
    const { stale, reaped } = reapStaleSessionsOn(conn, { now, reapWindowMs, apply });
    const liveAfter = apply
      ? conn.prepare("SELECT COUNT(*) AS n FROM session_budget WHERE closed_at IS NULL").get().n
      : Math.max(0, liveBefore - stale.length);
    return { ok: true, now, reapWindowMs, apply, liveBefore, liveAfter, stale, count: stale.length, reaped: apply ? reaped : 0 };
  };
  return apply ? writeTx(conn, run) : run();
}

/**
 * Persist one denial inside the admitting transaction. A refusal without a
 * durable record reads as "manager chose not to run it" in every read face.
 */
function recordBudgetRefusal(conn, { sessionId, taskId, parentId, pack = null, slotClass = null, reason, live, openedInWindow, children, now }) {
  const waveId = taskId
    ? (conn.prepare("SELECT wave_id FROM task_ledger WHERE task_id = ?").get(taskId)?.wave_id ?? null)
    : null;
  conn.prepare(`INSERT INTO session_budget_refusals
    (wave_id, session_id, task_id, parent_id, pack, slot_class, reason, live, opened_in_window, children, at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    waveId, sessionId ?? null, taskId ?? null, parentId ?? null, pack ?? null, slotClass ?? null, reason, live, openedInWindow, children, now,
  );
  return waveId;
}

/**
 * Atomically admit one session or refuse with the limit that decided it.
 * The check and the insert share one IMMEDIATE transaction, so concurrent
 * dispatchers queue rather than both passing a stale count.
 *
 * `pack` labels the slot (null = old caller, no pack tagging). `maxPackSessions`
 * is this pack's facet-configured share (see facet/cli/harness-config.mjs
 * packLimitFor); it caps ONLY rows carrying the same pack, so an exhausted pack
 * can never spend another pack's share. Callers resolve the number from config;
 * this layer MUST NOT read facet's files (kernel seam).
 *
 * Returns { ok, reason?, live, openedInWindow, children, liveForHarness, pack, liveForPack }.
 */
export function admitSession({ sessionId, taskId = null, parentId = null, agent = null, pack = null, maxPackSessions = null, slotClass = null, limits = sessionBudgetLimits(), now = Date.now(), perHarness = null, perHourForHarness = null, total = null, harnessPool = null, reapWindowMs = sessionReapWindowMs() } = {}) {
  const conn = getWaveDb();
  const packTag = typeof pack === "string" && pack.trim() ? pack.trim() : null;
  const classTag = normalizeSlotClass(slotClass);
  const poolMembers = [...new Set(
    (Array.isArray(harnessPool?.members) ? harnessPool.members : [])
      .map((m) => (typeof m === "string" ? m.trim() : ""))
      .filter(Boolean),
  )];
  const poolMaxLive = Number(harnessPool?.maxLive);
  const poolApplies = Boolean(agent && poolMembers.length && poolMembers.includes(agent) && Number.isFinite(poolMaxLive) && poolMaxLive > 0);
  return writeTx(conn, () => {
    // Read-side self-heal (tide-session-budget-reap 1.1): close leaked rows
    // BEFORE counting, so the live ceiling is judged on real live sessions
    // and the closure lands as a named stale_reap event in the same tx.
    reapStaleSessionsOn(conn, { now, reapWindowMs, apply: true });
    // Reverse reconciliation must gate WRITES too, not just the read face: a
    // running card with no row is real load the row count misses, so admitting
    // past it lets real concurrency exceed maxLive (wave_reviews 2267 repro).
    // The card being admitted is excluded — this insert IS its missing row.
    const missingLive = missingBudgetCardsOn(conn, { now, apply: false }).filter((id) => id !== taskId).length;
    const live = conn.prepare("SELECT COUNT(*) AS n FROM session_budget WHERE closed_at IS NULL").get().n + missingLive;
    const openedInWindow = conn
      .prepare("SELECT COUNT(*) AS n FROM session_budget WHERE opened_at > ?")
      .get(now - limits.windowMs).n;
    const children = parentId
      ? conn.prepare("SELECT COUNT(*) AS n FROM session_budget WHERE parent_id = ?").get(parentId).n
      : 0;
    // Per-harness ceiling (user 2026-12-10: doubao ≤ 7, claude ≤ 5, total ≤ 11).
    // `agent` is the harness name for ACP lanes; absent = the cap does not apply.
    const liveForHarness = agent
      ? conn.prepare("SELECT COUNT(*) AS n FROM session_budget WHERE closed_at IS NULL AND agent = ?").get(agent).n
      : 0;
    // Per-harness HOURLY ceiling (user 2026-12-12: doubao ≤30 new/hour, claude unlimited).
    // The global maxNewPerHour stays as a floor for the conductor's own children;
    // a named harness cap overrides it for that harness.
    const openedForHarness = agent
      ? conn.prepare("SELECT COUNT(*) AS n FROM session_budget WHERE opened_at > ? AND agent = ?").get(now - limits.windowMs, agent).n
      : 0;
    // Per-pack share (user 2026-12-15: 比例与数量归 facet 配). Counted over the
    // SAME pack only — that predicate is the whole point: a full pack waits in
    // its own lane instead of eating the pool other packs still need.
    const liveForPack = packTag
      ? conn.prepare("SELECT COUNT(*) AS n FROM session_budget WHERE closed_at IS NULL AND pack = ?").get(packTag).n
      : 0;
    // Cross-harness live pool（例：big-card-fallback = codex-acp + claude-acp ≤ 8）。
    // 同一个 IMMEDIATE 事务内计数，确保并发 admit 不会越过合计上限；只对成员生效。
    const liveForPool = poolApplies
      ? conn.prepare(`SELECT COUNT(*) AS n FROM session_budget WHERE closed_at IS NULL AND agent IN (${poolMembers.map(() => "?").join(", ")})`).get(...poolMembers).n
      : 0;
    const base = { live, openedInWindow, children, liveForHarness, pack: packTag, liveForPack };
    const refuse = (reason) => {
      const waveId = recordBudgetRefusal(conn, { sessionId, taskId, parentId, pack: packTag, slotClass: classTag, reason, ...base, now });
      return { ok: false, reason, slotClass: classTag, ...base, waveId, parentId, at: now };
    };
    // facet-slot-classes 1.1: normal work keeps the physical wall; merge and
    // emergency work may spend the headroom above it (maxEmergencyLive). The
    // headroom is NOT borrowable by normal cards — otherwise the first ordinary
    // backlog would fill it and the classes would mean nothing.
    const ceiling = budgetCeilingFor(limits, classTag);
    if (live >= ceiling) return refuse("max-live-sessions");
    if (Number.isFinite(total) && live >= total) return refuse("max-total-sessions");
    if (Number.isFinite(perHarness) && liveForHarness >= perHarness) return refuse("max-harness-sessions");
    if (poolApplies && liveForPool >= poolMaxLive) return refuse("max-harness-pool-live");
    // Pack share sits inside the harness/total ceilings: those two are physical
    // (what the machine can run), this one is a division of them, so the
    // physical limits keep naming the refusal when both would fire.
    if (packTag && Number.isFinite(maxPackSessions) && liveForPack >= maxPackSessions) return refuse("max-pack-sessions");
    // Three-state per-harness hourly cap: null = harness declares none (global
    // default governs); finite N = the harness's own ceiling replaces the
    // global one; Infinity = explicitly unlimited (no hourly check at all).
    if (perHourForHarness === null) {
      if (openedInWindow >= limits.maxNewPerHour) return refuse("max-new-per-hour");
    } else if (Number.isFinite(perHourForHarness) && openedForHarness >= perHourForHarness) {
      return refuse("max-new-per-hour-for-harness");
    }
    if (parentId && children >= limits.maxChildrenPerSession) return refuse("max-children-per-session");
    conn.prepare(
      "INSERT INTO session_budget (session_id, task_id, parent_id, agent, pack, slot_class, opened_at, closed_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)",
    ).run(sessionId, taskId, parentId, agent, packTag, classTag, now);
    return { ok: true, ...base, live: live + 1, openedInWindow: openedInWindow + 1, children: children + (parentId ? 1 : 0), liveForPack: liveForPack + (packTag ? 1 : 0) };
  });
}

/** Close a session. Idempotent: an already-closed row reports changed:false. */
export function closeSession({ sessionId, now = Date.now() } = {}) {
  const conn = getWaveDb();
  // Sibling of admitSession (writeTx): lane exits race launcher/inspect writes,
  // so a held lock must retry instead of surfacing SQLITE_BUSY.
  const info = writeTx(conn, () => conn
    .prepare("UPDATE session_budget SET closed_at = ? WHERE session_id = ? AND closed_at IS NULL")
    .run(now, sessionId));
  return { ok: true, changed: info.changes > 0 };
}

/**
 * Reverse reconciliation (tide-budget-ledger-desync 1.1): running cards that
 * carry no open session_budget row. The row-based live count misses them, so
 * the concurrency gate under-counts real load. `apply` records one named
 * `session.budget_row_missing` event per card and attempt (a per-card precheck
 * reads this face once per card, so the event must not repeat within an
 * attempt); the live count itself includes them either way.
 */
function missingBudgetCardsOn(conn, { now, apply = true }) {
  const tables = new Set(
    conn.prepare(probeLedgerTablesSql(conn, ["task_ledger", "session_budget", "task_events"]))
      .all().map((r) => r.name),
  );
  if (!tables.has("task_ledger") || !tables.has("session_budget")) return [];
  const rows = conn.prepare(`
    SELECT t.task_id, t.attempt FROM task_ledger t
     WHERE t.status = 'running'
       AND NOT EXISTS (SELECT 1 FROM session_budget b WHERE b.task_id = t.task_id AND b.closed_at IS NULL)
     ORDER BY t.task_id
  `).all();
  if (!apply || !tables.has("task_events")) return rows.map((r) => r.task_id);
  const insertEvent = conn.prepare("INSERT INTO task_events (task_id, attempt, kind, detail, at) VALUES (?, ?, 'session.budget_row_missing', ?, ?)");
  // IS NOT DISTINCT FROM (not `IS ?`): SQLite accepts both, PostgreSQL rejects `IS $2`. Same 1-line 急修 as gitee/main ff76e6fc1（巡检 #23 续，主树热补丁，待主树复位后自然收编）。
  const seen = conn.prepare("SELECT 1 AS x FROM task_events WHERE task_id = ? AND kind = 'session.budget_row_missing' AND attempt IS NOT DISTINCT FROM ?");
  for (const r of rows) {
    if (seen.get(r.task_id, r.attempt ?? null)) continue;
    insertEvent.run(r.task_id, r.attempt ?? null, JSON.stringify({ taskId: r.task_id, reason: "budget_row_missing" }), now);
  }
  return rows.map((r) => r.task_id);
}

/** Read-only budget snapshot for the console/read face. */
export function sessionBudgetStatus({ limits = sessionBudgetLimits(), now = Date.now(), parentId = DEFAULT_MANAGER_SESSION_ID, reapWindowMs = sessionReapWindowMs(), applyReap = true } = {}) {
  const conn = getWaveDb();
  // Read-side self-heal: the snapshot every precheck reads must not count
  // leaked rows. Closing them here (named) also makes the heal visible to the
  // next reader without a separate cron pass.
  // Reverse reconciliation rides the same write tx: running cards with no row
  // are counted and named before the live count is taken.
  let missingBudget = [];
  const run = () => {
    if (applyReap) reapStaleSessionsOn(conn, { now, reapWindowMs, apply: true });
    missingBudget = missingBudgetCardsOn(conn, { now, apply: applyReap });
  };
  if (applyReap) writeTx(conn, run); else run();
  const live = conn.prepare("SELECT COUNT(*) AS n FROM session_budget WHERE closed_at IS NULL").get().n + missingBudget.length;
  const openedInWindow = conn.prepare("SELECT COUNT(*) AS n FROM session_budget WHERE opened_at > ?").get(now - limits.windowMs).n;
  // The cap counts every child ever opened under the parent (same predicate as
  // admitSession), not just live ones — closing a task session does not refund
  // the parent's fan-out budget.
  const children = parentId
    ? conn.prepare("SELECT COUNT(*) AS n FROM session_budget WHERE parent_id = ?").get(parentId).n
    : 0;
  const free = Math.max(0, limits.maxLive - live);
  const perHourRemaining = Math.max(0, limits.maxNewPerHour - openedInWindow);
  const childrenRemaining = parentId ? Math.max(0, limits.maxChildrenPerSession - children) : limits.maxChildrenPerSession;
  // Live slots per pack (facet-slot-policy-by-pack 1.1): the read face answers
  // "how much of the pool does each pack hold". Unlabelled legacy rows are not
  // invented into a pack — they simply do not appear here.
  const packs = {};
  for (const r of conn.prepare("SELECT pack, COUNT(*) AS n FROM session_budget WHERE closed_at IS NULL AND pack IS NOT NULL GROUP BY pack ORDER BY pack").all()) {
    packs[r.pack] = r.n;
  }
  // facet-slot-classes 1.2: live per class + the headroom the read face must
  // expose so a reader can see WHO is over maxLive and how much is left.
  const liveByClass = { normal: 0, merge: 0, emergency: 0 };
  for (const r of conn.prepare("SELECT slot_class, COUNT(*) AS n FROM session_budget WHERE closed_at IS NULL GROUP BY slot_class").all()) {
    liveByClass[normalizeSlotClass(r.slot_class)] += r.n;
  }
  const emergencyHeadroom = Math.max(0, (limits.maxEmergencyLive ?? limits.maxLive) - live);
  return { free, perHourRemaining, childrenRemaining, limits, live, openedInWindow, children, parentId, packs, liveByClass, emergencyHeadroom, missingBudget };
}

/**
 * Per-harness live/hourly snapshot for capacity routing（tide-bigcard-harness-fallback）.
 * 与 admitSession 同源：先在同一 writeTx 里 reap stale 行，再按 agent 聚合
 * closed_at IS NULL（liveByHarness）与 opened_at > now-window（openedInWindow）。
 */
export function sessionBudgetHarnessSnapshot({ now = Date.now(), windowMs = sessionBudgetLimits().windowMs, reapWindowMs = sessionReapWindowMs(), applyReap = true } = {}) {
  const conn = getWaveDb();
  const read = () => {
    if (applyReap) reapStaleSessionsOn(conn, { now, reapWindowMs, apply: true });
    const liveByHarness = {};
    for (const r of conn.prepare("SELECT agent, COUNT(*) AS n FROM session_budget WHERE closed_at IS NULL AND agent IS NOT NULL GROUP BY agent").all()) {
      if (r.agent) liveByHarness[String(r.agent)] = Number(r.n) || 0;
    }
    const openedInWindow = {};
    for (const r of conn.prepare("SELECT agent, COUNT(*) AS n FROM session_budget WHERE opened_at > ? AND agent IS NOT NULL GROUP BY agent").all(now - windowMs)) {
      if (r.agent) openedInWindow[String(r.agent)] = Number(r.n) || 0;
    }
    return { liveByHarness, openedInWindow, now, windowMs };
  };
  return applyReap ? writeTx(conn, read) : read();
}

/** Most recent budget refusals, oldest first within the window. */
export function listBudgetRefusals({ waveId = null, limit = 20 } = {}) {
  const conn = taskDb();
  // shortcut: a bounded recent window, not a persisted round id — the conductor
  // does not emit one; upgrade when round-level boundaries must be exact.
  const rows = waveId
    ? conn.prepare("SELECT * FROM session_budget_refusals WHERE wave_id = ? ORDER BY id DESC LIMIT ?").all(waveId, limit)
    : conn.prepare("SELECT * FROM session_budget_refusals ORDER BY id DESC LIMIT ?").all(limit);
  return rows.reverse().map((r) => ({
    waveId: r.wave_id ?? null,
    sessionId: r.session_id ?? null,
    taskId: r.task_id ?? null,
    parentId: r.parent_id ?? null,
    pack: r.pack ?? null,
    slotClass: normalizeSlotClass(r.slot_class),
    reason: r.reason,
    live: r.live,
    openedInWindow: r.opened_in_window,
    children: r.children,
    at: r.at,
  }));
}

function taskEvent(conn, taskId, kind, { attempt = null, detail = {}, now = nowMs() } = {}) {
  conn.prepare(
    "INSERT INTO task_events (task_id, attempt, kind, detail, at) VALUES (?, ?, ?, ?, ?)",
  ).run(taskId, attempt, kind, JSON.stringify(detail), now);
}

/** Append one wave-scoped event (tide-watch-notify; see wave_events DDL). */
function waveEvent(conn, waveId, kind, { detail = {}, now = nowMs() } = {}) {
  conn.prepare(
    "INSERT INTO wave_events (wave_id, kind, detail, at) VALUES (?, ?, ?, ?)",
  ).run(waveId, kind, JSON.stringify(detail), now);
}

/** What a `wave.closed` event carries: which changes the wave held, status tally. */
function waveCloseDetail(conn, waveId) {
  const changeIds = new Set();
  for (const r of conn.prepare("SELECT change_ids FROM wave_clusters WHERE wave_id = ?").all(waveId)) {
    for (const id of safeParseArr(r.change_ids)) changeIds.add(id);
  }
  const counts = {};
  const hasTasks = conn.prepare(probeLedgerTablesSql(conn, ["task_ledger"])).get();
  if (hasTasks) {
    for (const r of conn.prepare(
      "SELECT change_id, status, COUNT(*) AS n FROM task_ledger WHERE wave_id = ? GROUP BY change_id, status",
    ).all(waveId)) {
      if (r.change_id) changeIds.add(r.change_id);
      counts[r.status] = (counts[r.status] ?? 0) + r.n;
    }
  }
  return { changeIds: [...changeIds].sort(), counts };
}

function rowToTask(r) {
  if (!r) return null;
  return {
    [TASK_ID_FIELD]: r[CARD_TO_LEDGER.taskId],
    [TASK_FIELDS.waveId]: r[CARD_TO_LEDGER.waveId],
    [TASK_FIELDS.clusterId]: r[CARD_TO_LEDGER.clusterId],
    [TASK_FIELDS.changeId]: r[CARD_TO_LEDGER.changeId],
    [TASK_FIELDS.repo]: r[CARD_TO_LEDGER.repo],
    [TASK_FIELDS.baseSha]: r[CARD_TO_LEDGER.baseSha],
    [TASK_FIELDS.branch]: r[CARD_TO_LEDGER.branch],
    [TASK_FIELDS.fileWhitelist]: safeParseArr(r[CARD_TO_LEDGER.fileWhitelist]),
    [TASK_FIELDS.acceptance]: safeParseArr(r[CARD_TO_LEDGER.acceptance]),
    [TASK_FIELDS.deliverable]: r[CARD_TO_LEDGER.deliverable] ?? "required",
    // tide-task-plan-and-role-stages 2.1: an old row (column absent before the
    // migration ran) reads as an implement task with no dependencies.
    kind: r.kind ?? "implement",
    needs: safeParseArr(r.needs ?? "[]"),
    status: r.status,
    attempt: r.attempt,
    priority: r.priority,
    evidenceRef: r.evidence_ref ? safeParseJson(r.evidence_ref) : null,
    leaseOwner: r.lease_owner,
    leaseExpiresAt: r.lease_expires_at,
    heartbeatAt: r.heartbeat_at,
    assignTo: r.assign_to,
    assignReason: r.assign_reason,
    card: r.card ? safeParseJson(r.card) : {},
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function rowToClaim(r) {
  if (!r) return null;
  return {
    claimId: r.id,
    taskId: r.task_id,
    attempt: r.attempt,
    agent: r.agent,
    role: r.role,
    workbenchRef: r.workbench_ref,
    workbenchHolder: r.workbench_holder,
    turnRef: r.turn_ref,
    // flotilla session this claim executed under (null = no session layer).
    flotillaSession: r.flotilla_session ?? null,
    flotillaAcpSession: r.flotilla_acp_session ?? null,
    status: r.status,
    startedAt: r.started_at,
    heartbeatAt: r.heartbeat_at,
    leaseExpiresAt: r.lease_expires_at,
    closedAt: r.closed_at,
    closeReason: r.close_reason,
  };
}

function safeParseJson(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function taskTransition(conn, task, next, { now = nowMs(), evidenceRef, detail = {} } = {}) {
  if (!TASK_STATES.includes(next)) {
    throw new Error(`TASK_ILLEGAL_TRANSITION: unknown state '${next}' (task ${task.task_id})`);
  }
  const allowed = TASK_TRANSITIONS[task.status] ?? [];
  if (!allowed.includes(next)) {
    throw new Error(
      `TASK_ILLEGAL_TRANSITION: ${task.status} -> ${next} is not allowed (task ${task.task_id})`,
    );
  }
  conn.prepare("UPDATE task_ledger SET status = ?, updated_at = ? WHERE task_id = ?").run(next, now, task.task_id);
  taskEvent(conn, task.task_id, "task.transition", {
    attempt: task.attempt,
    detail: { from: task.status, to: next, ...detail },
    now,
  });
  if (evidenceRef !== undefined) {
    conn.prepare("UPDATE task_ledger SET evidence_ref = ? WHERE task_id = ?").run(
      evidenceRef === null ? null : JSON.stringify(evidenceRef),
      task.task_id,
    );
  }
  return { ...task, status: next, updated_at: now };
}

/** Create one task row. acceptance/base_sha are required; no defaults filled. */
export function createTask({
  taskId,
  waveId,
  clusterId = null,
  changeId = null,
  repo,
  baseSha,
  branch,
  fileWhitelist = [],
  acceptance,
  deliverable = "required",
  kind = "implement",
  needs = [],
  priority = 0,
  card = {},
  now = nowMs(),
} = {}) {
  if (!taskId || typeof taskId !== "string") throw new Error("TASK_ID_REQUIRED");
  if (!waveId || typeof waveId !== "string") throw new Error("TASK_WAVE_REQUIRED");
  if (!repo || typeof repo !== "string" || !repo.trim()) throw new Error("TASK_REPO_REQUIRED");
  if (!baseSha || typeof baseSha !== "string" || !baseSha.trim()) throw new Error("TASK_BASE_SHA_REQUIRED");
  if (!branch || typeof branch !== "string" || !branch.trim()) throw new Error("TASK_BRANCH_REQUIRED");
  if (!Array.isArray(acceptance) || acceptance.length === 0) throw new Error("TASK_ACCEPTANCE_REQUIRED");
  if (!Array.isArray(fileWhitelist)) throw new Error("TASK_FILE_WHITELIST_INVALID");
  if (!DELIVERABLE_DECLARATIONS.includes(deliverable)) throw new Error(`TASK_DELIVERABLE_INVALID: ${deliverable}`);
  if (!TASK_LEDGER_KINDS.includes(kind)) throw new Error(`TASK_KIND_INVALID: ${kind} (want ${TASK_LEDGER_KINDS.join("|")})`);
  if (!Array.isArray(needs) || !needs.every((n) => typeof n === "string" && n.trim())) {
    throw new Error("TASK_NEEDS_INVALID: needs must be an array of task ids");
  }

  const conn = taskDb();
  const wave = conn.prepare("SELECT wave_id FROM wave_ledger WHERE wave_id = ?").get(waveId);
  if (!wave) throw new Error(`TASK_WAVE_UNKNOWN: ${waveId}`);
  const existing = conn.prepare("SELECT task_id FROM task_ledger WHERE task_id = ?").get(taskId);
  if (existing) throw new Error(`TASK_DUPLICATE: ${taskId}`);

  conn.prepare(`INSERT INTO task_ledger
    (task_id, wave_id, cluster_id, change_id, repo, base_sha, branch, file_whitelist,
     acceptance, deliverable, kind, needs, status, attempt, priority, card, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', 0, ?, ?, ?, ?)`
  ).run(
    taskId, waveId, clusterId, changeId, repo, baseSha, branch,
    JSON.stringify(fileWhitelist), JSON.stringify(acceptance), String(deliverable),
    kind, JSON.stringify(needs.map((n) => n.trim())), priority,
    JSON.stringify(card), now, now,
  );
  taskEvent(conn, taskId, "task.created", { detail: { waveId, changeId, repo, baseSha, branch, kind, needs }, now });
  return rowToTask(conn.prepare("SELECT * FROM task_ledger WHERE task_id = ?").get(taskId));
}

/**
 * Delete one task row (claims/events cascade). Refuses while an active claim
 * exists — a task someone is running must be settled, not erased. Used by the
 * backlog driver to reclaim a deterministic `bl-<change>` id left behind by a
 * crashed pre-dispatch (dry-run/interrupt), which would otherwise block every
 * re-dispatch with TASK_DUPLICATE forever.
 */
export function deleteTask(taskId) {
  const conn = taskDb();
  return writeTx(conn, () => {
    const task = conn.prepare("SELECT * FROM task_ledger WHERE task_id = ?").get(taskId);
    if (!task) return { ok: false, code: "not_found" };
    const active = conn.prepare("SELECT id FROM task_claims WHERE task_id = ? AND status = 'active'").get(taskId);
    if (active) return { ok: false, code: "claim_active", claimId: active.id };
    conn.prepare("DELETE FROM task_ledger WHERE task_id = ?").run(taskId);
    return { ok: true, taskId };
  });
}

/**
 * Refresh only the row's embedded card snapshot (acceptance/deliverable/kind/
 * needs faces) without touching status, trail, or claims. A skip-path keeper
 * (reclaimAndRegister's skip_ci_pending / skip_blocked) holds the row forever,
 * so a later tasks.yaml edit would otherwise never reach the gate — measured
 * 2026-12-14: accounting 1.2 judged a stale no-idle-spin acceptance after its
 * yaml was fixed.
 */
export function refreshTaskCard(taskId, card) {
  if (!taskId || !card || typeof card !== "object") return { ok: false, code: "card_required" };
  const conn = taskDb();
  const info = conn.prepare("UPDATE task_ledger SET card = ? WHERE task_id = ?").run(JSON.stringify(card), taskId);
  return { ok: true, changed: info.changes > 0 };
}

export function getTask(taskId) {
  return rowToTask(taskDb().prepare("SELECT * FROM task_ledger WHERE task_id = ?").get(taskId));
}

export function listTaskLedger(waveId) {
  return taskDb().prepare("SELECT * FROM task_ledger WHERE wave_id = ? ORDER BY priority DESC, created_at, task_id")
    .all(waveId)
    .map(rowToTask);
}

/**
 * 某 change 的全部任务行（跨全部波次）——一次走 `idx_task_ledger_change` 索引查询。
 *
 * 2026-12-19 PG N+1：`tide admit`（以及 inspect 每轮按 change 拉起的 admit）过去
 * 走 findChangeWave / collectAcrossWaves，先 listWaves() 拿全部波次（实测 21,951
 * 条）再逐波 `listTaskLedger(waveId)`，一轮 drive 打出 21,404 次同一句
 * `SELECT * FROM task_ledger WHERE wave_id = ? ...`（占 PG 调用 99.9%）。本函数
 * 把「遍历全表」换成 WHERE change_id = ? 一次索引读。
 *
 * 排序 `created_at DESC, task_id`：新→旧——调用方（collectAcrossWaves）依赖
 * 「先见到的 taskId 行是它最新的」这一前提，别改成 ASC。
 */
export function listTaskLedgerByChange(changeId) {
  return taskDb().prepare("SELECT * FROM task_ledger WHERE change_id = ? ORDER BY created_at DESC, task_id")
    .all(changeId)
    .map(rowToTask);
}

/**
 * 跨波批量读面（board 读面批量改造）：一次 `IN (...)` 取全部波次的任务行，
 * 调用方按 `waveId` 分组。替代「listWaves() → 逐波 listTaskLedger(waveId)」的 N+1。
 * PG 与 SQLite 都走位置占位符；空入参返回 `[]`，不发空 IN 语句。
 */
export function listTaskLedgerAcrossWaves(waveIds) {
  const ids = [...new Set((Array.isArray(waveIds) ? waveIds : []).filter((w) => typeof w === "string" && w))];
  if (!ids.length) return [];
  const ph = ids.map(() => "?").join(",");
  return taskDb().prepare(
    `SELECT * FROM task_ledger WHERE wave_id IN (${ph}) ORDER BY priority DESC, created_at, task_id`,
  ).all(...ids).map(rowToTask);
}

export function listTaskOffers(waveId) {
  return taskDb().prepare(
    "SELECT * FROM task_ledger WHERE wave_id = ? AND status = 'offered' ORDER BY priority DESC, created_at, task_id",
  ).all(waveId).map(rowToTask);
}

/**
 * Offered tasks explicitly assigned to one node (facet cross-node dispatch).
 * The node-side worker asks this instead of walking every wave: a card assigned
 * to another node is never returned, and a rejected dispatch stays offered (so
 * it is still visible here once the node is eligible again).
 */
export function listOfferedTasksForAgent(agent) {
  if (typeof agent !== "string" || !agent.trim()) return [];
  return taskDb().prepare(
    "SELECT * FROM task_ledger WHERE status = 'offered' AND assign_to = ? ORDER BY priority DESC, created_at, task_id",
  ).all(agent.trim()).map(rowToTask);
}

/**
 * 一个任务的事件轨迹（oldest first）。
 *
 * `kinds`（2026-12-19 性能修复）：只读「某几类事件」的读者不该把整条轨迹拉进内存。
 * 实测 `task_events` 全表 detail 268MB，单任务最大 31MB（merge 卡的 gate 事件每行
 * ~450KB，因为 file-whitelist 检查把 1.2 万条越界路径全塞进 evidence）；`tide admit`
 * 在 inspect 里按 change 逐个被拉起，每次都 SELECT * 全读 —— 采样里主线程 100%
 * 停在 `vdbecolumnFromOverflow → accessPayload → pread`（溢出页读大字段）。
 * 传 kinds 时只取这些 kind 的行，且**只投影需要的列**（detail 仍然要，但行数从
 * 数千降到个位数）。不传 kinds = 原行为（字节等价，既有读者不受影响）。
 */
export function listTaskEvents(taskId, { kinds = null } = {}) {
  const wanted = Array.isArray(kinds) ? kinds.filter((k) => typeof k === "string" && k) : null;
  const base = "SELECT * FROM task_events WHERE task_id = ?";
  const stmt = wanted && wanted.length
    ? taskDb().prepare(`${base} AND kind IN (${wanted.map(() => "?").join(",")}) ORDER BY id`)
    : taskDb().prepare(`${base} ORDER BY id`);
  const rows = (wanted && wanted.length ? stmt.all(taskId, ...wanted) : stmt.all(taskId));
  return rows.map((r) => ({
    id: r.id,
    taskId: r.task_id,
    attempt: r.attempt,
    kind: r.kind,
    detail: safeParseJson(r.detail) ?? {},
    at: r.at,
  }));
}

/**
 * Gate detail 瘦身投影（board 读者口径）：只要 verdict + checks；checks 里只有
 * acceptance 的 evidence（items = 故事证据 `<storyId>.<scenarioId>`）要留，
 * 其余证据丢掉只留 id/status/reason —— file-whitelist.evidence.outside 实测
 * 单条 120.6MB（2026-12-19 截断前写下的历史行），board 一处都不读它。
 */
function slimGateEventDetail(detail) {
  if (!detail || typeof detail !== "object") return detail;
  const checks = Array.isArray(detail.checks)
    ? detail.checks.map((c) => {
      if (!c || typeof c !== "object") return c;
      if (c.id === "acceptance") return c;
      return { id: c.id, status: c.status, reason: c.reason };
    })
    : [];
  return { verdict: detail.verdict, checks };
}

/**
 * 跨任务批量读面：一次 `IN (...)` 取全部任务的事件，调用方按 `taskId` 分组。
 * 替代「逐任务 listTaskEvents(taskId)」的 N+1；`kinds` 过滤口径与 `listTaskEvents` 一致。
 *
 * `slimGateDetail: true` = board 读面专用：detail 投影成 verdict + checks
 *（非 acceptance 的 evidence 丢掉，见 slimGateEventDetail）。2026-12-24 实测
 * 8035 条 task.gate* 事件 detail 合计 133MB（file-whitelist.evidence.outside
 * 一项 120.6MB）→ pg-sync 单帧 64MB 撞上限（`pg-sync response too large:
 * 136002979`），blueprint board / admit 的 gateSource 整个变成 unavailable，
 * 波次 bundle 一致性闸 dual_end_diverges 被误判。PG 上在 SQL 里就投影（不把
 * 大 detail 搬过桥，结果 ~数 MB）；SQLite 本地无帧限制，取回后在 JS 里做同一投影。
 */
export function listTaskEventsAcrossTasks(taskIds, { kinds = null, kindPrefix = null, slimGateDetail = false } = {}) {
  const ids = [...new Set((Array.isArray(taskIds) ? taskIds : []).filter((t) => typeof t === "string" && t))];
  if (!ids.length) return [];
  const wanted = Array.isArray(kinds) ? kinds.filter((k) => typeof k === "string" && k) : null;
  const prefix = typeof kindPrefix === "string" && kindPrefix ? kindPrefix : null;
  const kindClause = wanted && wanted.length ? `AND kind IN (${wanted.map(() => "?").join(",")})` : "";
  const prefixClause = prefix ? "AND kind LIKE ?" : "";
  const conn = taskDb();
  const pgSlim = slimGateDetail === true && ledgerUsesPg();
  const sql = pgSlim
    ? `SELECT id, task_id, attempt, kind, at,
        jsonb_build_object(
          'verdict', detail->'verdict',
          'checks', COALESCE((
            SELECT jsonb_agg(CASE WHEN c->>'id' = 'acceptance' THEN c
                                  ELSE jsonb_build_object('id', c->'id', 'status', c->'status', 'reason', c->'reason') END)
            FROM jsonb_array_elements(CASE WHEN jsonb_typeof(detail->'checks') = 'array' THEN detail->'checks' ELSE '[]'::jsonb END) c
          ), '[]'::jsonb)
        ) AS detail
      FROM task_events WHERE task_id IN (${ids.map(() => "?").join(",")}) ${kindClause} ${prefixClause} ORDER BY id`
    : `SELECT * FROM task_events WHERE task_id IN (${ids.map(() => "?").join(",")}) ${kindClause} ${prefixClause} ORDER BY id`;
  const stmt = conn.prepare(sql);
  const params = [...ids];
  if (wanted && wanted.length) params.push(...wanted);
  if (prefix) params.push(`${prefix}%`);
  const rows = params.length > ids.length ? stmt.all(...params) : stmt.all(...ids);
  return rows.map((r) => {
    const detail = safeParseJson(r.detail) ?? {};
    return {
      id: r.id,
      taskId: r.task_id,
      attempt: r.attempt,
      kind: r.kind,
      detail: slimGateDetail === true ? slimGateEventDetail(detail) : detail,
      at: r.at,
    };
  });
}

/** Every task event strictly after `at` (ms), oldest first — `tide watch`'s cursor query. */
export function listTaskEventsSince(at = 0) {
  return taskDb().prepare(
    "SELECT * FROM task_events WHERE at > ? ORDER BY at, id",
  ).all(at).map((r) => ({
    id: r.id,
    taskId: r.task_id,
    attempt: r.attempt,
    kind: r.kind,
    detail: safeParseJson(r.detail) ?? {},
    at: r.at,
  }));
}

/** Wave-scoped events strictly after `at` (ms), oldest first. */
export function listWaveEventsSince(at = 0) {
  return db().prepare(
    "SELECT * FROM wave_events WHERE at > ? ORDER BY at, id",
  ).all(at).map((r) => ({
    id: r.id,
    waveId: r.wave_id,
    kind: r.kind,
    detail: safeParseJson(r.detail) ?? {},
    at: r.at,
  }));
}

/** Wave event kinds used by the image gate (add-image-gate-for-change-pipeline). */
export const IMAGE_GATE_REQUESTED = "drive.image_gate_requested";
export const IMAGE_GATE_VERDICT = "drive.image_gate_verdict";

/** Append one wave-scoped image-gate event; returns `{ok:true}` (D6). */
export function recordWaveEvent(waveId, kind, detail = {}, { now = nowMs() } = {}) {
  if (!waveId || typeof waveId !== "string") throw new Error("WAVE_EVENT_WAVE_ID_REQUIRED");
  if (!kind || typeof kind !== "string") throw new Error("WAVE_EVENT_KIND_REQUIRED");
  const conn = db();
  return writeTx(conn, () => {
    waveEvent(conn, waveId, kind, { detail, now });
    return { ok: true };
  });
}

/** Latest image-gate event detail for one sourceDigest, or null when never seen. */
function latestImageGateEvent(kind, sourceDigest) {
  if (!sourceDigest || typeof sourceDigest !== "string") return null;
  const matches = listWaveEventsSince(0).filter(
    (e) => e.kind === kind && e.detail?.sourceDigest === sourceDigest,
  );
  return matches.length === 0 ? null : matches[matches.length - 1].detail;
}

/** The request that a verdict must bind to (holds snapshotDigest / headSha). */
export function imageGateRequestFor(sourceDigest) {
  return latestImageGateEvent(IMAGE_GATE_REQUESTED, sourceDigest);
}

/** The newest recorded verdict for a tree digest — tree-level, not change-level. */
export function latestImageGateVerdict(sourceDigest) {
  return latestImageGateEvent(IMAGE_GATE_VERDICT, sourceDigest);
}

/** How many waves are still open — `tide watch` exits when this reaches 0. */
export function countOpenWaves() {
  return db().prepare("SELECT COUNT(*) AS n FROM wave_ledger WHERE status = 'open'").get().n;
}

/**
 * One task's read-face state, derived from the ledger row + claim trail +
 * event trail. The board must never fold "expired" and "never dispatched" into
 * one shape (spec 任务级 WIP 与读面三态可辨); when it cannot judge, it says so
 * with a reason instead of picking a comfortable state.
 */
export function deriveTaskReadState({ task, claims = [], events = [] } = {}) {
  if (!task) return { state: "undetermined", reason: "task_not_found", evidence: null };
  const attempt = Number(task.attempt ?? 0);
  const last = claims.length ? claims[claims.length - 1] : null;
  const closeReason = last?.closeReason ?? last?.close_reason ?? null;
  const evidence = {
    status: task.status ?? null,
    attempt,
    claimId: last?.claimId ?? last?.id ?? null,
    claimStatus: last?.status ?? null,
    closeReason,
    lastEvent: events.length ? (events[events.length - 1]?.kind ?? null) : null,
  };
  const at = (state, reason = null) => ({ state, reason, evidence });

  if (task.status === "offered") return at("offered");
  if (task.status === "leased") return at("leased");
  if (task.status === "running") return at("running");
  if (task.status === "blocked") return at("blocked", closeReason && closeReason !== "ok" ? closeReason : "blocked");
  if (task.status === "done") return at("settled", closeReason ?? "ok");
  if (task.status === "failed") return at("settled", closeReason ?? "failed");
  if (task.status === "ready") {
    if (closeReason === "lease_expired") return at("expired", "lease_expired");
    if (closeReason) return at("settled", closeReason);
    return at("undetermined", "ready_without_claim_history");
  }
  if (attempt === 0 && !last) return at("never_dispatched");
  return at("undetermined", `status_${task.status ?? "missing"}_with_prior_attempt`);
}

/** Read-face projection for one wave: ledger status + its derived state, per task. */
export function listTaskReadFace(waveId) {
  const conn = taskDb();
  const rows = conn.prepare("SELECT * FROM task_ledger WHERE wave_id = ? ORDER BY priority DESC, created_at, task_id").all(waveId);
  return rows.map((row) => {
    const task = rowToTask(row);
    const claims = conn.prepare("SELECT * FROM task_claims WHERE task_id = ? ORDER BY id").all(row.task_id).map(rowToClaim);
    const events = conn.prepare("SELECT kind, attempt FROM task_events WHERE task_id = ? ORDER BY id").all(row.task_id);
    return {
      taskId: task.taskId,
      waveId: task.waveId,
      status: task.status,
      attempt: task.attempt,
      readState: deriveTaskReadState({ task, claims, events }),
    };
  });
}

/**
 * Append one event row for a live task (tide-turn-convergence 2.3). The
 * dispatcher writes one `task.convergence` per round; without this the round
 * verdicts would only exist in the process that made them.
 */
export function recordTaskEvent(taskId, kind, { attempt = null, detail = {}, now = nowMs() } = {}) {
  if (!taskId) throw new Error("TASK_EVENT_TASK_ID_REQUIRED");
  if (!kind || typeof kind !== "string") throw new Error("TASK_EVENT_KIND_REQUIRED");
  const conn = taskDb();
  return writeTx(conn, () => {
    const task = conn.prepare("SELECT task_id FROM task_ledger WHERE task_id = ?").get(taskId);
    if (!task) return { ok: false, code: "not_found" };
    taskEvent(conn, taskId, kind, { attempt, detail, now });
    return { ok: true };
  });
}

/**
 * F33 (2026-12-12): refresh the gate snapshot inside an ALREADY-SETTLED card's
 * evidence_ref. `mergeGateFor`'s implement gate reads `evidenceRef.gateVerdict`
 * — a settlement-time snapshot — while `tide-regate` re-judges a done card and
 * writes a fresh `task.gate` event WITHOUT touching evidence_ref. Without this
 * write a regate pass never unlocks admit (measured: mig61 1.1/2.3 re-gated
 * pass at 14:58, admit kept naming `<task>:gate` from the settlement-time
 * verdict forever). Only terminal verdicts are written (pass/block/unknown):
 * an `env_gated_pending` outcome is not a settled conclusion.
 * History is preserved: the caller already appended its `task.gate` event; this
 * only moves the ledger's own projection forward to the latest judgement.
 */
export function refreshEvidenceGate(taskId, { verdict = null, missing = null, checks = null, envGatedPending = null, now = nowMs() } = {}) {
  if (!taskId) throw new Error("TASK_EVENT_TASK_ID_REQUIRED");
  // env_gated_pending 是有效判据态（85f88a3778）：不写进 evidence_ref 的话
  // admit 的 verify 段永远读到 unknown，env 尾巴卡死。
  if (!["pass", "block", "unknown", "env_gated_pending"].includes(verdict)) {
    return { ok: false, code: "verdict_not_settled" };
  }
  const conn = taskDb();
  return writeTx(conn, () => {
    const row = conn.prepare("SELECT evidence_ref FROM task_ledger WHERE task_id = ?").get(taskId);
    if (!row) return { ok: false, code: "not_found" };
    let ref = {};
    try { ref = row.evidence_ref ? JSON.parse(row.evidence_ref) : {}; } catch { ref = {}; }
    ref.gateVerdict = verdict;
    // Carry the OTHER gate fields too (2026-12-14, finddata-39): a re-registered
    // row's evidence_ref was only ever written here, so it had {gateVerdict}
    // and NO `missing` — the ci-wait skip's dual read (events ∪ evidence_ref)
    // read an empty missing and failed open. The regate caller holds the full
    // verdict; passing it through is what makes evidence_ref a complete gate
    // summary for every writer, not just completeTask.
    if (Array.isArray(missing)) ref.missing = missing;
    if (Array.isArray(checks)) ref.checks = checks.map((c) => ({ id: c?.id, status: c?.status, reason: c?.reason ?? null }));
    // The env-round consumer reads evidence_ref.envGatedPending.taskIds; a regate
    // that only refreshed gateVerdict left it missing, so `tide env-round`
    // refused every env-gated task as "no tail ids named" (measured 2026-12-22).
    if (envGatedPending && typeof envGatedPending === "object") {
      const ids = Array.isArray(envGatedPending) ? envGatedPending : envGatedPending.taskIds;
      if (Array.isArray(ids)) {
        ref.envGatedPending = {
          taskIds: [...new Set(ids.map((x) => String(x)).filter((x) => x.trim() !== ""))],
          ...(typeof envGatedPending.count === "number" ? { count: envGatedPending.count } : {}),
        };
      }
    }
    conn.prepare("UPDATE task_ledger SET evidence_ref = ?, updated_at = ? WHERE task_id = ?").run(JSON.stringify(ref), now, taskId);
    return { ok: true };
  });
}

/**
 * The default needs predicate: a prerequisite is satisfied only when `done`
 * (tide-task-plan-and-role-stages 2.2 — unchanged). `offerTask` accepts a
 * caller-supplied `needsSatisfied` so an offer lane can admit one narrower
 * second state: a lane card whose gate stays `unknown` because CI never covers
 * its commit (F11's `ciOnlyGatePendingOf`) can never reach `done`, and without
 * this seam every needs chain behind such a card starves forever (F17). The
 * judgment is injected rather than imported here so this module does not own
 * the server-side gate policy; absent a predicate the historical done-only
 * gate stands, byte for byte. The only second state in production is F11's
 * narrow admit downgrade — `server/tide-task-plan.js::ciOnlyGatePendingOf`
 * (ready/done + verdict unknown + four checks named with ci the ONLY unmet
 * one) — and the caller must hand in THAT judgment, not a lookalike: importing
 * it here would invert the layering and let this module widen the gate alone.
 */
export function needsDoneOnly(_taskId, status) {
  return status === "done";
}

/** queued|ready -> offered. Re-offering an offered row is idempotent. */
export function offerTask(taskId, { priority = null, now = nowMs(), needsSatisfied = needsDoneOnly } = {}) {
  if (typeof needsSatisfied !== "function") {
    throw new Error("TASK_NEEDS_PREDICATE_INVALID: needsSatisfied must be a function (taskId, status) => boolean");
  }
  const conn = taskDb();
  return writeTx(conn, () => {
    const task = conn.prepare("SELECT * FROM task_ledger WHERE task_id = ?").get(taskId);
    if (!task) return { ok: false, code: "not_found", error: `task ${taskId} not found` };
    // ── Dependency gate (tide-task-plan-and-role-stages 2.2) ──────────────
    // A task whose `needs` are not all satisfied is NOT offerable. The failure
    // is named, not silent: a dangling id (a typo, a deleted row) writes a
    // task_events row with the id, because "never offered" with no record is
    // indistinguishable from "no work to do" — the starvation mode D3 warned
    // about. Checking here (not only in planOffers) means every offer lane —
    // the conductor, the backlog runner, a hand-run CLI — has the same gate.
    // "Satisfied" is the injected `needsSatisfied` (default: done-only); the
    // caller that owns a narrower second state (F17: ci-only unknown) must
    // hand its predicate in, so this module cannot widen the gate on its own.
    const needs = safeParseArr(task.needs);
    if (needs.length > 0) {
      const rows = conn.prepare(
        `SELECT task_id, status FROM task_ledger WHERE task_id IN (${needs.map(() => "?").join(",")})`,
      ).all(...needs);
      const statusById = new Map(rows.map((r) => [r.task_id, r.status]));
      const dangling = needs.filter((id) => !statusById.has(id));
      if (dangling.length > 0) {
        taskEvent(conn, taskId, "task.needs_dangling", {
          attempt: task.attempt,
          detail: { needs, dangling },
          now,
        });
        return {
          ok: false,
          code: "needs_dangling",
          needs,
          missing: dangling,
          error: `task ${taskId} needs unknown task id(s): ${dangling.join(", ")} — refusing to offer (fix the plan; this is not a silent wait)`,
        };
      }
      const pending = needs.filter((id) => !needsSatisfied(id, statusById.get(id)));
      if (pending.length > 0) {
        return {
          ok: false,
          code: "needs_pending",
          needs,
          pending,
          error: `task ${taskId} waits on unsatisfied dependency task(s): ${pending.join(", ")}`,
        };
      }
    }
    if (task.status === "offered") {
      if (priority !== null) conn.prepare("UPDATE task_ledger SET priority = ?, updated_at = ? WHERE task_id = ?").run(priority, now, taskId);
      return { ok: true, task: rowToTask(task), reused: true };
    }
    if (!["queued", "ready"].includes(task.status)) {
      return { ok: false, code: "not_offerable", status: task.status, error: `task ${taskId} is ${task.status}` };
    }
    if (priority !== null) conn.prepare("UPDATE task_ledger SET priority = ? WHERE task_id = ?").run(priority, taskId);
    const next = taskTransition(conn, task, "offered", { now, detail: { priority: priority ?? task.priority } });
    return { ok: true, task: rowToTask({ ...conn.prepare("SELECT * FROM task_ledger WHERE task_id = ?").get(taskId), status: next.status }) };
  });
}

/** Explicit exception to task-only dispatch: name one holder + a reason. */
export function assignTask(taskId, { agent, reason, now = nowMs() } = {}) {
  if (!agent) throw new Error("TASK_ASSIGN_AGENT_REQUIRED");
  if (!reason || !String(reason).trim()) throw new Error("TASK_ASSIGN_REASON_REQUIRED");
  const conn = taskDb();
  return writeTx(conn, () => {
    const task = conn.prepare("SELECT * FROM task_ledger WHERE task_id = ?").get(taskId);
    if (!task) return { ok: false, code: "not_found" };
    if (!TASK_ACTIVE_STATES.includes(task.status)) return { ok: false, code: "task_closed", status: task.status };
    conn.prepare("UPDATE task_ledger SET assign_to = ?, assign_reason = ?, updated_at = ? WHERE task_id = ?")
      .run(agent, reason, now, taskId);
    taskEvent(conn, taskId, "task.assigned", { attempt: task.attempt, detail: { agent, reason }, now });
    return { ok: true, task: rowToTask(conn.prepare("SELECT * FROM task_ledger WHERE task_id = ?").get(taskId)) };
  });
}

function busyFromClaim(taskId, claim) {
  return {
    ok: false,
    code: "busy",
    constraint: "SQLITE_CONSTRAINT_UNIQUE",
    holder: {
      agent: claim.agent,
      role: claim.role,
      attempt: claim.attempt,
      claimId: claim.id,
      startedAt: claim.started_at,
      leaseExpiresAt: claim.lease_expires_at,
    },
    error: `task ${taskId} is leased by ${claim.agent} (attempt ${claim.attempt})`,
  };
}

/**
 * Claim one offered task. One active claim per task/workbench is enforced by
 * partial unique indexes; same-agent re-claim of the same attempt is idempotent.
 */
export function claimTask(taskId, {
  agent,
  role = "worker",
  attempt = null,
  workbenchRef = null,
  workbenchHolder = null,
  turnRef = null,
  // 观测归因（tide-policy/v1 / change 事务化设计稿）：这张卡是被哪种 plan 模式
  // 领起来的（steward/first_dispatch/rework/pool），以及领取时生效的调度策略 sha。
  // 只进 task.claimed 事件 detail，不改 claim 行结构；不传则键不出现（旧调用方兼容）。
  mode = null,
  policySha = null,
  now = nowMs(),
} = {}) {
  if (!agent) throw new Error("TASK_CLAIM_AGENT_REQUIRED");
  const conn = taskDb();
  try {
    return writeTx(conn, () => {
      const task = conn.prepare("SELECT * FROM task_ledger WHERE task_id = ?").get(taskId);
      if (!task) return { ok: false, code: "not_found", error: `task ${taskId} not found` };

      const active = conn.prepare("SELECT * FROM task_claims WHERE task_id = ? AND status = 'active'").get(taskId);
      if (active) {
        const requested = Number.isFinite(Number(attempt)) && Number(attempt) > 0 ? Number(attempt) : null;
        if (active.agent === agent && (requested === null || requested === active.attempt)) {
          return { ok: true, claim: rowToClaim(active), task: rowToTask(task), reused: true };
        }
        return busyFromClaim(taskId, active);
      }

      if (task.status !== "offered") {
        return { ok: false, code: "not_offered", status: task.status, error: `task ${taskId} is ${task.status}, not offered` };
      }
      if (task.assign_to && task.assign_to !== agent) {
        return {
          ok: false,
          code: "assigned_elsewhere",
          assignTo: task.assign_to,
          reason: task.assign_reason,
          error: `task ${taskId} is assigned to ${task.assign_to}: ${task.assign_reason ?? ""}`,
        };
      }

      // D2 cluster lock: one cluster is a coarse mutual-exclusion unit. A
      // second slice may run only when its whitelist is disjoint from every
      // active slice of the same cluster (design D2 / spec 分簇锁).
      if (task.cluster_id) {
        const peers = conn.prepare(`
          SELECT c.task_id AS task_id, c.attempt AS attempt, c.agent AS agent,
                 c.started_at AS started_at, c.workbench_ref AS workbench_ref,
                 t.file_whitelist AS file_whitelist, t.change_id AS change_id,
                 t.kind AS kind, t.status AS status
          FROM task_claims c JOIN task_ledger t ON t.task_id = c.task_id
          WHERE c.status = 'active' AND t.cluster_id = ? AND t.task_id <> ? AND t.repo = ?
          ORDER BY c.id`).all(task.cluster_id, taskId, task.repo);
        for (const peer of peers) {
          const intersecting = taskWhitelistIntersection(
            safeParseArr(task.file_whitelist), safeParseArr(peer.file_whitelist),
          );
          if (intersecting.length === 0) continue;
          return {
            ok: false,
            code: "cluster_conflict",
            clusterId: task.cluster_id,
            intersecting,
            holder: {
              agent: peer.agent,
              taskId: peer.task_id,
              attempt: peer.attempt,
              startedAt: peer.started_at,
              workbenchRef: peer.workbench_ref,
            },
            error: `cluster ${task.cluster_id} is held by ${peer.agent} on ${peer.task_id}; whitelists intersect at ${intersecting.join(", ")}`,
          };
        }
      }
      // tide-intra-change-parallel 1.1：同 change 的卡级并发/白名单闸。簇锁按
      // `cluster_id` 排他，而计划卡的派发并不带簇——P0 实测同 change 并发恒 1。
      // 这里用**同一事务**里的 active claim 行判，两个槽位并发 claim 也不会都读成
      // 「还没满」。merge 卡不受批内上限约束（kind/后缀判，见 intraChangeClaimVerdict）。
      //
      // 收窄面：只有 tide 卡（card.source.tide 存在，即 registerTideCard 那条桥）
      // 参与这一闸。直接 createTask 的旧行/夹具保留原簇锁语义——它们没有白名单
      // 语义也没有策略声明，不该被新规则拒。
      const changeId = String(task.change_id ?? "").trim();
      const ownCard = task.card ? safeParseJson(task.card) : null;
      if (changeId && isTideCard(ownCard) && !isMergeCardRow({ kind: task.kind, taskId })) {
        const changePeers = conn.prepare(`
          SELECT t.task_id AS task_id, t.kind AS kind, t.status AS status,
                 t.file_whitelist AS file_whitelist, t.card AS card
          FROM task_claims c JOIN task_ledger t ON t.task_id = c.task_id
          WHERE c.status = 'active' AND t.change_id = ? AND t.task_id <> ? AND t.repo = ?
          ORDER BY c.id`).all(changeId, taskId, task.repo).map((r) => ({
          taskId: r.task_id,
          changeId,
          kind: r.kind,
          status: r.status,
          fileWhitelist: safeParseArr(r.file_whitelist),
          mergeCard: isMergeCardRow({ kind: r.kind, taskId: r.task_id }),
        }));
        const policy = intraChangePolicyOf({ repo: task.repo, card: ownCard, changeId });
        const verdict = intraChangeClaimVerdict({
          task: {
            taskId,
            changeId,
            fileWhitelist: safeParseArr(task.file_whitelist),
            card: ownCard,
            repo: task.repo,
          },
          peers: changePeers,
          mergeCard: isMergeCardRow({ kind: task.kind, taskId }),
          maxConcurrentCardsPerChange: policy.maxConcurrentCardsPerChange,
          conflictPolicy: policy.conflictPolicy,
        });
        if (!verdict.ok) {
          return {
            ok: false,
            code: verdict.code,
            changeId,
            maxConcurrentCardsPerChange: verdict.maxConcurrentCardsPerChange ?? null,
            active: verdict.active ?? null,
            intersecting: verdict.intersecting ?? null,
            holder: verdict.holder ?? (verdict.holders ? { taskIds: verdict.holders } : null),
            error: verdict.code === "change_conflict"
              ? `change ${changeId}: whitelists intersect with ${verdict.holder?.taskId ?? "a running card"} at ${(verdict.intersecting ?? []).join(", ")}`
              : `change ${changeId}: ${verdict.active} card(s) already running (cap ${verdict.maxConcurrentCardsPerChange})`,
          };
        }
      }

      const requested = Number.isFinite(Number(attempt)) && Number(attempt) > 0 ? Number(attempt) : null;
      const nextAttempt = requested ?? Number(task.attempt) + 1;
      if (nextAttempt <= Number(task.attempt)) {
        return {
          ok: false,
          code: "attempt_not_advanced",
          attempt: nextAttempt,
          lastAttempt: Number(task.attempt),
          error: `task ${taskId} already reached attempt ${task.attempt}`,
        };
      }

      const leaseExpiresAt = now + LEASE_MS;
      const inserted = conn.prepare(`INSERT INTO task_claims
        (task_id, attempt, agent, role, workbench_ref, workbench_holder, turn_ref, status,
         started_at, heartbeat_at, lease_expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`
      ).run(taskId, nextAttempt, agent, role, workbenchRef, workbenchHolder, turnRef, now, now, leaseExpiresAt);
      const claim = conn.prepare("SELECT * FROM task_claims WHERE id = ?").get(inserted.lastInsertRowid);

      conn.prepare(`UPDATE task_ledger
        SET attempt = ?, lease_owner = ?, lease_expires_at = ?, heartbeat_at = ?, updated_at = ?
        WHERE task_id = ?`
      ).run(nextAttempt, agent, leaseExpiresAt, now, now, taskId);
      const next = taskTransition(conn, { ...task, attempt: nextAttempt }, "leased", {
        now,
        detail: { agent, role, attempt: nextAttempt, claimId: claim.id, workbenchRef, turnRef },
      });
      taskEvent(conn, taskId, "task.claimed", {
        attempt: nextAttempt,
        detail: {
          agent,
          role,
          claimId: claim.id,
          workbenchRef,
          turnRef,
          ...(mode ? { mode: String(mode) } : {}),
          ...(policySha ? { policySha: String(policySha) } : {}),
        },
        now,
      });
      return { ok: true, claim: rowToClaim(claim), task: rowToTask({ ...conn.prepare("SELECT * FROM task_ledger WHERE task_id = ?").get(taskId), status: next.status }) };
    });
  } catch (e) {
    const msg = String(e?.message ?? e);
    // 2026-12-20 巡检 #24 例外热补：PG 的唯一键冲突文案是
    // `duplicate key value violates unique constraint "..."`（不是 SQLite 的
    // `UNIQUE constraint failed`）。漏判 → 这里 rethrow 把 run 掀翻在
    // admitSession 之后（会话窗额已扣、卡留 offered），每次重试空燃一格 140/h。
    if (/UNIQUE constraint failed|duplicate key value violates unique constraint/i.test(msg)) {
      const active = conn.prepare("SELECT * FROM task_claims WHERE task_id = ? AND status = 'active'").get(taskId);
      if (active) return busyFromClaim(taskId, active);
      const wb = workbenchRef
        ? conn.prepare("SELECT * FROM task_claims WHERE workbench_ref = ? AND status = 'active'").get(workbenchRef)
        : null;
      if (wb) {
        return {
          ok: false,
          code: "workbench_busy",
          constraint: "SQLITE_CONSTRAINT_UNIQUE",
          holder: { agent: wb.agent, taskId: wb.task_id, attempt: wb.attempt, claimId: wb.id, workbenchRef },
          error: `workbench ${workbenchRef} is already leased by ${wb.agent} on ${wb.task_id}`,
        };
      }
    }
    throw e;
  }
}

/** leased -> running. */
// ── running card budget backfill (tide-budget-ledger-desync 1.1) ────────────
//
// The reaper above closes a row whose tagged task stopped running; a resident
// segment worker outlives its FIRST card, so later cards kept running on a
// worker whose row was already reaped — live under-counted (measured
// 2026-12-17: 11 running, 10 open rows). A card that IS running must hold one
// open row: backfill it, named, without a budget check — the card already
// runs, and the read face counts running cards regardless of rows.
export function ensureBudgetRowOn(conn, task, now, agentName = null) {
  // 2026-12-19 巡检 #6/#10：调用点 scripts/tide-run-backlog.mjs 传的是 camelCase
  // 卡对象（只有 taskId）→ 这里读 task.task_id 得 undefined → 落 `task:undefined:<now>`
  // 的 task_id NULL 开行，紧接着 taskEvent 撞 NOT NULL 抛错被 catch 成一条日志 ⇒
  // 23 条孤儿行占满 24 槽（live=24/24，泵空转）。归一两种拼写；两样都没有就在写
  // 任何行之前抛错（fail-closed，不再先 INSERT 再炸在 taskEvent 上）。
  const rawId = task?.task_id ?? task?.taskId;
  const taskId = rawId == null ? "" : String(rawId).trim();
  if (!taskId) {
    throw new Error("ensureBudgetRowOn: 卡缺 task id（task_id/taskId 均为空）——拒绝落 session_budget 行");
  }
  const open = conn.prepare("SELECT 1 AS x FROM session_budget WHERE task_id = ? AND closed_at IS NULL").get(taskId);
  if (open) return null;
  const sessionId = `task:${taskId}:${now}`;
  // multi-harness（2026-12-19）：回填行也必须记卡级 harness，不能写 NULL——
  // 否则「claim=backlog-doubao / session 空」在同一条复用段 worker 路径上重现
  // （实测 bl-crawl-capability-portable--1.2 的 6 行 agent 全空）。
  const agent = typeof agentName === "string" && agentName.trim() ? agentName.trim() : null;
  conn.prepare(`INSERT INTO session_budget
    (session_id, task_id, parent_id, agent, pack, opened_at, closed_at) VALUES (?, ?, NULL, ?, NULL, ?, NULL) ON CONFLICT(session_id) DO NOTHING`)
    .run(sessionId, taskId, agent, now);
  taskEvent(conn, taskId, "session.budget_backfill", {
    attempt: task?.attempt,
    detail: { sessionId, via: "startTask", agent },
    now,
  });
  return sessionId;
}

export function startTask(taskId, { agent = null, now = nowMs() } = {}) {
  const conn = taskDb();
  return writeTx(conn, () => {
    const task = conn.prepare("SELECT * FROM task_ledger WHERE task_id = ?").get(taskId);
    if (!task) return { ok: false, code: "not_found" };
    if (agent && task.lease_owner !== agent) return { ok: false, code: "not_holder", holder: task.lease_owner };
    if (task.status === "running") {
      const backfilled = ensureBudgetRowOn(conn, task, now, agent ?? task.lease_owner);
      const out = { ok: true, task: rowToTask(task), reused: true };
      if (backfilled) out.budgetBackfill = backfilled;
      return out;
    }
    if (task.status !== "leased") return { ok: false, code: "not_leased", status: task.status };
    const next = taskTransition(conn, task, "running", { now, detail: { agent: task.lease_owner } });
    const backfilled = ensureBudgetRowOn(conn, next, now, agent ?? next.lease_owner);
    const out = { ok: true, task: rowToTask({ ...conn.prepare("SELECT * FROM task_ledger WHERE task_id = ?").get(taskId), status: next.status }) };
    if (backfilled) out.budgetBackfill = backfilled;
    return out;
  });
}

/**
 * Extend an ACTIVE lease. A beat that arrives after lease_expires_at is
 * refused (never revives); the row is left for reapStaleTasks to close.
 */
export function heartbeatTask(taskId, { agent = null, claimId = null, now = nowMs(), busyMs = 2_000 } = {}) {
  const conn = taskDb();
  // A heartbeat is the LOWEST-priority writer on this ledger (finddata-39
  // 2026-12-15): spending the full 10s busy_timeout queued behind fancier
  // writers starves the very lease it maintains, and the waiting itself piles
  // on more contention. Fail fast instead — a missed beat surfaces as lease
  // expiry at the gate (the same honesty rule as drain-on-exit), never as a
  // decided judgement. Restores the connection timeout in a finally so no
  // other writer inherits the short window.
  const prior = Number(conn.pragma("busy_timeout", { simple: true })) || 10_000;
  conn.pragma(`busy_timeout = ${Math.max(250, Math.min(busyMs, prior))}`);
  try {
    return writeTx(conn, () => {
    const claim = conn.prepare(
      "SELECT * FROM task_claims WHERE task_id = ? AND status = 'active'" + (claimId ? " AND id = ?" : ""),
    ).get(...(claimId ? [taskId, claimId] : [taskId]));
    if (!claim) return { ok: false, code: "not_active", error: `task ${taskId} has no active claim` };
    if (agent && claim.agent !== agent) return { ok: false, code: "not_holder", holder: claim.agent };
    if (Number(claim.lease_expires_at) <= Number(now)) {
      return { ok: false, code: "lease_expired", error: `claim ${claim.id} expired at ${claim.lease_expires_at}` };
    }
    const leaseExpiresAt = Number(now) + LEASE_MS;
    const changed = conn.prepare(`UPDATE task_claims SET heartbeat_at = ?, lease_expires_at = ?
      WHERE id = ? AND status = 'active' AND lease_expires_at > ?`
    ).run(now, leaseExpiresAt, claim.id, now);
    if (changed.changes === 0) {
      return { ok: false, code: "lease_expired", error: `claim ${claim.id} expired before heartbeat` };
    }
    conn.prepare("UPDATE task_ledger SET heartbeat_at = ?, lease_expires_at = ?, updated_at = ? WHERE task_id = ?")
      .run(now, leaseExpiresAt, now, taskId);
      return {
        ok: true,
        claim: rowToClaim({ ...claim, heartbeat_at: now, lease_expires_at: leaseExpiresAt }),
        leaseExpiresAt,
      };
    });
  } finally {
    conn.pragma(`busy_timeout = ${prior}`);
  }
}

/**
 * Record which flotilla session a claim executes under (openspec:
 * flotilla-multi-device-session-layer, task 6.1). One row per active claim, so
 * the answer to "which session did this attempt run in" is a column read, not a
 * log grep. The lease version here is the claim's attempt (the ledger's
 * monotonic version): a writer that lost its claim cannot label the new
 * attempt's row.
 */
export function linkClaimSession(taskId, {
  claimId = null,
  flotillaSessionId,
  acpSessionId = null,
  leaseVersion = null,
  now = nowMs(),
} = {}) {
  const sessionId = String(flotillaSessionId ?? "").trim();
  if (!sessionId) throw new Error("TASK_FLOTILLA_SESSION_REQUIRED");
  const conn = taskDb();
  return writeTx(conn, () => {
    const claim = claimId
      ? conn.prepare("SELECT * FROM task_claims WHERE id = ? AND task_id = ?").get(claimId, taskId)
      : conn.prepare("SELECT * FROM task_claims WHERE task_id = ? AND status = 'active'").get(taskId);
    if (!claim) return { ok: false, code: "claim_not_found", error: `no claim for task ${taskId}` };
    if (leaseVersion != null && Number(leaseVersion) !== Number(claim.attempt)) {
      return {
        ok: false,
        code: "stale_claim",
        claimId: claim.id,
        claimAttempt: claim.attempt,
        attempted: Number(leaseVersion),
        error: `claim ${claim.id} is attempt ${claim.attempt}, not ${leaseVersion}`,
      };
    }
    const updated = conn.prepare(`UPDATE task_claims SET flotilla_session = ?, flotilla_acp_session = ?
      WHERE id = ?`).run(sessionId, acpSessionId ? String(acpSessionId) : null, claim.id);
    if (updated.changes === 0) return { ok: false, code: "claim_not_found", claimId: claim.id };
    taskEvent(conn, taskId, "task.flotilla_session", {
      attempt: claim.attempt,
      detail: { claimId: claim.id, flotillaSessionId: sessionId, acpSessionId: acpSessionId ?? null },
      now,
    });
    return { ok: true, claim: rowToClaim(conn.prepare("SELECT * FROM task_claims WHERE id = ?").get(claim.id)) };
  });
}

const SETTLE_TARGET = Object.freeze({
  ok: "ready",
  failed: "failed",
  interrupted: "ready",
  cancelled: "ready",
  lease_expired: "ready",
  // tide-turn-convergence: rounds exhausted without a deliverable. Same family
  // as interrupted — re-runnable, never in the failure denominator — but its
  // own reason so a reader can tell "stopped from outside" from "ran and did
  // not finish".
  incomplete: "ready",
  // agent-session-supervisor 5.2: a worker the supervisor escalated (every
  // recovery tier exhausted) lands here — an honest dead end that is neither a
  // pass nor a failure; the transitions running|leased|ready → blocked are
  // already allowed above.
  blocked: "blocked",
});

/**
 * Close one attempt exactly once. This is "the turn ended", NOT "the task is
 * done": `reason:"ok"` lands the task in `ready` (SETTLE_TARGET.ok), because
 * `done` is produced only by `completeTask` from a gate pass. A late settle
 * (after expiry) cannot move the task at all: the claim is already closed, so
 * it returns claim_not_active.
 */
export function settleTask(taskId, {
  agent = null,
  reason,
  evidenceRef = null,
  now = nowMs(),
} = {}) {
  if (!TERMINAL_REASONS.includes(reason)) throw new Error(`TASK_SETTLE_REASON_INVALID: ${reason}`);
  const target = SETTLE_TARGET[reason];
  const conn = taskDb();
  return writeTx(conn, () => {
    const task = conn.prepare("SELECT * FROM task_ledger WHERE task_id = ?").get(taskId);
    if (!task) return { ok: false, code: "not_found" };
    const active = conn.prepare("SELECT * FROM task_claims WHERE task_id = ? AND status = 'active'").get(taskId);
    if (!active) {
      return { ok: false, code: "claim_not_active", status: task.status, closeReason: task.status === "done" || task.status === "failed" ? reason : null };
    }
    if (agent && active.agent !== agent) return { ok: false, code: "not_holder", holder: active.agent };

    const closed = conn.prepare(`UPDATE task_claims SET status = 'closed', closed_at = ?, close_reason = ?
      WHERE id = ? AND status = 'active'`).run(now, reason, active.id);
    if (closed.changes === 0) return { ok: false, code: "already_closed", claimId: active.id };

    conn.prepare(`UPDATE task_ledger SET lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL,
      evidence_ref = COALESCE(?, evidence_ref), updated_at = ? WHERE task_id = ?`)
      .run(evidenceRef === null ? null : JSON.stringify(evidenceRef), now, taskId);
    const next = taskTransition(conn, task, target, {
      now,
      detail: { reason, claimId: active.id, attempt: active.attempt, countsAsFailure: countsAsFailure(reason) },
    });
    let blockedVerdict = null;
    let blockedState = null;
    let blockedByRepeat = false;
    if (reason === "ok" && target === "ready") {
      blockedVerdict = blockedVerdictOf(evidenceRef);
      if (blockedVerdict) {
        const verdictCode = blockedVerdictCodeOf(evidenceRef);
        blockedState = classifyBlockedState(blockedVerdict.conclusion);
        const history = conn.prepare(
          "SELECT attempt, kind, detail, at FROM task_events WHERE task_id = ? AND kind IN (?, ?) ORDER BY id",
        ).all(taskId, BLOCKED_VERDICT_EVENT, BLOCKED_VERDICT_RESET).map((row) => ({
          attempt: row.attempt,
          kind: row.kind,
          detail: safeParseJson(row.detail) ?? {},
          at: row.at,
        }));
        // Count the verdict this settlement is about to write: the requirement
        // is "the same conclusion twice in a row", and on the second settle the
        // stored trail only has the first one before this insert. Identity is
        // the exact text OR the structured cause tag (agents re-word the same
        // refusal differently each round; exact-text-only looped forever).
        blockedByRepeat = repeatedBlockedVerdict([
          ...history,
          { kind: BLOCKED_VERDICT_EVENT, detail: { conclusion: blockedVerdict.conclusion, code: verdictCode } },
        ], blockedVerdict.conclusion, verdictCode);
        taskEvent(conn, taskId, BLOCKED_VERDICT_EVENT, {
          attempt: active.attempt,
          detail: {
            conclusion: blockedVerdict.conclusion,
            ...(verdictCode ? { code: verdictCode } : {}),
            blockedKind: blockedState.kind,
            ownerRole: blockedState.ownerRole,
            mode: blockedState.mode,
            releaseCondition: blockedState.releaseCondition,
            attempt: active.attempt,
            ...(blockedByRepeat ? { blocked_by: REPEAT_BLOCKED_VERDICT } : {}),
          },
          now,
        });
      } else {
        taskEvent(conn, taskId, BLOCKED_VERDICT_RESET, {
          attempt: active.attempt,
          detail: { reason: "normal_settle" },
          now,
        });
      }
    }
    if (blockedByRepeat && next.status === "ready") {
      taskTransition(conn, next, "blocked", {
        now,
        detail: {
          reason,
          blocked_by: REPEAT_BLOCKED_VERDICT,
          conclusion: blockedVerdict.conclusion,
          attempt: active.attempt,
          ...(blockedState ? {
            blockedKind: blockedState.kind,
            ownerRole: blockedState.ownerRole,
            mode: blockedState.mode,
            releaseCondition: blockedState.releaseCondition,
          } : {}),
        },
      });
    }
    taskEvent(conn, taskId, "task.settled", {
      attempt: active.attempt,
      detail: { reason, target: blockedByRepeat ? "blocked" : target, claimId: active.id, evidenceRef, countsAsFailure: countsAsFailure(reason) },
      now,
    });
    // The attempt's session dies with the attempt (dispatchTask's finally does
    // this for the run-backlog path). Close BOTH legacy `task:` backfill rows
    // and the prefixed per-card rows (`<parent>:task:<taskId>:<ts>`) here;
    // otherwise an interrupted/SIGTERM exit leaves the row open until the 10min
    // stale reaper, turning a normal attempt into `stale_reap` cost (measured
    // 2026-12-24: 637 stale_reap rows / 8406 min). Persistent segment-worker
    // sessions (`<parent>:segment:...`) are worker-owned and stay untouched.
    const closedBudget = conn.prepare(
      "UPDATE session_budget SET closed_at = ?, close_reason = 'settle' WHERE task_id = ? AND (session_id LIKE 'task:%' OR session_id LIKE '%:task:%') AND closed_at IS NULL",
    ).run(now, taskId);
    const finalTask = rowToTask(conn.prepare("SELECT * FROM task_ledger WHERE task_id = ?").get(taskId));
    return { ok: true, task: finalTask, claim: rowToClaim({ ...active, status: "closed", closed_at: now, close_reason: reason }), next: finalTask.status, budgetClosed: closedBudget.changes };
  });
}

// ── 岗位产物缺失的改判（tide-role-product-probe 1.1）────────────────────────
//
// 「回合结束 ≠ 结论落地」在三个岗位上各发作过一次：审核岗写完了 notes、验证岗
// 判完了 pass、主理人跑完了 merge 回合，但台账上对应的产物（wave_reviews 行 /
// byRole=verifier 的 task.gate / merge commit）一条都没有——admit 事后才发现，
// 于是三岗链每次都停在同一个地方。判据表在 scripts/tide-run-backlog.mjs
// （`ROLE_PRODUCT_PROBES`）；这里只提供「把已 settle 到 ready 的卡改判」这一
// 条写面，读面用 `listReviews` / `listTaskEvents`。
export const ROLE_PRODUCT_MISSING = "role_product_missing";

/**
 * 把一张「settle 到 ready 但岗位产物缺失」的卡改判成 `failed`。
 *
 * 只动 `ready`：`done` 是既成事实（探针无权翻案），`blocked` 已经被拒过一次，
 * `queued`/`offered` 还没跑。`ready` 没有直达 `failed` 的边（TASK_TRANSITIONS），
 * 所以走 ready → blocked → failed 两跳：两条 `task.transition` 事件加上一条
 * `task.role_product_missing`（带探针输出），读者能看出这不是 worker 的失败，
 * 而是「这一轮结束了，但没有可交付的结论」。
 *
 * `probe` 是探针的完整输出（role / product / status / reason / evidence），原样
 * 落进事件——改判必须可复核，不能只留一个字符串。
 */
export function refuseTaskForMissingRoleProduct(taskId, { role = null, probe = null, now = nowMs() } = {}) {
  const conn = taskDb();
  let out;
  writeTx(conn, () => {
    const task = conn.prepare("SELECT * FROM task_ledger WHERE task_id = ?").get(taskId);
    if (!task) { out = { ok: false, code: "not_found" }; return; }
    if (task.status !== "ready") {
      // 已经是终态（done/failed）或还没跑（queued/offered）的卡不接受这次改判：
      // 把 done 翻成 failed 会让「探针」变成第二套判据，把 queued 翻成 failed
      // 会把还没跑的卡算进失败分母。
      out = {
        ok: false,
        code: "not_ready",
        status: task.status,
        error: `task ${taskId} is ${task.status}, only a ready card can be refused for a missing role product`,
      };
      return;
    }
    const reason = ROLE_PRODUCT_MISSING;
    const detail = {
      reason,
      role: role ?? null,
      product: probe?.product ?? null,
      probe: probe ?? null,
    };
    taskEvent(conn, taskId, "task.role_product_missing", { attempt: task.attempt, detail, now });
    const blocked = taskTransition(conn, task, "blocked", { now, detail });
    const failed = taskTransition(conn, blocked, "failed", { now, detail });
    out = { ok: true, from: "ready", to: failed.status, reason, role: role ?? null };
  });
  return out;
}

// ── 审核/验证轮写面污染的改判（tide-role-write-face-lockdown 2.2）──────────
//
// F19（2026-12-12 05:25）：review 岗用 Bash 重定向写了 22 行实现，工具面只挡
// 三条编辑工具拦不住，于是「审核通过」被写面污染。判定是纯函数
// （server/tide-write-face.js::judgeWriteFacePollution，卡 2.1）；这里只提供
// 「把 fail 的判定变成台账上的作废」这一条写面。字符串是与 2.1 的接线契约
// （server/tide-write-face.js:31-34 同名常量）——lib 不反向 import server，
// 漂移由收集器接线测试（2.3）端到端对拍。
export const WRITE_FACE_POLLUTED_REASON = "review_face_polluted";
export const WRITE_FACE_POLLUTED_EVENT = "task.review_polluted";
export const WRITE_FACE_PROBE_REVIEWER = "tide-write-face-probe";

/**
 * 把一张「ready 但写面被污染」的审核/验证卡改判成 `failed`，并让这条结论
 * 压过它自己先落的 pass。
 *
 * 只动 `ready`（与 refuseTaskForMissingRoleProduct 同一条纪律）：`done` 是既成
 * 事实、`blocked` 已被拒过、`queued`/`offered` 还没跑。`probe.status` 必须是
 * `fail`——`pass` 不该改判，`unknown` 是「判不了」而不是「判过」，拿一张判不了
 * 的探针去作废结论，等于把探针变成第二套判据。
 *
 * 三件事一个事务（缺一条，改判就落不了地）：
 *   1. `task.review_polluted` 事件，detail 带 role / files / HEAD 前后快照 / 原样探针；
 *   2. ready → blocked → failed 两跳（`ready` 没有直达 `failed` 的边）；
 *   3. 一条**更晚**的 block 审核行，`taskId` 挂回本卡——admit 按 taskId 只认
 *      最新 at 的一行（listReviewsAcrossWaves → reviewRowIsNewer），没有这一行，
 *      先落的 pass 会在下一次 `tide admit` 里继续被当成结论。
 */
export function refuseTaskForWriteFacePollution(taskId, { role = null, probe = null, now = nowMs() } = {}) {
  const conn = taskDb();
  let out;
  writeTx(conn, () => {
    const task = conn.prepare("SELECT * FROM task_ledger WHERE task_id = ?").get(taskId);
    if (!task) { out = { ok: false, code: "not_found" }; return; }
    if (!probe || probe.status !== "fail") {
      out = {
        ok: false,
        code: "probe_not_fail",
        status: probe?.status ?? null,
        error: `task ${taskId}: 写面探针 status=${probe?.status ?? "(missing)"}，只有 fail 的判定才能改判（unknown ≠ 污染，pass ≠ 污染）`,
      };
      return;
    }
    if (task.status !== "ready") {
      out = {
        ok: false,
        code: "not_ready",
        status: task.status,
        error: `task ${taskId} is ${task.status}, only a ready card can be refused for write-face pollution`,
      };
      return;
    }
    const reason = WRITE_FACE_POLLUTED_REASON;
    const evidence = probe.evidence && typeof probe.evidence === "object" ? probe.evidence : {};
    const files = Array.isArray(evidence.files) ? evidence.files : [];
    const detail = {
      reason,
      role: role ?? probe.role ?? null,
      change: task.change_id ?? null,
      files,
      notes: Array.isArray(evidence.notes) ? evidence.notes : [],
      residue: Array.isArray(evidence.residue) ? evidence.residue : [],
      headMoved: evidence.headMoved ?? null,
      headBefore: evidence.headBefore ?? null,
      headAfter: evidence.headAfter ?? null,
      probe,
    };
    taskEvent(conn, taskId, WRITE_FACE_POLLUTED_EVENT, { attempt: task.attempt, detail, now });
    const blocked = taskTransition(conn, task, "blocked", { now, detail });
    const failed = taskTransition(conn, blocked, "failed", { now, detail });

    const reasons = [
      `写面污染：${probe.reason ?? reason}`,
      ...files.slice(0, 5).map((f) => `越界改动：${f}`),
      ...(files.length > 5 ? [`…另有 ${files.length - 5} 个文件`] : []),
      ...(evidence.headMoved === true
        ? [`HEAD 动了：${evidence.headBefore ?? "?"} → ${evidence.headAfter ?? "?"}`]
        : []),
    ];
    const review = task.change_id
      ? recordReview(task.wave_id, {
        changeId: task.change_id,
        reviewer: WRITE_FACE_PROBE_REVIEWER,
        verdict: "block",
        reasons,
        taskId,
        now,
      })
      : null;
    out = { ok: true, from: "ready", to: failed.status, reason, role: detail.role, files, review };
  });
  return out;
}

/**
 * Rework a blocked task: `blocked → ready` through the state machine, with a
 * `task.rework` audit event naming the failing checks that justified it.
 *
 * WHY (2026-12-11, user): the TASK_TRANSITIONS table always had the
 * `blocked: ["ready", …]` edge, but no script ever walked it — a verifier fail
 * settled tasks to `blocked` (terminal-looking) and they sat there until a
 * human remembered. The routing decision (implementer rework vs coordinator
 * round) is mechanical from the gate check ids; this verb performs the
 * implementer side. The coordinator side (ci/openspec failures) stays blocked
 * and is recorded by the same caller as a task.rework event — see
 * scripts/tide-rework.mjs, routeOf().
 *
 * Idempotent-ish: only `blocked` tasks may rework; anything else is a
 * not_blocked refusal (never a silent state flip).
 */
export function reworkTask(taskId, { now = nowMs(), failing = [], reason = "verifier_fail" } = {}) {
  const conn = taskDb();
  let out;
  writeTx(conn, () => {
    const task = conn.prepare("SELECT * FROM task_ledger WHERE task_id = ?").get(taskId);
    if (!task) { out = { ok: false, code: "not_found" }; return; }
    if (task.status !== "blocked") {
      out = { ok: false, code: "not_blocked", status: task.status, error: `task ${taskId} is ${task.status}, only blocked tasks can rework` };
      return;
    }
    const next = taskTransition(conn, task, "ready", {
      now,
      detail: { reason, failing, route: "implementer" },
    });
    taskEvent(conn, taskId, "task.rework", {
      attempt: task.attempt,
      detail: { route: "implementer", failing, reason, to: "ready" },
      now,
    });
    out = { ok: true, task: rowToTask(next) };
  });
  return out;
}

/**
 * Transition one task by id through the state machine, recording a
 * `task.transition` event with the caller's reason. tide-rework.mjs --apply
 * routes by arbitrary target (blocked→ready for rework; fossil re-collection
 * walks failed/queued→…→ready), so it needs the generic edge, not reworkTask's
 * one hard-coded hop.
 */
export function taskTransitionById(taskId, next, { now = nowMs(), reason, detail = {} } = {}) {
  const conn = taskDb();
  let out;
  writeTx(conn, () => {
    const task = conn.prepare("SELECT * FROM task_ledger WHERE task_id = ?").get(taskId);
    if (!task) { out = { ok: false, code: "not_found" }; return; }
    const after = taskTransition(conn, task, next, {
      now,
      detail: { ...detail, ...(reason ? { reason } : {}), by: "taskTransitionById" },
    });
    out = { ok: true, from: task.status, to: after.status };
  });
  return out;
}

/** Append one arbitrary event to a task's trail (tide-rework's coordinator-side record). */
export function taskEventById(taskId, kind, { detail = {}, now = nowMs() } = {}) {
  const conn = taskDb();
  const task = conn.prepare("SELECT attempt FROM task_ledger WHERE task_id = ?").get(taskId);
  if (!task) return { ok: false, code: "not_found" };
  taskEvent(conn, taskId, kind, { attempt: task.attempt, detail, now });
  return { ok: true };
}

// ── ask 轮次入账 (openspec: add-human-tide-board 1.1) ────────────────────────
//
// WHY: `tide ask` resumed a worker session and left NO ledger trace — the
// activity face ("系统最近在干什么") could not see a human's follow-up, and the
// audit question "who asked the worker what" had no answer anywhere. This is the
// one write `ask` gains: a `task.ask` event, before the turn starts, so a turn
// that never returns still leaves its intent behind.
//
// Privacy: only a ≤200-character prompt SUMMARY + metadata. Never the system
// prompt, never credentials.
export const ASK_PROMPT_LIMIT = 200;

/** Truncate an ask prompt to the audit budget; counts code points, not UTF-16 units. Pure. */
export function truncateAskPrompt(text, limit = ASK_PROMPT_LIMIT) {
  const s = String(text ?? "");
  const chars = Array.from(s);
  if (chars.length <= limit) return { text: s, truncated: false };
  return { text: chars.slice(0, limit).join(""), truncated: true };
}

/**
 * Record one `task.ask` event (CLI `tide ask` and the local intervention face
 * both call this — one writer, one shape).
 *
 * Returns `{ok:true, eventId}` or `{ok:false, code}`. Callers MUST NOT let a
 * write failure block the ask itself (spec: 台账不可写不阻断) — they print one
 * stderr line instead.
 */
export function recordAskEvent(taskId, {
  sessionId = null,
  harness = null,
  cwd = null,
  prompt = null,
  source = "cli",
  now = nowMs(),
} = {}) {
  if (!taskId) throw new Error("TASK_EVENT_TASK_ID_REQUIRED");
  const { text, truncated } = truncateAskPrompt(prompt);
  const detail = {
    // spec (有会话的 ask 可追溯): the detail itself carries taskId AND sessionId,
    // not just the row's task_id column — the activity face reads the payload.
    taskId,
    sessionId: sessionId ?? null,
    // 无会话也如实记录: the absence is the fact, not a reason to skip the row.
    missing_session: !sessionId,
    harness: harness ?? null,
    cwd: cwd ?? null,
    prompt: text,
    promptTruncated: truncated,
    source: String(source ?? "cli"),
  };
  const conn = taskDb();
  return writeTx(conn, () => {
    const task = conn.prepare("SELECT task_id, attempt FROM task_ledger WHERE task_id = ?").get(taskId);
    if (!task) return { ok: false, code: "not_found" };
    taskEvent(conn, taskId, "task.ask", { attempt: task.attempt, detail, now });
    const row = conn.prepare("SELECT id FROM task_events WHERE task_id = ? ORDER BY id DESC LIMIT 1").get(taskId);
    return { ok: true, eventId: row?.id ?? null };
  });
}

/**
 * Requeue edges — the ONLY way a card that closed WITHOUT landing comes back.
 *
 * WHY a separate table instead of an edge in TASK_TRANSITIONS (tide-redispatch-
 * safety 1.2): `cancelled` must stay terminal for every GENERIC path (settle /
 * claim / complete / taskTransitionById all read TASK_TRANSITIONS, and
 * lib/task-ledger.test.js pins `cancelled.length === 0`). Requeue is not a
 * transition a worker may walk — it is an operator verb with its own audit
 * trail (`task.requeue`), so its edges live here, named, and nothing else can
 * accidentally reach them.
 *
 * `done` is deliberately absent: a done card is a FACT (G13 — re-dispatching a
 * change must never reset it). Re-running one is `--force-redo` on the backlog
 * driver, which re-registers the card and records `task.forced_redo`.
 */
// failed→ready (2026-12-13 b7): a failed row used to be an eternal dead end —
// no round owns failed (pool skips it, rework rescues only blocked judgement
// rows, first-dispatch only zero-row changes), and archive-sweep's "non-cancelled
// card must be done" then blocked the CHANGE from ever archiving. Measured: 8
// changes deadlocked on environment-failed cards (turn timeout / harness never
// started / SIGTERM / misattributed steward probe). The drive revives only
// ENV-failure evidence automatically (scripts/lib/revive-failed.mjs); the verb
// stays operator-facing, so an explicit reason is the human's judgement.
export const TASK_REQUEUE_EDGES = Object.freeze({ blocked: "ready", cancelled: "ready", failed: "ready" });

/**
 * Requeue one blocked|cancelled card IN PLACE (same task id, same wave, same
 * attempt counter) so a worker can pick it up again — the CLI face of the
 * nightly "recover a dead card" SQL (tide-wave-recovery-cli's G9 sibling).
 *
 * Claims: a blocked/cancelled row must not keep an ACTIVE claim — a later
 * dispatch would be refused with `claim_active` (the real 2026-12-12 recovery
 * hole: hand-SQL closed the task but left the claim). Every active claim is
 * closed here; when the task was TERMINAL (cancelled) that row is by definition
 * an ORPHAN (terminal task ∧ active claim), so the cleanup is recorded under
 * its own event name instead of hiding inside a routine close.
 *
 * Refusals are named, never silent: `done` is rejected on purpose (use
 * `--force-redo`), as is anything still in flight (the caller must settle it).
 */
export function requeueTask(taskId, { now = nowMs(), reason = "operator_requeue" } = {}) {
  const conn = taskDb();
  let out;
  writeTx(conn, () => {
    const task = conn.prepare("SELECT * FROM task_ledger WHERE task_id = ?").get(taskId);
    if (!task) { out = { ok: false, code: "not_found", error: `task ${taskId} not found` }; return; }
    const to = TASK_REQUEUE_EDGES[task.status];
    if (!to) {
      out = {
        ok: false,
        code: "not_requeuable",
        status: task.status,
        error: `task ${taskId} is ${task.status}; requeue only revives blocked|cancelled|failed (done is a fact — use the backlog's --force-redo)`,
      };
      return;
    }
    const terminal = !TASK_ACTIVE_STATES.includes(task.status);
    const activeClaims = conn.prepare("SELECT * FROM task_claims WHERE task_id = ? AND status = 'active'").all(taskId);
    const claimIds = [];
    for (const c of activeClaims) {
      const closed = conn.prepare(
        "UPDATE task_claims SET status = 'closed', closed_at = ?, close_reason = ? WHERE id = ? AND status = 'active'",
      ).run(now, "requeued", c.id);
      if (Number(closed.changes ?? 0) === 0) continue; // lost a CAS race: not ours to report
      claimIds.push(c.id);
      taskEvent(conn, taskId, "task.claim_closed", {
        attempt: c.attempt,
        detail: { claimId: c.id, reason: "requeued" },
        now,
      });
      if (terminal) {
        taskEvent(conn, taskId, "task.claim_orphan_cleaned", {
          attempt: c.attempt,
          detail: { claimId: c.id, taskStatus: task.status, reason: "terminal_task_active_claim" },
          now,
        });
      }
    }
    // Same row + same shape taskTransition writes, so an event reader sees the
    // hop without knowing requeue exists; then the verb's own audit line.
    conn.prepare("UPDATE task_ledger SET status = ?, updated_at = ? WHERE task_id = ?").run(to, now, taskId);
    taskEvent(conn, taskId, "task.transition", {
      attempt: task.attempt,
      detail: { from: task.status, to, reason, via: "requeue" },
      now,
    });
    taskEvent(conn, taskId, "task.requeue", {
      attempt: task.attempt,
      detail: { from: task.status, to, reason, waveId: task.wave_id, claimCleaned: claimIds.length > 0, claimIds },
      now,
    });
    // A revived card must live in an OPEN wave, or nothing will ever offer it:
    // dispatch always creates a new wave, so `ready` inside a closed wave is a
    // dead row. cancelTask auto-closes the last-card wave (1.2), so requeueing
    // that very card reopens it — named in the trail, never silently.
    let waveReopened = false;
    const waveRow = conn.prepare("SELECT status FROM wave_ledger WHERE wave_id = ?").get(task.wave_id);
    if (waveRow?.status === "closed") {
      conn.prepare(
        "UPDATE wave_ledger SET status = 'open', closed_at = NULL, updated_at = ? WHERE wave_id = ?",
      ).run(now, task.wave_id);
      taskEvent(conn, taskId, "task.wave_reopened", {
        attempt: task.attempt,
        detail: { waveId: task.wave_id, reason: "revived_card_needs_an_open_wave", via: "requeue" },
        now,
      });
      waveReopened = true;
    }
    out = {
      ok: true,
      taskId,
      from: task.status,
      to,
      waveId: task.wave_id,
      claimCleaned: claimIds.length > 0,
      claimIds,
      waveReopened,
      task: rowToTask(conn.prepare("SELECT * FROM task_ledger WHERE task_id = ?").get(taskId)),
    };
  });
  return out;
}

/**
 * Cancel a task: four-step sequence with CAS safety.
 *  1. Write task.cancel_requested event (intent first)
 *  2. Close claim with CAS (WHERE id=? AND status='active', close_reason='cancelled')
 *  3. Call executorStop (best effort; failure only recorded in evidence)
 *  4. Write task.cancelled terminal state
 * Idempotent: if task already cancelled, returns no-op with ok=true.
 */
export async function cancelTask(taskId, { now = nowMs(), executorStop = async () => {} } = {}) {
  const conn = taskDb();

  // First, check if task exists and get its state (outside transaction for idempotency check)
  const task = conn.prepare("SELECT * FROM task_ledger WHERE task_id = ?").get(taskId);
  if (!task) return { ok: false, code: "not_found", error: `task ${taskId} not found` };

  // Already cancelled - idempotent no-op
  if (task.status === "cancelled") {
    return { ok: true, task: rowToTask(task), noop: true, message: `task ${taskId} already cancelled` };
  }

  // Terminal states other than cancelled cannot be cancelled
  if (["done", "failed"].includes(task.status)) {
    return { ok: false, code: "already_terminal", status: task.status, error: `task ${taskId} is ${task.status}, cannot cancel` };
  }

  const attempt = Number(task.attempt ?? 0);
  let claimClosed = false;
  let claim = null;
  let stopError = null;
  let waveAutoClosed = false;

  // Steps 1, 2, 4 inside transaction (synchronous)
  writeTx(conn, () => {
    // Step 1: Write cancel_requested intent event
    taskEvent(conn, taskId, "task.cancel_requested", {
      attempt,
      detail: { requestedAt: now },
      now,
    });

    // Step 2: CAS close the active claim (same pattern as reaper)
    const activeClaim = conn.prepare("SELECT * FROM task_claims WHERE task_id = ? AND status = 'active'").get(taskId);
    if (activeClaim) {
      const done = conn.prepare(`UPDATE task_claims SET status = 'closed', closed_at = ?, close_reason = 'cancelled'
        WHERE id = ? AND status = 'active'`).run(now, activeClaim.id);
      if (done.changes > 0) {
        claimClosed = true;
        claim = conn.prepare("SELECT * FROM task_claims WHERE id = ?").get(activeClaim.id);
      }
    }

    // Step 4: Write cancelled terminal state (will be updated with stopError after executorStop)
    taskTransition(conn, task, "cancelled", {
      now,
      detail: { claimClosed, claimId: claim?.id ?? null, countsAsFailure: false },
    });

    // Clear lease fields
    conn.prepare(`UPDATE task_ledger SET lease_owner = NULL, lease_expires_at = NULL,
      heartbeat_at = NULL, updated_at = ? WHERE task_id = ?`).run(now, taskId);

    // Write cancellation event (placeholder, will add stopError after executorStop)
    taskEvent(conn, taskId, "task.cancelled", {
      attempt,
      detail: { claimClosed, claimId: claim?.id ?? null },
      now,
    });

    // Wave semantics, stated instead of implied (tide-wave-recovery-cli 1.2):
    // cancelling the LAST non-terminal card closes its wave. Before this, the
    // wave stayed open forever and the only fix was hand-SQL on wave_ledger.
    // Same connection on purpose — a second connection inside this write tx
    // would block on its own lock. Only an OPEN wave is closed: a wave already
    // closed is a fact and must not grow a duplicate event.
    if (activeTaskRows(conn, task.wave_id).length === 0) {
      const waveRow = conn.prepare("SELECT status FROM wave_ledger WHERE wave_id = ?").get(task.wave_id);
      if (waveRow?.status === "open") {
        conn.prepare(
          "UPDATE wave_ledger SET status = 'closed', closed_at = ?, updated_at = ? WHERE wave_id = ?",
        ).run(now, now, task.wave_id);
        taskEvent(conn, taskId, "task.wave_auto_closed", {
          attempt,
          detail: {
            waveId: task.wave_id,
            reason: "last_nonterminal_card_cancelled",
            via: "cancelTask",
          },
          now,
        });
        waveAutoClosed = true;
      }
    }
  });

  // Step 3: Call executorStop (best effort - failure only goes to evidence)
  try {
    await executorStop(taskId);
  } catch (err) {
    stopError = String(err?.message ?? err);
    // Record stop error as evidence, don't block the ledger
    writeTx(conn, () => {
      taskEvent(conn, taskId, "task.cancel_stop_error", {
        attempt,
        detail: { error: stopError },
        now,
      });
      // Update the cancelled event detail with stopError
      // We can't easily update the last event, so we record a separate event
    });
  }

  // Budget decoupling (tide-budget-enforcement 3.1): a cancelled task's open
  // session_budget rows must not keep the live count up — close them HERE, in
  // the ledger's own db, so both dispatch paths (run-backlog and conductor)
  // agree without either having to remember.
  try {
    const budgetDb = getWaveDb();
    budgetDb.prepare("UPDATE session_budget SET closed_at = ? WHERE task_id = ? AND closed_at IS NULL").run(now, taskId);
  } catch (err) {
    console.warn(`[tide-budget] close-on-cancel failed for ${taskId}: ${err?.message ?? err}`);
  }

  // Terminal notification (best effort)
  try {
    const notification = buildTerminalNotification({
      taskId: taskId,
      changeId: task.change_id,
      waveId: task.wave_id,
      verdict: "cancelled",
      reason: stopError ?? undefined,
      at: new Date(now).toISOString(),
    });
    if (notification) {
      notifyTerminal(getDb(), notification, { recipientId: "owner@local" });
    }
  } catch (err) {
    console.warn(`[tide-notify] notify cancelled failed for task ${taskId}: ${err?.message ?? err}`);
  }

  return {
    ok: true,
    task: rowToTask(conn.prepare("SELECT * FROM task_ledger WHERE task_id = ?").get(taskId)),
    claim: claim ? rowToClaim({ ...claim, status: "closed", closed_at: now, close_reason: "cancelled" }) : null,
    claimClosed,
    stopError,
    noop: false,
    waveId: task.wave_id,
    waveAutoClosed,
  };
}

/**
 * Gate-driven task completion. Only callable from the conductor/gate lane.
 * Moves ready -> done ONLY when gate.verdict === "pass" and every check is
 * satisfied (pass, or not_applicable where no judge can exist).
 * fail -> blocked; unknown -> stays ready + writes task_event.
 * Records gate summary into evidence_ref and task_events.
 *
 * "done must carry gate evidence" (wire-tide-gate-verdict-into-settle 2.4) is
 * enforced HERE, not by the caller: the pass branch requires every id in
 * `requiredChecks` to be present with status pass. A `{verdict:"pass"}` that
 * names no checks (or three of four) is a claim, not evidence, and is refused
 * with COMPLETE_TASK_EVIDENCE_INCOMPLETE — the task stays ready.
 *
 * `requiredChecks` defaults to the gate's four machine checks. A lane that
 * judges something else declares its own complete set (cross-repo pairing names
 * `cross-repo-pairing`); the set can never be empty — "no evidence required" is
 * exactly the bypass this guard exists to close.
 */
/**
 * tide-regate's block settle（tide-regate-block-transition 1.1）：block 判词
 * 落 STATE，不只是事件。completeTask 的 fail 分支才会走 ready→blocked，而
 * regate 只写 task.gate 事件就走了——19 张 ready 卡带着 block 判词永远进不了
 * rework（rework 只收 blocked）。
 *
 * 与 completeTask 的 fail 分支同一条边、同一个 `task.gate_settled(verdict=fail)`
 * 事件；幂等；merge 占位卡豁免（它的 block 是主理人回合收的准入摘要，不是状态）。
 */
export const MERGE_CARD_SUFFIX = "--merge";
export function gateBlockTransitionOf({ taskId, status, verdict } = {}) {
  const id = typeof taskId === "string" ? taskId : "";
  if (id.endsWith(MERGE_CARD_SUFFIX)) {
    return { action: "skip", code: "merge_card_exempt", reason: "merge card: block 是主理人回合收的准入摘要，不是 blocked 状态" };
  }
  const word = verdict === "block" ? "fail" : verdict;
  if (word !== "fail") {
    return { action: "skip", code: "verdict_not_block", reason: `verdict ${verdict ?? "null"} 不是 block——卡保持在 ${status ?? "?"}` };
  }
  if (status === "blocked") {
    return { action: "skip", code: "already_blocked", reason: "已 blocked：事件按 streak 重写，状态不再转一次" };
  }
  if (status !== "ready") {
    return { action: "skip", code: "not_ready", reason: `卡是 ${status ?? "?"}；只有 ready→blocked 是 regate 的边` };
  }
  return { action: "transition", code: "ready_to_blocked", target: "blocked" };
}

export function settleGateBlock(taskId, { gate, verdict = null, byRole = "verifier", reason = "regate_block", now = nowMs() } = {}) {
  if (!taskId) throw new Error("TASK_EVENT_TASK_ID_REQUIRED");
  const conn = taskDb();
  let out;
  writeTx(conn, () => {
    const row = conn.prepare("SELECT * FROM task_ledger WHERE task_id = ?").get(taskId);
    if (!row) { out = { ok: false, code: "not_found" }; return; }
    const word = verdict ?? gate?.verdict ?? null;
    const decision = gateBlockTransitionOf({ taskId, status: row.status, verdict: word });
    if (decision.action !== "transition") {
      out = { ok: true, transitioned: false, code: decision.code, reason: decision.reason ?? null, from: row.status, to: row.status };
      return;
    }
    taskTransition(conn, row, "blocked", { now, detail: { reason, verdict: "fail", byRole } });
    taskEvent(conn, taskId, "task.gate_settled", {
      attempt: row.attempt,
      detail: { verdict: "fail", checks: Array.isArray(gate?.checks) ? gate.checks : [], byRole, reason },
      now,
    });
    out = { ok: true, transitioned: true, code: decision.code, from: row.status, to: "blocked" };
  });
  return out;
}

export function completeTask(taskId, { gate, requiredChecks = TIDE_GATE_CHECKS, now = nowMs() } = {}) {
  if (!gate || typeof gate !== "object") return { ok: false, code: "COMPLETE_TASK_GATE_REQUIRED" };
  // runTideGate emits verdict "block" on real check failures (tide-gate.js),
  // while gate-settle fixtures use "fail" — normalize block→fail so a REAL gate
  // failure reaches the ready→blocked edge instead of being rejected as invalid.
  const rawVerdict = gate.verdict === "block" ? "fail" : gate.verdict;
  if (!["pass", "fail", "unknown"].includes(rawVerdict)) return { ok: false, code: "COMPLETE_TASK_INVALID_VERDICT", verdict: gate.verdict };
  if (!Array.isArray(gate.checks)) return { ok: false, code: "COMPLETE_TASK_GATE_CHECKS_REQUIRED" };
  if (!Array.isArray(requiredChecks) || requiredChecks.length === 0) {
    return { ok: false, code: "COMPLETE_TASK_REQUIRED_CHECKS_EMPTY", error: "a done must name the checks it requires; an empty set is a bypass" };
  }

  // Every verdict must carry at least one check: a settlement with no evidence
  // is not a judgement, and a `pass` must name the whole required set (2.4).
  const checks = gate.checks;
  const named = new Set(checks.map((c) => (typeof c?.id === "string" ? c.id : "")));
  const missingChecks = requiredChecks.filter((id) => !named.has(id));
  if (checks.length === 0 || missingChecks.length > 0) {
    return {
      ok: false,
      code: "COMPLETE_TASK_EVIDENCE_INCOMPLETE",
      verdict: rawVerdict,
      missing: missingChecks.length > 0 ? missingChecks : [...requiredChecks],
      error: `gate verdict '${rawVerdict}' does not name every required check (${requiredChecks.join(", ")})`,
    };
  }

  const conn = taskDb();
  const result = writeTx(conn, () => {
    const task = conn.prepare("SELECT * FROM task_ledger WHERE task_id = ?").get(taskId);
    if (!task) return { ok: false, code: "not_found" };
    if (task.status !== "ready") {
      return { ok: false, code: "not_ready", status: task.status, error: `task ${taskId} is ${task.status}, must be ready for gate completion` };
    }

    const verdict = rawVerdict;
    // `pass` is the normal satisfied word; `not_applicable` satisfies its slot
    // too (a remote-less repo has no CI to run). Anything else — unknown
    // included — keeps the card in `ready`.
    const allChecksPass = gate.checks.every(gateCheckSatisfied);

    let target;
    let eventKind;
    let eventDetail;

    if (verdict === "pass" && allChecksPass) {
      target = "done";
      eventKind = "task.gate_settled";
      eventDetail = { verdict: "pass", checks: gate.checks };
    } else if (verdict === "fail") {
      target = "blocked";
      eventKind = "task.gate_settled";
      eventDetail = { verdict: "fail", checks: gate.checks };
    } else {
      // unknown or pass with not-all-pass -> stay ready
      target = "ready";
      eventKind = "task.gate_unknown";
      eventDetail = { verdict: "unknown", checks: gate.checks };
    }

    // Update evidence_ref with gate summary
    const gateSummary = {
      verdict,
      checks: gate.checks.map((c) => ({ id: c.id, status: c.status, reason: c.reason })),
      missing: gate.missing ?? [],
      settledAt: new Date(now).toISOString(),
    };
    conn.prepare("UPDATE task_ledger SET evidence_ref = ?, updated_at = ? WHERE task_id = ?")
      .run(JSON.stringify(gateSummary), now, taskId);

    // Transition state if not staying ready
    let nextStatus = task.status;
    if (target !== "ready") {
      const next = taskTransition(conn, task, target, {
        now,
        detail: { reason: "gate_complete", verdict, checks: gate.checks },
      });
      nextStatus = next.status;
    }

    // Write gate settlement event
    taskEvent(conn, taskId, eventKind, {
      attempt: task.attempt,
      detail: eventDetail,
      now,
    });

    const updatedTask = rowToTask(conn.prepare("SELECT * FROM task_ledger WHERE task_id = ?").get(taskId));
    return { ok: true, task: updatedTask, verdict, target: nextStatus, gateSummary };
  });

  // Terminal notification (tide-notify-on-terminal): write after the ledger
  // transaction commits so a notification failure never rolls back the settle.
  if (result.ok && (result.target === "done" || result.target === "blocked")) {
    try {
      const notification = buildTerminalNotification({
        taskId: result.task.taskId,
        changeId: result.task.changeId,
        waveId: result.task.waveId,
        verdict: result.target,
        reason: result.verdict === "fail" ? "gate check failed" : undefined,
      });
      if (notification) {
        notifyTerminal(getDb(), notification, { recipientId: "owner@local" });
      }
    } catch (err) {
      console.warn(`[tide-notify] notify setup failed for task ${taskId}: ${err?.message ?? err}`);
    }
  }
  return result;
}

/**
 * Close every active claim whose lease ran out. One-way: the claim is closed
 * before the task returns to ready, so a beat/settle racing the reaper loses.
 * Terminal states (cancelled, done) are never reap-reopened. If a cancel intent
 * exists (task.cancel_requested event) but claim not yet closed, reaper advances
 * to cancelled instead of ready — intent window protection.
 */
export function reapStaleTasks({ now = nowMs() } = {}) {
  const conn = taskDb();
  return writeTx(conn, () => {
    const stale = conn.prepare(
      "SELECT * FROM task_claims WHERE status = 'active' AND lease_expires_at <= ? ORDER BY id",
    ).all(now);
    const closed = [];
    for (const claim of stale) {
      const task = conn.prepare("SELECT * FROM task_ledger WHERE task_id = ?").get(claim.task_id);
      if (!task) continue;

      // Terminal state filter: cancelled/done tasks are never reap-reopened
      if (["cancelled", "done"].includes(task.status)) {
        // Still close the claim if it's somehow still active (defensive)
        const done = conn.prepare(`UPDATE task_claims SET status = 'closed', closed_at = ?, close_reason = 'lease_expired'
          WHERE id = ? AND status = 'active'`).run(now, claim.id);
        if (done.changes > 0) {
          taskEvent(conn, claim.task_id, "lease.expired", {
            attempt: claim.attempt,
            detail: { claimId: claim.id, agent: claim.agent, leaseExpiresAt: claim.lease_expires_at, heldMs: now - claim.started_at, terminalState: task.status },
            now,
          });
          closed.push({ claim: rowToClaim({ ...claim, status: "closed", closed_at: now, close_reason: "lease_expired" }), taskId: claim.task_id, attempt: claim.attempt });
        }
        continue;
      }

      const done = conn.prepare(`UPDATE task_claims SET status = 'closed', closed_at = ?, close_reason = 'lease_expired'
        WHERE id = ? AND status = 'active'`).run(now, claim.id);
      if (done.changes === 0) continue;

      // Intent window check: if cancel_requested event exists, advance to cancelled instead of ready
      const hasCancelIntent = conn.prepare(
        "SELECT 1 FROM task_events WHERE task_id = ? AND kind = 'task.cancel_requested' LIMIT 1"
      ).get(claim.task_id);

      if (hasCancelIntent) {
        // Advance to cancelled (respects the cancel intent)
        taskTransition(conn, task, "cancelled", { now, detail: { claimId: claim.id, attempt: claim.attempt, reason: "lease_expired_with_cancel_intent" } });
        conn.prepare(`UPDATE task_ledger SET lease_owner = NULL, lease_expires_at = NULL,
          heartbeat_at = NULL, updated_at = ? WHERE task_id = ?`).run(now, task.task_id);
        taskEvent(conn, claim.task_id, "task.cancelled", {
          attempt: claim.attempt,
          detail: { claimId: claim.id, agent: claim.agent, leaseExpiresAt: claim.lease_expires_at, heldMs: now - claim.started_at, reaperAdvanced: true, reason: "lease_expired_with_cancel_intent" },
          now,
        });
        closed.push({ claim: rowToClaim({ ...claim, status: "closed", closed_at: now, close_reason: "lease_expired" }), taskId: claim.task_id, attempt: claim.attempt, advancedTo: "cancelled" });
      } else {
        // Normal reaper path: return to ready
        if (["leased", "running"].includes(task.status)) {
          taskTransition(conn, task, "ready", { now, detail: { claimId: claim.id, attempt: claim.attempt, reason: "lease_expired" } });
          conn.prepare(`UPDATE task_ledger SET lease_owner = NULL, lease_expires_at = NULL,
            heartbeat_at = NULL, updated_at = ? WHERE task_id = ?`).run(now, task.task_id);
        }
        taskEvent(conn, claim.task_id, "lease.expired", {
          attempt: claim.attempt,
          detail: { claimId: claim.id, agent: claim.agent, leaseExpiresAt: claim.lease_expires_at, heldMs: now - claim.started_at },
          now,
        });
        closed.push({ claim: rowToClaim({ ...claim, status: "closed", closed_at: now, close_reason: "lease_expired" }), taskId: claim.task_id, attempt: claim.attempt });
      }
    }
    return { ok: true, closed, count: closed.length, now };
  });
}

// ── Node lease reclaimer (us-mm-lease-reclaim) ──────────────────────────────
//
// A card claimed by an execution NODE is leased to that node. While the node
// lives it keeps three liveness signals fresh:
//   · its heartbeat in the shared work node registry (`heartbeatAt` +
//     `staleAfterMs`),
//   · the card claim's `heartbeat_at` / `lease_expires_at` (renewed by
//     `heartbeatTask`), and
//   · `task_events` produced by the running card (long verification turns keep
//     emitting `task.convergence`, `task.gate`, …).
//
// When an execution machine dies all three lapse. The reclaimer scans the
// ledger for `leased`/`running` cards whose holder node's heartbeat is older
// than the lease AND whose claim heartbeat/lease AND task event trail are
// stale; it then closes the active claim with `close_reason =
// 'node_lease_expired'`, moves the card back to `offered` (clearing the
// assignment so an operator can re-dispatch it) and records the
// `node_lease_expired` task event.
//
// Liveness — never elapsed time — is the criterion. A long-running validation
// card whose node keeps heartbeating and/or that keeps producing task_events
// stays `running` no matter how old its claim `started_at` is; a naive
// fixed-time reaper killing it is the explicit negative case in A2.
//
// Fencing: the closed claim means a recovered original machine can no longer
// heartbeat or settle (late writes answer `not_active` / `claim_not_active`,
// and once another node claims the re-offered card, `not_holder`). A new claim
// is a new attempt (`attempt + 1`), so the recovered node cannot deliver twice.

export const NODE_LEASE_MS = (() => {
  const n = Number(process.env.TIDE_NODE_LEASE_MS);
  return Number.isFinite(n) && n > 0 ? n : 180_000; // 3 × the 60s work-node tick default
})();

const toNumOrNull = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

function nodeMapOf(nodes) {
  const map = new Map();
  if (Array.isArray(nodes)) {
    for (const node of nodes) {
      const id = String(node?.nodeId ?? node?.node ?? "").trim();
      if (id) map.set(id, node);
    }
  } else if (nodes && typeof nodes === "object") {
    for (const [id, node] of Object.entries(nodes)) {
      const key = String(id).trim();
      if (!key) continue;
      map.set(key, node && typeof node === "object" ? { nodeId: key, ...node } : { nodeId: key, heartbeatAt: node });
    }
  }
  return map;
}

/**
 * Pure decision for one ledger scan. No I/O, clock is `now`.
 *
 * `nodes` semantics:
 *   · `null`/`undefined` = no node registry supplied: the claim heartbeat
 *     (`heartbeat_at`/`lease_expires_at`) is the node heartbeat, and a card is
 *     reclaimed once that lease lapsed and its task_events are stale;
 *   · an array/object = authoritative registry: only cards held by a
 *     REGISTERED node can be reclaimed (cards on local, unregistered agents
 *     are kept — `node_not_registered` — never touched by the fleet reclaimer).
 *
 * Returns `{now, leaseMs, reclaim:[…], keep:[…]}`. A card is reclaimed only
 * when every liveness signal is expired:
 *   1. node heartbeat (registry `heartbeatAt`, or claim heartbeat when no
 *      registry) is older than the lease;
 *   2. the claim heartbeat/lease is expired;
 *   3. no task_event landed within the lease window.
 * Elapsed time since the claim started is never consulted.
 */
export function planNodeLeaseReclaim({
  tasks = [],
  claims = [],
  nodes = null,
  lastEventAt = {},
  now = nowMs(),
  leaseMs = null,
} = {}) {
  const registryMode = nodes !== null && nodes !== undefined;
  const nodeMap = registryMode ? nodeMapOf(nodes) : new Map();
  const activeByTask = new Map();
  if (Array.isArray(claims)) {
    for (const c of claims) {
      const tid = String(c?.taskId ?? c?.task_id ?? "").trim();
      if (!tid) continue;
      if ((c?.status ?? "active") !== "active") continue;
      activeByTask.set(tid, c);
    }
  } else if (claims && typeof claims === "object") {
    for (const [tid, c] of Object.entries(claims)) {
      if (!tid || !c || typeof c !== "object") continue;
      if ((c.status ?? "active") === "active") activeByTask.set(String(tid).trim(), c);
    }
  }
  const eventAtOf = (taskId) => {
    if (!lastEventAt) return null;
    if (typeof lastEventAt.get === "function") return toNumOrNull(lastEventAt.get(taskId));
    return toNumOrNull(lastEventAt[taskId]);
  };
  const explicitLease = toNumOrNull(leaseMs);
  const effectiveExplicitLease = explicitLease !== null && explicitLease > 0 ? explicitLease : null;
  const reclaim = [];
  const keep = [];

  for (const raw of Array.isArray(tasks) ? tasks : []) {
    const taskId = String(raw?.taskId ?? raw?.task_id ?? "").trim();
    if (!taskId) continue;
    const status = String(raw?.status ?? "");
    if (status !== "running" && status !== "leased") continue;

    const claim = activeByTask.get(taskId) ?? null;
    if (!claim) {
      keep.push({ taskId, status, reason: "no_active_claim" });
      continue;
    }
    const nodeId = String(claim.agent ?? raw.leaseOwner ?? raw.lease_owner ?? raw.assignTo ?? raw.assign_to ?? "").trim() || null;
    const node = registryMode && nodeId ? nodeMap.get(nodeId) ?? null : null;
    if (registryMode && !node) {
      keep.push({ taskId, nodeId, status, reason: "node_not_registered" });
      continue;
    }

    const nodeStaleAfter = toNumOrNull(node?.staleAfterMs);
    const nodeHeartbeatAt = node ? toNumOrNull(node.heartbeatAt ?? node.heartbeat_at) : null;
    const claimHeartbeatAt = toNumOrNull(claim.heartbeatAt ?? claim.heartbeat_at);
    const claimLeaseExpiresAt = toNumOrNull(claim.leaseExpiresAt ?? claim.lease_expires_at);
    // Without a registry the claim lease is the only lease window; use its own
    // span instead of the global node default so a caller's shorter lease holds.
    const claimLeaseSpanMs = !registryMode && claimHeartbeatAt !== null && claimLeaseExpiresAt !== null && claimLeaseExpiresAt > claimHeartbeatAt
      ? claimLeaseExpiresAt - claimHeartbeatAt
      : null;
    const lease = effectiveExplicitLease
      ?? (nodeStaleAfter !== null && nodeStaleAfter > 0 ? nodeStaleAfter : null)
      ?? claimLeaseSpanMs
      ?? NODE_LEASE_MS;
    const lastEvent = eventAtOf(taskId);

    // Signal 1 — node registry heartbeat (only when a registry was supplied).
    if (node) {
      const nodeAlive = nodeHeartbeatAt !== null && now - nodeHeartbeatAt <= lease;
      if (nodeAlive) {
        keep.push({
          taskId,
          nodeId,
          status,
          reason: "node_heartbeat_ok",
          heartbeatAt: nodeHeartbeatAt,
          heartbeatAgeMs: now - nodeHeartbeatAt,
          leaseMs: lease,
        });
        continue;
      }
    }
    // Signal 2 — claim heartbeat / lease (the executing worker's own beat).
    const hasClaimBeatData = claimHeartbeatAt !== null || claimLeaseExpiresAt !== null;
    const claimAlive = !hasClaimBeatData
      || (claimLeaseExpiresAt !== null && claimLeaseExpiresAt > now)
      || (claimHeartbeatAt !== null && now - claimHeartbeatAt <= lease);
    if (claimAlive) {
      keep.push({
        taskId,
        nodeId,
        status,
        reason: "claim_heartbeat_ok",
        heartbeatAt: claimHeartbeatAt,
        heartbeatAgeMs: claimHeartbeatAt !== null ? now - claimHeartbeatAt : null,
        leaseMs: lease,
      });
      continue;
    }
    // Signal 3 — card activity: task_events still being produced.
    if (lastEvent !== null && now - lastEvent <= lease) {
      keep.push({
        taskId,
        nodeId,
        status,
        reason: "task_events_active",
        lastEventAt: lastEvent,
        eventAgeMs: now - lastEvent,
        leaseMs: lease,
      });
      continue;
    }

    const heartbeatAt = node ? nodeHeartbeatAt : claimHeartbeatAt;
    const heartbeatAgeMs = heartbeatAt !== null ? now - heartbeatAt : null;
    reclaim.push({
      taskId,
      nodeId,
      status,
      from: status,
      to: "offered",
      attempt: Number(claim.attempt ?? raw.attempt ?? 0) || 0,
      claimId: claim.claimId ?? claim.id ?? null,
      reason: "node_lease_expired",
      heartbeatAt,
      heartbeatAgeMs,
      leaseMs: lease,
      claimHeartbeatAt,
      claimLeaseExpiresAt,
      lastEventAt: lastEvent,
      assignTo: String(raw.assignTo ?? raw.assign_to ?? "").trim() || null,
    });
  }

  return {
    now,
    leaseMs: effectiveExplicitLease ?? NODE_LEASE_MS,
    reclaim,
    keep,
  };
}

/**
 * Scan the task ledger and reclaim every `leased`/`running` card whose holder
 * node lease expired. Real ledger transaction; idempotent (a second scan sees
 * no running card and records nothing new).
 *
 * `listNodes({now})` / `nodes` supply the shared work node registry
 * (`heartbeatAt`, `staleAfterMs`, derived `status`). Pass neither to fall back
 * to the claim lease as the node heartbeat.
 */
export function reclaimNodeLeases({
  now = nowMs(),
  leaseMs = null,
  nodes = null,
  listNodes = null,
  nodeHeartbeats = null,
} = {}) {
  let resolvedNodes = null;
  if (typeof listNodes === "function") resolvedNodes = listNodes({ now }) ?? [];
  else if (Array.isArray(nodes)) resolvedNodes = nodes;
  else if (nodes && typeof nodes === "object") resolvedNodes = nodes;
  else if (nodeHeartbeats && typeof nodeHeartbeats === "object") resolvedNodes = nodeHeartbeats;

  const conn = taskDb();
  return writeTx(conn, () => {
    const rows = conn.prepare("SELECT * FROM task_ledger WHERE status IN ('leased', 'running') ORDER BY task_id").all();
    const activeClaims = conn.prepare("SELECT * FROM task_claims WHERE status = 'active' ORDER BY id").all().map(rowToClaim);
    const lastEventAt = {};
    const eventStmt = conn.prepare("SELECT MAX(at) AS at FROM task_events WHERE task_id = ?");
    for (const row of rows) {
      const got = eventStmt.get(row.task_id);
      if (got && got.at !== null && got.at !== undefined) lastEventAt[row.task_id] = Number(got.at);
    }
    const plan = planNodeLeaseReclaim({
      tasks: rows.map(rowToTask),
      claims: activeClaims,
      nodes: resolvedNodes,
      lastEventAt,
      now,
      leaseMs,
    });

    const reclaimed = [];
    for (const decision of plan.reclaim) {
      const row = conn.prepare("SELECT * FROM task_ledger WHERE task_id = ?").get(decision.taskId);
      if (!row || !["leased", "running"].includes(row.status)) continue;
      const active = conn.prepare("SELECT * FROM task_claims WHERE task_id = ? AND status = 'active'").get(decision.taskId);
      if (!active) continue;
      if (decision.claimId !== null && decision.claimId !== undefined && Number(active.id) !== Number(decision.claimId)) continue;

      const closed = conn.prepare(`UPDATE task_claims SET status = 'closed', closed_at = ?, close_reason = 'node_lease_expired'
        WHERE id = ? AND status = 'active'`).run(now, active.id);
      if (closed.changes === 0) continue;

      conn.prepare(`UPDATE task_ledger SET lease_owner = NULL, lease_expires_at = NULL, heartbeat_at = NULL,
        assign_to = NULL, assign_reason = NULL, updated_at = ? WHERE task_id = ?`).run(now, decision.taskId);
      taskTransition(conn, row, "offered", {
        now,
        detail: {
          reason: "node_lease_expired",
          nodeId: decision.nodeId,
          claimId: active.id,
          attempt: active.attempt,
        },
      });
      taskEvent(conn, decision.taskId, "node_lease_expired", {
        attempt: active.attempt,
        detail: {
          nodeId: decision.nodeId,
          claimId: active.id,
          attempt: active.attempt,
          leaseMs: decision.leaseMs,
          heartbeatAt: decision.heartbeatAt,
          heartbeatAgeMs: decision.heartbeatAgeMs,
          claimHeartbeatAt: decision.claimHeartbeatAt,
          claimLeaseExpiresAt: decision.claimLeaseExpiresAt,
          lastEventAt: decision.lastEventAt,
          previousAssignTo: row.assign_to ?? null,
        },
        now,
      });
      reclaimed.push({
        taskId: decision.taskId,
        nodeId: decision.nodeId,
        attempt: active.attempt,
        claimId: active.id,
        from: row.status,
        to: "offered",
        reason: "node_lease_expired",
        heartbeatAt: decision.heartbeatAt,
        heartbeatAgeMs: decision.heartbeatAgeMs,
        leaseMs: decision.leaseMs,
      });
    }
    return {
      ok: true,
      now,
      leaseMs: plan.leaseMs,
      scanned: rows.length,
      count: reclaimed.length,
      reclaimed,
      kept: plan.keep,
    };
  });
}

/** Active claim row for a task (null when none) — read face for lease fences. */
export function getActiveTaskClaim(taskId) {
  const row = taskDb().prepare("SELECT * FROM task_claims WHERE task_id = ? AND status = 'active'").get(taskId);
  return row ? rowToClaim(row) : null;
}

/** Export of the state edges for readers/tests (no second copy anywhere). */
export { TASK_STATES as TASK_LEDGER_STATES, TASK_TRANSITIONS as TASK_LEDGER_TRANSITIONS };

export { ESCALATION_CATEGORIES, ON_ESCALATION_MODES };
