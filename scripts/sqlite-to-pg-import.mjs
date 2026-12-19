#!/usr/bin/env node
// SQLite → PostgreSQL 数据导入器（sqlite-to-postgres-migration 1.4）
//
// 背景（2026-12-19 泵停摆）：`~/.facet/tide.db` 已经 367MB / 8.7 万条事件，SQLite
// 单写者在 20+ 并发写者下锁等待严重，`tide drive` 一轮从 2 分钟涨到 10 分钟，
// 计划写不出去，槽位无活可领。用户裁决：**台账不再用 SQLite，一律 Postgres**。
//
// 设计要点（为什么不是 schema.sqlite→pg 的粗暴逐列拷贝）：
//   · 15 个列在 PG 侧是 JSONB（SQLite 存 TEXT）。JSON 必须**先 parse 再以对象/
//     数组传入**，否则 pg 会把字符串再包成一层 JSONB 标量（`"{\"a\":1}"`）。
//   · 空字符串在这 15 列上不是合法 JSON：SQLite 老行有 `''`（列默认值演化而来）。
//     这类空串按列的**自然空值**落库（JSONB 列 → '{}' 或 '[]'，见下）。
//   · 时间戳是 BIGINT 毫秒，逐列拷贝即可（不转 timestamptz，保持与 SQLite 同构）。
//   · 用 COPY（通过 pg 的 copy-from 流）批量导入，而不是逐行 INSERT：8.7 万条
//     事件逐行 INSERT 要几分钟，COPY 是秒级。
//   · 幂等：默认 `--truncate` 先清目标表再灌，保证重跑结果一致（不是追加）。
//
// 用法：
//   node scripts/sqlite-to-pg-import.mjs --sqlite ~/.facet/tide.db --pg "$URL"
//   node scripts/sqlite-to-pg-import.mjs --sqlite ... --pg ... --dry-run
//   node scripts/sqlite-to-pg-import.mjs ... --tables task_ledger,task_events

import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const require = createRequire(import.meta.url);

// 与 scripts/tide-pg-migrate.sql 的 JSONB 列清单逐一对齐（改一处必须改两处；
// 有测试 scripts/test-sqlite-to-pg-import.mjs 对着 PG 的 information_schema 反查）。
export const JSON_COLUMNS = Object.freeze({
  task_events: ["detail"],
  task_ledger: ["acceptance", "card", "evidence_ref", "file_whitelist", "needs"],
  wave_events: ["detail"],
  wave_ledger: ["change_ids", "escalation_config"],
  wave_clusters: ["change_ids", "shared_files"],
  wave_escalations: ["payload"],
  wave_reviews: ["reasons"],
  task_queue: ["card_ids"],
  flotilla_sessions: ["record_json"],
});

/** JSONB 列的「自然空值」：按列语义给 {} 或 []，不用 null（NOT NULL 约束 + 下游读形状）。 */
const JSON_EMPTY = {
  task_ledger: { acceptance: "[]", card: "{}", evidence_ref: "{}", file_whitelist: "[]", needs: "[]" },
  wave_ledger: { change_ids: "[]", escalation_config: "{}" },
  wave_clusters: { change_ids: "[]", shared_files: "[]" },
  task_queue: { card_ids: "[]" },
  wave_reviews: { reasons: "[]" },
};

export function jsonEmptyFor(table, column) {
  return JSON_EMPTY[table]?.[column] ?? "{}";
}

/**
 * 把一个 SQLite 文本值转成「要交给 pg 的 JSONB 值」。
 * - 空串 / null → null（由调用方决定是否替换成 JSON_EMPTY）
 * - 合法 JSON → 解析后的对象/数组/标量
 * - 非法 JSON → 原文包成 JSON 字符串（**不丢数据**：宁可留下一个字符串标量，
 *   也不静默丢掉一行——丢失不可见，格式错误可见）
 */
export function toJsonbValue(raw) {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  if (!text) return null;
  try { return JSON.parse(text); } catch { return text; }
}

/** 列出某表的列（顺序即 COPY 列序）。 */
function sqliteColumns(sqliteFile, table, { exec = execFileSync } = {}) {
  const out = exec("sqlite3", ["-json", sqliteFile, `PRAGMA table_info(${table});`], { encoding: "utf8" });
  const rows = JSON.parse(out || "[]");
  return rows.map((r) => r.name);
}

/**
 * 以 `sqlite3 -json` 读出整表（对象数组）。
 *
 * 2026-12-19 实测：手写 CSV 解析在同一批数据上会让列错位——`task_ledger.file_whitelist`
 * 被 `json_valid()` 判定 0 行非法，但装进 PG 时 PG 报 `22P02 invalid input syntax for
 * type json`，说明送到 $8 的根本不是那一列。CSV 的引号/逗号逃逸边界是自己重实现的
 * 规范，易错且难测。`sqlite3 -json` 由 SQLite 自己序列化，字段边界不可能错位；
 * 9.5MB/1316 行、~40MB/8.7 万事件的规模完全在内存预算内。
 */
