#!/usr/bin/env node
// tide-retro —— 会话收尾观测 + 业务迭代指标（持续采集，按日桶落库）。
//
// 用户 2026-12-22：「希望能有一个机制，观测会话的最后总结，并且定时查看对应的
// 业务完成指标率、返工率等，有助于业务持续迭代的数据，需要持续搜集，并且让系统
// 持续迭代」。
//
// 三张只增不改的新表（CREATE TABLE IF NOT EXISTS，绝不动已有表）：
//   tide_session_closings(task_id, settled_at, change_id, wave_id, kind, reason,
//                          tags, digest, summary)  PK(task_id, settled_at)
//   tide_retro_snapshots(bucket PK, taken_at, schema, payload)
//
// USAGE
//   node scripts/tide-retro.mjs run        [--db <file>] [--json] [--out <file>]
//   node scripts/tide-retro.mjs collect    [--db <file>] [--since-days N]
//   node scripts/tide-retro.mjs snapshot   [--db <file>] [--json]
//   node scripts/tide-retro.mjs report     [--db <file>] [--days N] [--json]
//
// 默认台账：tide-metrics 同一口径（TIDE_PG_* 在场走 PG；否则 ~/.facet/tide.db）。
// 退出：0 成功；1 台账读不了；2 用法错误。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pgUrl } from "../lib/tide-pg-url.js";
import {
  defaultMetricsDbPath,
  openMetricsDb,
  shanghaiBucketOf,
  bucketWindowMs,
} from "./tide-metrics.mjs";
import {
  RETRO_SCHEMA,
  aggregateBusiness,
  classifyClosing,
  compareWithPrevious,
  renderRetroReport,
  truncateSummary,
} from "../lib/tide-retro.js";

export const CLOSINGS_TABLE = "tide_session_closings";
export const CLOSINGS_TABLE_SQL = `CREATE TABLE IF NOT EXISTS tide_session_closings (
  task_id TEXT NOT NULL,
  settled_at BIGINT NOT NULL,
  change_id TEXT,
  wave_id TEXT,
  kind TEXT,
  reason TEXT,
  tags TEXT,
  digest TEXT,
  summary TEXT,
  PRIMARY KEY (task_id, settled_at)
)`;
export const RETRO_SNAPSHOT_TABLE = "tide_retro_snapshots";
export const RETRO_SNAPSHOT_TABLE_SQL = `CREATE TABLE IF NOT EXISTS tide_retro_snapshots (
  bucket TEXT PRIMARY KEY,
  taken_at BIGINT NOT NULL,
  schema TEXT NOT NULL,
  payload TEXT NOT NULL
)`;

export { openMetricsDb };

const DAY_MS = 24 * 60 * 60 * 1000;

function rowsOf(db, sql, params = []) {
  try { return db.all(sql, params) ?? []; } catch { return []; }
}
function parseJson(value, fallback) {
  if (value && typeof value === "object") return value;
  if (typeof value !== "string" || !value) return fallback;
  try { return JSON.parse(value); } catch { return fallback; }
}
export function ensureTables(db) {
  db.exec(CLOSINGS_TABLE_SQL);
  db.exec(RETRO_SNAPSHOT_TABLE_SQL);
}

