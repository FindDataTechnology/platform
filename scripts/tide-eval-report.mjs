#!/usr/bin/env node
// tide-eval-report —— Tide 评测 v2（tide-eval/v2）CLI：实时读 + 小时快照。
//
// 口径唯一实现：lib/tide-eval-v2.js（本文件只做 IO 与参数解析）。
// 数据源：TIDE_PG_* 在场的生产默认台账 → PG（PgSyncDatabase）；否则 ~/.facet/tide.db。
//
// USAGE
//   node scripts/tide-eval-report.mjs [--days 7] [--json] [--out <file>]     实时算，不写库
//   node scripts/tide-eval-report.mjs --cohort [--days 14]                   加打 cohort 归因（按 sysSha）
//   node scripts/tide-eval-report.mjs --snapshot [--no-mirror]               写 tide_eval_v2_snapshots
//                                                                            并镜像进本机 sqlite
// 快照语义：每次 upsert 最近 max(days, 8) 个日桶（今天桶每小时刷新、历史桶收口不变）。
// 退出：0 成功；1 台账不可用；2 用法错误。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defaultMetricsDbPath, openMetricsDb } from "./tide-metrics.mjs";
import { pgUrlForLedgerFile } from "../lib/tide-pg-url.js";
import {
  EVAL_V2_TABLE,
  EVAL_V2_SCHEMA,
  computeEvalV2Range,
  computeEvalV2Cohorts,
  computeBatchDesignMetrics,
  parsePullSlotsModes,
  ensureEvalV2Table,
  writeEvalV2Snapshot,
  readEvalV2Snapshots,
  renderEvalV2Table,
  renderEvalV2CohortTable,
  shanghaiBucketOf,
} from "../lib/tide-eval-v2.js";
import { loadEffectivePolicy } from "../lib/tide-policy.js";

// pull-slots.log：槽位 worker 本机固定日志（只读尾部 32MB 估 rework 槽时占比，读不到给 null）。
const PULL_SLOTS_LOG = "/tmp/pull-slots.log";
function reworkSlotShareFromLog(file = PULL_SLOTS_LOG) {
  try {
    if (!fs.existsSync(file)) return null;
    const st = fs.statSync(file);
    if (!st.isFile() || st.size <= 0) return null;
    const maxBytes = 32 * 1024 * 1024;
    const start = Math.max(0, st.size - maxBytes);
    const len = st.size - start;
    const fd = fs.openSync(file, "r");
    let text = "";
    try {
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, start);
      text = buf.toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
    const parsed = parsePullSlotsModes(text);
    return parsed.rework_share;
  } catch {
    return null;
  }
}

function snapshotBatchMetrics(db, { days, now, dialect, repoRoot }) {
  let reworkSlotShare = null;
  try { reworkSlotShare = reworkSlotShareFromLog(); } catch { reworkSlotShare = null; }
  const batchMetrics = computeBatchDesignMetrics(db, { days, now, dialect, reworkSlotShare });
  let policySha = null;
  try { policySha = loadEffectivePolicy({ repoDir: repoRoot }).policySha ?? null; } catch { policySha = null; }
  return { batchMetrics, policySha };
}

function parseArgs(argv) {
  const flags = new Set();
  const values = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      if (["json", "snapshot", "no-mirror", "quiet", "cohort"].includes(key)) flags.add(key);
      else { values[key] = argv[i + 1]; i += 1; }
    }
  }
  return { flags, values };
}