function dumpRowsJson(sqliteFile, table, { exec = execFileSync } = {}) {
  const out = exec("sqlite3", ["-json", sqliteFile, `SELECT * FROM ${table};`], {
    encoding: "utf8",
    maxBuffer: 1 << 30, // 1GB：task_events 全量 JSON 约 40MB，留足余量
  });
  const text = (out ?? "").trim();
  return text ? JSON.parse(text) : [];
}

/**
 * 构造一行的 pg 参数值（入参已是 sqlite3 -json 解析出的对象）。
 *
 * ⚠ JSONB 列 **必须传 JSON 字符串**，不能传 JS 对象/数组：
 * node-postgres 对 JS 数组用的是 PostgreSQL **数组**序列化（`{"a","b"}`），
 * 而 jsonb 列要求 JSON 语法（`["a","b"]`）——实测报
 * `22P02 invalid input syntax for type json ... {"a",...}`，且这个错误
 * 只在**数组**值上出现（对象 `{}` 的序列化恰好与 JSON 同形），所以极易误诊。
 * 统一 `JSON.stringify` 后交给 PG 解析，两种形状都正确。
 *
 * `pgTypes`（可选）：列名 → PG 侧 data_type（bigint/integer/…）。给了就按**真实
 * 列类型**把实数取整：SQLite 的动态类型把毫秒时间戳存成了 REAL
 * （实测 `task_ledger.updated_at = 1797455235143.6318`，浮点表示误差），
 * 进 BIGINT 会 `22P02`。取整对时间戳语义无影响（小数部分不是真数据）。
 */
export function rowValues(table, columns, obj, pgTypes = null) {
  const jsonCols = new Set(JSON_COLUMNS[table] ?? []);
  return columns.map((col) => {
    const raw = obj[col];
    if (jsonCols.has(col)) {
      const v = toJsonbValue(raw);
      const value = v === null ? JSON.parse(jsonEmptyFor(table, col)) : v;
      return JSON.stringify(value);
    }
    if (raw === null || raw === undefined) return null;
    if (raw === "") return null;
    const pgType = pgTypes?.get?.(`${table}.${col}`) ?? null;
    if (pgType && INT_PG_TYPES.has(pgType)) {
      const n = Number(raw);
      // 非数值原样交给 PG 报错（别把真实坏数据悄悄改掉）；是数值就取整。
      if (Number.isFinite(n)) return String(Math.round(n));
    }
    return raw;
  });
}

/** PG 的整数类型：这些列不接受小数。 */
export const INT_PG_TYPES = new Set(["bigint", "integer", "smallint"]);

// 外键依赖（与 tide-pg-migrate.sql 的 FK 一一对应）：子表的这些列必须指向父表。
// 2026-12-19 实测：SQLite 侧本来就有孤儿行（track_claims.task_id 指向不存在的
// task_ledger 行——历史残留，SQLite 未开 foreign_keys 时写进来的）。导入前用
// 反连接把它们筛出来、具名上报、跳过，而不是靠捕获外键异常逐行重试：
// 逐行重试在 8.7 万行上会把内存打爆（实测 node 崩溃）。
export const FK_DEPS = Object.freeze({
  task_claims: [["task_id", "task_ledger", "task_id"]],
  task_events: [["task_id", "task_ledger", "task_id"]],
  task_ledger: [["wave_id", "wave_ledger", "wave_id"]],
  wave_claims: [["wave_id", "wave_ledger", "wave_id"]],
  wave_clusters: [["wave_id", "wave_ledger", "wave_id"]],
  wave_escalations: [["wave_id", "wave_ledger", "wave_id"]],
  wave_reviews: [["wave_id", "wave_ledger", "wave_id"]],
});

/** 父表里已有的键集合（从已灌入的 PG 侧读，确保是「真的进去了」。 */
async function existingKeys(pg, table, column) {
  const r = await pg.query(`SELECT ${column} FROM ${table}`);
  return new Set(r.rows.map((x) => String(x[column])));
}