/** ① 采集：把 task.settled 的最后总结（evidenceRef.text）抽取 + 打标落入 tide_session_closings。 */
export function collectClosings(db, { now = Date.now(), sinceDays = 7 } = {}) {
  ensureTables(db);
  const lastRow = rowsOf(db, `SELECT MAX(settled_at) AS m FROM ${CLOSINGS_TABLE}`)[0];
  const lastAt = Number(lastRow?.m ?? NaN);
  const fromMs = Number.isFinite(lastAt) && lastAt > 0 ? lastAt + 1 : Number(now) - sinceDays * DAY_MS;
  const events = rowsOf(db, "SELECT task_id, at, detail FROM task_events WHERE kind = 'task.settled' AND at >= ? ORDER BY at ASC", [fromMs]);
  const metaByTask = new Map();
  for (const row of rowsOf(db, "SELECT task_id, change_id, wave_id, kind, attempt FROM task_ledger")) {
    metaByTask.set(String(row.task_id), row);
  }
  let collected = 0;
  let skipped = 0;
  const pending = [];
  for (const ev of events) {
    const taskId = String(ev.task_id ?? "");
    const settledAt = Number(ev.at);
    if (!taskId || !Number.isFinite(settledAt)) { skipped += 1; continue; }
    const detail = parseJson(ev.detail, {});
    const inner = detail.detail && typeof detail.detail === "object" ? detail.detail : detail;
    const reason = String(inner.reason ?? detail.reason ?? inner.status ?? detail.status ?? "");
    const text = String(detail.evidenceRef?.text ?? inner.evidenceRef?.text ?? inner.text ?? detail.text ?? "");
    if (!text && !reason) { skipped += 1; continue; }
    const { tags, digest } = classifyClosing({ reason, text });
    const meta = metaByTask.get(taskId) || {};
    pending.push([taskId, settledAt, meta.change_id ?? null, meta.wave_id ?? null, meta.kind ?? null, reason,
      JSON.stringify(tags), digest, truncateSummary(text)]);
    collected += 1;
  }
  // 批量多行 INSERT：PgSyncDatabase 每 statement 一次往返，逐行 819 次要 1-3 分钟。
  for (let i = 0; i < pending.length; i += 100) {
    const chunk = pending.slice(i, i + 100);
    const placeholders = chunk.map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?)").join(", ");
    db.run(
      `INSERT INTO ${CLOSINGS_TABLE} (task_id, settled_at, change_id, wave_id, kind, reason, tags, digest, summary) VALUES ${placeholders} ON CONFLICT(task_id, settled_at) DO NOTHING`,
      chunk.flat(),
    );
  }
  return { scanned: events.length, collected, skipped, fromMs };
}

/** ② 快照：日桶业务指标（完成率 / 一次通过率 / 返工率 / gate_pass_code / 审核通过率 / top 阻塞 / 收尾标签）。 */
export function snapshotRetro(db, { now = Date.now() } = {}) {
  ensureTables(db);
  const bucket = shanghaiBucketOf(now);
  const window = bucketWindowMs(bucket);
  const from = window.startMs;
  const until = Number(now) + 1;

  const settledEvents = rowsOf(db, "SELECT task_id, at, detail FROM task_events WHERE kind = 'task.settled' AND at >= ? AND at < ?", [from, until]);
  const ledger = rowsOf(db, "SELECT task_id, attempt, status FROM task_ledger");
  const attemptByTask = new Map(ledger.map((r) => [String(r.task_id), Number(r.attempt ?? 1)]));
  const reworkedInWindow = new Set(
    rowsOf(db, "SELECT DISTINCT task_id FROM task_events WHERE at >= ? AND at < ? AND kind IN ('task.forced_redo','task.rework','task.requeued','task.rework_requested')", [from, until])
      .map((r) => String(r.task_id)),
  );
  const settled = [];
  for (const ev of settledEvents) {
    const detail = parseJson(ev.detail, {});
    const inner = detail.detail && typeof detail.detail === "object" ? detail.detail : detail;
    const reason = String(inner.reason ?? detail.reason ?? inner.status ?? detail.status ?? "");
    const taskId = String(ev.task_id ?? "");
    const attempts = attemptByTask.get(taskId) ?? 1;
    settled.push({ taskId, ok: reason === "ok", attempts, reworked: reworkedInWindow.has(taskId) || attempts > 1 });
  }
  const reviews = rowsOf(db, "SELECT verdict, reasons FROM wave_reviews WHERE at >= ? AND at < ?", [from, until])
    .map((r) => ({ verdict: String(r.verdict ?? ""), reasons: parseJson(r.reasons, []) }));
  // 代码级 gate：从 task.gate_settled 取（口径与 lib/tide-eval-v2.js 的 gate_pass_code 一致：
  // verdict≠pass 且 checks 里 ci 为 unknown/fail → infra_red，不计入分母）。SQL 保持方言无关，
  // checks 的解析在 JS 里做，SQLite/PG 同一套代码。
  const gates = rowsOf(db, "SELECT task_id, at, detail FROM task_events WHERE kind = 'task.gate_settled' AND at >= ? AND at < ?", [from, until])
    .map((ev) => {
      const detail = parseJson(ev.detail, {});
      const checks = Array.isArray(detail.checks) ? detail.checks : [];
      const ci = checks.find((c) => String(c?.id ?? "") === "ci");
      const ciStatus = String(ci?.status ?? "");
      return { verdict: String(detail.verdict ?? ""), ciBad: ciStatus === "unknown" || ciStatus === "fail" };
    });
  const closings = rowsOf(db, `SELECT task_id, settled_at, change_id, kind, reason, tags, digest FROM ${CLOSINGS_TABLE} WHERE settled_at >= ? AND settled_at < ?`, [from, until])
    .map((r) => ({ ...r, tags: parseJson(r.tags, []) }));
  const timeoutRow = rowsOf(db, "SELECT COUNT(*) AS n FROM task_events WHERE kind = 'task.turn_timeout' AND at >= ? AND at < ?", [from, until])[0];
  const metrics = aggregateBusiness({ settled, reviews, closings, timeoutEvents: Number(timeoutRow?.n ?? 0), gates });
  const payload = JSON.stringify({ schema: RETRO_SCHEMA, bucket, takenAt: Number(now), metrics });
  db.run(
    `INSERT INTO ${RETRO_SNAPSHOT_TABLE} (bucket, taken_at, schema, payload) VALUES (?, ?, ?, ?)
     ON CONFLICT(bucket) DO UPDATE SET taken_at = excluded.taken_at, schema = excluded.schema, payload = excluded.payload`,
    [bucket, Number(now), RETRO_SCHEMA, payload],
  );
  return { bucket, takenAt: Number(now), schema: RETRO_SCHEMA, metrics };
}

