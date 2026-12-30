#!/usr/bin/env node
// tide-eval-backfill —— 从当前源表按 tide-eval/v2 口径重算并修复历史 legacy 快照。
//
// 背景：tide_eval_v2_snapshots 是小时 upsert 的缓存表，早期某些桶捕获较早
// （后续源事件补齐/新字段加入后不会自动回写），会导致 dual-run 对拍出现
// 「legacy 陈旧快照」差异。本脚本只做显式、可复现的修复：
//   - 口径仍唯一来自 lib/tide-eval-v2.js（不复制公式）；
//   - 只重写 --from..--to 指定的历史桶，其他桶不动；
//   - 默认同时镜像本机 sqlite（与 tide-eval-report --snapshot 同规）。
//
// USAGE
//   node scripts/tide-eval-backfill.mjs --from 2026-12-16 --to 2026-12-17 [--dry-run] [--no-mirror]
//
// Env：与 tide-eval-report.mjs 相同（TIDE_PG_HOST/PORT/USER/DATABASE 选择 PG；否则本机 sqlite）。

import path from "node:path";
import { fileURLToPath } from "node:url";
import { defaultMetricsDbPath, openMetricsDb } from "./tide-metrics.mjs";
import { pgUrlForLedgerFile } from "../lib/tide-pg-url.js";
import {
  EVAL_V2_TABLE,
  dayIndexOf,
  ensureEvalV2Table,
  computeEvalV2Range,
  writeEvalV2Snapshot,
} from "../lib/tide-eval-v2.js";

const SH_OFFSET_MS = 8 * 3600_000;

function shanghaiDayStartMs(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ""));
  if (!m) throw new Error(`invalid date (want YYYY-MM-DD): ${dateStr}`);
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - SH_OFFSET_MS;
}

function parseArgs(argv) {
  const flags = new Set();
  const values = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      if (["dry-run", "no-mirror", "quiet"].includes(key)) flags.add(key);
      else { values[key] = argv[i + 1]; i += 1; }
    }
  }
  return { flags, values };
}

export function backfillMain(argv = [], { env = process.env, now = Date.now(), out = console.log, err = console.error } = {}) {
  const { flags, values } = parseArgs(argv);
  const from = String(values.from || "");
  const to = String(values.to || "");
  if (!from || !to) {
    err("usage: tide-eval-backfill.mjs --from YYYY-MM-DD --to YYYY-MM-DD [--dry-run] [--no-mirror]");
    return 2;
  }
  let fromMs;
  let toMs;
  try {
    fromMs = shanghaiDayStartMs(from);
    toMs = shanghaiDayStartMs(to);
  } catch (e) {
    err(`tide-eval-backfill: ${e?.message ?? e}`);
    return 2;
  }
  if (toMs < fromMs) {
    err("tide-eval-backfill: --to must be >= --from");
    return 2;
  }
  const dbFile = path.resolve(values.db ?? defaultMetricsDbPath(env));
  const dialect = pgUrlForLedgerFile(dbFile, env) ? "pg" : "sqlite";
  const days = Math.max(1, Math.min(31, dayIndexOf(now) - dayIndexOf(fromMs) + 1));
  if (dayIndexOf(fromMs) < dayIndexOf(now) - 30) {
    err("tide-eval-backfill: --from is more than 31 days ago; computeEvalV2Range caps at 31 days");
    return 2;
  }

  let db = null;
  try {
    db = openMetricsDb(dbFile, { create: !flags.has("dry-run"), env });
  } catch {
    db = null;
  }
  if (!db) {
    err(`tide-eval-backfill: 台账不可用 ${dbFile}（PG env=${dialect === "pg" ? "有" : "无"}）`);
    return 1;
  }
  try {
    const range = computeEvalV2Range(db, { days, now, slotTarget: 18, dialect });
    const selected = (range.days ?? []).filter((row) => row.bucket >= from && row.bucket <= to);
    if (!flags.has("dry-run")) ensureEvalV2Table(db);
    let written = 0;
    for (const row of selected) {
      if (!flags.has("dry-run")) writeEvalV2Snapshot(db, { bucket: row.bucket, takenAt: now, row });
      written += 1;
    }
    let mirrored = 0;
    if (!flags.has("dry-run") && dialect === "pg" && !flags.has("no-mirror")) {
      try {
        const localDb = openMetricsDb(defaultMetricsDbPath({}), { create: true, env: {} });
        if (localDb) {
          ensureEvalV2Table(localDb);
          const rows = db.all?.(`SELECT bucket, taken_at, schema, payload FROM ${EVAL_V2_TABLE} WHERE bucket >= ? AND bucket <= ? ORDER BY bucket ASC`, [from, to]) ?? [];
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
        err(`tide-eval-backfill: sqlite mirror skipped: ${mirrorErr?.message ?? mirrorErr}`);
      }
    }
    if (!flags.has("quiet")) {
      out(JSON.stringify({
        ok: true,
        from,
        to,
        dialect,
        db: dbFile,
        range_days: days,
        selected: selected.map((r) => r.bucket),
        written,
        dry_run: flags.has("dry-run"),
        mirrored,
        generated_at: new Date(now).toISOString(),
      }, null, 2));
    }
    return 0;
  } catch (e) {
    err(`tide-eval-backfill: 失败：${e?.message ?? e}`);
    return 1;
  } finally {
    try { db.close?.(); } catch {}
  }
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) process.exitCode = backfillMain(process.argv.slice(2));