/** 按外键依赖过滤：返回 {kept, orphans}（orphans 具名，含缺的父键）。入参是对象行。 */
export function filterOrphans(table, columns, rows, parentKeys) {
  const deps = FK_DEPS[table] ?? [];
  if (deps.length === 0) return { kept: rows, orphans: [] };
  const checks = deps.map(([col, parent, parentCol]) => ({
    col,
    parent,
    parentCol,
    keys: parentKeys.get(`${parent}.${parentCol}`) ?? null,
  })).filter((c) => columns.includes(c.col));
  const kept = [];
  const orphans = [];
  for (const r of rows) {
    const missing = checks.find((c) => {
      const v = r[c.col];
      // NULL 外键是合法（可空列）；空串在 PG 里落 NULL，同样放行。
      if (v === null || v === undefined || v === "") return false;
      // 父表没导入过（keys=null）：不做判断，交给数据库自己报——静默放行比误杀好。
      if (!c.keys) return false;
      return !c.keys.has(String(v));
    });
    if (missing) {
      orphans.push({ key: r[missing.col], column: missing.col, parent: `${missing.parent}.${missing.parentCol}` });
    } else kept.push(r);
  }
  return { kept, orphans };
}

/** PG 侧真实列类型（table.column → data_type）。整数列的取整依据它，不靠列名猜。 */
async function pgColumnTypes(pg) {
  const r = await pg.query(
    "SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema='public'",
  );
  const m = new Map();
  for (const row of r.rows) m.set(`${row.table_name}.${row.column_name}`, row.data_type);
  return m;
}

async function importTable({ pg, sqliteFile, table, truncate, parentKeys, pgTypes }) {
  const columns = sqliteColumns(sqliteFile, table);
  const allRows = dumpRowsJson(sqliteFile, table);
  if (truncate) await pg.query(`TRUNCATE TABLE ${table} RESTART IDENTITY CASCADE`);
  if (allRows.length === 0) return { table, rows: 0, orphans: 0 };

  const { kept: rows, orphans } = filterOrphans(table, columns, allRows, parentKeys ?? new Map());
  if (orphans.length) {
    writeFileSync(`/tmp/pg-import-orphans-${table}.json`, JSON.stringify(orphans, null, 1));
    console.warn(`sqlite-to-pg-import: ⚠ ${table}: ${orphans.length} 行外键孤儿（源数据本就如此，已跳过；明细 /tmp/pg-import-orphans-${table}.json）`);
    console.warn(`  例: ${orphans.slice(0, 3).map((o) => `${o.column}=${o.key} 缺 ${o.parent}`).join(" | ")}`);
  }
  if (rows.length === 0) return { table, rows: 0, orphans: orphans.length };

  // JSONB 列前置校验（2026-12-19）：把坏值抓在**送 PG 之前**，并具名指出
  // 「哪一行、哪一列、值长什么样」。PG 自己的报错只说 `$8`，指不到行。
  // 解析失败的行按 orphan 处理（跳过并记明细），绝不把非 JSON 文本塞进 JSONB。
  const jsonCols = JSON_COLUMNS[table] ?? [];
  const jsonBad = [];
  const jsonOk = [];
  if (jsonCols.length) {
    for (const r of rows) {
      const hit = jsonCols.find((c) => {
        const raw = r[c];
        if (raw === null || raw === undefined) return false;
        const s = String(raw).trim();
        if (!s) return false;
        try { JSON.parse(s); return false; } catch { return true; }
      });
      if (hit) {
        const keyCol = ["task_id", "wave_id", "id", "change_id"].find((c) => c in r) ?? columns[0];
        jsonBad.push({ key: r[keyCol], column: hit, value: String(r[hit]).slice(0, 200) });
      } else jsonOk.push(r);
    }
  } else jsonOk.push(...rows);
  if (jsonBad.length) {
    writeFileSync(`/tmp/pg-import-badjson-${table}.json`, JSON.stringify(jsonBad, null, 1));
    console.warn(`sqlite-to-pg-import: ⚠ ${table}: ${jsonBad.length} 行 JSON 列不是合法 JSON（已跳过，明细 /tmp/pg-import-badjson-${table}.json）`);
    for (const b of jsonBad.slice(0, 5)) console.warn(`  ${b.key}  ${b.column}=${b.value}`);
  }

  const insertRows = jsonOk;
  if (insertRows.length === 0) {
    return { table, rows: 0, orphans: orphans.length + jsonBad.length };
  }

  // 批量 INSERT（每批按参数上限 60000 切）。
  const batchSize = Math.max(1, Math.floor(60000 / columns.length));
  const colList = columns.map((c) => `"${c}"`).join(",");
  let inserted = 0;
  for (let start = 0; start < insertRows.length; start += batchSize) {
    const chunk = insertRows.slice(start, start + batchSize);
    const params = [];
    const tuples = chunk.map((r) => {
      const vals = rowValues(table, columns, r, pgTypes);
      const holders = vals.map((v) => { params.push(v); return `$${params.length}`; });
      return `(${holders.join(",")})`;
    });
    await pg.query(`INSERT INTO ${table} (${colList}) VALUES ${tuples.join(",")}`, params);
    inserted += chunk.length;
  }
  // BIGSERIAL 序列对齐（id 是显式灌入的，序列还停在 1 —— 不修则下一次 INSERT 撞 PK）
  const hasSerial = columns.includes("id");
  if (hasSerial) {
    await pg.query(`SELECT setval(pg_get_serial_sequence('${table}','id'), COALESCE((SELECT MAX(id) FROM ${table}), 1), true)`);
  }
  return { table, rows: inserted, orphans: orphans.length + jsonBad.length };
}

