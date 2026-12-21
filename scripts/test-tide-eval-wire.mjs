#!/usr/bin/env node
// ── test-tide-eval-wire: tide-eval-baseline 1.3 验收（digest 接线 + drive 快照/告警）──
//
// ACCEPTANCE: node --test scripts/test-tide-eval-wire.mjs (rc=0)
//
// 覆盖 openspec/changes/tide-eval-baseline 的 1.3 判据：
//   (A1) `tide digest --full` 输出含「评估基准」小节与至少一个指标 id——
//        数据与 `tide metrics show` 同源（tide-digest 调 tide-metrics 的
//        showReport → baselineOf/compareWithBaseline，不自己算第二份判定）；
//   (A2) `tide digest --json` stdout 仍可 JSON.parse，原有四段
//        （product / active / stuck / decisions）字段仍在；
//   (A3) drive 快照间隔守卫：最新快照 taken_at 距 now 10min → 不写新行；
//        60min → 写 1 行且 bucket=今日 Asia/Shanghai；
//   (A4) 有 worse 指标 → drive 打含 `[eval]` 与 metric id 的告警行，并写
//        wave_events(wave_id='drive', kind='drive.eval_regression')；同 detail
//        连续第二次不追加（原子去重）；快照抛错只 warn，不抛出（drive 本轮
//        既有输出与派发不受影响——main() 的 try/catch 用源匹配钉住）。
//
// 隔离：临时 SQLite 夹具（mkdtempSync + 清 TIDE_PG_* / TIDE_DB），绝不写真实
// ~/.facet/tide.db 或 PG。digest 走子进程 CLI（与 tide 的真实路由同形），
// drive 侧直接调导出的 evalSnapshotPatrol（IO 全可注入，不起整轮派发）。
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { cleanLedgerEnv, isPgLedgerEnvKey } from "../lib/test-ledger-env.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TIDE = path.join(REPO, "scripts", "tide.mjs");
const DRIVE = path.join(REPO, "scripts", "tide-drive.mjs");

// lane 会把生产 TIDE_PG_* 注入每条子进程；先清掉，再动态 import 被测模块
// （它们顶层读 env 常量）。进程内也一样：openMetricsDb 按 env 判后端。
for (const key of Object.keys(process.env)) {
  if (isPgLedgerEnvKey(key) || key === "TIDE_DB") delete process.env[key];
}

const {
  evalSnapshotPatrol,
  evalRegressionEventSql,
  evalAlarmDetailOf,
  EVAL_REGRESSION_KIND,
} = await import("./tide-drive.mjs");

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Independent Asia/Shanghai bucket math (do NOT import the module under test). */
const bucketOf = (ms) => new Date(ms + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10);
function shanghaiDayStart(ms) {
  const [y, m, d] = bucketOf(ms).split("-").map(Number);
  return Date.UTC(y, m - 1, d) - SHANGHAI_OFFSET_MS;
}
// 固定在「今日上海正午」：+60min 仍在同一日桶，测试与墙上时钟无关。
const TODAY_START = shanghaiDayStart(Date.now());
const NOW = TODAY_START + 12 * 60 * 60 * 1000;
const TODAY_BUCKET = bucketOf(NOW);
const YESTERDAY_BUCKET = bucketOf(NOW - DAY_MS);

