#!/usr/bin/env node
// ── test-tide-metrics: tide-eval-baseline 1.2 验收（CLI + 快照表）──────────────
//
// ACCEPTANCE: node --test scripts/test-tide-metrics.mjs (rc=0)
//
// 覆盖 openspec/changes/tide-eval-baseline 的 tide-eval-baseline 1.2 判据：
//   (A1) CREATE TABLE IF NOT EXISTS tide_metric_snapshots(bucket PK, taken_at,
//        schema, payload)，不改任何已有表（跑前跑后 ledger 表行数不变）；
//   (A2) `tide metrics snapshot --json` 写今日桶 1 行，payload.metrics 逐项等于
//        夹具期望；同日再跑仍 1 行（幂等——纯 INSERT 实现会在这里红）；
//   (A3) `backfill --days 3 --json` 写 3 个过去日桶（Asia/Shanghai 整日窗），
//        再跑不增行；`history --days 14 --json` 返回按 bucket 升序的数组；
//   (A4) `show` 无历史样本逐指标 insufficient-samples 且 exit 0；≥3 天历史给
//        基线中位与 verdict；仅 2 天历史仍 insufficient（minSamples 负例）；
//        无任何快照明确报「无快照」且非零退出（不是全 0 正常表）；
//   (A5) tide.mjs 的 TIDE_COMMANDS 注册 metrics，`node scripts/tide.mjs metrics
//        … --db <tmp>` 真路由。
//
// 隔离：临时 SQLite 夹具（mkdtempSync + cleanLedgerEnv 清 TIDE_PG_* / TIDE_DB），
// 绝不写真实 ~/.facet/tide.db 或 PG。夹具与 CLI 都走 sqlite3 CLI（与 findings
// 直连面同口径，不依赖 better-sqlite3 原生模块）。
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { cleanLedgerEnv } from "../lib/test-ledger-env.js";
import { TIDE_COMMANDS } from "./tide.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TIDE = path.join(REPO, "scripts", "tide.mjs");
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.now();

/** Independent Asia/Shanghai bucket math (do NOT import the module under test). */
const bucketOf = (ms) => new Date(ms + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10);
function shanghaiDayStart(ms) {
  const [y, m, d] = bucketOf(ms).split("-").map(Number);
  return Date.UTC(y, m - 1, d) - SHANGHAI_OFFSET_MS;
}
const TODAY_BUCKET = bucketOf(NOW);
const TODAY_START = shanghaiDayStart(NOW);

const LAYOUT_TABLES = [
  "task_ledger",
  "task_claims",
  "task_events",
  "session_budget",
  "session_budget_refusals",
  "wave_events",
];

const DDL = `
CREATE TABLE task_ledger (
  task_id TEXT PRIMARY KEY,
  wave_id TEXT NOT NULL DEFAULT 'fixture-wave',
  cluster_id TEXT, change_id TEXT, repo TEXT NOT NULL DEFAULT '.',
  base_sha TEXT NOT NULL DEFAULT '', branch TEXT NOT NULL DEFAULT 'main',
  file_whitelist TEXT NOT NULL DEFAULT '[]', acceptance TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'queued', kind TEXT NOT NULL DEFAULT 'implement',
  needs TEXT NOT NULL DEFAULT '[]', priority INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE task_claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL, attempt INTEGER NOT NULL DEFAULT 1,
  agent TEXT NOT NULL DEFAULT 'fixture', role TEXT NOT NULL DEFAULT 'worker',
  status TEXT NOT NULL DEFAULT 'closed',
  started_at INTEGER NOT NULL, closed_at INTEGER, close_reason TEXT
);
CREATE TABLE task_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL, attempt INTEGER,
  kind TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '{}', at INTEGER NOT NULL
);
CREATE TABLE session_budget (
  session_id TEXT PRIMARY KEY, task_id TEXT, parent_id TEXT, agent TEXT, pack TEXT,
  opened_at INTEGER NOT NULL, closed_at INTEGER, close_reason TEXT
);
CREATE TABLE session_budget_refusals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wave_id TEXT, session_id TEXT, task_id TEXT, parent_id TEXT, pack TEXT,
  reason TEXT NOT NULL, live INTEGER NOT NULL DEFAULT 0,
  opened_in_window INTEGER NOT NULL DEFAULT 0, children INTEGER NOT NULL DEFAULT 0,
  at INTEGER NOT NULL
);
CREATE TABLE wave_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wave_id TEXT NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '{}', at INTEGER NOT NULL
);
`;