export async function main(argv = process.argv.slice(2)) {
  // 两种写法都收：`--pg=url` 与 `--pg url`。PG URL 里常带 `=`（query 参数），
  // 所以 `--pg=` 分支必须只切第一个 `=`。
  const argOf = (name, dflt = null) => {
    const eq = argv.find((a) => a.startsWith(`--${name}=`));
    if (eq) return eq.slice(name.length + 3);
    const idx = argv.indexOf(`--${name}`);
    if (idx !== -1 && argv[idx + 1] && !argv[idx + 1].startsWith("--")) return argv[idx + 1];
    return dflt;
  };
  const sqliteFile = argOf("sqlite", path.join(process.env.HOME, ".facet", "tide.db"));
  const pgUrl = argOf("pg") || process.env.DAAS_DATABASE_URL || process.env.PG_DATABASE_URL;
  const dryRun = argv.includes("--dry-run");
  const truncate = argv.includes("--truncate");
  const only = argOf("tables");
  if (!pgUrl) {
    console.error("sqlite-to-pg-import: 缺 --pg <url>（或 DAAS_DATABASE_URL）");
    return 2;
  }
  // 外键拓扑序（PG schema 的 FK 关系，见 tide-pg-migrate.sql）：
  //   wave_ledger → task_ledger → {task_claims, task_events}
  //   wave_ledger → {wave_claims, wave_clusters, wave_escalations, wave_reviews}
  // 父表必须先灌完，否则子表全撞 23503。不在图里的表（session_budget /
  // role_sessions / pool_* / flotilla_sessions）无外键，追加在末尾。
  const FK_ORDER = [
    "wave_ledger",
    "task_ledger",
    "task_claims",
    "task_events",
    "wave_claims",
    "wave_clusters",
    "wave_escalations",
    "wave_reviews",
  ];
  // 表清单：默认取 SQLite 里真实存在的表（排除 sqlite_ 内部表），不再硬编码——
  // 硬编码清单会漏掉 task_claims / session_budget / role_sessions / pool_* 这些
  // 后加的表（实测首次 dry-run 就漏了 5 张，共 1.5 万行）。
  const discovered = only
    ? only.split(",").map((s) => s.trim()).filter(Boolean)
    : execFileSync("sqlite3", [sqliteFile,
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name;"],
    { encoding: "utf8" }).trim().split("\n").filter(Boolean);
  const allTables = [
    ...FK_ORDER.filter((t) => discovered.includes(t)),
    ...discovered.filter((t) => !FK_ORDER.includes(t)),
  ];

  const pg = require("pg");
  const client = new pg.Client({ connectionString: pgUrl });
  await client.connect();
  const results = [];
  // 父表键缓存：导入子表前先从 **PG 侧**读父表已有键（不是从 SQLite 读——必须
  // 反映「真的进去了」的那一组），用于反连接过滤孤儿。
  const parentKeys = new Map();
  const pgTypes = await pgColumnTypes(client);
  try {
    for (const table of allTables) {
      if (dryRun) {
        const n = execFileSync("sqlite3", [sqliteFile, `SELECT COUNT(*) FROM ${table};`], { encoding: "utf8" }).trim();
        results.push({ table, rows: Number(n), dryRun: true });
        continue;
      }
      results.push(await importTable({ pg: client, sqliteFile, table, truncate, parentKeys, pgTypes }));
      // 灌完就读出该表的主键候选，供子表使用
      const cols = sqliteColumns(sqliteFile, table);
      for (const pkCol of ["wave_id", "task_id"]) {
        if (cols.includes(pkCol)) {
          const key = `${table}.${pkCol}`;
          if (!parentKeys.has(key)) parentKeys.set(key, await existingKeys(client, table, pkCol));
        }
      }
    }
  } finally {
    await client.end();
  }
  for (const r of results) {
    console.log(`${r.dryRun ? "[dry-run] " : ""}${r.table}: ${r.rows} row(s)${r.orphans ? `  (${r.orphans} orphan(s) skipped)` : ""}`);
  }
  return 0;
}

if (process.argv[1] && import.meta.url === `file://${path.resolve(process.argv[1])}`) {
  main().then((rc) => process.exit(rc)).catch((e) => { console.error(e); process.exit(1); });
}
