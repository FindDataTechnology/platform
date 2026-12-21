#!/usr/bin/env node
// ── tide metrics: 评估基准快照 + 基线判定（openspec: tide-eval-baseline 1.2）────
//
// 口径定义与判定规则是唯一真源 `lib/eval-baseline.js`（纯函数，零 IO）。本模块
// 只做 IO：
//   tide metrics snapshot [--json]       当前日桶（Asia/Shanghai）自 00:00 到 now
//                                        的指标 → upsert 进 tide_metric_snapshots
//   tide metrics backfill --days N [--json]
//                                        过去 N 个整日桶（[00:00, 次日 00:00)）
//                                        按台账事件时间戳回填，bucket 幂等
//   tide metrics show [--json]           最新快照 vs 前 7 天中位基线 → 判定表
//   tide metrics history [--days N] [--json]
//                                        快照序列（bucket 升序；机读面为数组）
//
// 台账表：tide_metric_snapshots(bucket TEXT PRIMARY KEY, taken_at BIGINT,
// schema TEXT, payload TEXT)。CREATE TABLE IF NOT EXISTS，绝不改任何已有表。
// 双后端：显式非默认 --db（或临时路径）压过继承的 TIDE_PG_* 走 SQLite；
// 生产默认台账 + PG env → 走 PgSyncDatabase（与 findings 同一隔离口径）。
// SQLite 侧走 `sqlite3` CLI（同 findings/blueprint 直连面：不依赖原生模块，
// 裸 CI shard 也能跑）。
//
// 退出码：0 = 成功（含 show 的 insufficient-samples）；1 = 台账读不了 /
// show 无快照；2 = 用法错误。
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  METRICS_SCHEMA,
  METRIC_DEFS,
  baselineOf,
  compareWithBaseline,
  regressionAlarms,
  renderBaselineTable,
} from "../lib/eval-baseline.js";
import { pgSyncDb } from "../lib/tide-sync-db.js";
import { pgUrlForLedgerFile } from "../lib/tide-pg-url.js";

export {
  METRICS_SCHEMA,
  METRIC_DEFS,
  baselineOf,
  compareWithBaseline,
  regressionAlarms,
  renderBaselineTable,
};

export const SNAPSHOT_TABLE = "tide_metric_snapshots";
export const SNAPSHOT_TABLE_SQL = `CREATE TABLE IF NOT EXISTS tide_metric_snapshots (
  bucket TEXT PRIMARY KEY,
  taken_at BIGINT NOT NULL,
  schema TEXT NOT NULL,
  payload TEXT NOT NULL
)`;

export const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;
/** drive 每拍调快照的间隔守卫：距上次 taken_at < 55 分钟跳过。 */
export const DRIVE_SNAPSHOT_INTERVAL_MS = 55 * 60 * 1000;

const pad2 = (n) => String(n).padStart(2, "0");

/** ms → Asia/Shanghai 日桶 `YYYY-MM-DD`（不依赖本机 TZ）。 */
export function shanghaiBucketOf(ms) {
  const value = Number(ms);
  if (!Number.isFinite(value)) throw new Error(`tide-metrics: invalid timestamp ${ms}`);
  const d = new Date(value + SHANGHAI_OFFSET_MS);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

/** 日桶 `YYYY-MM-DD` → Asia/Shanghai 整日窗 [startMs, endMs)（UTC+8 的 00:00 起）。 */
export function bucketWindowMs(bucket) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(bucket ?? ""));
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utcMidnight = Date.UTC(year, month - 1, day);
  const check = new Date(utcMidnight);
  if (
    check.getUTCFullYear() !== year
    || check.getUTCMonth() !== month - 1
    || check.getUTCDate() !== day
  ) {
    return null;
  }
  const startMs = utcMidnight - SHANGHAI_OFFSET_MS;
  return { bucket: `${match[1]}-${match[2]}-${match[3]}`, startMs, endMs: startMs + DAY_MS };
}

export function defaultMetricsDbPath(env = process.env) {
  return env?.TIDE_DB || path.join(homedir(), ".facet", "tide.db");
}

// ── DB adapter（统一接口：all(sql, params) / run(sql, params) / exec(sql)）─────