export function readRetroSnapshots(db, { days = null, now = Date.now() } = {}) {
  const rows = rowsOf(db, `SELECT bucket, taken_at, payload FROM ${RETRO_SNAPSHOT_TABLE} ORDER BY bucket ASC`);
  const parsed = rows.map((row) => parseJson(row.payload, { bucket: row.bucket, takenAt: Number(row.taken_at), metrics: {} }));
  if (!days) return parsed;
  const cutoff = shanghaiBucketOf(Number(now) - Number(days) * DAY_MS);
  return parsed.filter((p) => String(p.bucket) >= cutoff);
}

export function reportRetro(db, { days = 7, limit = 12, now = Date.now() } = {}) {
  const snapshots = readRetroSnapshots(db, { now });
  const latest = snapshots[snapshots.length - 1] ?? null;
  const previous = snapshots.length >= 2 ? snapshots[snapshots.length - 2] : null;
  // 日桶序列供看板明细表消费（observability.html 的 r.buckets）；不带 buckets 时表格永远为空。
  const buckets = readRetroSnapshots(db, { days, now }).map((s) => ({ bucket: s.bucket, takenAt: s.takenAt, metrics: s.metrics }));
  const closings = rowsOf(
    db,
    `SELECT task_id, settled_at, change_id, kind, reason, tags, digest FROM ${CLOSINGS_TABLE} WHERE settled_at >= ? ORDER BY settled_at DESC LIMIT ?`,
    [Number(now) - Number(days) * DAY_MS, Number(limit)],
  ).map((r) => ({ ...r, tags: parseJson(r.tags, []) }));
  const metrics = latest?.metrics ?? {};
  const bucket = latest?.bucket ?? shanghaiBucketOf(now);
  const markdown = renderRetroReport({
    bucket,
    takenAt: latest?.takenAt ?? now,
    metrics,
    previous: previous?.metrics ?? null,
    closings,
    days,
  });
  return {
    bucket,
    takenAt: latest?.takenAt ?? now,
    metrics,
    previous: previous?.metrics ?? null,
    compare: compareWithPrevious(metrics, previous?.metrics ?? null),
    closings,
    buckets,
    markdown,
  };
}

function parseArgs(argv = []) {
  const flags = new Set();
  const values = {};
  let command = "";
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      if (["json"].includes(key)) flags.add(key);
      else { values[key] = argv[i + 1]; i += 1; }
    } else if (!command) command = arg;
  }
  return { command: command || "run", flags, values };
}

