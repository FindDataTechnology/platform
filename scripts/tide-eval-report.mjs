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
// 2026-12-28 切读面（facet-bench-observation-client 1.8/1.9）：tide_eval_v2 默认
// 走 bench_obs → 报告路径的指标经 readMetricGroup 读统一观测面（不外挂时
// fail-closed 退出 1，不回退旧公式）；--snapshot 默认停写 legacy
// tide_eval_v2_snapshots（历史只读保留）。回滚：BENCH_OBS_READ_GROUPS=legacy；
// 单次强制写 legacy：--force-legacy-snapshot。
// 2027-01-01 全字段迁移（facet-bench-observation-readface 2.1）：41 个日字段 +
// 23 个 tide.batch.* 批指标全部经 EVAL_V2_READ_DEFINITIONS 覆盖，batch_metrics
// 也取 bench_obs 最新一批快照，不再本地重算。
// 快照语义：每次 upsert 最近 max(days, 8) 个日桶（今天桶每小时刷新、历史桶收口不变）。
// 退出：0 成功；1 台账不可用 / bench_obs 不可用；2 用法错误。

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
import { createBenchObsClientFromEnv } from "../lib/bench-obs-client.js";
import {
  readSwitchState,
  readMetricGroup,
  mergeEvalV2MetricGroup,
  legacyEvalSnapshotWriteState,
  EVAL_V2_READ_DEFINITIONS,
} from "../lib/bench-obs-read-switch.js";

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
      if (["json", "snapshot", "no-mirror", "quiet", "cohort", "force-legacy-snapshot"].includes(key)) flags.add(key);
      else { values[key] = argv[i + 1]; i += 1; }
    }
  }
  return { flags, values };
}

export async function evalReportMain(argv = [], { env = process.env, now = Date.now(), out = console.log, err = console.error } = {}) {
  const { flags, values } = parseArgs(argv);
  const days = Math.max(1, Math.min(31, Math.trunc(Number(values.days ?? 7)) || 7));
  const slotTarget = Math.max(1, Math.trunc(Number(env.TIDE_SLOT_TARGET || 18)) || 18);
  const dbFile = path.resolve(values.db ?? defaultMetricsDbPath(env));
  const snapshot = flags.has("snapshot");
  const dialect = pgUrlForLedgerFile(dbFile, env) ? "pg" : "sqlite";

  // 2026-12-28 切读面：tide_eval_v2 读面在 bench_obs 时 legacy 快照停写（先只读保留）；
  // 回滚 BENCH_OBS_READ_GROUPS=legacy 会自动恢复写入，--force-legacy-snapshot 单次强制写。
  const legacyWrite = legacyEvalSnapshotWriteState(env);
  if (snapshot && legacyWrite.stopped && !flags.has("force-legacy-snapshot")) {
    const stopped = {
      ok: true,
      schema: EVAL_V2_SCHEMA,
      backend: "bench_obs",
      stopped: "legacy_snapshot_write",
      reason: legacyWrite.reason,
      group: legacyWrite.state.group,
      note: `tide_eval_v2 读面已切 bench_obs：停写 legacy ${EVAL_V2_TABLE}（历史只读保留）；回滚 BENCH_OBS_READ_GROUPS=legacy，或 --force-legacy-snapshot 单次强制写`,
      written: 0,
      mirrored: 0,
    };
    if (flags.has("json")) out(JSON.stringify(stopped, null, 2));
    else if (!flags.has("quiet")) out(`tide-eval-report: 已停写 legacy ${EVAL_V2_TABLE}（tide_eval_v2 读面已切 bench_obs）；回滚：BENCH_OBS_READ_GROUPS=legacy`);
    return 0;
  }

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

    let range = computeEvalV2Range(db, { days, now, slotTarget, dialect });
    // 2026-12-28 切读面：tide_eval_v2 组默认读 bench_obs 统一观测面。
    // 2027-01-01 全字段迁移：41 个日字段 + 23 个 tide.batch.* 批指标全部按 bucket
    // 覆盖自 bench_obs（仅非指标字段 slot_target / partial_day 留本地骨架）。
    // 统一读不可用 → fail-closed（退出 1 + 具名 gap），不回退旧公式。
    const switchState = readSwitchState("tide_eval_v2", env);
    let backend = "legacy";
    let gaps = [];
    let obsBatch = null;
    if (switchState.backend === "bench_obs") {
      const buckets = (range.days ?? []).map((d) => d.bucket).filter(Boolean).sort();
      const from = buckets[0] ?? shanghaiBucketOf(now);
      const to = buckets[buckets.length - 1] ?? shanghaiBucketOf(now);
      const group = await readMetricGroup({
        group: "tide_eval_v2",
        client: createBenchObsClientFromEnv(env),
        params: { from, to, tenant: env.BENCH_OBS_TENANT || "finddata" },
        env,
        definitions: EVAL_V2_READ_DEFINITIONS,
      });
      if (!group.available) {
        const gapList = group.quality?.gaps ?? [{ code: "bench_obs_unavailable", detail: "unified observation read unavailable" }];
        err(`tide-eval-report: bench_obs 不可用（tide_eval_v2 已切 bench_obs，fail-closed 不回退旧公式）：${JSON.stringify(gapList).slice(0, 300)}；回滚：BENCH_OBS_READ_GROUPS=legacy`);
        if (flags.has("json")) out(JSON.stringify({ ok: false, available: false, schema: EVAL_V2_SCHEMA, backend: "bench_obs", gaps: gapList, days: [] }, null, 2));
        return 1;
      }
      const merged = mergeEvalV2MetricGroup({ days: range.days ?? [], snapshots: group.snapshots, from, to });
      range = { ...range, days: merged.days };
      gaps = merged.gaps;
      obsBatch = merged.batch_latest;
      backend = "bench_obs";
    }
    const liveSnaps = readEvalV2Snapshots(db, { days, now });
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    let batchMetrics = null;
    let policySha = null;
    if (backend === "bench_obs") {
      // 全字段迁移：批指标同样只读 bench_obs 最新一批滚动快照，不再本地重算。
      batchMetrics = obsBatch ? obsBatch.values : null;
      try { policySha = loadEffectivePolicy({ repoDir: repoRoot }).policySha ?? null; } catch { policySha = null; }
    } else {
      ({ batchMetrics, policySha } = snapshotBatchMetrics(db, { days: Math.min(7, days), now, dialect, repoRoot }));
    }
    const report = {
      ...range,
      backend,
      gaps,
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
if (invokedDirectly) {
  Promise.resolve(evalReportMain(process.argv.slice(2))).then((code) => { process.exitCode = code; });
}