const DDL = `
CREATE TABLE task_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL, attempt INTEGER,
  kind TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '{}', at INTEGER NOT NULL
);
CREATE TABLE wave_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wave_id TEXT NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '{}', at INTEGER NOT NULL
);
CREATE TABLE tide_metric_snapshots (
  bucket TEXT PRIMARY KEY, taken_at BIGINT NOT NULL, schema TEXT NOT NULL, payload TEXT NOT NULL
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
  const dir = mkdtempSync(path.join(os.tmpdir(), "tide-eval-wire-test-"));
  t.after(() => {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  });
  const dbFile = path.join(dir, "tide.db");
  sqliteExec(dbFile, DDL);
  return { dir, dbFile };
}

function childEnv() {
  const env = cleanLedgerEnv(process.env);
  delete env.TIDE_DB;
  for (const key of Object.keys(env)) {
    if (/^NODE_TEST_/.test(key)) delete env[key];
  }
  return env;
}

function runDigest(args, dbFile) {
  return spawnSync(process.execPath, [TIDE, "digest", ...args, "--db", dbFile], {
    cwd: REPO,
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 32 << 20,
    env: childEnv(),
  });
}

function seedSnapshot(dbFile, { bucket, takenAt, metrics }) {
  sqliteExec(
    dbFile,
    `INSERT INTO tide_metric_snapshots (bucket, taken_at, schema, payload)
     VALUES (${lit(bucket)}, ${lit(takenAt)}, 'tide-eval/v1', ${lit(JSON.stringify({ schema: "tide-eval/v1", bucket, takenAt, metrics }))})
     ON CONFLICT(bucket) DO UPDATE SET taken_at = excluded.taken_at, payload = excluded.payload;`,
  );
}

function insertDone(dbFile, taskId, at) {
  sqliteExec(
    dbFile,
    `INSERT INTO task_events (task_id, kind, detail, at) VALUES (${lit(taskId)}, 'task.transition', ${lit(JSON.stringify({ from: "running", to: "done" }))}, ${lit(at)});`,
  );
}

function snapshots(dbFile) {
  return sqliteRows(dbFile, "SELECT bucket, taken_at FROM tide_metric_snapshots ORDER BY bucket ASC");
}

function waveEvents(dbFile, kind = EVAL_REGRESSION_KIND) {
  return sqliteRows(
    dbFile,
    `SELECT id, wave_id, kind, detail FROM wave_events WHERE kind = ${lit(kind)} ORDER BY id ASC`,
  );
}

/** 三日历史（done_cards=100）+ 今日 2 张 done 卡：今日读 2 → 对基线 -98% = worse。 */
function seedWorseWorld(dbFile) {
  for (const back of [3, 2, 1]) {
    const bucket = bucketOf(NOW - back * DAY_MS);
    seedSnapshot(dbFile, { bucket, takenAt: shanghaiDayStart(NOW - back * DAY_MS) + DAY_MS - 60_000, metrics: { done_cards: 100 } });
  }
  insertDone(dbFile, "d1", TODAY_START + 60 * 60 * 1000);
  insertDone(dbFile, "d2", TODAY_START + 2 * 60 * 60 * 1000);
}

// ── A3: 间隔守卫 ────────────────────────────────────────────────────────────

test("A3: 最新快照 taken_at 距 now 10 分钟 → 不写新行（守卫在，泵 15s 一拍不会刷表）", (t) => {
  const fx = makeFixture(t);
  seedSnapshot(fx.dbFile, { bucket: TODAY_BUCKET, takenAt: NOW - 10 * 60 * 1000, metrics: { done_cards: 1 } });

  const result = evalSnapshotPatrol({ dbFile: fx.dbFile, now: NOW, log: () => {}, warn: () => {} });
  assert.equal(result.wrote, false, "距上次 10min 不得写新快照");
  assert.equal(result.skipped, true);
  assert.equal(result.reason, "interval");

  const rows = snapshots(fx.dbFile);
  assert.equal(rows.length, 1, "不得新增行");
  assert.equal(Number(rows[0].taken_at), NOW - 10 * 60 * 1000, "旧快照的 taken_at 不得被改写");
});

test("A3: 最新快照 taken_at 距 now 60 分钟 → 写 1 行，bucket=今日 Asia/Shanghai", (t) => {
  const fx = makeFixture(t);
  // 昨日桶 + 60min 前的 taken_at：只用来触发守卫，取的是 taken_at 不是 bucket。
  seedSnapshot(fx.dbFile, { bucket: YESTERDAY_BUCKET, takenAt: NOW - 60 * 60 * 1000, metrics: { done_cards: 7 } });

  const result = evalSnapshotPatrol({ dbFile: fx.dbFile, now: NOW, log: () => {}, warn: () => {} });
  assert.equal(result.wrote, true, "距上次 60min 必须写一拍快照");
  assert.equal(result.bucket, TODAY_BUCKET, "bucket 必须是 now 的 Asia/Shanghai 日期");

  const rows = snapshots(fx.dbFile);
  assert.equal(rows.length, 2, "昨日行保留，今日新增 1 行");
  const today = rows.find((row) => row.bucket === TODAY_BUCKET);
  assert.ok(today, "今日桶必须被写入");
  assert.equal(Number(today.taken_at), NOW, "taken_at = 本拍的 now");
});

// ── A4: 退化告警 + 原子去重 ─────────────────────────────────────────────────

test("A4: worse 指标 → 含 [eval] 与 metric id 的告警行 + 一条 drive.eval_regression；同 detail 第二次不追加", (t) => {
  const fx = makeFixture(t);
  seedWorseWorld(fx.dbFile);

  const firstLines = [];
  const first = evalSnapshotPatrol({
    dbFile: fx.dbFile,
    now: NOW,
    emit: (sql) => sqliteExec(fx.dbFile, sql),
    log: (line) => firstLines.push(line),
    warn: () => {},
  });
  assert.equal(first.wrote, true);
  assert.ok(
    firstLines.some((line) => line.includes("[eval]") && line.includes("done_cards")),
    `缺具名 [eval] 告警行：${JSON.stringify(firstLines)}`,
  );
  assert.equal(first.lines.length, 1, "只有 done_cards 退化（其它指标无历史样本，不出结论）");
  assert.ok(/current=2/.test(first.lines[0]), `告警行应带 current：${first.lines[0]}`);
  assert.ok(/baseline=100/.test(first.lines[0]), `告警行应带 baseline：${first.lines[0]}`);
  assert.ok(/Δ=-98\.0%/.test(first.lines[0]), `告警行应带 Δ%：${first.lines[0]}`);

  let rows = waveEvents(fx.dbFile);
  assert.equal(rows.length, 1, "第一拍必须写 1 条 drive.eval_regression");
  assert.equal(rows[0].wave_id, "drive");
  assert.equal(first.eventWritten, true);
  const firstDetail = rows[0].detail;
  assert.equal(firstDetail, evalAlarmDetailOf(first.alarms), "detail 形状 = evalAlarmDetailOf(alarms)");

  // 第二拍（+60min，仍在今日桶）：同 detail → 原子去重不追加。
  const secondLines = [];
  const second = evalSnapshotPatrol({
    dbFile: fx.dbFile,
    now: NOW + 60 * 60 * 1000,
    emit: (sql) => sqliteExec(fx.dbFile, sql),
    log: (line) => secondLines.push(line),
    warn: () => {},
  });
  assert.equal(second.wrote, true, "60min 后又到点，快照照写");
  assert.ok(secondLines.some((line) => line.includes("[eval]") && line.includes("done_cards")));
  assert.equal(evalAlarmDetailOf(second.alarms), firstDetail, "同指标的 detail 必须逐字节相同，去重才有意义");

  rows = waveEvents(fx.dbFile);
  assert.equal(rows.length, 1, "同 detail 连续第二次不得追加 wave_events 行");
});

test("A4: evalRegressionEventSql 本身就是原子去重（同 SQL 连跑两次只落 1 行）", (t) => {
  const fx = makeFixture(t);
  const detail = evalAlarmDetailOf([{ id: "done_cards", current: 2, baseline: 100, deltaPct: -98, verdict: "worse" }]);
  const sql = evalRegressionEventSql({ detail, at: NOW, pg: false });
  sqliteExec(fx.dbFile, sql);
  sqliteExec(fx.dbFile, sql);
  const rows = waveEvents(fx.dbFile);
  assert.equal(rows.length, 1, "同 detail 的第二条 INSERT 必须自止");
  assert.equal(rows[0].detail, detail);
});

test("A4: 快照抛错只 warn、不抛出——本轮既有输出不会被评估面拖死", () => {
  const warns = [];
  const exploded = evalSnapshotPatrol({
    db: {
      all() { throw new Error("fixture: ledger unreadable"); },
      run() { throw new Error("fixture: ledger unwritable"); },
      exec() { throw new Error("fixture: ledger unwritable"); },
    },
    now: NOW,
    log: () => {},
    warn: (line) => warns.push(line),
  });
  assert.equal(exploded.wrote, false);
  assert.ok(exploded.error, "错误要回传给调用方（可观测），但不得抛出");
  assert.ok(warns.some((line) => line.includes("eval")), `应 warn：${JSON.stringify(warns)}`);

  // main() 必须把这一拍包在 try/catch 里（失败只 warn，派发继续）——源匹配钉住。
  const source = readFileSync(DRIVE, "utf8");
  const callIndex = source.indexOf("evalRound = evalSnapshotPatrol(");
  assert.ok(callIndex > 0, "main() 必须每拍调 evalSnapshotPatrol");
  const window = source.slice(Math.max(0, callIndex - 500), callIndex);
  assert.match(window, /try \{/, "eval 快照必须包在 try/catch 里（失败只 warn，不阻断派发）");
  assert.match(source, /tide drive: eval snapshot failed \(best-effort\)/, "catch 里要有具名 warn");
});

// ── A1/A2: digest 接线 ─────────────────────────────────────────────────────

test("A1: tide digest --full 含「评估基准」小节与指标 id（与 tide metrics show 同源）", (t) => {
  const fx = makeFixture(t);
  seedWorseWorld(fx.dbFile);
  seedSnapshot(fx.dbFile, { bucket: TODAY_BUCKET, takenAt: NOW, metrics: { done_cards: 2 } });

  const r = runDigest(["--full"], fx.dbFile);
  assert.equal(r.error, undefined, `digest 子进程失败：${r.error}`);
  const text = r.stdout ?? "";
  assert.ok(text.includes("评估基准"), `--full 缺「评估基准」小节：\n${text}`);
  assert.ok(text.includes("done_cards"), `--full 评估基准里没有指标 id：\n${text}`);
  assert.match(text, /done_cards \| 2 \| 100\(n=3\) \| -98\.0% \| worse/,
    `评估基准行应是 metrics show 同形（当前/基线(n=N)/Δ%/判定）：\n${text}`);
});

test("A2: tide digest --json 仍可 JSON.parse，原有四段字段仍在（+ eval 面）", (t) => {
  const fx = makeFixture(t);
  seedWorseWorld(fx.dbFile);
  seedSnapshot(fx.dbFile, { bucket: TODAY_BUCKET, takenAt: NOW, metrics: { done_cards: 2 } });

  const r = runDigest(["--json"], fx.dbFile);
  assert.equal(r.error, undefined, `digest 子进程失败：${r.error}`);
  const parsed = JSON.parse(r.stdout);
  for (const key of ["product", "active", "stuck", "decisions"]) {
    assert.ok(Object.hasOwn(parsed, key), `--json 丢了原有段落 ${key}`);
  }
  assert.ok(parsed.eval, "评估基准应进 JSON 面（与 metrics show 同源的行）");
  assert.equal(parsed.eval.ok, true);
  assert.ok(Array.isArray(parsed.eval.rows) && parsed.eval.rows.some((row) => row.id === "done_cards"));
  assert.deepEqual(parsed.eval.alarms.map((row) => row.id), ["done_cards"]);
});