function sqlLiteral(value) {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "NULL";
  if (typeof value === "boolean") return value ? "1" : "0";
  return `'${String(value).replace(/'/g, "''")}'`;
}

/** 把 `?` 占位符替换成 SQLite 字面量（字符串内引号成对转义）。 */
function interpolateSql(sql, params = []) {
  const values = Array.isArray(params) ? params : [];
  let index = 0;
  let out = "";
  let inSingle = false;
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (inSingle) {
      out += ch;
      if (ch === "'") {
        if (sql[i + 1] === "'") { out += sql[i + 1]; i += 1; }
        else inSingle = false;
      }
      continue;
    }
    if (ch === "'") { inSingle = true; out += ch; continue; }
    if (ch === "?") { out += sqlLiteral(values[index]); index += 1; continue; }
    out += ch;
  }
  return out;
}

function sqliteExec(dbFile, statement) {
  execFileSync("sqlite3", ["-cmd", ".timeout 5000", dbFile, statement], {
    encoding: "utf8",
    maxBuffer: 32 << 20,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function sqliteJson(dbFile, statement) {
  const out = execFileSync("sqlite3", ["-json", "-cmd", ".timeout 5000", dbFile, statement], {
    encoding: "utf8",
    maxBuffer: 32 << 20,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  if (!out) return [];
  return JSON.parse(out);
}

function makeSqliteDb(dbFile) {
  return {
    kind: "sqlite",
    file: dbFile,
    all(sql, params = []) { return sqliteJson(dbFile, interpolateSql(sql, params)); },
    run(sql, params = []) { return sqliteExec(dbFile, interpolateSql(sql, params)); },
    exec(sql) { return sqliteExec(dbFile, sql); },
    close() {},
  };
}

/** 接受本模块 adapter / better-sqlite3 / PgSyncDatabase，统一成同一接口。 */
function normalizeDb(db) {
  if (!db) return null;
  if (typeof db.all === "function" && typeof db.run === "function" && typeof db.exec === "function") {
    return db;
  }
  if (typeof db.prepare === "function") {
    return {
      kind: db.connectionString ? "pg" : "sqlite-native",
      all: (sql, params = []) => db.prepare(sql).all(...params) ?? [],
      run: (sql, params = []) => db.prepare(sql).run(...params),
      exec: (sql) => db.exec(sql),
      close: () => { try { db.close?.(); } catch { /* already closed */ } },
      raw: db,
    };
  }
  return null;
}

/**
 * 打开台账句柄。显式非默认 --db / 临时路径压过继承的 TIDE_PG_*（2026-12-19
 * 隔离事故）；生产默认台账 + PG env → PgSyncDatabase。
 * create=false 且 sqlite 文件不存在 → null（调用方如实说「无快照 / 台账不存在」）。
 */
export function openMetricsDb(dbFile, { create = false, env = process.env } = {}) {
  if (pgUrlForLedgerFile(dbFile, env)) {
    const pg = pgSyncDb();
    return pg ? normalizeDb(pg) : null;
  }
  try {
    if (!create && !existsSync(dbFile)) return null;
    if (create) mkdirSync(path.dirname(dbFile), { recursive: true });
    // 探活一次：sqlite3 CLI 缺失 / 文件不是合法 SQLite 都会在这里失败 → null。
    sqliteJson(dbFile, "SELECT 1 AS ok");
    return makeSqliteDb(dbFile);
  } catch {
    return null;
  }
}

function isMissingTableError(err) {
  const msg = String(err?.message ?? err);
  return /no such table/i.test(msg)
    || /does not exist/i.test(msg)
    || /undefined table/i.test(msg);
}

/** 读查询：缺表（新台账/夹具未造某张表）按空集，其它错误照抛不沉默。 */
function safeRows(db, sql, params = []) {
  const conn = normalizeDb(db);
  if (!conn) return [];
  try {
    return conn.all(sql, params) ?? [];
  } catch (err) {
    if (isMissingTableError(err)) return [];
    throw err;
  }
}

function countOf(db, sql, params = []) {
  const rows = safeRows(db, sql, params);
  const value = Number(rows[0]?.n ?? 0);
  return Number.isFinite(value) ? value : 0;
}

function parseDetail(detail) {
  if (detail && typeof detail === "object") return detail;
  if (typeof detail !== "string" || !detail) return {};
  try {
    const parsed = JSON.parse(detail);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function medianOf(values) {
  if (!values.length) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

function round2(value) {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

/** 一条 settle 事件是否标记 turn_timeout（与 role-quality 的口径一致）。 */
function settleMarksTimeout(detail) {
  if (!detail || typeof detail !== "object") return false;
  if (detail.evidenceRef?.turnOutcome === "turn_timeout") return true;
  if (detail.reason === "turn_timeout") return true;
  const rounds = Array.isArray(detail.evidenceRef?.rounds) ? detail.evidenceRef.rounds : null;
  const last = rounds && rounds.length ? rounds[rounds.length - 1] : null;
  return last?.reason === "turn_timeout";
}

export function emptyMetrics() {
  const out = {};
  for (const def of METRIC_DEFS) out[def.id] = 0;
  return out;
}

/**
 * 从台账计算窗口 [fromMs, untilMs) 的 13 项指标。
 *
 * 口径（与 METRIC_DEFS.desc 对拍）：
 *   done_cards                  task_events kind=task.transition 且 detail.to=done
 *   sessions                    session_budget opened_at ∈ 窗
 *   sessions_per_done_card      sessions / done_cards（done_cards=0 → 0）
 *   median_claim_to_settle_min  task_claims closed_at ∈ 窗 的 (closed_at-started_at)
 *                               中位分钟（无 task_claims 时退回 task.claimed→task.settled 事件）
 *   stale_reap                  session_budget closed_at ∈ 窗 且 close_reason='stale_reap'
 *   timeout_events              task.turn_timeout 事件 + task.settled 标记 turn_timeout
 *   forced_redo                 task_events kind=task.forced_redo
 *   refusals                    session_budget_refusals at ∈ 窗
 *   refusals_max_live           refusals 中 reason='max-live-sessions'
 *   queued/ready/blocked_cards  task_ledger 当前处于该状态的卡数
 *   live_sessions               session_budget closed_at IS NULL
 */
export function computeMetricsForWindow(db, { fromMs, untilMs }) {
  const conn = normalizeDb(db);
  if (!conn) throw new Error("tide-metrics: db handle unavailable");
  const metrics = emptyMetrics();
  const from = Number(fromMs);
  const until = Number(untilMs);
  if (!Number.isFinite(from) || !Number.isFinite(until)) {
    throw new Error(`tide-metrics: invalid window [${fromMs}, ${untilMs})`);
  }

  // 1) 窗口内台账事件 → done / timeout / forced_redo（按 at 范围走索引，detail 在 JS 解析）
  const events = safeRows(
    conn,
    "SELECT task_id, kind, detail, at FROM task_events WHERE at >= ? AND at < ? ORDER BY at ASC",
    [from, until],
  );
  let doneCards = 0;
  let timeoutEvents = 0;
  let forcedRedo = 0;
  const claimedAtByTask = new Map();
  const settledAtByTask = new Map();
  for (const row of events) {
    const kind = String(row.kind ?? "");
    const at = Number(row.at);
    const detail = parseDetail(row.detail);
    if (kind === "task.transition" && detail.to === "done") doneCards += 1;
    else if (kind === "task.forced_redo") forcedRedo += 1;
    if (kind === "task.turn_timeout") {
      timeoutEvents += 1;
    } else if (kind === "task.settled" && settleMarksTimeout(detail)) {
      timeoutEvents += 1;
    }
    const taskId = String(row.task_id ?? "");
    if (kind === "task.claimed" && taskId) {
      const prev = claimedAtByTask.get(taskId);
      if (prev == null || at < prev) claimedAtByTask.set(taskId, at);
    } else if (kind === "task.settled" && taskId) {
      const prev = settledAtByTask.get(taskId);
      if (prev == null || at < prev) settledAtByTask.set(taskId, at);
    }
  }
  metrics.done_cards = doneCards;
  metrics.timeout_events = timeoutEvents;
  metrics.forced_redo = forcedRedo;

  // 2) 会话与拒绝
  const sessions = countOf(
    conn,
    "SELECT COUNT(*) AS n FROM session_budget WHERE opened_at >= ? AND opened_at < ?",
    [from, until],
  );
  metrics.sessions = sessions;
  metrics.sessions_per_done_card = doneCards > 0 ? round2(sessions / doneCards) : 0;

  metrics.stale_reap = countOf(
    conn,
    "SELECT COUNT(*) AS n FROM session_budget WHERE closed_at IS NOT NULL AND closed_at >= ? AND closed_at < ? AND close_reason = 'stale_reap'",
    [from, until],
  );

  metrics.refusals = countOf(
    conn,
    "SELECT COUNT(*) AS n FROM session_budget_refusals WHERE at >= ? AND at < ?",
    [from, until],
  );
  metrics.refusals_max_live = countOf(
    conn,
    "SELECT COUNT(*) AS n FROM session_budget_refusals WHERE at >= ? AND at < ? AND reason = 'max-live-sessions'",
    [from, until],
  );

  metrics.live_sessions = countOf(
    conn,
    "SELECT COUNT(*) AS n FROM session_budget WHERE closed_at IS NULL",
  );

  // 3) 当前卡状态（info）
  const statusCount = (status) => countOf(
    conn,
    "SELECT COUNT(*) AS n FROM task_ledger WHERE status = ?",
    [status],
  );
  metrics.queued_cards = statusCount("queued");
  metrics.ready_cards = statusCount("ready");
  metrics.blocked_cards = statusCount("blocked");

  // 4) claim → settle 耗时中位（分钟）
  const claims = safeRows(
    conn,
    "SELECT started_at, closed_at FROM task_claims WHERE closed_at IS NOT NULL AND closed_at >= ? AND closed_at < ?",
    [from, until],
  );
  const durationsMin = [];
  for (const row of claims) {
    const started = Number(row.started_at);
    const closed = Number(row.closed_at);
    if (Number.isFinite(started) && Number.isFinite(closed) && closed >= started) {
      durationsMin.push((closed - started) / 60_000);
    }
  }
  if (durationsMin.length === 0) {
    // 只有事件、没有 task_claims 行的台账（测试/历史夹具）：退回 claimed→settled 事件。
    for (const [taskId, claimedAt] of claimedAtByTask) {
      const settledAt = settledAtByTask.get(taskId);
      if (settledAt != null && settledAt >= claimedAt) {
        durationsMin.push((settledAt - claimedAt) / 60_000);
      }
    }
  }
  const medianMin = medianOf(durationsMin);
  metrics.median_claim_to_settle_min = medianMin == null ? 0 : round2(medianMin);

  return metrics;
}

export function ensureMetricSnapshotsTable(db) {
  const conn = normalizeDb(db);
  if (!conn) throw new Error("tide-metrics: db handle unavailable");
  conn.exec(SNAPSHOT_TABLE_SQL);
}

/** upsert 一个日桶快照（bucket PRIMARY KEY，同日重复写只留一行）。 */
export function writeSnapshot(db, { bucket, takenAt, metrics }) {
  const conn = normalizeDb(db);
  if (!conn) throw new Error("tide-metrics: db handle unavailable");
  ensureMetricSnapshotsTable(conn);
  const schema = METRICS_SCHEMA;
  const payload = JSON.stringify({ schema, bucket, takenAt, metrics });
  conn.run(
    `INSERT INTO tide_metric_snapshots (bucket, taken_at, schema, payload)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(bucket) DO UPDATE SET
       taken_at = excluded.taken_at,
       schema = excluded.schema,
       payload = excluded.payload`,
    [bucket, Number(takenAt), schema, payload],
  );
  return { bucket, takenAt: Number(takenAt), schema, metrics, payload };
}

/** 算当前日桶自 00:00 到 now 的指标并 upsert。 */
export function snapshotNow(db, { now = Date.now() } = {}) {
  const nowMs = Number(now);
  const bucket = shanghaiBucketOf(nowMs);
  const window = bucketWindowMs(bucket);
  // until = nowMs + 1：恰好落在 now 的事件也算「到 now」窗口内。
  const metrics = computeMetricsForWindow(db, { fromMs: window.startMs, untilMs: nowMs + 1 });
  return writeSnapshot(db, { bucket, takenAt: nowMs, metrics });
}

/** 回填过去 N 个整日桶（不含今日），按事件时间戳 [00:00, 次日 00:00) 算。 */
export function backfillDays(db, { days = 7, now = Date.now() } = {}) {
  const n = Math.trunc(Number(days));
  if (!Number.isFinite(n) || n < 0) throw new Error(`tide-metrics: invalid --days ${days}`);
  const nowMs = Number(now);
  const todayBucket = shanghaiBucketOf(nowMs);
  const todayWindow = bucketWindowMs(todayBucket);
  const written = [];
  for (let i = n; i >= 1; i -= 1) {
    const bucket = shanghaiBucketOf(todayWindow.startMs - i * DAY_MS);
    const window = bucketWindowMs(bucket);
    const metrics = computeMetricsForWindow(db, { fromMs: window.startMs, untilMs: window.endMs });
    written.push(writeSnapshot(db, { bucket, takenAt: window.endMs, metrics }));
  }
  return written;
}

function parseSnapshotRow(row) {
  let payload = row?.payload;
  if (typeof payload === "string") {
    try {
      payload = JSON.parse(payload);
    } catch {
      payload = null;
    }
  }
  const metrics = payload && typeof payload === "object" && payload.metrics && typeof payload.metrics === "object"
    ? payload.metrics
    : (payload && typeof payload === "object" ? payload : {});
  return {
    bucket: String(row?.bucket ?? ""),
    takenAt: Number(row?.taken_at ?? payload?.takenAt ?? 0),
    schema: row?.schema ?? payload?.schema ?? METRICS_SCHEMA,
    metrics,
  };
}

/** 快照列表，按 bucket 升序；days 给了就只取近 days 天（含今日）。 */
export function readSnapshots(db, { days = null, now = Date.now() } = {}) {
  const rows = safeRows(
    db,
    "SELECT bucket, taken_at, schema, payload FROM tide_metric_snapshots ORDER BY bucket ASC",
  );
  const list = rows.map(parseSnapshotRow).filter((item) => item.bucket);
  if (days != null && Number.isFinite(Number(days)) && Number(days) > 0) {
    const minBucket = shanghaiBucketOf(Number(now) - Number(days) * DAY_MS);
    return list.filter((item) => item.bucket >= minBucket);
  }
  return list;
}

/** 最新一条快照（无快照或表不存在 → null）。 */
export function readLatestSnapshot(db) {
  const rows = safeRows(
    db,
    "SELECT bucket, taken_at, schema, payload FROM tide_metric_snapshots ORDER BY bucket DESC LIMIT 1",
  );
  if (!rows.length) return null;
  const item = parseSnapshotRow(rows[0]);
  return item.bucket ? item : null;
}

/**
 * 最新快照 vs 前 days 天中位基线（excludeBucket=最新桶）。
 * 无任何快照 → { ok:false, code:"NO_SNAPSHOT", message }（绝不输出全 0 正常表）。
 */
export function showReport(db, { days = 7, minSamples = 3, regressionPct = 30 } = {}) {
  const snapshots = readSnapshots(db);
  if (!snapshots.length) {
    return {
      ok: false,
      code: "NO_SNAPSHOT",
      message: "无快照：tide_metric_snapshots 还没有任何快照——先跑 tide metrics snapshot 或 tide metrics backfill",
    };
  }
  const latest = snapshots[snapshots.length - 1];
  const baseline = baselineOf(snapshots, {
    excludeBucket: latest.bucket,
    days,
    minSamples,
  });
  const rows = compareWithBaseline(latest.metrics, baseline, { regressionPct });
  return {
    ok: true,
    bucket: latest.bucket,
    takenAt: latest.takenAt,
    schema: latest.schema,
    metrics: latest.metrics,
    baseline,
    rows,
    alarms: regressionAlarms(rows),
  };
}

/** 距上次快照 ≥ minIntervalMs 才 due（drive 每拍守卫用；无快照恒 due）。 */
export function snapshotDue(db, { now = Date.now(), minIntervalMs = DRIVE_SNAPSHOT_INTERVAL_MS } = {}) {
  const latest = readLatestSnapshot(db);
  if (!latest) return { due: true, latest: null, elapsedMs: null };
  const elapsedMs = Number(now) - Number(latest.takenAt);
  return { due: !(elapsedMs < Number(minIntervalMs)), latest, elapsedMs };
}

/**
 * drive/digest 可直接复用的组合：守卫 → 到点则 snapshotNow → showReport。
 * 未到点返回 { wrote:false, skipped:true }；到点返回 { wrote:true, report }。
 */
export function maybeSnapshot(db, {
  now = Date.now(),
  minIntervalMs = DRIVE_SNAPSHOT_INTERVAL_MS,
  days = 7,
  minSamples = 3,
  regressionPct = 30,
} = {}) {
  const guard = snapshotDue(db, { now, minIntervalMs });
  if (!guard.due) {
    return { wrote: false, skipped: true, reason: "interval", latest: guard.latest, elapsedMs: guard.elapsedMs };
  }
  const snapshot = snapshotNow(db, { now });
  const report = showReport(db, { days, minSamples, regressionPct });
  return {
    wrote: true,
    skipped: false,
    bucket: snapshot.bucket,
    takenAt: snapshot.takenAt,
    metrics: snapshot.metrics,
    report,
  };
}

function formatNumber(value) {
  if (value == null || !Number.isFinite(Number(value))) return "—";
  const num = Number(value);
  return Number.isInteger(num) ? String(num) : String(round2(num));
}

/** drive 具名告警行：[eval] ⚠ <metric_id> current=<x> baseline=<y> Δ=<z%> */
export function regressionAlarmLine(row) {
  const delta = row?.deltaPct == null || !Number.isFinite(Number(row.deltaPct))
    ? "—"
    : `${Number(row.deltaPct) >= 0 ? "+" : ""}${Number(row.deltaPct).toFixed(1)}%`;
  return `[eval] ⚠ ${row?.id ?? "?"} current=${formatNumber(row?.current)} baseline=${formatNumber(row?.baseline)} Δ=${delta}`;
}

// ── CLI ──────────────────────────────────────────────────────────────────────

function parseCliArgs(argv) {
  const args = Array.isArray(argv) ? [...argv] : [];
  const out = { sub: null, json: false, db: null, days: null };
  const positionals = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--json") { out.json = true; continue; }
    if (arg === "--db") {
      const value = args[i + 1];
      if (value && !String(value).startsWith("--")) { out.db = value; i += 1; }
      continue;
    }
    if (typeof arg === "string" && arg.startsWith("--db=")) { out.db = arg.slice("--db=".length); continue; }
    if (arg === "--days") {
      const value = args[i + 1];
      if (value && !String(value).startsWith("--")) { out.days = value; i += 1; }
      continue;
    }
    if (typeof arg === "string" && arg.startsWith("--days=")) { out.days = arg.slice("--days=".length); continue; }
    if (typeof arg === "string" && arg.startsWith("--")) continue;
    positionals.push(arg);
  }
  out.sub = positionals[0] ?? null;
  return out;
}

function parseDaysFlag(raw, fallback) {
  if (raw == null) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : null;
}

/**
 * `tide metrics <snapshot|backfill|show|history>` 入口；IO 可注入（dbPath/
 * env/now/out/err），测试走真实子进程 + 临时 SQLite 夹具。
 */
export function metricsMain(argv = [], {
  dbPath = null,
  env = process.env,
  now = Date.now(),
  out = (line) => console.log(line),
  err = (line) => console.error(line),
} = {}) {
  const parsed = parseCliArgs(argv);
  const sub = parsed.sub;
  const asJson = parsed.json;
  const dbFile = path.resolve(parsed.db ?? dbPath ?? defaultMetricsDbPath(env));

  if (!sub) {
    err("用法: tide metrics <snapshot|backfill|show|history> [--days N] [--json] [--db path]");
    return 2;
  }

  if (sub === "snapshot") {
    const db = openMetricsDb(dbFile, { create: true, env });
    if (!db) {
      err(`tide metrics snapshot: 台账不可打开 ${dbFile}`);
      return 1;
    }
    let snapshot;
    try {
      snapshot = snapshotNow(db, { now });
    } catch (e) {
      err(`tide metrics snapshot: 失败：${e?.message ?? e}`);
      return 1;
    }
    if (asJson) {
      out(JSON.stringify({
        ok: true,
        db: dbFile,
        bucket: snapshot.bucket,
        takenAt: snapshot.takenAt,
        schema: snapshot.schema,
        metrics: snapshot.metrics,
      }));
    } else {
      out(`tide metrics snapshot: bucket=${snapshot.bucket} taken_at=${snapshot.takenAt} (${METRIC_DEFS.length} 指标已写入)`);
    }
    return 0;
  }

  if (sub === "backfill") {
    const days = parseDaysFlag(parsed.days, 7);
    if (days == null || days < 1) {
      err("tide metrics backfill: 需要正整数 --days N（如 tide metrics backfill --days 3）");
      return 2;
    }
    const db = openMetricsDb(dbFile, { create: true, env });
    if (!db) {
      err(`tide metrics backfill: 台账不可打开 ${dbFile}`);
      return 1;
    }
    let written;
    try {
      written = backfillDays(db, { days, now });
    } catch (e) {
      err(`tide metrics backfill: 失败：${e?.message ?? e}`);
      return 1;
    }
    if (asJson) {
      out(JSON.stringify({
        ok: true,
        db: dbFile,
        days,
        count: written.length,
        snapshots: written.map((item) => ({
          bucket: item.bucket,
          takenAt: item.takenAt,
          schema: item.schema,
          metrics: item.metrics,
        })),
      }));
    } else {
      out(`tide metrics backfill: 写入 ${written.length} 个日桶`);
      for (const item of written) out(`  ${item.bucket}  taken_at=${item.takenAt}`);
    }
    return 0;
  }

  if (sub === "show") {
    const db = openMetricsDb(dbFile, { create: false, env });
    const report = db
      ? showReport(db)
      : {
        ok: false,
        code: "NO_SNAPSHOT",
        message: `无快照：台账 ${dbFile} 不存在或没有 tide_metric_snapshots 表——先跑 tide metrics snapshot 或 backfill`,
      };
    if (!report.ok) {
      if (asJson) out(JSON.stringify({ ...report, db: dbFile }));
      else out(report.message);
      return 1;
    }
    if (asJson) {
      out(JSON.stringify({
        ok: true,
        db: dbFile,
        bucket: report.bucket,
        takenAt: report.takenAt,
        schema: report.schema,
        metrics: report.metrics,
        baseline: report.baseline,
        rows: report.rows,
        alarms: report.alarms,
      }));
    } else {
      out(`tide metrics show: bucket=${report.bucket} schema=${report.schema}（基线=前 7 天中位, minSamples=3）`);
      out(renderBaselineTable(report.rows));
    }
    return 0;
  }

  if (sub === "history") {
    const days = parseDaysFlag(parsed.days, null);
    const db = openMetricsDb(dbFile, { create: false, env });
    const snapshots = db ? readSnapshots(db, { days, now }) : [];
    if (asJson) {
      // spec：history --json 是单个可 JSON.parse 的**数组**，按 bucket 升序。
      out(JSON.stringify(snapshots.map((item) => ({
        bucket: item.bucket,
        takenAt: item.takenAt,
        schema: item.schema,
        metrics: item.metrics,
      }))));
    } else if (!snapshots.length) {
      out("无快照");
    } else {
      for (const item of snapshots) {
        const m = item.metrics ?? {};
        out(`${item.bucket}  taken_at=${item.takenAt}  done_cards=${m.done_cards ?? 0}  sessions=${m.sessions ?? 0}`);
      }
    }
    return 0;
  }

  err(`tide metrics: 未知子命令「${sub}」——支持 snapshot | backfill | show | history`);
  return 2;
}

const invokedDirectly = process.argv[1]
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  const code = metricsMain(process.argv.slice(2));
  if (code) process.exitCode = code;
}