export function evalReportMain(argv = [], { env = process.env, now = Date.now(), out = console.log, err = console.error } = {}) {
  const { flags, values } = parseArgs(argv);
  const days = Math.max(1, Math.min(31, Math.trunc(Number(values.days ?? 7)) || 7));
  const slotTarget = Math.max(1, Math.trunc(Number(env.TIDE_SLOT_TARGET || 18)) || 18);
  const dbFile = path.resolve(values.db ?? defaultMetricsDbPath(env));
  const snapshot = flags.has("snapshot");
  const dialect = pgUrlForLedgerFile(dbFile, env) ? "pg" : "sqlite";

  let db = null;
  try {
    db = openMetricsDb(dbFile, { create: snapshot, env });
  } catch {
    db = null;
  }
  if (!db) {
    err(`tide-eval-report: 台账不可用 ${dbFile}（PG env=${dialect === "pg" ? "有" : "无"}）`);
    return 1;
  }

  try {
    if (snapshot) {
      // 小时快照：把最近 max(days, 8) 个日桶 upsert 进 PG/当前后端；历史桶收口值稳定，今天桶每次刷新。
      ensureEvalV2Table(db);
      const writeDays = Math.max(days, 8);
      const range = computeEvalV2Range(db, { days: writeDays, now, slotTarget, dialect });
      // change 事务化设计的 4 组滚动指标 + 生效策略 sha：挂到「今天桶」的 payload 上
      //（历史桶已收口不重写；今天桶每小时刷新，看板/接口读最新快照即可看到）。
      const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
      const { batchMetrics, policySha } = snapshotBatchMetrics(db, { days: Math.min(7, writeDays), now, dialect, repoRoot });
      const todayBucket = shanghaiBucketOf(now);
      let written = 0;
      for (const row of range.days ?? []) {
        const payloadRow = row.bucket === todayBucket
          ? { ...row, batch_metrics: batchMetrics, policy_sha: policySha }
          : row;
        writeEvalV2Snapshot(db, { bucket: row.bucket, takenAt: now, row: payloadRow });
        written += 1;
      }
      let mirrored = 0;
      if (dialect === "pg" && !flags.has("no-mirror")) {
        // 与 tide-retro 同款：PG 主库 + 本机 sqlite 镜像（broker 没配 TIDE_PG_* 时读的是 sqlite）。
        try {
          const localDb = openMetricsDb(defaultMetricsDbPath({}), { create: true, env: {} });
          if (localDb) {
            ensureEvalV2Table(localDb);
            const cutoff = shanghaiBucketOf(now - (writeDays - 1) * 86_400_000);
            const rows = (db.all?.(`SELECT bucket, taken_at, schema, payload FROM ${EVAL_V2_TABLE} WHERE bucket >= ? ORDER BY bucket ASC`, [cutoff]) ?? []);
            for (const r of rows) {
              localDb.run(
                `INSERT INTO ${EVAL_V2_TABLE} (bucket, taken_at, schema, payload) VALUES (?, ?, ?, ?)
                 ON CONFLICT(bucket) DO UPDATE SET taken_at = excluded.taken_at, schema = excluded.schema, payload = excluded.payload`,
                [r.bucket, r.taken_at, r.schema, r.payload],
              );
              mirrored += 1;
            }
          }
        } catch (mirrorErr) {
          err(`tide-eval-report: sqlite mirror skipped: ${mirrorErr?.message ?? mirrorErr}`);
        }
      }
      if (flags.has("json")) {
        out(JSON.stringify({ ok: true, schema: EVAL_V2_SCHEMA, db: dbFile, dialect, written, mirrored, range }, null, 2));
      } else if (!flags.has("quiet")) {
        out(`tide-eval-report: 快照写入 ${written} 桶（${EVAL_V2_SCHEMA} → ${EVAL_V2_TABLE}），sqlite 镜像 ${mirrored} 桶`);
      }
      return 0;
    }

    const range = computeEvalV2Range(db, { days, now, slotTarget, dialect });
    const liveSnaps = readEvalV2Snapshots(db, { days, now });
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const { batchMetrics, policySha } = snapshotBatchMetrics(db, { days: Math.min(7, days), now, dialect, repoRoot });
    const report = {
      ...range,
      batch_metrics: batchMetrics,
      policy_sha: policySha,
      snapshot: { lastTakenAt: liveSnaps.length ? liveSnaps[liveSnaps.length - 1].takenAt : null, count: liveSnaps.length },
    };
    let cohortText = null;
    if (flags.has("cohort")) {
      const coh = computeEvalV2Cohorts(db, { days: Math.max(days, 14), now, dialect });
      report.cohorts = coh.cohorts;
      cohortText = renderEvalV2CohortTable(coh);
    }
    if (flags.has("json")) {
      const text = JSON.stringify(report, null, 2);
      if (values.out) {
        fs.mkdirSync(path.dirname(path.resolve(String(values.out))), { recursive: true });
        fs.writeFileSync(path.resolve(String(values.out)), `${text}\n`);
        if (!flags.has("quiet")) out(`tide-eval-report: ${EVAL_V2_SCHEMA} 已写入 ${path.resolve(String(values.out))}`);
      } else out(text);
    } else {
      out(renderEvalV2Table(report));
      if (cohortText) out(cohortText);
      if (values.out) fs.writeFileSync(path.resolve(String(values.out)), `${renderEvalV2Table(report)}\n${cohortText ? `${cohortText}\n` : ""}`);
    }
    return 0;
  } catch (e) {
    err(`tide-eval-report: 失败：${e?.message ?? e}`);
    return 1;
  }
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) process.exitCode = evalReportMain(process.argv.slice(2));