export function retroMain(argv = [], { env = process.env, now = Date.now(), stdout = console.log } = {}) {
  const { command, flags, values } = parseArgs(argv);
  if (!["run", "collect", "snapshot", "report"].includes(command)) {
    console.error("usage: tide-retro.mjs run|collect|snapshot|report [--db <file>] [--days N] [--json] [--out <file>]");
    return 2;
  }
  const dbFile = values.db || defaultMetricsDbPath(env);
  let db = null;
  try { db = openMetricsDb(dbFile, { create: true, env }); } catch { db = null; }
  if (!db) { console.error(`tide-retro: 台账读不了 ${dbFile}`); return 1; }
  try {
    const snapshotTakesNow = command === "snapshot" || command === "run";
    let collect = null;
    if (command === "collect" || command === "run") collect = collectClosings(db, { now, sinceDays: Number(values["since-days"] ?? 7) });
    let snapshot = null;
    if (snapshotTakesNow) snapshot = snapshotRetro(db, { now });
    if (command === "collect" && !flags.has("json")) stdout(`collected=${collect.collected} scanned=${collect.scanned} skipped=${collect.skipped}`);
    if (command === "snapshot" && !flags.has("json")) stdout(`snapshot ${snapshot.bucket}: ${JSON.stringify(snapshot.metrics)}`);
    if (command === "report" || command === "run") {
      const report = reportRetro(db, { days: Number(values.days ?? 7), now });
      if (flags.has("json")) stdout(JSON.stringify({ collect, snapshot, report }, null, 2));
      else stdout(report.markdown);
      if (values.out) {
        fs.writeFileSync(path.resolve(values.out), report.markdown);
      }
    } else if (flags.has("json")) {
      stdout(JSON.stringify({ collect, snapshot }, null, 2));
    }
    // PG 台账 + 未显式 --db：把 PG 的日桶与收尾镜像进本机默认 sqlite（~/.facet/tide.db）——
    // 不带 TIDE_PG_* 的 tide retro report 读 sqlite 也能看到同一份业务指标。
    if (!values.db && pgUrl(env) && (command === "run" || command === "collect" || command === "snapshot")) {
      try {
        const localDb = openMetricsDb(defaultMetricsDbPath({}), { create: true, env: {} });
        if (localDb) {
          ensureTables(localDb);
          const localMaxRow = localDb.all("SELECT MAX(settled_at) AS m FROM tide_session_closings")[0];
          const localMax = Number(localMaxRow?.m ?? 0) || 0;
          const fresh = db.all(
            "SELECT task_id, settled_at, change_id, wave_id, kind, reason, tags, digest, summary FROM tide_session_closings WHERE settled_at > ? ORDER BY settled_at ASC",
            [localMax],
          ) ?? [];
          for (let i = 0; i < fresh.length; i += 100) {
            const chunk = fresh.slice(i, i + 100);
            const ph = chunk.map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?)").join(", ");
            localDb.run(
              "INSERT INTO tide_session_closings (task_id, settled_at, change_id, wave_id, kind, reason, tags, digest, summary) VALUES " + ph + " ON CONFLICT(task_id, settled_at) DO NOTHING",
              chunk.flatMap((r) => [r.task_id, r.settled_at, r.change_id, r.wave_id, r.kind, r.reason, r.tags, r.digest, r.summary]),
            );
          }
          const buckets = db.all("SELECT bucket, taken_at, schema, payload FROM tide_retro_snapshots WHERE bucket >= ?", [shanghaiBucketOf(Number(now) - 7 * DAY_MS)]) ?? [];
          for (const row of buckets) {
            localDb.run(
              "INSERT INTO tide_retro_snapshots (bucket, taken_at, schema, payload) VALUES (?, ?, ?, ?) ON CONFLICT(bucket) DO UPDATE SET taken_at = excluded.taken_at, schema = excluded.schema, payload = excluded.payload",
              [row.bucket, row.taken_at, row.schema, row.payload],
            );
          }
        }
      } catch (err) {
        console.error(`tide-retro: sqlite mirror skipped: ${err?.message ?? err}`);
      }
    }
    return 0;
  } catch (err) {
    console.error(`tide-retro: ${err?.message ?? err}`);
    return 1;
  }
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) process.exitCode = retroMain(process.argv.slice(2));