function sqliteExec(dbFile, statement) {
  return execFileSync("sqlite3", ["-cmd", ".timeout 5000", dbFile, statement], {
    encoding: "utf8",
    maxBuffer: 32 << 20,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function sqliteRows(dbFile, statement) {
  const out = execFileSync("sqlite3", ["-json", "-cmd", ".timeout 5000", dbFile, statement], {
    encoding: "utf8",
    maxBuffer: 32 << 20,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  return out ? JSON.parse(out) : [];
}

const lit = (value) => {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "NULL";
  return `'${String(value).replace(/'/g, "''")}'`;
};

function makeFixture(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tide-metrics-test-"));
  t.after(() => {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  });
  const dbFile = path.join(dir, "tide.db");
  sqliteExec(dbFile, DDL);
  return { dir, dbFile };
}

function childEnv(extra = {}) {
  const env = cleanLedgerEnv(process.env);
  delete env.TIDE_DB;
  delete env.TIDE_LEDGER_BACKEND;
  for (const key of Object.keys(env)) {
    if (/^NODE_TEST_/.test(key)) delete env[key];
  }
  return { ...env, ...extra };
}

function runTide(args, dbFile, extraEnv = {}) {
  return spawnSync(process.execPath, [TIDE, ...args, "--db", dbFile], {
    cwd: REPO,
    encoding: "utf8",
    timeout: 60_000,
    maxBuffer: 16 << 20,
    env: childEnv(extraEnv),
  });
}

function runMetrics(subArgs, dbFile, extraEnv = {}) {
  return runTide(["metrics", ...subArgs], dbFile, extraEnv);
}

function insertEvent(dbFile, taskId, kind, detail, at) {
  sqliteExec(
    dbFile,
    `INSERT INTO task_events (task_id, kind, detail, at) VALUES (${lit(taskId)}, ${lit(kind)}, ${lit(JSON.stringify(detail ?? {}))}, ${lit(at)});`,
  );
}

function insertDone(dbFile, taskId, at) {
  insertEvent(dbFile, taskId, "task.transition", { from: "running", to: "done" }, at);
}

function insertSessions(dbFile, rows) {
  for (const row of rows) {
    sqliteExec(
      dbFile,
      `INSERT INTO session_budget (session_id, task_id, opened_at, closed_at, close_reason) VALUES (${lit(row.sessionId)}, ${lit(row.taskId ?? null)}, ${lit(row.openedAt)}, ${lit(row.closedAt ?? null)}, ${lit(row.closeReason ?? null)});`,
    );
  }
}

function insertRefusal(dbFile, reason, at) {
  sqliteExec(
    dbFile,
    `INSERT INTO session_budget_refusals (reason, live, opened_in_window, children, at) VALUES (${lit(reason)}, 0, 0, 0, ${lit(at)});`,
  );
}

function insertClaim(dbFile, taskId, startedAt, closedAt, closeReason = "ok") {
  sqliteExec(
    dbFile,
    `INSERT INTO task_claims (task_id, started_at, closed_at, close_reason) VALUES (${lit(taskId)}, ${lit(startedAt)}, ${lit(closedAt)}, ${lit(closeReason)});`,
  );
}

function insertTask(dbFile, taskId, status) {
  sqliteExec(
    dbFile,
    `INSERT INTO task_ledger (task_id, status) VALUES (${lit(taskId)}, ${lit(status)});`,
  );
}

function tableNames(dbFile) {
  return sqliteRows(dbFile, "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").map((r) => r.name);
}

function snapshotRows(dbFile) {
  return sqliteRows(dbFile, "SELECT bucket, taken_at, schema, payload FROM tide_metric_snapshots ORDER BY bucket ASC");
}

function snapshotRowCount(dbFile) {
  try {
    return Number(sqliteRows(dbFile, "SELECT COUNT(*) AS n FROM tide_metric_snapshots")[0]?.n ?? 0);
  } catch {
    return 0;
  }
}

function parsePayload(row) {
  return JSON.parse(row.payload);
}

/** Seed the "today" fixture described in tasks.yaml 1.2 A2. */
function seedTodayFixture(dbFile, { now = NOW } = {}) {
  const dayStart = shanghaiDayStart(now);
  const span = Math.max(0, now - dayStart);
  const at = (fraction) => dayStart + Math.floor(span * fraction);

  // done 卡 2 张（窗口内）+ 1 张窗口外（昨日）
  insertDone(dbFile, "d1", at(0.1));
  insertDone(dbFile, "d2", at(0.2));
  insertDone(dbFile, "d-old", dayStart - 60_000);

  // forced_redo 1 / timeout_events 2（1 条 task.turn_timeout + 1 条 settle 证据）
  insertEvent(dbFile, "f1", "task.forced_redo", { change: "fixture", by: "fixture" }, at(0.25));
  insertEvent(dbFile, "t1", "task.turn_timeout", { reason: "turn_timeout" }, at(0.3));
  insertEvent(dbFile, "t2", "task.settled", {
    reason: "incomplete",
    evidenceRef: { turnOutcome: "turn_timeout", rounds: [{ reason: "turn_timeout" }] },
  }, at(0.35));
  insertEvent(dbFile, "t3", "task.settled", { reason: "ok", evidenceRef: { turnOutcome: "ok", rounds: [] } }, at(0.4));

  // task_claims：closed_at 在窗内 4min / 8min → 中位 6min；窗口外一条不参与
  insertClaim(dbFile, "d1", at(0.45) - 4 * 60_000, at(0.45));
  insertClaim(dbFile, "d2", at(0.5) - 8 * 60_000, at(0.5));
  insertClaim(dbFile, "old-claim", dayStart - 3_600_000, dayStart - 1_800_000);

  // session_budget：opened 4 行在窗内（其中 1 行 closed_at 在窗内 stale_reap）
  insertSessions(dbFile, [
    { sessionId: "s1", taskId: "d1", openedAt: at(0.1), closedAt: at(0.55), closeReason: "stale_reap" },
    { sessionId: "s2", taskId: "d2", openedAt: at(0.15) }, // live
    { sessionId: "s3", taskId: "d1", openedAt: at(0.2), closedAt: at(0.6), closeReason: "settle" },
    { sessionId: "s4", taskId: "d2", openedAt: at(0.22) }, // live
    // 窗口外 opened / closed stale_reap（都不计入今日窗口）
    { sessionId: "s-old", taskId: "x", openedAt: dayStart - 7_200_000, closedAt: dayStart - 3_600_000, closeReason: "stale_reap" },
    // 窗口前打开、仍 live → live_sessions 计入（当前未关闭）
    { sessionId: "s-live-old", taskId: "x", openedAt: dayStart - 7_200_000 },
  ]);

  // refusals 3 条（max-live-sessions 1 条）+ 1 条窗口外
  insertRefusal(dbFile, "max-live-sessions", at(0.7));
  insertRefusal(dbFile, "per-hour-sessions", at(0.72));
  insertRefusal(dbFile, "per-hour-sessions", at(0.74));
  insertRefusal(dbFile, "max-live-sessions", dayStart - 60_000);

  // 当前卡状态（info）
  insertTask(dbFile, "q1", "queued");
  insertTask(dbFile, "r1", "ready");
  insertTask(dbFile, "r2", "ready");
  insertTask(dbFile, "b1", "blocked");
  insertTask(dbFile, "b2", "blocked");
  insertTask(dbFile, "b3", "blocked");
}

const EXPECTED_TODAY_METRICS = Object.freeze({
  done_cards: 2,
  sessions: 4,
  sessions_per_done_card: 2,
  median_claim_to_settle_min: 6,
  stale_reap: 1,
  timeout_events: 2,
  forced_redo: 1,
  refusals: 3,
  refusals_max_live: 1,
});

const UP_DOWN_METRICS = [
  "done_cards",
  "sessions_per_done_card",
  "median_claim_to_settle_min",
  "stale_reap",
  "timeout_events",
  "forced_redo",
  "refusals",
  "refusals_max_live",
];

// ── A1: 建表且不改已有表 ─────────────────────────────────────────────────────

test("A1: snapshot CREATE TABLE IF NOT EXISTS tide_metric_snapshots(bucket PK, taken_at, schema, payload)，已有表不动", (t) => {
  const fx = makeFixture(t);
  seedTodayFixture(fx.dbFile);
  const beforeTables = tableNames(fx.dbFile);
  const beforeCounts = Object.fromEntries(
    LAYOUT_TABLES.map((name) => [name, Number(sqliteRows(fx.dbFile, `SELECT COUNT(*) AS n FROM ${name}`)[0].n)]),
  );

  const r = runMetrics(["snapshot", "--json"], fx.dbFile);
  assert.equal(r.status, 0, `snapshot 应退出 0；stderr=${r.stderr}`);
  assert.doesNotThrow(() => JSON.parse(r.stdout), "snapshot --json 应为单个可解析 JSON");

  const afterTables = tableNames(fx.dbFile);
  assert.ok(afterTables.includes("tide_metric_snapshots"), "tide_metric_snapshots 表必须被创建");
  for (const name of beforeTables) {
    assert.ok(afterTables.includes(name), `已有表 ${name} 不得被删除/改名`);
  }

  const cols = sqliteRows(fx.dbFile, "PRAGMA table_info(tide_metric_snapshots)");
  assert.deepEqual(cols.map((c) => c.name), ["bucket", "taken_at", "schema", "payload"]);
  const bucketCol = cols.find((c) => c.name === "bucket");
  assert.equal(Number(bucketCol.pk), 1, "bucket 必须是 PRIMARY KEY");

  for (const name of LAYOUT_TABLES) {
    const now = Number(sqliteRows(fx.dbFile, `SELECT COUNT(*) AS n FROM ${name}`)[0].n);
    assert.equal(now, beforeCounts[name], `已有表 ${name} 行数不得变化`);
  }
});

// ── A2: snapshot 指标与夹具期望一致 + 幂等 ──────────────────────────────────

test("A2: snapshot --json 写今日桶 1 行，payload.metrics 与夹具期望逐项相等；同日重复仍 1 行", (t) => {
  const fx = makeFixture(t);
  seedTodayFixture(fx.dbFile);

  const first = runMetrics(["snapshot", "--json"], fx.dbFile);
  assert.equal(first.status, 0, `首次 snapshot 应退出 0；stderr=${first.stderr}`);
  const firstOut = JSON.parse(first.stdout);
  assert.equal(firstOut.ok, true);
  assert.equal(firstOut.bucket, TODAY_BUCKET, "bucket 必须是 Asia/Shanghai 今日 YYYY-MM-DD");
  assert.equal(firstOut.schema, "tide-eval/v1");

  let rows = snapshotRows(fx.dbFile);
  assert.equal(rows.length, 1, "首次 snapshot 应只写 1 行");
  assert.equal(rows[0].bucket, TODAY_BUCKET);
  assert.equal(rows[0].schema, "tide-eval/v1");
  assert.ok(Number.isFinite(Number(rows[0].taken_at)) && Number(rows[0].taken_at) > 0);

  const payload = parsePayload(rows[0]);
  assert.ok(payload.metrics && typeof payload.metrics === "object", "payload 必须含 metrics 映射");
  for (const [id, expected] of Object.entries(EXPECTED_TODAY_METRICS)) {
    assert.equal(payload.metrics[id], expected, `metrics.${id} 应等于夹具期望 ${expected}`);
  }
  // 13 个 v1 指标全在 payload 里
  assert.equal(Object.keys(payload.metrics).length, 13, "payload.metrics 应含 v1 全部 13 个指标");

  // 负例保护：若 upsert 被改成纯 INSERT，第二次会 UNIQUE 冲突/多行 → 这里红
  const second = runMetrics(["snapshot", "--json"], fx.dbFile);
  assert.equal(second.status, 0, `第二次 snapshot 应退出 0；stderr=${second.stderr}`);
  rows = snapshotRows(fx.dbFile);
  assert.equal(rows.length, 1, "同一 bucket 重复 snapshot 必须仍只有 1 行（幂等 upsert）");
  assert.equal(rows[0].bucket, TODAY_BUCKET);
});

// ── A3: backfill 3 天幂等 + history 升序数组 ────────────────────────────────

test("A3: backfill --days 3 写 3 个过去日桶、再跑不增行；history --days 14 --json 为升序数组", (t) => {
  const fx = makeFixture(t);

  // 过去 3 天各造 3/2/1 张 done 卡（按天递减），便于核对 bucket 归属
  for (let i = 1; i <= 3; i += 1) {
    const dayStart = TODAY_START - i * DAY_MS;
    const count = 4 - i; // 昨天(d-1)=3, d-2=2, d-3=1
    for (let k = 0; k < count; k += 1) {
      insertDone(fx.dbFile, `past-${i}-${k}`, dayStart + 3_600_000 + k * 60_000);
    }
    insertSessions(fx.dbFile, [
      { sessionId: `past-s-${i}`, openedAt: dayStart + 5_400_000 },
    ]);
  }
  // 今日一条 done（不应被 backfill 的过去日桶吞进来）
  insertDone(fx.dbFile, "today-done", TODAY_START + 1_000);

  assert.equal(snapshotRowCount(fx.dbFile), 0, "backfill 前不应有快照");

  const first = runMetrics(["backfill", "--days", "3", "--json"], fx.dbFile);
  assert.equal(first.status, 0, `backfill 应退出 0；stderr=${first.stderr}`);
  const firstOut = JSON.parse(first.stdout);
  assert.equal(firstOut.ok, true);
  assert.equal(firstOut.count, 3);

  const expectedBuckets = [
    bucketOf(TODAY_START - 3 * DAY_MS),
    bucketOf(TODAY_START - 2 * DAY_MS),
    bucketOf(TODAY_START - 1 * DAY_MS),
  ];
  let rows = snapshotRows(fx.dbFile);
  assert.equal(rows.length, 3, "backfill --days 3 应写 3 行");
  assert.deepEqual(rows.map((r) => r.bucket), expectedBuckets, "bucket 必须是过去 3 个 Asia/Shanghai 整日桶");
  assert.deepEqual(
    rows.map((r) => parsePayload(r).metrics.done_cards),
    [1, 2, 3],
    "按 bucket 升序，各日 done_cards 应与夹具 1/2/3 对应",
  );
  assert.deepEqual(rows.map((r) => parsePayload(r).metrics.sessions), [1, 1, 1]);

  // 负例保护：纯 INSERT 的 upsert 实现第二次会 UNIQUE 冲突或增行 → 这里红
  const second = runMetrics(["backfill", "--days", "3", "--json"], fx.dbFile);
  assert.equal(second.status, 0, `第二次 backfill 应退出 0；stderr=${second.stderr}`);
  rows = snapshotRows(fx.dbFile);
  assert.equal(rows.length, 3, "重复 backfill 同一批桶不得增行（幂等 upsert）");

  const hist = runMetrics(["history", "--days", "14", "--json"], fx.dbFile);
  assert.equal(hist.status, 0, `history 应退出 0；stderr=${hist.stderr}`);
  const list = JSON.parse(hist.stdout);
  assert.ok(Array.isArray(list), "history --json 必须返回 JSON 数组（单个可 parse 的文档）");
  assert.equal(list.length, 3);
  assert.deepEqual(list.map((item) => item.bucket), expectedBuckets, "history 必须按 bucket 升序");
  for (const item of list) {
    assert.ok(item.metrics && typeof item.metrics === "object", "每项必须含 metrics 映射");
  }
});

// ── A4: show 判定表 / 样本不足 / 无快照 ─────────────────────────────────────

test("A4a: 只有今日 1 行快照时 show 对每个 up/down 指标打 insufficient-samples 且退出 0", (t) => {
  const fx = makeFixture(t);
  seedTodayFixture(fx.dbFile);
  assert.equal(runMetrics(["snapshot", "--json"], fx.dbFile).status, 0);

  const r = runMetrics(["show"], fx.dbFile);
  assert.equal(r.status, 0, `样本不足时 show 必须退出 0；stderr=${r.stderr}`);
  assert.match(r.stdout, /指标 \| 当前 \| 基线\(7日中位,n=N\) \| Δ% \| 判定/, "应输出判定表表头");
  for (const id of UP_DOWN_METRICS) {
    const line = r.stdout.split("\n").find((l) => l.startsWith(`${id} |`));
    assert.ok(line, `show 输出应包含指标行 ${id}`);
    assert.match(line, /insufficient-samples/, `${id} 样本不足必须判 insufficient-samples`);
  }
});

test("A4b: 有 ≥3 天历史时 show 给出基线中位与 verdict（done_cards 2 vs 10 → worse）", (t) => {
  const fx = makeFixture(t);
  seedTodayFixture(fx.dbFile); // 今日 done_cards=2
  // 过去 3 天各 10 张 done → 基线中位 = 10（样本 n=3）
  for (let i = 1; i <= 3; i += 1) {
    const dayStart = TODAY_START - i * DAY_MS;
    for (let k = 0; k < 10; k += 1) {
      insertDone(fx.dbFile, `hist-${i}-${k}`, dayStart + 3_600_000 + k * 60_000);
    }
  }
  assert.equal(runMetrics(["snapshot", "--json"], fx.dbFile).status, 0);
  const bf = runMetrics(["backfill", "--days", "3", "--json"], fx.dbFile);
  assert.equal(bf.status, 0, `backfill 应退出 0；stderr=${bf.stderr}`);

  const jsonRun = runMetrics(["show", "--json"], fx.dbFile);
  assert.equal(jsonRun.status, 0, `show --json 应退出 0；stderr=${jsonRun.stderr}`);
  const out = JSON.parse(jsonRun.stdout);
  assert.equal(out.ok, true);
  const row = out.rows.find((item) => item.id === "done_cards");
  assert.ok(row, "rows 应含 done_cards");
  assert.equal(row.baseline, 10, "done_cards 基线应为 3 天中位数 10");
  assert.equal(row.samples, 3);
  assert.equal(row.verdict, "worse", "up 指标 2 vs 10（-80%）应判 worse");
  assert.equal(row.current, 2);

  const human = runMetrics(["show"], fx.dbFile);
  assert.equal(human.status, 0);
  assert.match(human.stdout, /done_cards \| 2 \| 10\(n=3\) \| -80\.0% \| worse/);
});

test("A4c: 只有 2 天历史样本时仍判 insufficient-samples（minSamples=3 负例）", (t) => {
  const fx = makeFixture(t);
  seedTodayFixture(fx.dbFile);
  for (let i = 1; i <= 2; i += 1) {
    const dayStart = TODAY_START - i * DAY_MS;
    for (let k = 0; k < 10; k += 1) {
      insertDone(fx.dbFile, `two-${i}-${k}`, dayStart + 3_600_000 + k * 60_000);
    }
  }
  assert.equal(runMetrics(["snapshot", "--json"], fx.dbFile).status, 0);
  assert.equal(runMetrics(["backfill", "--days", "2", "--json"], fx.dbFile).status, 0);

  const r = runMetrics(["show", "--json"], fx.dbFile);
  assert.equal(r.status, 0);
  const out = JSON.parse(r.stdout);
  const row = out.rows.find((item) => item.id === "done_cards");
  assert.equal(row.samples, 2, "应看到 2 个历史样本");
  assert.equal(row.verdict, "insufficient-samples", "样本 2 < minSamples 3 不得出基线结论（minSamples 守卫被删会在此红）");
  assert.equal(row.baseline, null);

  const human = runMetrics(["show"], fx.dbFile);
  assert.equal(human.status, 0);
  const line = human.stdout.split("\n").find((l) => l.startsWith("done_cards |"));
  assert.match(line, /insufficient-samples/);
});

test("A4d: 无任何快照时 show 明确报「无快照」且非零退出（不打印全 0 正常表）", (t) => {
  const fx = makeFixture(t); // 空 sqlite：没有 tide_metric_snapshots 表

  const emptyDb = runMetrics(["show"], fx.dbFile);
  assert.notEqual(emptyDb.status, 0, "空台账 show 必须非零退出");
  assert.match(`${emptyDb.stdout}\n${emptyDb.stderr}`, /无快照/, "输出必须含「无快照」");
  assert.doesNotMatch(emptyDb.stdout, /指标 \| 当前/, "不得打印全 0 的正常判定表");

  // 从不存在（未创建）的 db 文件路径也必须报无快照、非零退出
  const missingFile = path.join(fx.dir, "never-created.db");
  const missing = runMetrics(["show"], missingFile);
  assert.notEqual(missing.status, 0, "不存在的台账文件 show 必须非零退出");
  assert.match(`${missing.stdout}\n${missing.stderr}`, /无快照/);

  // 建了表但零行同样如此
  sqliteExec(
    missingFile,
    "CREATE TABLE tide_metric_snapshots (bucket TEXT PRIMARY KEY, taken_at BIGINT NOT NULL, schema TEXT NOT NULL, payload TEXT NOT NULL);",
  );
  const zeroRow = runMetrics(["show"], missingFile);
  assert.notEqual(zeroRow.status, 0, "零行快照表 show 必须非零退出");
  assert.match(`${zeroRow.stdout}\n${zeroRow.stderr}`, /无快照/);
});

// ── A5: tide.mjs 注册 + 真路由 ─────────────────────────────────────────────

test("A5: TIDE_COMMANDS 注册 metrics，node scripts/tide.mjs metrics … --db <tmp> 可路由", (t) => {
  assert.ok(TIDE_COMMANDS.includes("metrics"), "TIDE_COMMANDS 必须包含 metrics");

  const fx = makeFixture(t);
  seedTodayFixture(fx.dbFile);

  const snap = runTide(["metrics", "snapshot", "--json"], fx.dbFile);
  assert.equal(snap.status, 0, `tide metrics snapshot 应路由成功；stderr=${snap.stderr}`);
  const snapOut = JSON.parse(snap.stdout);
  assert.equal(snapOut.ok, true);
  assert.equal(snapOut.bucket, TODAY_BUCKET);

  const show = runTide(["metrics", "show"], fx.dbFile);
  assert.equal(show.status, 0, `tide metrics show 应路由成功；stderr=${show.stderr}`);
  assert.match(show.stdout, /done_cards \|/);

  // 全局 --db 在子命令前的写法也走同一路由
  // 显式 --db <tmp> 必须压过继承的 TIDE_PG_*（毒化指向不可达 PG 也照走临时 sqlite）
  const prefixed = spawnSync(process.execPath, [TIDE, "--db", fx.dbFile, "metrics", "show", "--json"], {
    cwd: REPO,
    encoding: "utf8",
    timeout: 60_000,
    maxBuffer: 16 << 20,
    env: childEnv({ TIDE_PG_HOST: "127.0.0.1", TIDE_PG_PORT: "1", TIDE_PG_DATABASE: "tide" }),
  });
  assert.equal(prefixed.status, 0, `tide --db … metrics show 应路由成功；stderr=${prefixed.stderr}`);
  assert.equal(JSON.parse(prefixed.stdout).ok, true);

  const help = runTide(["help"], fx.dbFile);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /metrics snapshot/, "tide help 应列出 metrics 子命令");
});